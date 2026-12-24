import { env } from "../config/env.js";
import { setModerationConfig } from "./antispam.js";
import { syncModerationEmbeds } from "./sanction-appeals.js";

let syncInProgress = false;
let lastLoggedSummary = "";

function getModerationConfigUrl() {
  if (!env.controlStatsUrl || !env.botStatsSecret) return null;
  try {
    const url = new URL(env.controlStatsUrl);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.replace(/\/api\/internal\/bot-stats$/, "/api/internal/moderation-config");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

export async function syncModerationConfigurations(client = null) {
  const url = getModerationConfigUrl();
  if (!url) {
    const reason = "URL de estadísticas o secreto no configurado, o URL base incorrecta.";
    if (lastLoggedSummary !== "integration_not_configured") {
      console.error("[MODERACIÓN] Sincronización omitida: " + reason);
      lastLoggedSummary = "integration_not_configured";
    }
    return { skipped: true, reason: "integration_not_configured" };
  }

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
      throw new Error(
        `NEXUS CONTROL respondió HTTP ${response.status}` +
        (detail ? `: ${detail.slice(0, 200)}` : "")
      );
    }

    const payload = await response.json();
    if (!Array.isArray(payload?.configs)) {
      throw new Error("NEXUS CONTROL devolvió una lista de configuraciones no válida.");
    }

    let applied = 0;
    let invalid = 0;
    let notConnected = 0;
    let unchanged = 0;

    for (const entry of payload.configs) {
      if (
        !/^\d{17,20}$/.test(entry?.guildId || "") ||
        !entry?.config ||
        !entry?.updatedAt
      ) {
        invalid += 1;
        continue;
      }

      if (client && !client.guilds.cache.has(entry.guildId)) {
        notConnected += 1;
        continue;
      }

      if (setModerationConfig(entry.guildId, entry.config, entry.updatedAt)) {
        applied += 1;
      } else {
        unchanged += 1;
      }
      await syncModerationEmbeds(client, entry.guildId, entry.config);
    }

    const summary = [
      `recibidas=${payload.configs.length}`,
      `aplicadas=${applied}`,
      `sin_cambios=${unchanged}`,
      `servidores_no_conectados=${notConnected}`,
      `registros_invalidos=${invalid}`
    ].join(" | ");

    if (summary !== lastLoggedSummary) {
      console.log("[MODERACIÓN] Diagnóstico de sincronización: " + summary + ".");
      lastLoggedSummary = summary;
    }

    return {
      success: true,
      received: payload.configs.length,
      applied,
      unchanged,
      notConnected,
      invalid
    };
  } catch (error) {
    const message = error?.message || String(error);
    const summary = "error:" + message;
    if (summary !== lastLoggedSummary) {
      console.error("[MODERACIÓN] No se pudieron sincronizar los ajustes desde NEXUS CONTROL:", error);
      lastLoggedSummary = summary;
    }
    return { success: false, error };
  } finally {
    syncInProgress = false;
  }
}
