import { EmbedBuilder, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { isIP } from "node:net";
import { pool } from "../database/database.js";
import { getGuildSettings } from "../database/guilds.js";

const COLOR = 0x5865f2;
const ALERT = 0xed4245;
const PREMIUM = "premium_permanent";
const SHORTENERS = new Set(["bit.ly","tinyurl.com","t.co","is.gd","cutt.ly","rb.gy","rebrand.ly","shorturl.at","ow.ly","buff.ly","lnkd.in"]);
const DISCORD_OFFICIAL = ["discord.com","discord.gg","discordapp.com","discordapp.net","discord.media","discordstatus.com"];
const STEAM_OFFICIAL = ["steampowered.com","steamcommunity.com"];
const configs = new Map();
const cooldowns = new Map();
const premiumCache = new Map();
const PREMIUM_CACHE_TTL_MS = 60_000;
const COOLDOWN_MS = 60_000;

export const antiScamCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("antifraude")
    .setDescription("Comprueba si un enlace parece peligroso.")
    .addSubcommand(sub => sub
      .setName("revisar")
      .setDescription("Analiza un enlace con las reglas de NEXUS BOT.")
      .addStringOption(option => option.setName("enlace").setDescription("URL que quieres comprobar.").setRequired(true).setMaxLength(2048)))
    .toJSON()
];

function makeEmbed(title, description, color = COLOR) {
  return new EmbedBuilder().setColor(color).setTitle(title).setDescription(description)
    .setFooter({ text: "NEXUS BOT · Anti-estafas y phishing" }).setTimestamp();
}

function validId(value) {
  return typeof value === "string" && /^\d{17,20}$/.test(value);
}

function cleanDomains(values) {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.map(value => String(value).trim().toLowerCase().replace(/^\.+|\.+$/g, "")))]
    .filter(value => value.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value))
    .slice(0, 100);
}

export function setAntiScamConfig(guildId, config, updatedAt) {
  if (!validId(guildId)) return false;
  const timestamp = new Date(updatedAt).getTime();
  if (!Number.isFinite(timestamp)) return false;
  const previous = configs.get(guildId);
  if (previous && previous.updatedAt >= timestamp) return false;
  const value = config && typeof config === "object" ? config : {};
  configs.set(guildId, {
    updatedAt: timestamp,
    enabled: value.enabled === true,
    logChannelId: validId(value.log_channel_id) ? value.log_channel_id : null,
    deleteSuspiciousLinks: value.delete_suspicious_links !== false,
    warnMember: value.warn_member !== false,
    blockShorteners: value.block_shorteners !== false,
    blockPunycode: value.block_punycode !== false,
    blockIpHosts: value.block_ip_hosts !== false,
    detectImpersonation: value.detect_impersonation !== false,
    blockedDomains: cleanDomains(value.blocked_domains),
    allowedDomains: cleanDomains(value.allowed_domains),
    excludedRoleIds: Array.isArray(value.excluded_role_ids) ? value.excluded_role_ids.filter(validId).slice(0, 100) : [],
    excludedChannelIds: Array.isArray(value.excluded_channel_ids) ? value.excluded_channel_ids.filter(validId).slice(0, 100) : [],
    automaticTimeout: value.automatic_timeout === true,
    timeoutMinutes: Number.isInteger(value.timeout_minutes) ? Math.min(40320, Math.max(1, value.timeout_minutes)) : 10
  });
  return true;
}

async function hasPermanentPremium(guildId) {
  const cached = premiumCache.get(guildId);
  if (cached && Date.now() - cached.checkedAt < PREMIUM_CACHE_TTL_MS) return cached.active;
  const settings = await getGuildSettings(guildId).catch(() => null);
  const active = settings?.premium_status === PREMIUM;
  premiumCache.set(guildId, { active, checkedAt: Date.now() });
  if (premiumCache.size > 5000) {
    const first = premiumCache.keys().next().value;
    if (first) premiumCache.delete(first);
  }
  return active;
}

function isDomainOrSubdomain(host, domain) {
  return host === domain || host.endsWith("." + domain);
}

function isTrustedHost(host, list) {
  return list.some(domain => isDomainOrSubdomain(host, domain));
}

