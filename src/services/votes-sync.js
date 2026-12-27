import { env } from "../config/env.js";
import { pool } from "../database/database.js";
import { EmbedBuilder } from "discord.js";
import { createHash } from "node:crypto";
import { recordRpgMissionProgress } from "./economy.js";

let running = false;
let historicalLevelXpBackfillComplete = false;

function getVotesUrl() {
  if (!env.controlStatsUrl || !env.botStatsSecret) return null;
  try {
    const url = new URL(env.controlStatsUrl);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.replace(/\/api\/internal\/bot-stats$/, "/api/internal/votes");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return null; }
}

function madridWeekKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const day = new Date(Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day)));
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}


function madridPeriods(date) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone:"Europe/Madrid", year:"numeric", month:"2-digit", day:"2-digit" }).formatToParts(date);
  const v = Object.fromEntries(parts.map(p => [p.type,p.value]));
  const local = v.year + "-" + v.month + "-" + v.day;
  const d = new Date(local + "T00:00:00Z");
  const wd = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - wd);
  const start = new Date(Date.UTC(d.getUTCFullYear(),0,1));
  const week = Math.ceil((((d-start)/86400000)+1)/7);
  return { daily:local, weekly:d.getUTCFullYear()+"-W"+String(week).padStart(2,"0"), monthly:local.slice(0,7) };
}

async function awardVoteXpToServerLevels(client, discordClient, userId) {
  const configs = await client.query("SELECT v.guild_id FROM votes_settings v JOIN levels_settings l ON l.guild_id=v.guild_id WHERE v.enabled=TRUE AND l.enabled=TRUE ORDER BY v.guild_id");
  const guildIds = [];
  for (const row of configs.rows) {
    const guild = discordClient?.guilds?.cache?.get(row.guild_id);
    if (guild && await guild.members.fetch(userId).catch(() => null)) guildIds.push(row.guild_id);
  }
  if (!guildIds.length) return;
  const history = await client.query("SELECT event_id,xp_awarded,voted_at FROM votes_events WHERE user_id=$1 AND duplicate=FALSE AND xp_awarded>0 ORDER BY voted_at,event_id", [userId]);
  for (const guildId of guildIds) {
    for (const vote of history.rows) {
      const amount = Number(vote.xp_awarded);
      if (!Number.isSafeInteger(amount) || amount <= 0) continue;
      const actionId = "topgg_vote_" + createHash("sha256").update(String(vote.event_id)+":"+guildId).digest("hex").slice(0,40);
      await client.query("INSERT INTO levels_members(guild_id,user_id) VALUES($1,$2) ON CONFLICT(guild_id,user_id) DO NOTHING", [guildId,userId]);
      const current = await client.query("SELECT total_xp FROM levels_members WHERE guild_id=$1 AND user_id=$2 FOR UPDATE", [guildId,userId]);
      const before = Number(current.rows[0]?.total_xp || 0);
      const after = before + amount;
      if (!Number.isSafeInteger(after)) throw new RangeError("El total de XP por votos supera el límite seguro.");
      const audit = await client.query("INSERT INTO levels_xp_audit(action_id,guild_id,target_user_id,actor_user_id,operation,amount,xp_before,xp_after) VALUES($1,$2,$3,$4,'add',$5,$6,$7) ON CONFLICT(action_id) DO NOTHING RETURNING id", [actionId,guildId,userId,discordClient.user.id,amount,before,after]);
      if (!audit.rowCount) continue;
      const p = madridPeriods(new Date(vote.voted_at));
      await client.query("UPDATE levels_members SET total_xp=$3,current_level=FLOOR(SQRT($3::NUMERIC/100))::INTEGER,daily_xp=CASE WHEN daily_period=$4 THEN daily_xp+$5 ELSE $5 END,daily_period=$4,weekly_xp=CASE WHEN weekly_period=$6 THEN weekly_xp+$5 ELSE $5 END,weekly_period=$6,monthly_xp=CASE WHEN monthly_period=$7 THEN monthly_xp+$5 ELSE $5 END,monthly_period=$7,updated_at=NOW() WHERE guild_id=$1 AND user_id=$2", [guildId,userId,after,p.daily,amount,p.weekly,p.monthly]);
    }
  }
}

