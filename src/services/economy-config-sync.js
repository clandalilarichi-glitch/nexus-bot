import { env } from "../config/env.js";
import { pool } from "../database/database.js";
import { syncEconomyRoleSalaries } from "./economy-salaries.js";

let syncInProgress = false;

function getEconomyConfigUrl() {
  if (!env.controlStatsUrl || !env.botStatsSecret) return null;
  try {
    const url = new URL(env.controlStatsUrl);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.replace(/\/api\/internal\/bot-stats$/, "/api/internal/economy-config");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return null; }
}

export async function syncEconomyConfigurations() {
  const url = getEconomyConfigUrl();
  if (!url) return { skipped: true, reason: "integration_not_configured" };
  if (syncInProgress) return { skipped: true, reason: "sync_in_progress" };
  syncInProgress = true;
  try {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${env.botStatsSecret}` },
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error(`NEXUS CONTROL respondió HTTP ${response.status}.`);
    const payload = await response.json();
    if (!Array.isArray(payload?.configs)) throw new Error("Lista de configuraciones de Economía no válida.");
    let applied = 0, skipped = 0;
    for (const entry of payload.configs) {
      if (!/^\d{17,20}$/.test(entry?.guildId || "") || !Array.isArray(entry?.items)) { skipped++; continue; }
      const robbery = entry.robbery || { success_chance_percent: 50, cooldown_minutes: 60, max_amount: 5000, fine_percent: 25 };
      if (!Number.isSafeInteger(robbery.success_chance_percent) || robbery.success_chance_percent < 1 || robbery.success_chance_percent > 100 ||
          !Number.isSafeInteger(robbery.cooldown_minutes) || robbery.cooldown_minutes < 1 || robbery.cooldown_minutes > 10080 ||
          !Number.isSafeInteger(robbery.max_amount) || robbery.max_amount < 1 || robbery.max_amount > 1000000000 ||
          !Number.isSafeInteger(robbery.fine_percent) || robbery.fine_percent < 1 || robbery.fine_percent > 100) { skipped++; continue; }
      const activityRewards = entry.activity_rewards || {
        chat: { enabled: true, reward: 5, cooldown_seconds: 60, daily_limit: 300 },
        voice: { enabled: true, reward: 10, interval_minutes: 10, daily_limit: 300 }
      };
      const chatReward = activityRewards.chat || {};
      const voiceReward = activityRewards.voice || {};
      if (typeof chatReward.enabled !== "boolean" || !Number.isSafeInteger(chatReward.reward) || chatReward.reward < 1 || chatReward.reward > 10000 ||
          !Number.isSafeInteger(chatReward.cooldown_seconds) || chatReward.cooldown_seconds < 15 || chatReward.cooldown_seconds > 3600 ||
          !Number.isSafeInteger(chatReward.daily_limit) || chatReward.daily_limit < 1 || chatReward.daily_limit > 1000000 ||
          typeof voiceReward.enabled !== "boolean" || !Number.isSafeInteger(voiceReward.reward) || voiceReward.reward < 1 || voiceReward.reward > 10000 ||
          !Number.isSafeInteger(voiceReward.interval_minutes) || voiceReward.interval_minutes < 5 || voiceReward.interval_minutes > 120 ||
          !Number.isSafeInteger(voiceReward.daily_limit) || voiceReward.daily_limit < 1 || voiceReward.daily_limit > 1000000) { skipped++; continue; }
      const rpg = entry.rpg || { enabled: true, activities: {} };
      const rpgActivityKeys = ["fishing", "mining", "exploration", "woodcutting", "crafting", "pets", "professions", "market", "clubs", "golems"];
      let validRpg = typeof rpg.enabled === "boolean" && Boolean(rpg.activities) && typeof rpg.activities === "object" && !Array.isArray(rpg.activities);
      const normalizedRpgActivities = {};
      for (const key of rpgActivityKeys) {
        const setting = rpg.activities?.[key] || { enabled: true, cooldown_seconds: 300, reward_xp: 10 };
        if (typeof setting.enabled !== "boolean" || !Number.isSafeInteger(setting.cooldown_seconds) || setting.cooldown_seconds < 0 || setting.cooldown_seconds > 86400 ||
            !Number.isSafeInteger(setting.reward_xp) || setting.reward_xp < 0 || setting.reward_xp > 1000000) validRpg = false;
        normalizedRpgActivities[key] = setting;
      }
      if (!validRpg) { skipped++; continue; }
      const normalizedRpg = { enabled: rpg.enabled, activities: normalizedRpgActivities };
      const activities = entry.activities || {};
      for (const command of ["work", "crime", "slut"]) {
        const messages = activities[command] || {};
        for (const key of ["success", "failure"]) {
          if (messages[key] !== undefined) {
            const list = Array.isArray(messages[key]) ? messages[key] : [messages[key]];
            if (!list.length || list.length > 20 || list.some(message => typeof message !== "string" || !message.trim() || message.length > 1500)) {
              throw new Error("Lista de mensajes personalizados inválida para " + command + ".");
            }
          }
        }
      }
      if (!Array.isArray(entry.role_salaries || [])) { skipped++; continue; }
      const roleSalaries = entry.role_salaries || [];
      if (roleSalaries.length > 100 || roleSalaries.some(item => !item || !/^\d{17,20}$/.test(item.role_id || "") ||
          !Number.isSafeInteger(item.amount) || item.amount < 1 || item.amount > 10000000 ||
          typeof item.enabled !== "boolean")) { skipped++; continue; }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          "INSERT INTO economy_settings (guild_id, settings, updated_at) VALUES ($1, $2::jsonb, NOW()) ON CONFLICT (guild_id) DO UPDATE SET settings=economy_settings.settings || EXCLUDED.settings, updated_at=NOW()",
          [entry.guildId, JSON.stringify({ robbery, activities, activity_rewards: activityRewards, rpg: normalizedRpg })]
        );
        for (const item of entry.items) {
          if (!item || !/^[a-z0-9_-]{2,60}$/.test(item.item_key || "") ||
              typeof item.name !== "string" || !item.name.trim() || item.name.length > 100 ||
              !Number.isSafeInteger(item.price) || item.price < 1 ||
              !["roles","objects","experience","customization","packs","weekly"].includes(item.category) ||
              (item.stock !== null && (!Number.isSafeInteger(item.stock) || item.stock < 0))) {
            throw new Error("Artículo inválido en la configuración de " + entry.guildId);
          }
          await client.query(
            `INSERT INTO economy_shop_items
             (guild_id,item_key,name,description,category,price,stock,configured_stock,weekly_only,active,metadata,updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,$10::jsonb,NOW())
             ON CONFLICT (guild_id,item_key) DO UPDATE SET
               name=EXCLUDED.name, description=EXCLUDED.description, category=EXCLUDED.category,
               price=EXCLUDED.price,
               stock=CASE WHEN economy_shop_items.configured_stock IS DISTINCT FROM EXCLUDED.configured_stock
                 THEN EXCLUDED.stock ELSE economy_shop_items.stock END,
               configured_stock=EXCLUDED.configured_stock, weekly_only=EXCLUDED.weekly_only,
               active=EXCLUDED.active, metadata=EXCLUDED.metadata, updated_at=NOW()`,
            [entry.guildId,item.item_key,item.name,item.description || "",item.category,item.price,
             item.stock ?? null,Boolean(item.weekly_only),item.active !== false,JSON.stringify(item.metadata || {})]
          );
        }
        const keys = entry.items.map(item => item.item_key);
        if (keys.length) {
          await client.query(
            "UPDATE economy_shop_items SET active=FALSE, updated_at=NOW() WHERE guild_id=$1 AND NOT (item_key = ANY($2::varchar[]))",
            [entry.guildId, keys]
          );
        } else {
          await client.query("UPDATE economy_shop_items SET active=FALSE, updated_at=NOW() WHERE guild_id=$1", [entry.guildId]);
        }
        await client.query("COMMIT");
        await syncEconomyRoleSalaries(entry.guildId, roleSalaries);
        applied++;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        skipped++;
        console.error("[ECONOMÍA] No se pudo sincronizar la tienda de " + entry.guildId + ":", error);
      } finally { client.release(); }
    }
    if (applied) console.log(`[ECONOMÍA] Tiendas sincronizadas: ${applied} servidor(es).`);
    return { success: true, applied, skipped };
  } catch (error) {
    console.error("[ECONOMÍA] Error sincronizando catálogo:", error);
    return { success: false, error };
  } finally { syncInProgress = false; }
}
