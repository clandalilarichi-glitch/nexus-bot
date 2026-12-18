import { env } from "../config/env.js";
import { pool } from "../database/database.js";

let running = false;
function getQueueUrl() {
  if (!env.controlStatsUrl || !env.botStatsSecret) return null;
  try {
    const url = new URL(env.controlStatsUrl);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.replace(/\/api\/internal\/bot-stats$/, "/api/internal/levels-data");
    url.search = ""; url.hash = "";
    return url.toString();
  } catch { return null; }
}
async function handle(client, item) {
  const guild = client.guilds.cache.get(item.guildId);
  if (!guild) throw new Error("El bot no está en ese servidor.");
  if (item.kind === "members") {
    const members = await guild.members.search({ query: item.query, limit: 15 });
    return [...members.values()].map(m => ({ id:m.id, username:m.user.username, displayName:m.displayName, avatar:m.user.displayAvatarURL({size:64}) }));
  }
  const member = await guild.members.fetch(item.userId).catch(() => null);
  if (!member) throw new Error("El usuario no pertenece al servidor.");
  if (item.kind === "member") {
    const q = await pool.query("SELECT total_xp, current_level FROM levels_members WHERE guild_id=$1 AND user_id=$2", [item.guildId,item.userId]);
    const xp = Number(q.rows[0]?.total_xp || 0);
    return { id:member.id, username:member.user.username, displayName:member.displayName, avatar:member.user.displayAvatarURL({size:96}), totalXp:xp, level:Number(q.rows[0]?.current_level ?? Math.floor(Math.sqrt(xp/100))) };
  }
  const q = await pool.query(`SELECT action_id, actor_user_id, operation, amount, xp_before, xp_after, created_at FROM levels_xp_audit WHERE guild_id=$1 AND target_user_id=$2 ORDER BY created_at DESC LIMIT 30`, [item.guildId,item.userId]);
  return q.rows.map(r => ({ actionId:r.action_id, actorUserId:r.actor_user_id, operation:r.operation, amount:Number(r.amount), xpBefore:Number(r.xp_before), xpAfter:Number(r.xp_after), createdAt:r.created_at }));
}
export async function processLevelsDataRequests(client) {
  const url = getQueueUrl();
  if (!url || running) return;
  running = true;
  try {
    const response = await fetch(url,{headers:{Authorization:`Bearer ${env.botStatsSecret}`},signal:AbortSignal.timeout(15000)});
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error("NEXUS CONTROL HTTP " + response.status + (detail ? ": " + detail.slice(0, 400) : ""));
    }
    const payload = await response.json();
    if (!Array.isArray(payload.requests)) throw new Error("Cola de consultas no válida.");
    for (const item of payload.requests) {
      let result=null, error=null;
      try { result=await handle(client,item); } catch(e) { error=String(e?.message || "No se pudo completar la consulta.").slice(0,250); }
      const ack=await fetch(url,{method:"POST",headers:{Authorization:`Bearer ${env.botStatsSecret}`,"Content-Type":"application/json"},body:JSON.stringify({requestId:item.requestId,guildId:item.guildId,result,error}),signal:AbortSignal.timeout(15000)});
      if (!ack.ok) throw new Error("No se pudo confirmar la consulta "+item.requestId);
    }
  } catch(error) { console.error("[NIVELES] Error atendiendo consultas del panel:",error); }
  finally { running=false; }
}
