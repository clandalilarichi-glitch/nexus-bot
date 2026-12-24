import { env } from "../config/env.js";
import { pool } from "../database/database.js";
import { EmbedBuilder } from "discord.js";
import { recordRpgMissionProgress } from "./economy.js";

let running = false;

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

async function applyVote(event) {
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
    await client.query("COMMIT");
    await recordRpgMissionProgress({ userId, type: "vote", amount: units })
      .catch(error => console.error("[LOGROS] No se pudo registrar el voto:", error));
    return { success: true, coins, xp, streak, weeklyVotes, weeklyBonus, units, totalVotes };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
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
      try { result = await applyVote(event); if(result?.success) await publishVoteNotice(discordClient,event,result); }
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
    if (completed) console.log("[VOTOS] Eventos procesados: " + completed + ".");
    return { success: true, completed };
  } catch (error) {
    console.error("[VOTOS] Error procesando votos de Top.gg:", error);
    return { success: false, error };
  } finally { running = false; }
}
