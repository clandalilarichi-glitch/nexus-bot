import { env } from "../config/env.js";
import { replaceStarboardConfigurations } from "./starboard.js";

let syncing = false;

export async function syncStarboardConfigurations() {
  if (!env.botStatsSecret || !env.starboardConfigUrl) return { skipped: true };
  if (syncing) return { skipped: true, reason: "sync_in_progress" };
  syncing = true;
  try {
    const response = await fetch(env.starboardConfigUrl, {
      headers: { Authorization: `Bearer ${env.botStatsSecret}`, Accept: "application/json" },
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error(`NEXUS CONTROL respondió HTTP ${response.status}.`);
    const payload = await response.json();
    if (!payload || !Array.isArray(payload.configs)) throw new Error("La configuración de Starboard no es válida.");
    return { synced: replaceStarboardConfigurations(payload.configs) };
  } catch (error) {
    console.error("[STARBOARD] Error sincronizando configuración:", error);
    return { error: true };
  } finally {
    syncing = false;
  }
}
