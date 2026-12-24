import { env } from "../config/env.js";
import { pool } from "../database/database.js";
import { EmbedBuilder } from "discord.js";
import { syncLevelRoleRewards } from "./levels.js";

let running = false;

function getActionsUrl() {
  if (!env.controlStatsUrl || !env.botStatsSecret) return null;
  try {
    const url = new URL(env.controlStatsUrl);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.replace(/\/api\/internal\/bot-stats$/, "/api/internal/levels-actions");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return null; }
}

async function applyAction(action) {
  if (!/^[a-zA-Z0-9_-]{16,64}$/.test(action.actionId || "") ||
      !/^\d{17,20}$/.test(action.guildId || "") ||
      !/^\d{17,20}$/.test(action.targetUserId || "") ||
      !/^\d{17,20}$/.test(action.actorUserId || "") ||
      !["add", "remove", "reset"].includes(action.operation)) {
    throw new TypeError("La operación administrativa de XP contiene datos no válidos.");
  }
  const amount = Number(action.amount);
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > 1000000000 ||
      (action.operation !== "reset" && amount < 1)) {
    throw new TypeError("La cantidad de XP no es válida.");
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existing = await client.query("SELECT id FROM levels_xp_audit WHERE action_id = $1", [action.actionId]);
    if (existing.rowCount) {
      await client.query("COMMIT");
      return { duplicate: true };
    }
    await client.query(
      "INSERT INTO levels_members (guild_id, user_id) VALUES ($1, $2) ON CONFLICT (guild_id, user_id) DO NOTHING",
      [action.guildId, action.targetUserId]
    );
    const current = await client.query(
      "SELECT total_xp FROM levels_members WHERE guild_id = $1 AND user_id = $2 FOR UPDATE",
      [action.guildId, action.targetUserId]
    );
    const before = Number(current.rows[0].total_xp);
    const after = action.operation === "reset" ? 0
      : action.operation === "add" ? before + amount
      : Math.max(0, before - amount);
    if (!Number.isSafeInteger(after)) throw new RangeError("El total de XP supera el límite seguro.");
    await client.query(
      "UPDATE levels_members SET total_xp = $3, current_level = FLOOR(SQRT($3::NUMERIC / 100))::INTEGER, updated_at = NOW() WHERE guild_id = $1 AND user_id = $2",
      [action.guildId, action.targetUserId, after]
    );
    await client.query(
      `INSERT INTO levels_xp_audit
       (action_id, guild_id, target_user_id, actor_user_id, operation, amount, xp_before, xp_after)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [action.actionId, action.guildId, action.targetUserId, action.actorUserId, action.operation, amount, before, after]
    );
    await client.query("COMMIT");
    return { before, after };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
}

export async function processLevelsAdminActions(discordClient) {
  const url = getActionsUrl();
  if (!url || running) return { skipped: true };
  running = true;
  try {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${env.botStatsSecret}` },
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error("NEXUS CONTROL respondió HTTP " + response.status + (detail ? ": " + detail.slice(0, 400) : ""));
    }
    const payload = await response.json();
    if (!Array.isArray(payload.actions)) throw new Error("La cola de XP no devolvió una lista válida.");
    let completed = 0;
    for (const action of payload.actions) {
      let result;
      let error = null;
      try {
        const guild = discordClient.guilds.cache.get(action.guildId);
        if (!guild) throw new Error("El bot no está en ese servidor.");
        const member = await guild.members.fetch(action.targetUserId).catch(() => null);
        if (!member) throw new Error("El usuario no pertenece al servidor.");
        result = await applyAction(action);
        const current = await pool.query(
          "SELECT current_level FROM levels_members WHERE guild_id=$1 AND user_id=$2",
          [action.guildId, action.targetUserId]
        );
        const settings = await pool.query(
          "SELECT role_rewards, level_up_channel_id, level_up_message, level_up_image_url FROM levels_settings WHERE guild_id=$1",
          [action.guildId]
        );
        await syncLevelRoleRewards(guild, action.targetUserId, Number(current.rows[0]?.current_level || 0), settings.rows[0]?.role_rewards || []);

        const previousLevel = Math.floor(Math.sqrt(Math.max(0, Number(result.before || 0)) / 100));
        const currentLevel = Math.floor(Math.sqrt(Math.max(0, Number(result.after || 0)) / 100));
        if (action.operation === "add" && currentLevel > previousLevel && settings.rows[0]?.level_up_channel_id) {
          const channel = await guild.channels.fetch(settings.rows[0].level_up_channel_id).catch(() => null);
          if (channel?.isTextBased() && typeof channel.send === "function") {
            const content = String(settings.rows[0].level_up_message || "¡{user} ha alcanzado el nivel {level} en {server}!")
              .replaceAll("{user}", member.toString())
              .replaceAll("{server}", guild.name)
              .replaceAll("{level}", String(currentLevel));
            const embed = new EmbedBuilder()
              .setColor(0x5865f2)
              .setTitle("🎉 ¡Nuevo nivel!")
              .setDescription(content)
              .setTimestamp();
            if (settings.rows[0].level_up_image_url && /^https:\/\//i.test(settings.rows[0].level_up_image_url)) {
              embed.setImage(settings.rows[0].level_up_image_url);
            }
            await channel.send({
              embeds: [embed],
              allowedMentions: { users: [action.targetUserId] }
            }).catch(error => {
              console.error("[NIVELES] XP aplicada, pero no se pudo publicar el aviso de nivel:", error);
            });
          }
        }
      } catch (cause) {
        error = String(cause?.message || "No se pudo aplicar la operación.").slice(0, 300);
      }
      const ack = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${env.botStatsSecret}`, "Content-Type": "application/json" },
        body: JSON.stringify({ actionId: action.actionId, result: error ? "failed" : "completed", error, before: result?.before, after: result?.after }),
        signal: AbortSignal.timeout(15000)
      });
      if (!ack.ok) throw new Error("No se pudo confirmar la operación " + action.actionId + " en NEXUS CONTROL.");
      completed += 1;
    }
    if (completed) console.log(`[NIVELES] Operaciones manuales de XP procesadas: ${completed}.`);
    return { success: true, completed };
  } catch (error) {
    console.error("[NIVELES] Error procesando operaciones manuales:", error);
    return { success: false, error };
  } finally { running = false; }
}
