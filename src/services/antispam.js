import { EmbedBuilder, PermissionFlagsBits } from "discord.js";
import { pool } from "../database/database.js";
import { setAntiRaidConfig } from "./antiraid.js";
import { getGuildSettings } from "../database/guilds.js";

const configurations = new Map();
const activity = new Map();
const ACTION_COOLDOWN_MS = 30_000;
const STATE_TTL_MS = 10 * 60_000;
const MAX_TRACKED_USERS = 5000;
const premiumCache = new Map();
const PREMIUM_CACHE_TTL_MS = 60_000;
let lastPruneAt = 0;

export async function getModerationLogsChannelId(guildId, category = "moderation") {
  const config = configurations.get(guildId);
  if (config?.enabled !== true || config.logs?.[category] === false) return null;
  const premium = await hasPermanentPremium(guildId);
  if (["message_events", "role_events", "security_events"].includes(category) && !premium) return null;
  const separateChannelId = premium ? config.logs?.channels?.[category] : null;
  return typeof separateChannelId === "string" && /^\d{17,20}$/.test(separateChannelId)
    ? separateChannelId
    : config.logsChannelId;
}

export function getModerationRuntimeConfig(guildId) {
  return configurations.get(guildId) || null;
}

export async function isPermanentPremium(guildId) {
  return hasPermanentPremium(guildId);
}

export function setModerationConfig(guildId, config, updatedAt) {
  const timestamp = new Date(updatedAt);
  if (!Number.isFinite(timestamp.getTime())) return false;
  const previous = configurations.get(guildId);
  if (previous && previous.updatedAt >= timestamp.getTime()) return false;
  const antispam = config?.antispam && typeof config.antispam === "object" ? config.antispam : {};
  configurations.set(guildId, {
    updatedAt: timestamp.getTime(),
    enabled: config.enabled === true,
    warningsEnabled: config.warnings_enabled === true,
    antispam: {
      enabled: antispam.enabled === true,
      repeated_messages: antispam.repeated_messages !== false,
      message_limit: Number.isInteger(antispam.message_limit) ? Math.min(30, Math.max(2, antispam.message_limit)) : 5,
      message_interval_seconds: Number.isInteger(antispam.message_interval_seconds) ? Math.min(60, Math.max(2, antispam.message_interval_seconds)) : 8,
      mass_mentions: antispam.mass_mentions !== false,
      mention_limit: Number.isInteger(antispam.mention_limit) ? Math.min(50, Math.max(2, antispam.mention_limit)) : 5,
      delete_messages: antispam.delete_messages !== false,
      automatic_warnings: antispam.automatic_warnings === true,
      suspicious_links: antispam.suspicious_links === true,
      emoji_limit: Number.isInteger(antispam.emoji_limit) ? Math.min(100, Math.max(1, antispam.emoji_limit)) : 10,
      character_limit: Number.isInteger(antispam.character_limit) ? Math.min(4000, Math.max(100, antispam.character_limit)) : 1500,
      excluded_role_ids: Array.isArray(antispam.excluded_role_ids) ? antispam.excluded_role_ids.filter((id) => /^\d{17,20}$/.test(id)) : [],
      excluded_channel_ids: Array.isArray(antispam.excluded_channel_ids) ? antispam.excluded_channel_ids.filter((id) => /^\d{17,20}$/.test(id)) : [],
      automatic_sanction: ["none", "timeout", "kick", "ban"].includes(antispam.automatic_sanction) ? antispam.automatic_sanction : "none",
      sanction_duration_minutes: Number.isInteger(antispam.sanction_duration_minutes) ? Math.min(40320, Math.max(1, antispam.sanction_duration_minutes)) : 10,
      premium_message_limit: Number.isInteger(antispam.premium_message_limit) ? Math.min(30, Math.max(2, antispam.premium_message_limit)) : null,
      premium_message_interval_seconds: Number.isInteger(antispam.premium_message_interval_seconds) ? Math.min(60, Math.max(2, antispam.premium_message_interval_seconds)) : null,
      premium_mention_limit: Number.isInteger(antispam.premium_mention_limit) ? Math.min(50, Math.max(2, antispam.premium_mention_limit)) : null
    },
    logsChannelId: typeof config.logs_channel_id === "string" ? config.logs_channel_id : null,
    logs: {
      moderation: config.logs?.moderation !== false,
      member_events: config.logs?.member_events !== false,
      message_events: config.logs?.message_events === true,
      role_events: config.logs?.role_events === true,
      security_events: config.logs?.security_events === true,
      channels: Object.fromEntries(["moderation","member_events","message_events","role_events","security_events"].map(category => {
        const value = config.logs?.channels?.[category];
        return [category, typeof value === "string" && /^\d{17,20}$/.test(value) ? value : null];
      }))
    },
    warningsDmEnabled: config.warnings_dm_enabled === true,
    sanctionsDmEnabled: config.sanctions_dm_enabled === true,
    warningsLimit: Number.isInteger(config.warnings_limit) ? Math.min(100, Math.max(1, config.warnings_limit)) : 3,
    progressiveEnabled: config.progressive_enabled === true,
    progressiveRules: Array.isArray(config.progressive_rules) ? config.progressive_rules
      .filter(rule => rule && Number.isInteger(rule.warnings) && rule.warnings > 0 &&
        ["timeout", "kick", "ban"].includes(rule.action) && Number.isInteger(rule.duration_minutes))
      .slice(0, 50) : [],
    temporaryBansEnabled: config.temporary_bans_enabled === true,
    temporaryBanDurationMinutes: Number.isInteger(config.temporary_ban_duration_minutes)
      ? Math.min(40320, Math.max(1, config.temporary_ban_duration_minutes)) : 1440,
    sanctionTemplate: typeof config.sanction_template === "string" ? config.sanction_template.slice(0, 500) : ""
  });
  setAntiRaidConfig(guildId, config, updatedAt);
  return true;
}