async function applyVote(event, discordClient) {
  const eventId = String(event.eventId || "");
  const userId = String(event.userId || "");
  const type = String(event.type || "upvote");
  if (!/^[a-zA-Z0-9:_-]{8,128}$/.test(eventId)) throw new TypeError("Identificador del voto no válido.");
  if (type === "test") return { ignored: true, reason: "test_vote" };
  if (!/^\d{17,20}$/.test(userId)) throw new TypeError("El usuario del voto no es válido.");
  if (type !== "upvote") return { ignored: true, reason: "unsupported_vote_type" };

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const previousEvent = await client.query("SELECT event_id FROM votes_events WHERE event_id=$1", [eventId]);
    if (previousEvent.rowCount) {
      await client.query("COMMIT");
      return { duplicate: true };
    }

    await client.query("INSERT INTO economy_profiles(user_id) VALUES($1) ON CONFLICT DO NOTHING", [userId]);
    await client.query("INSERT INTO economy_global_wallets(user_id) VALUES($1) ON CONFLICT DO NOTHING", [userId]);
    await client.query("INSERT INTO votes_user_stats(user_id) VALUES($1) ON CONFLICT DO NOTHING", [userId]);
    const statsResult = await client.query(
      "SELECT total_votes,current_streak,longest_streak,last_vote_at,current_week_key,weekly_votes,weekly_reward_claimed FROM votes_user_stats WHERE user_id=$1 FOR UPDATE",
      [userId]
    );
    const stats = statsResult.rows[0];
    const now = new Date();
    const lastVote = stats.last_vote_at ? new Date(stats.last_vote_at) : null;

    if (lastVote && now.getTime() - lastVote.getTime() < 11 * 60 * 60 * 1000) {
      await client.query(
        "INSERT INTO votes_events(event_id,user_id,vote_type,is_weekend,voted_at,duplicate) VALUES($1,$2,$3,$4,$5,TRUE)",
        [eventId,userId,type,Boolean(event.isWeekend),now]
      );
      await client.query("COMMIT");
      return { duplicate: true, reason: "vote_cooldown" };
    }

    const units = event.isWeekend ? 2 : 1;
    const weekKey = madridWeekKey(now);
    const streak = lastVote && now.getTime() - lastVote.getTime() <= 36 * 60 * 60 * 1000
      ? Number(stats.current_streak) + units : units;
    const weeklyVotes = stats.current_week_key === weekKey ? Number(stats.weekly_votes) + units : units;
    let coins = 500 * units;
    let xp = 100 * units;
    if (Math.floor(streak / 3) > Math.floor(Number(stats.current_streak) / 3)) coins += 250;
    const weeklyClaimed = stats.current_week_key === weekKey && Boolean(stats.weekly_reward_claimed);
    const weeklyBonus = weeklyVotes >= 7 && !weeklyClaimed;
    if (weeklyBonus) { coins += 1500; xp += 300; }

    const wallet = await client.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE", [userId]);
    const nextBalance = Number(wallet.rows[0].balance) + coins;
    if (!Number.isSafeInteger(nextBalance)) throw new RangeError("El saldo resultante supera el límite seguro.");
    await client.query(
      "INSERT INTO economy_global_transactions(user_id,amount,balance_after,transaction_type,idempotency_key,metadata) VALUES($1,$2,$3,'topgg_vote_reward',$4,$5::jsonb)",
      [userId,coins,nextBalance,"topgg_vote:"+eventId,JSON.stringify({eventId,units,streak,weeklyBonus})]
    );
    await client.query(
      "UPDATE economy_global_wallets SET balance=$2,lifetime_earned=lifetime_earned+$3,updated_at=NOW() WHERE user_id=$1",
      [userId,nextBalance,coins]
    );
    await client.query(
      "UPDATE economy_profiles SET xp=xp+$2,level=GREATEST(1,FLOOR(SQRT((xp+$2)::numeric/100)::numeric)::integer+1),updated_at=NOW() WHERE user_id=$1",
      [userId,xp]
    );
    const totalVotes = Number(stats.total_votes) + units;
    const longest = Math.max(Number(stats.longest_streak),streak);
    await client.query(
      "UPDATE votes_user_stats SET total_votes=$2,current_streak=$3,longest_streak=$4,last_vote_at=$5,current_week_key=$6,weekly_votes=$7,weekly_reward_claimed=$8,total_coins=total_coins+$9,total_xp=total_xp+$10,updated_at=NOW() WHERE user_id=$1",
      [userId,totalVotes,streak,longest,now,weekKey,weeklyVotes,weeklyBonus || weeklyClaimed,coins,xp]
    );
    await client.query(
      "INSERT INTO votes_events(event_id,user_id,vote_type,is_weekend,vote_units,voted_at,coins_awarded,xp_awarded,streak,weekly_votes) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
      [eventId,userId,type,Boolean(event.isWeekend),units,now,coins,xp,streak,weeklyVotes]
    );
    await awardVoteXpToServerLevels(client, discordClient, userId);
    await client.query("COMMIT");
    await recordRpgMissionProgress({ userId, type: "vote", amount: units })
      .catch(error => console.error("[LOGROS] No se pudo registrar el voto:", error));
    return { success: true, coins, xp, streak, weeklyVotes, weeklyBonus, units, totalVotes };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
}


