import { env } from "../config/env.js";
import { applyCommunityControlConfig } from "../database/community.js";
import { applyCommunityRolePanelConfig } from "../database/community-role-panels.js";
import { deactivateCommunityRolePanel, publishCommunityRolePanel } from "./community-role-panel-publisher.js";
import { publishPendingCommunityAnnouncements } from "./community-announcements.js";
import { publishPendingCommunityRules } from "./community-rules.js";
import { publishPendingCommunityGuide } from "./community-guide.js";
import { publishScheduledCommunityQuestion } from "./community-daily-questions.js";

console.log("[COMUNIDAD] community-config-sync build=quiet-sync-2026-12-20");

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
    let panelsReceived = 0;
    let panelsProcessed = 0;
    let panelsPublished = 0;
    let panelsDeactivated = 0;
    let panelsFailed = 0;


    for (const entry of payload.configs) {
      if (!/^\d{17,20}$/.test(entry?.guildId || "") || !entry?.config || !entry?.updatedAt) {
        skipped += 1;
        console.warn("[COMUNIDAD] Entrada de configuración ignorada: faltan guildId, config o updatedAt válidos.");
        continue;
      }

      if (client && !client.guilds.cache.has(entry.guildId)) {
        skipped += 1;
        console.log(`[COMUNIDAD] Configuración omitida: el bot no está en el servidor ${entry.guildId}.`);
        continue;
      }

      const result = await applyCommunityControlConfig(entry.guildId, entry.config, entry.updatedAt);
      if (result) applied += 1;
      else skipped += 1;

      const hasModernPanels = Array.isArray(entry.config.role_panels);
      const hasLegacyPanel = Boolean(entry.config.role_panel);
      const configuredPanels = hasModernPanels
        ? entry.config.role_panels
        : hasLegacyPanel
          ? [{ id: "default", ...entry.config.role_panel }]
          : [];

      if (configuredPanels.length > 0) {
        console.log(`[COMUNIDAD] Servidor ${entry.guildId}: ${configuredPanels.length} panel(es) recibidos de CONTROL.`);
      }

      if (client) {
        panelsReceived += configuredPanels.length;
        for (const [index, panel] of configuredPanels.entries()) {
          const panelId = typeof panel?.id === "string" ? panel.id : `sin-id-${index + 1}`;
          if (!panel || typeof panel.id !== "string") {
            panelsFailed += 1;
            console.warn(`[COMUNIDAD] Panel ignorado en ${entry.guildId}: identificador ausente o no válido (posición ${index + 1}).`);
            continue;
          }

          try {
            const saved = await applyCommunityRolePanelConfig(entry.guildId, panel, entry.updatedAt);
            panelsProcessed += 1;
            if (saved) console.log(`[COMUNIDAD] Panel ${panelId} sincronizado en ${entry.guildId}; enabled=${panel.enabled === true}; configuración=actualizada.`);

            if (panel.enabled === true) {
              const publication = await publishCommunityRolePanel(client, entry.guildId, panelId);
              if (publication?.success) panelsPublished += 1;
              if (publication?.success) console.log(`[COMUNIDAD] Panel ${panelId} publicado/actualizado en ${entry.guildId}.`);
            } else if (panel.enabled === false) {
              const deactivation = await deactivateCommunityRolePanel(client, entry.guildId, panelId, entry.updatedAt);
              if (deactivation?.success) panelsDeactivated += 1;
              if (deactivation?.success) console.log(`[COMUNIDAD] Panel ${panelId} desactivado en ${entry.guildId}.`);
            } else {
              panelsFailed += 1;
              console.warn(`[COMUNIDAD] Panel ${panelId} en ${entry.guildId} no publicado: el campo enabled no es true ni false.`);
            }
          } catch (error) {
            panelsFailed += 1;
            console.error(`[COMUNIDAD] No se pudo actualizar el panel ${panelId} en ${entry.guildId}:`, error);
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

    if (applied > 0 || panelsPublished > 0 || panelsDeactivated > 0 || panelsFailed > 0) {
      console.log(`[COMUNIDAD] Cambios sincronizados desde NEXUS CONTROL: ${applied} configuración(es), ${panelsPublished} panel(es) publicados/actualizados, ${panelsDeactivated} desactivados, ${panelsFailed} con errores.`);
    }
    return { success: true, applied, skipped, panelsReceived, panelsProcessed, panelsPublished, panelsDeactivated, panelsFailed };
  } catch (error) {
    console.error("[COMUNIDAD] No se pudieron sincronizar los ajustes desde NEXUS CONTROL:", error);
    return { success: false, error };
  } finally {
    syncInProgress = false;
  }
}
