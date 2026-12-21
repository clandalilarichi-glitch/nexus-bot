import { EmbedBuilder } from "discord.js";
import { env } from "../config/env.js";
import { pool } from "../database/database.js";

let busy = false;
const rulesByGuild = new Map();

function endpoint() {
  if (!env.controlStatsUrl || !env.botStatsSecret) return null;
  try {
    const url = new URL(env.controlStatsUrl);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.replace(/\/api\/internal\/bot-stats$/, "/api/internal/automations-config");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return null; }
}

export async function applyAutomationsControlConfig(guildId, config, updatedAt) {
  if (!/^\d{17,20}$/.test(guildId || "") || !config || !Array.isArray(config.rules)) return false;
  const result = await pool.query(`
    INSERT INTO automations_settings (guild_id, enabled, rules, control_updated_at, updated_at)
    VALUES ($1, $2, $3::jsonb, $4, NOW())
    ON CONFLICT (guild_id) DO UPDATE SET
      enabled = EXCLUDED.enabled,
      rules = EXCLUDED.rules,
      control_updated_at = EXCLUDED.control_updated_at,
      updated_at = NOW()
    WHERE automations_settings.control_updated_at IS NULL
       OR automations_settings.control_updated_at < EXCLUDED.control_updated_at
    RETURNING guild_id
  `, [guildId, config.enabled === true, JSON.stringify(config.rules), updatedAt]);
  if (result.rowCount) {
    rulesByGuild.set(guildId, { enabled: config.enabled === true, rules: config.rules });
    return true;
  }
  return false;
}

export async function syncAutomationConfigurations(client) {
  const url = endpoint();
  if (!url || busy) return { skipped: true };
  busy = true;
  try {
    const response = await fetch(url, {
      headers: { Authorization: "Bearer " + env.botStatsSecret },
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error("NEXUS CONTROL respondió HTTP " + response.status);
    const data = await response.json();
    if (!Array.isArray(data?.configs)) throw new Error("Configuraciones de Automatizaciones no válidas.");
    let applied = 0;
    for (const item of data.configs) {
      if (!/^\d{17,20}$/.test(item?.guildId || "") || !item.config || !item.updatedAt) continue;
      if (client && !client.guilds.cache.has(item.guildId)) continue;
      try {
        if (await applyAutomationsControlConfig(item.guildId, item.config, item.updatedAt)) applied++;
      } catch (error) {
        console.error("[AUTOMATIZACIONES] Configuración inválida para " + item.guildId + ":", error);
      }
    }
    // Carga también las reglas persistidas si la fecha de CONTROL no ha cambiado.
    await pool.query("DELETE FROM automations_cooldowns WHERE last_executed_at < NOW() - INTERVAL '30 days'");
    const rows = await pool.query("SELECT guild_id, enabled, rules FROM automations_settings");
    for (const row of rows.rows) {
      if (!client || client.guilds.cache.has(row.guild_id)) {
        rulesByGuild.set(row.guild_id, {
          enabled: row.enabled === true,
          rules: Array.isArray(row.rules) ? row.rules : []
        });
      }
    }
    if (applied) console.log("[AUTOMATIZACIONES] Configuraciones sincronizadas: " + applied + " servidor(es).");
    return { success: true, applied };
  } catch (error) {
    console.error("[AUTOMATIZACIONES] Error sincronizando NEXUS CONTROL:", error);
    return { success: false };
  } finally {
    busy = false;
  }
}

function renderTemplate(value, context) {
  const user = context.user;
  const replacements = {
    "{user}": user ? "<@" + user.id + ">" : "",
    "{username}": user?.username || "",
    "{server}": context.guild?.name || "",
    "{channel}": context.channelId ? "<#" + context.channelId + ">" : ""
  };
  let output = String(value || "");
  for (const [key, replacement] of Object.entries(replacements)) output = output.split(key).join(replacement);
  return output.slice(0, 4000);
}

async function claimCooldown(guildId, rule, userId) {
  const result = await pool.query(`
    INSERT INTO automations_cooldowns (guild_id, rule_id, user_id, last_executed_at)
    VALUES ($1, $2, $3, NOW())
    ON CONFLICT (guild_id, rule_id, user_id) DO UPDATE
      SET last_executed_at = NOW()
      WHERE automations_cooldowns.last_executed_at
        <= NOW() - ($4::integer * INTERVAL '1 second')
    RETURNING rule_id
  `, [guildId, rule.id, userId || "0", Math.max(10, Math.min(86400, Number(rule.cooldown_seconds) || 60))]);
  return result.rowCount > 0;
}

async function executeAction(action, context, rule) {
  const { guild, member, user } = context;
  if (action.type === "send_embed") {
    const channel = await guild.channels.fetch(action.channel_id).catch(() => null);
    if (!channel?.isTextBased() || channel.isDMBased()) throw new Error("Canal de destino no disponible.");
    const embed = new EmbedBuilder()
      .setColor(0x397ce2)
      .setTitle(renderTemplate(action.title, context).slice(0, 256))
      .setDescription(renderTemplate(action.description, context))
      .setFooter({ text: "NEXUS BOT · Automatizaciones" })
      .setTimestamp();
    await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
    return;
  }
  if (action.type === "send_dm") {
    if (!user) throw new Error("No hay un usuario destinatario.");
    await user.send({ embeds: [new EmbedBuilder()
      .setColor(0x397ce2)
      .setTitle("Aviso automático")
      .setDescription(renderTemplate(action.message, context))
      .setFooter({ text: "NEXUS BOT · Automatizaciones" })
      .setTimestamp()], allowedMentions: { parse: [] } });
    return;
  }
  if (action.type === "add_role" || action.type === "remove_role") {
    if (!member) throw new Error("No hay un miembro para modificar.");
    const role = await guild.roles.fetch(action.role_id).catch(() => null);
    if (!role || role.managed || !role.editable) throw new Error("El rol no está disponible para el bot.");
    if (action.type === "add_role") await member.roles.add(role, "Automatización NEXUS BOT: " + rule.name);
    else await member.roles.remove(role, "Automatización NEXUS BOT: " + rule.name);
  }
}

function matches(rule, trigger, context) {
  if (!rule.enabled || rule.trigger !== trigger) return false;
  if (rule.channel_id && rule.channel_id !== context.channelId) return false;
  if (trigger === "message.contains") {
    const keyword = String(rule.keyword || "").trim().toLocaleLowerCase();
    return keyword.length >= 2 && String(context.message?.content || "").toLocaleLowerCase().includes(keyword);
  }
  return true;
}

export async function dispatchAutomationEvent(client, trigger, context = {}) {
  const guild = context.guild || context.member?.guild || context.message?.guild || context.newState?.guild;
  if (!guild) return;
  const config = rulesByGuild.get(guild.id);
  if (!config?.enabled || !Array.isArray(config.rules)) return;
  const member = context.member || context.message?.member || context.newState?.member || context.oldState?.member || null;
  const user = context.user || member?.user || context.message?.author || null;
  const normalized = { ...context, guild, member, user };
  for (const rule of config.rules) {
    if (!matches(rule, trigger, normalized)) continue;
    try {
      if (!(await claimCooldown(guild.id, rule, user?.id || member?.id || "0"))) continue;
      for (const action of rule.actions || []) {
        try {
          await executeAction(action, normalized, rule);
        } catch (error) {
          console.error("[AUTOMATIZACIONES] Acción fallida (" + rule.name + " / " + action.type + "):", error?.message || error);
        }
      }
    } catch (error) {
      console.error("[AUTOMATIZACIONES] No se pudo ejecutar la regla " + rule.name + ":", error);
    }
  }
}
