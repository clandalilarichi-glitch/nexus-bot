import { pool } from "../database/database.js";

const DEFAULTS = {
  chat: { enabled: true, reward: 5, cooldown_seconds: 60, daily_limit: 300 },
  voice: { enabled: true, reward: 10, interval_minutes: 10, daily_limit: 300 }
};

function validId(value) { return /^\d{17,20}$/.test(String(value || "")); }

async function getSettings(guildId) {
  const result = await pool.query("SELECT settings->'activity_rewards' AS config FROM economy_settings WHERE guild_id=$1", [guildId]);
  const raw = result.rows[0]?.config || {};
  return {
    chat: { ...DEFAULTS.chat, ...(raw.chat || {}) },
    voice: { ...DEFAULTS.voice, ...(raw.voice || {}) }
  };
}

function validSettings(config) {
  return ["chat","voice"].every(type => {
    const item = config[type];
    return item && typeof item.enabled === "boolean" &&
      Number.isSafeInteger(item.reward) && item.reward >= 1 && item.reward <= 10000 &&
      Number.isSafeInteger(item.daily_limit) && item.daily_limit >= 1 && item.daily_limit <= 1000000 &&
      (type === "chat"
        ? Number.isSafeInteger(item.cooldown_seconds) && item.cooldown_seconds >= 15 && item.cooldown_seconds <= 3600
        : Number.isSafeInteger(item.interval_minutes) && item.interval_minutes >= 5 && item.interval_minutes <= 120);
  });
}

async function awardActivity({ guildId, userId, type, config, seedOnly = false }) {
  if (!validId(guildId) || !validId(userId) || !validSettings(config)) return { awarded: false };
  const setting = config[type];
  if (!setting.enabled) return { awarded: false };
  const intervalMs = type === "chat" ? setting.cooldown_seconds * 1000 : setting.interval_minutes * 60000;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO economy_activity_cooldowns (guild_id,user_id,activity_type,last_reward_at,daily_key,daily_earned)
       VALUES ($1,$2,$3,NOW(),(NOW() AT TIME ZONE 'Europe/Madrid')::date,0)
       ON CONFLICT (guild_id,user_id,activity_type) DO UPDATE SET
        last_reward_at=CASE WHEN $4::boolean AND $3='voice' THEN NOW() ELSE economy_activity_cooldowns.last_reward_at END`,
      [guildId,userId,type,seedOnly]
    );
    const locked = await client.query(
      "SELECT last_reward_at,daily_key,daily_earned FROM economy_activity_cooldowns WHERE guild_id=$1 AND user_id=$2 AND activity_type=$3 FOR UPDATE",
      [guildId,userId,type]
    );
    const row = locked.rows[0];
    const today = await client.query("SELECT (NOW() AT TIME ZONE 'Europe/Madrid')::date AS day");
    const dayKey = today.rows[0].day;
    if (seedOnly) {
      await client.query("COMMIT");
      return { awarded: false, seeded: true };
    }
    const last = new Date(row.last_reward_at).getTime();
    if (Date.now() - last < intervalMs) {
      await client.query("COMMIT");
      return { awarded: false, reason: "cooldown" };
    }
    const earnedToday = String(row.daily_key) === String(dayKey) ? Number(row.daily_earned) : 0;
    if (earnedToday + setting.reward > setting.daily_limit) {
      await client.query(
        "UPDATE economy_activity_cooldowns SET daily_key=$4,daily_earned=$5 WHERE guild_id=$1 AND user_id=$2 AND activity_type=$3",
        [guildId,userId,type,dayKey,earnedToday]
      );
      await client.query("COMMIT");
      return { awarded: false, reason: "daily_limit" };
    }
    await client.query(
      "INSERT INTO economy_wallets (guild_id,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING",
      [guildId,userId]
    );
    const wallet = await client.query(
      "SELECT balance FROM economy_wallets WHERE guild_id=$1 AND user_id=$2 FOR UPDATE",
      [guildId,userId]
    );
    const balance = Number(wallet.rows[0].balance) + setting.reward;
    if (!Number.isSafeInteger(balance)) throw new Error("Saldo de actividad no válido.");
    const key = "activity-reward:" + type + ":" + userId + ":" + Date.now();
    await client.query(
      `INSERT INTO economy_transactions (guild_id,user_id,amount,balance_after,transaction_type,idempotency_key,metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
      [guildId,userId,setting.reward,balance,type + "_activity_reward",key,JSON.stringify({ activity:type })]
    );
    await client.query(
      "UPDATE economy_wallets SET balance=$3,lifetime_earned=lifetime_earned+$4,updated_at=NOW() WHERE guild_id=$1 AND user_id=$2",
      [guildId,userId,balance,setting.reward]
    );
    await client.query(
      "UPDATE economy_activity_cooldowns SET last_reward_at=NOW(),daily_key=$4,daily_earned=$5 WHERE guild_id=$1 AND user_id=$2 AND activity_type=$3",
      [guildId,userId,type,dayKey,earnedToday + setting.reward]
    );
    await client.query("COMMIT");
    return { awarded:true, amount:setting.reward, balance };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
}

export async function rewardChatActivity(message) {
  if (!message.guildId || message.author?.bot || message.webhookId || message.content.trim().length < 5) return;
  try {
    const config = await getSettings(message.guildId);
    await awardActivity({ guildId:message.guildId,userId:message.author.id,type:"chat",config });
  } catch (error) {
    console.error("[ECONOMÍA] Error recompensando actividad de chat:", error);
  }
}

export async function processVoiceActivityRewards(client) {
  for (const guild of client.guilds.cache.values()) {
    let config;
    try { config = await getSettings(guild.id); }
    catch (error) { console.error("[ECONOMÍA] No se pudo leer configuración de voz:", error); continue; }
    if (!config.voice.enabled) continue;
    const afkChannelId = guild.afkChannelId;
    for (const state of guild.voiceStates.cache.values()) {
      const member = state.member;
      if (!member || member.user.bot || !state.channelId || state.channelId === afkChannelId ||
          state.serverMute || state.serverDeaf || state.selfDeaf) continue;
      try {
        await awardActivity({ guildId:guild.id,userId:member.id,type:"voice",config,seedOnly:false });
      } catch (error) {
        console.error("[ECONOMÍA] Error recompensando actividad de voz:", error);
      }
    }
  }
}

export async function seedVoiceActivity(state) {
  const member = state.member;
  if (!member || member.user.bot || !state.guild || !state.channelId || state.channelId === state.guild.afkChannelId ||
      state.serverMute || state.serverDeaf || state.selfDeaf) return;
  try {
    const config = await getSettings(state.guild.id);
    await awardActivity({ guildId:state.guild.id,userId:member.id,type:"voice",config,seedOnly:true });
  } catch (error) {
    console.error("[ECONOMÍA] Error iniciando sesión de voz:", error);
  }
}
