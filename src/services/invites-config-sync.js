import { env } from "../config/env.js";
import { applyInvitesControlConfig, getInvitesSettings, getVanityCurrentLevel } from "../database/invites.js";
import { removeObsoleteVanityCommunityRoles, syncVanityCommunityRoles, syncInviteRewardRoles } from "./invites.js";

let syncInProgress = false;

function getInvitesConfigUrl() {
  if (!env.controlStatsUrl || !env.botStatsSecret) return null;
  try {
    const url = new URL(env.controlStatsUrl);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.replace(/\/api\/internal\/bot-stats$/, "/api/internal/invites-config");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return null; }
}

export async function syncInvitesConfigurations(client = null, syncChangedVanityRoles = false, cleanupObsoleteVanityRoles = false) {
  const url = getInvitesConfigUrl();
  if (!url) return { skipped: true, reason: "integration_not_configured" };
  if (syncInProgress) return { skipped: true, reason: "sync_in_progress" };
  syncInProgress = true;
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${env.botStatsSecret}` },
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`NEXUS CONTROL respondió HTTP ${response.status}${detail ? `: ${detail.slice(0,200)}` : ""}`);
    }
    const payload = await response.json();
    if (!Array.isArray(payload?.configs)) throw new Error("NEXUS CONTROL devolvió una lista de configuraciones no válida.");
    let applied=0, skipped=0;
    for (const entry of payload.configs) {
      if (!/^\d{17,20}$/.test(entry?.guildId || "") || !entry?.config || !entry?.updatedAt) { skipped++; continue; }
      if (client && !client.guilds.cache.has(entry.guildId)) { skipped++; continue; }
      try {
        const previousSettings = client && (syncChangedVanityRoles || cleanupObsoleteVanityRoles) ? await getInvitesSettings(entry.guildId) : null;
        const wasApplied = await applyInvitesControlConfig(entry.guildId, entry.config, entry.updatedAt);
        if (wasApplied) {
          applied++;
          // La primera sincronización al arrancar no reparte roles; solo aplica cambios posteriores del panel.
          if (client && (syncChangedVanityRoles || cleanupObsoleteVanityRoles)) {
            const guild = client.guilds.cache.get(entry.guildId);
            const settings = await getInvitesSettings(entry.guildId);
            if (guild) {
              await syncInviteRewardRoles(guild).catch(error =>
                console.error("[INVITACIONES] No se pudieron revisar las recompensas PREMIUM:", error)
              );
              if (cleanupObsoleteVanityRoles) {
                // Al arrancar solo se retiran recompensas antiguas; nunca se asignan roles.
                await removeObsoleteVanityCommunityRoles(guild, settings, previousSettings);
              } else {
                const currentLevel = settings?.vanity_enabled ? await getVanityCurrentLevel(entry.guildId) : 0;
                await syncVanityCommunityRoles(guild, settings, currentLevel, previousSettings);
              }
            }
          }
        } else {
          skipped++;
          if (client) {
            const guild = client.guilds.cache.get(entry.guildId);
            if (guild) await syncInviteRewardRoles(guild).catch(error =>
              console.error("[INVITACIONES] No se pudieron revisar las recompensas PREMIUM:", error)
            );
          }
        }
      } catch (error) {
        skipped++;
        console.error("[INVITACIONES] Configuración inválida para " + entry.guildId + ":", error);
      }
    }
    if (applied) console.log(`[INVITACIONES] Configuraciones sincronizadas: ${applied} servidor(es).`);
    return { success:true, applied, skipped };
  } catch (error) {
    console.error("[INVITACIONES] No se pudieron sincronizar los ajustes:", error);
    return { success:false, error };
  } finally { syncInProgress=false; }
}