function extractUrls(content) {
  return content.match(/(?:https?:\/\/|www\.)[^\s<>()]+|(?<![@\w])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?:\/[^\s<>()]*)?/giu) || [];
}

function inspectUrl(raw, config, premium) {
  const candidate = /^https?:\/\//i.test(raw) ? raw : "https://" + raw;
  let parsed;
  try { parsed = new URL(candidate); } catch { return ["URL mal formada"]; }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const full = (host + parsed.pathname + parsed.search).toLowerCase();
  const allowlisted = premium && config.allowedDomains.some(domain => isDomainOrSubdomain(host, domain));
  const reasons = [];
  if ((parsed.username || parsed.password) && /discord|steam|nitro|login|verify/i.test(parsed.username + ":" + parsed.password)) reasons.push("datos de suplantación ocultos antes del dominio real");

  if (premium && config.blockedDomains.some(domain => isDomainOrSubdomain(host, domain))) reasons.push("dominio incluido en la lista de bloqueo");
  if (config.blockShorteners && isTrustedHost(host, [...SHORTENERS]) && !allowlisted) reasons.push("acortador de enlaces que oculta el destino");
  if (config.blockPunycode && host.split(".").some(label => label.startsWith("xn--")) && !allowlisted) reasons.push("dominio internacional codificado (posible suplantación)");
  if (config.blockIpHosts && isIP(host.replace(/^\[|\]$/g, "")) !== 0 && !allowlisted) reasons.push("enlace dirigido a una dirección IP");
  if (config.detectImpersonation && !allowlisted) {
    const suspiciousPromo = /nitro|gift|verify|login|free|claim|boost/.test(full);
    const discordImpersonation = /discord/.test(host) && !isTrustedHost(host, DISCORD_OFFICIAL) && suspiciousPromo;
    const steamImpersonation = /steam/.test(host) && !isTrustedHost(host, STEAM_OFFICIAL) && /gift|verify|login|free|claim/.test(full);
    if (discordImpersonation) reasons.push("posible suplantación de Discord o promoción Nitro falsa");
    if (steamImpersonation) reasons.push("posible suplantación de Steam o regalo falso");
    if (/free[-.]?nitro|discord[-.]?gift|steamcommunity[^/]*gift|nitro[^/]*claim/i.test(full)) reasons.push("patrón habitual de estafa o regalo falso");
  }
  return [...new Set(reasons)];
}

function extractMessageText(message) {
  const parts = [message.content || ""];
  for (const embed of message.embeds || []) {
    parts.push(embed.url, embed.title, embed.description, embed.author?.url, embed.footer?.text);
    for (const field of embed.fields || []) parts.push(field.name, field.value);
  }
  for (const row of message.components || []) {
    for (const component of row.components || []) parts.push(component.url);
  }
  return parts.filter(value => typeof value === "string" && value.trim()).join("\n");
}

function analyzeText(content, config, premium) {
  const findings = [];
  for (const raw of extractUrls(content)) {
    const reasons = inspectUrl(raw.replace(/[),.!?}\]>]+$/g, ""), config, premium);
    if (reasons.length) findings.push({ url: raw.slice(0, 500), reasons });
  }
  return findings;
}

async function sendSecurityLog(message, config, findings) {
  if (!config.logChannelId) return;
  const channel = await message.guild.channels.fetch(config.logChannelId).catch(() => null);
  const botMember = message.guild.members.me;
  if (!channel?.isTextBased() || !botMember) return;
  const permissions = channel.permissionsFor(botMember);
  if (!permissions?.has(PermissionFlagsBits.SendMessages) || !permissions.has(PermissionFlagsBits.EmbedLinks)) return;
  const description = findings.map(item => "• " + item.reasons.join("; ") + "\n" + item.url).join("\n\n").slice(0, 3500);
  const embed = makeEmbed("🚨 Alerta de posible phishing", "**Miembro:** <@" + message.author.id + ">\n**Canal:** <#" + message.channel.id + ">\n\n" + description, ALERT);
  await channel.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch(error => console.error("[ANTI-ESTAFAS] No se pudo enviar el registro:", error));
}

