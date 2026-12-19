import { env } from "../config/env.js";
import { setAntiScamConfig } from "./anti-scam.js";

let busy = false;

function getConfigUrl() {
  if (!env.controlStatsUrl || !env.botStatsSecret) return null;
  try {
    const url = new URL(env.controlStatsUrl);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.replace(/\/api\/internal\/bot-stats$/, "/api/internal/anti-scam-config");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

export async function syncAntiScamConfigurations(client = null) {
  const url = getConfigUrl();
  if (!url || busy) return { skipped: true };
  busy = true;
  try {
    const response = await fetch(url, {
      headers: { Authorization: "Bearer " + env.botStatsSecret },
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error("NEXUS CONTROL respondió HTTP " + response.status);
    const payload = await response.json();
    if (!Array.isArray(payload?.configs)) throw new Error("La lista de configuraciones Anti-estafas no es válida.");
    let applied = 0;
    for (const entry of payload.configs) {
      if (!/^\d{17,20}$/.test(entry?.guildId || "") || !entry?.config || !entry?.updatedAt) continue;
      if (client && !client.guilds.cache.has(entry.guildId)) continue;
      if (setAntiScamConfig(entry.guildId, entry.config, entry.updatedAt)) applied += 1;
    }
    return { success: true, received: payload.configs.length, applied };
  } catch (error) {
    console.error("[ANTI-ESTAFAS] Error sincronizando configuración:", error);
    return { success: false };
  } finally {
    busy = false;
  }
}
