import { env } from "../config/env.js";
import { applyCommunityControlConfig } from "../database/community.js";
import { applyCommunityRolePanelConfig } from "../database/community-role-panels.js";
import { deactivateCommunityRolePanel, publishCommunityRolePanel } from "./community-role-panel-publisher.js";
import { publishPendingCommunityAnnouncements } from "./community-announcements.js";
import { publishPendingCommunityRules } from "./community-rules.js";
import { publishPendingCommunityGuide } from "./community-guide.js";
import { publishScheduledCommunityQuestion } from "./community-daily-questions.js";

let syncInProgress = false;

function getCommunityConfigUrl() {
  if (!env.controlStatsUrl || !env.botStatsSecret) return null;
  try {
    const url = new URL(env.controlStatsUrl);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.replace(/\/api\/internal\/bot-stats$/, "/api/internal/community-config");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

export async function syncCommunityConfigurations(client) {
  const url = getCommunityConfigUrl();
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
      throw new Error(`NEXUS CONTROL respondió HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`);
    }

    const payload = await response.json();
    if (!Array.isArray(payload?.configs)) {
      throw new Error("NEXUS CONTROL devolvió una lista de configuraciones no válida.");
    }

    let applied = 0;
    let skipped = 0;
    for (const entry of payload.configs) {
      if (!/^\d{17,20}$/.test(entry?.guildId || "") || !entry?.config || !entry?.updatedAt) {
        skipped += 1;
        continue;
      }

      // NEXUS CONTROL can retain settings for servers where the bot is absent.
      // Skip them to avoid violating the guilds foreign-key constraint.
      if (client && !client.guilds.cache.has(entry.guildId)) {
        skipped += 1;
        console.log(`[COMUNIDAD] Configuración omitida: el bot no está en el servidor ${entry.guildId}.`);
        continue;
      }

      const result = await applyCommunityControlConfig(entry.guildId, entry.config, entry.updatedAt);
      if (result) applied += 1;
      else skipped += 1;

      if (client && (Array.isArray(entry.config.role_panels) || entry.config.role_panel)) {
        const configuredPanels = Array.isArray(entry.config.role_panels)
          ? entry.config.role_panels
          : [{ id: "default", ...entry.config.role_panel }];
        for (const panel of configuredPanels) {
          if (!panel || typeof panel.id !== "string") continue;
          try {
            // Always retry publication, even when the configuration timestamp
            // was already applied. A previous Discord API/permission failure
            // must not permanently prevent the panel from being published.
            await applyCommunityRolePanelConfig(entry.guildId, panel, entry.updatedAt);
            if (panel.enabled === true) {
              await publishCommunityRolePanel(client, entry.guildId, panel.id);
            } else if (panel.enabled === false) {
              await deactivateCommunityRolePanel(client, entry.guildId, panel.id, entry.updatedAt);
            }
          } catch (error) {
            console.error("[COMUNIDAD] No se pudo actualizar el panel " + panel.id + " en " + entry.guildId + ":", error);
          }
        }
      }
    }

    if (client) {
      await publishPendingCommunityAnnouncements(client);
      await publishPendingCommunityRules(client);
      await publishPendingCommunityGuide(client);
      await publishScheduledCommunityQuestion(client);
    }

    if (applied > 0) {
      console.log(`[COMUNIDAD] Configuraciones sincronizadas desde NEXUS CONTROL: ${applied} servidor(es).`);
    }
    return { success: true, applied, skipped };
  } catch (error) {
    console.error("[COMUNIDAD] No se pudieron sincronizar los ajustes desde NEXUS CONTROL:", error);
    return { success: false, error };
  } finally {
    syncInProgress = false;
  }
}