async function warnMember(message, findings) {
  const reason = findings.map(item => item.reasons.join(", ")).join("; ").slice(0, 450);
  await pool.query(
    "INSERT INTO moderation_actions (guild_id, action, target_id, target_tag, moderator_id, moderator_tag, reason, duration_minutes) VALUES ($1, 'warn', $2, $3, $4, $5, $6, NULL)",
    [message.guild.id, message.author.id, message.author.tag, message.client.user.id, message.client.user.tag, "Anti-estafas: " + reason]
  );
  await message.author.send({
    embeds: [makeEmbed("🛡️ Aviso de seguridad", "Tu mensaje en **" + message.guild.name + "** contenía un enlace que coincide con patrones de phishing o estafa.\n**Detección:** " + reason, ALERT)]
  }).catch(() => {});
}

export async function handleAntiScamMessage(message) {
  if (!message.guild || message.author.bot || message.webhookId || !message.member || message.system) return;
  if (!message.content && !message.embeds?.length && !message.components?.length) return;
  if (message.guild.ownerId === message.author.id) return;
  const permissions = message.member.permissions;
  if ([PermissionFlagsBits.Administrator, PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ManageMessages, PermissionFlagsBits.ModerateMembers, PermissionFlagsBits.KickMembers, PermissionFlagsBits.BanMembers, PermissionFlagsBits.ManageRoles].some(bit => permissions.has(bit))) return;
  const config = configs.get(message.guild.id);
  if (!config?.enabled) return;
  const premium = await hasPermanentPremium(message.guild.id).catch(() => false);
  if (premium && (config.excludedChannelIds.includes(message.channel.id) || config.excludedRoleIds.some(id => message.member.roles.cache.has(id)))) return;
  const now = Date.now();
  const key = message.guild.id + ":" + message.author.id;
  const last = cooldowns.get(key) || 0;
  const shouldNotify = now - last >= COOLDOWN_MS;
  const findings = analyzeText(extractMessageText(message), config, premium);
  if (!findings.length) return;
  if (config.deleteSuspiciousLinks && message.deletable) await message.delete().catch(error => console.error("[ANTI-ESTAFAS] No se pudo eliminar el mensaje:", error));
  if (!shouldNotify) return;
  cooldowns.set(key, now);
  if (cooldowns.size > 5000) {
    const first = cooldowns.keys().next().value;
    if (first) cooldowns.delete(first);
  }
  if (config.warnMember) {
    await warnMember(message, findings).catch(error => console.error("[ANTI-ESTAFAS] No se pudo registrar el aviso:", error));
  }
  await sendSecurityLog(message, config, findings);
  if (premium && config.automaticTimeout && message.member.moderatable) {
    await message.member.timeout(config.timeoutMinutes * 60_000, "NEXUS BOT Anti-estafas: enlace sospechoso detectado.")
      .catch(error => console.error("[ANTI-ESTAFAS] No se pudo aplicar el timeout PREMIUM:", error));
  }
}

export async function handleAntiScamInteraction(interaction) {
  if (!interaction.isChatInputCommand() || interaction.commandName !== "antifraude") return;
  if (!interaction.guildId) return interaction.reply({ embeds: [makeEmbed("Servidor requerido", "Este comando solo se puede usar dentro de un servidor.", ALERT)], ephemeral: true });
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages) && !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
    return interaction.reply({ embeds: [makeEmbed("Acceso restringido", "Necesitas Gestionar mensajes o Administrador para revisar enlaces.", ALERT)], ephemeral: true });
  }
  const raw = interaction.options.getString("enlace", true).trim();
  const config = configs.get(interaction.guildId) || {
    blockShorteners: true, blockPunycode: true, blockIpHosts: true, detectImpersonation: true,
    blockedDomains: [], allowedDomains: []
  };
  const premium = await hasPermanentPremium(interaction.guildId).catch(() => false);
  const findings = analyzeText(raw, config, premium);
  const description = findings.length
    ? "Se han detectado señales de riesgo:\n" + findings.map(item => "• " + item.reasons.join("; ")).join("\n")
    : "No se han detectado patrones conocidos de phishing o estafa. Esto no garantiza que el enlace sea seguro.";
  return interaction.reply({ embeds: [makeEmbed(findings.length ? "⚠️ Enlace sospechoso" : "🔎 Sin señales conocidas", description, findings.length ? ALERT : COLOR)], ephemeral: true });
}