function pruneState(now) {
  if (now - lastPruneAt < 60_000) return;
  lastPruneAt = now;
  for (const [key, state] of activity) {
    if (now - state.lastSeenAt > STATE_TTL_MS) activity.delete(key);
  }
}

function getState(guildId, userId, now) {
  const key = guildId + ":" + userId;
  let state = activity.get(key);
  if (!state) {
    state = { messages: [], lastContent: "", repeated: 0, lastActionAt: 0, lastSeenAt: now };
    activity.set(key, state);
  }
  state.lastSeenAt = now;
  if (activity.size > MAX_TRACKED_USERS) {
    const oldestKey = activity.keys().next().value;
    if (oldestKey) activity.delete(oldestKey);
  }
  return state;
}

function countMentions(message) {
  return message.mentions.users.size + message.mentions.roles.size + (message.mentions.everyone ? 1 : 0);
}

async function hasPermanentPremium(guildId) {
  const cached = premiumCache.get(guildId);
  if (cached && Date.now() - cached.checkedAt < PREMIUM_CACHE_TTL_MS) return cached.active;
  const settings = await getGuildSettings(guildId).catch(() => null);
  const active = settings?.premium_status === "premium_permanent";
  premiumCache.set(guildId, { active, checkedAt: Date.now() });
  return active;
}

function countEmojis(content) {
  return [...content.matchAll(/\p{Extended_Pictographic}/gu)].length;
}

function hasSuspiciousLink(content) {
  const urls = content.match(/https?:\/\/[^\s<>()]+|www\.[^\s<>()]+/giu) || [];
  return urls.some((raw) => {
    const candidate = raw.startsWith("www.") ? "https://" + raw : raw;
    try {
      const url = new URL(candidate);
      const host = url.hostname.toLowerCase();
      return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)
        || host.startsWith("xn--")
        || /(^|\.)(?:bit\.ly|tinyurl\.com|t\.co|is\.gd|cutt\.ly|rb\.gy)$/.test(host)
        || /discord(?:-gift|nitro)|free[-.]?(?:nitro|gift)|steamcommunity\.com\.gift/i.test(url.href);
    } catch { return true; }
  });
}

async function applyAutomaticSanction(message, config, reason) {
  if (!await hasPermanentPremium(message.guild.id)) return;
  const action = config.antispam.automatic_sanction;
  const member = message.member;
  if (!member?.moderatable && action === "timeout") return;
  const auditReason = "NEXUS BOT Anti-spam PREMIUM: " + reason;
  try {
    if (action === "timeout") {
      await member.timeout(config.antispam.sanction_duration_minutes * 60_000, auditReason);
    } else if (action === "kick" && member.kickable) {
      await member.kick(auditReason);
    } else if (action === "ban" && message.guild.members.me?.permissions.has(PermissionFlagsBits.BanMembers)) {
      await message.guild.members.ban(message.author.id, { reason: auditReason, deleteMessageSeconds: 0 });
    }
  } catch (error) {
    console.error("[ANTI-SPAM] No se pudo aplicar la sanción PREMIUM:", error);
  }
}

async function logDetection(message, config, reason) {
  const configuredChannelId = await getModerationLogsChannelId(message.guild.id, "security_events");
  const channelId = configuredChannelId || config.logsChannelId;
  if (!channelId) return;
  const channel = await message.guild.channels.fetch(channelId).catch(() => null);
  const botMember = message.guild.members.me;
  if (!channel?.isTextBased() || !botMember || !channel.permissionsFor(botMember)?.has("SendMessages")) return;
  const embed = new EmbedBuilder().setColor(0xed4245).setTitle("🛡️ NEXUS BOT · Alerta Anti-spam")
    .setDescription("**Miembro:** " + message.author.tag + " (" + message.author.id + ")\n**Motivo:** " + reason)
    .setTimestamp();
  await channel.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch(() => {});
}