async function backfillHistoricalVoteLevelXp(discordClient) {
  if (historicalLevelXpBackfillComplete) return;
  const users = await pool.query("SELECT DISTINCT user_id FROM votes_events WHERE duplicate=FALSE AND xp_awarded>0");
  let complete = true;
  for (const row of users.rows) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await awardVoteXpToServerLevels(client, discordClient, row.user_id);
      await client.query("COMMIT");
    } catch (error) {
      complete = false;
      await client.query("ROLLBACK").catch(() => {});
      console.error("[VOTOS] No se pudo sincronizar el histórico de XP de votos para " + row.user_id + ":", error);
    } finally {
      client.release();
    }
  }
  historicalLevelXpBackfillComplete = complete;
}

async function publishVoteNotice(discordClient,event,result) {
  if(!discordClient||!result?.success||!result.coins) return;
  const settings=await pool.query(
    "SELECT guild_id,vote_channel_id,image_url FROM votes_settings WHERE enabled=TRUE AND show_public_notice=TRUE AND vote_channel_id IS NOT NULL"
  );
  for(const config of settings.rows){
    const guild=discordClient.guilds.cache.get(config.guild_id);
    if(!guild)continue;
    const member=await guild.members.fetch(event.userId).catch(()=>null);
    if(!member)continue;
    const channel=await guild.channels.fetch(config.vote_channel_id).catch(()=>null);
    if(!channel||!channel.isTextBased()||!channel.send)continue;
    const embed=new EmbedBuilder()
      .setColor(0x5865F2)
      .setTitle("¡Gracias por votar por NEXUS BOT!")
      .setDescription(member.toString()+" ha apoyado a NEXUS BOT en Top.gg. ¡Gracias por ayudar a que la comunidad siga creciendo!")
      .addFields(
        {name:"Recompensa recibida",value:"**"+Number(result.coins).toLocaleString("es-ES")+" monedas** y **"+Number(result.xp).toLocaleString("es-ES")+" XP**",inline:false},
        {name:"Total de votos",value:"**"+Number(result.totalVotes || 0).toLocaleString("es-ES")+"**",inline:true},
        {name:"Racha de votos",value:"**"+result.streak+"** votos consecutivos",inline:true},
        {name:"Objetivo semanal",value:"**"+result.weeklyVotes+"/7** votos",inline:true}
      )
      .setTimestamp(new Date());
    if(config.image_url&&/^https:\/\//i.test(config.image_url))embed.setImage(config.image_url);
    await channel.send({embeds:[embed]}).catch(error=>console.error("[VOTOS] No se pudo publicar el aviso en "+guild.id+":",error?.message||error));
  }
}

export async function processVoteEvents(discordClient) {
  const url = getVotesUrl();
  if (!url || running) return { skipped: true };
  running = true;
  try {
    const response = await fetch(url, {
      headers: { Authorization: "Bearer " + env.botStatsSecret },
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error("NEXUS CONTROL respondió HTTP " + response.status);
    const payload = await response.json();
    if (!Array.isArray(payload.events)) throw new Error("La cola de votos no devolvió una lista válida.");
    let completed = 0;
    for (const event of payload.events) {
      let result = null, error = null;
      try { result = await applyVote(event, discordClient); if(result?.success) await publishVoteNotice(discordClient,event,result); }
      catch (cause) { error = String(cause?.message || "No se pudo procesar el voto.").slice(0,300); }
      const ack = await fetch(url, {
        method: "POST",
        headers: { Authorization: "Bearer " + env.botStatsSecret, "Content-Type": "application/json" },
        body: JSON.stringify({ eventId: event.eventId, result: error ? "failed" : "completed", error, details: result }),
        signal: AbortSignal.timeout(15000)
      });
      if (!ack.ok) throw new Error("No se pudo confirmar el voto " + event.eventId + " en NEXUS CONTROL.");
      if (!error) completed += 1;
    }
    await backfillHistoricalVoteLevelXp(discordClient);
    if (completed) console.log("[VOTOS] Eventos procesados: " + completed + ".");
    return { success: true, completed };
  } catch (error) {
    console.error("[VOTOS] Error procesando votos de Top.gg:", error);
    return { success: false, error };
  } finally { running = false; }
}