async function recordWarning(message, reason, config) {
  await pool.query(
    "INSERT INTO moderation_actions (guild_id, action, target_id, target_tag, moderator_id, moderator_tag, reason, duration_minutes) VALUES ($1, 'warn', $2, $3, $4, $5, $6, NULL)",
    [message.guild.id, message.author.id, message.author.tag, message.client.user.id, message.client.user.tag, "Anti-spam: " + reason]
  );
  if (config.warningsDmEnabled) {
    await message.author.send({ embeds: [new EmbedBuilder().setColor(0xfee75c).setTitle("NEXUS BOT · Aviso Anti-spam").setDescription("Has recibido un aviso automático en **" + message.guild.name + "**.\n**Motivo:** " + reason).setTimestamp()] }).catch(() => {});
  }
}

export async function handleAntiSpamMessage(message) {
  if (!message.guild || message.author.bot || message.webhookId || !message.member || message.system) return;
  if (message.guild.ownerId === message.author.id) return;
  const permissions = message.member.permissions;
  const isModerator = [
    PermissionFlagsBits.Administrator,
    PermissionFlagsBits.ManageGuild,
    PermissionFlagsBits.ManageMessages,
    PermissionFlagsBits.ModerateMembers,
    PermissionFlagsBits.KickMembers,
    PermissionFlagsBits.BanMembers
  ].some((permission) => permissions.has(permission));
  if (isModerator) return;
  const config = configurations.get(message.guild.id);
  if (!config?.enabled || !config.antispam.enabled) return;
  const premium = await hasPermanentPremium(message.guild.id);
  if (premium && config.antispam.excluded_channel_ids.includes(message.channel.id)) return;
  if (premium && config.antispam.excluded_role_ids.some((id) => message.member.roles.cache.has(id))) return;

  const now = Date.now();
  pruneState(now);
  const state = getState(message.guild.id, message.author.id, now);
  const settings = config.antispam;
  const content = message.content.trim().toLowerCase();
  // Los mensajes sin texto (por ejemplo, solo archivos) no cuentan como flood textual.
  if (!content) return;
  const effectiveMessageLimit = premium ? (settings.premium_message_limit ?? settings.message_limit) : settings.message_limit;
  const effectiveIntervalSeconds = premium ? (settings.premium_message_interval_seconds ?? settings.message_interval_seconds) : settings.message_interval_seconds;
  const effectiveMentionLimit = premium ? (settings.premium_mention_limit ?? settings.mention_limit) : settings.mention_limit;
  const intervalMs = effectiveIntervalSeconds * 1000;
  state.messages = state.messages.filter((entry) => now - entry.at <= intervalMs);
  state.messages.push({ at: now, content, message });
  if (state.messages.length > 30) state.messages.shift();

  let reason = null;
  if (settings.mass_mentions && countMentions(message) >= effectiveMentionLimit) {
    reason = `menciones masivas (${countMentions(message)})`;
  } else if (settings.repeated_messages && content.length >= 3) {
    const repeats = state.messages.filter((entry) => entry.content === content).length;
    if (repeats >= 3) reason = "mensajes repetidos";
  }
  if (!reason && state.messages.length >= effectiveMessageLimit) {
    reason = `exceso de mensajes en ${effectiveIntervalSeconds} segundos`;
  }
  if (!reason && premium && settings.suspicious_links && hasSuspiciousLink(content)) reason = "enlace sospechoso";
  if (!reason && premium && countEmojis(content) > settings.emoji_limit) reason = `exceso de emojis (${countEmojis(content)})`;
  if (!reason && premium && content.length > settings.character_limit) reason = `exceso de caracteres (${content.length})`;
  if (!reason || now - state.lastActionAt < ACTION_COOLDOWN_MS) return;

  state.lastActionAt = now;
  if (settings.delete_messages) {
    // Al detectar repetición o flood, elimina el grupo reciente del mismo usuario.
    const groupToDelete = reason === "mensajes repetidos"
      ? state.messages.filter((entry) => entry.content === content)
      : reason.startsWith("exceso de mensajes")
        ? [...state.messages]
        : [{ message }];
    const uniqueMessages = [...new Map(
      groupToDelete
        .map((entry) => entry.message)
        .filter((item) => item?.deletable)
        .map((item) => [item.id, item])
    ).values()];
    await Promise.allSettled(uniqueMessages.map((item) => item.delete()));
    const deletedIds = new Set(uniqueMessages.map((item) => item.id));
    if (deletedIds.size) {
      state.messages = state.messages.filter((entry) => !deletedIds.has(entry.message?.id));
    }
  }
  if (config.warningsEnabled && settings.automatic_warnings) {
    try {
      await recordWarning(message, reason, config);
    } catch (error) {
      console.error("[ANTI-SPAM] No se pudo guardar el aviso automático:", error);
    }
  }
  await logDetection(message, config, reason);
  if (premium && settings.automatic_sanction !== "none") {
    await applyAutomaticSanction(message, config, reason);
  }
}
