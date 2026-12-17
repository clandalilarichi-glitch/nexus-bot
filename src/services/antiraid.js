import { getGuildSettings } from "../database/guilds.js";
import { getVerificationSettings } from "../database/verification.js";

const configurations = new Map();
const joinActivity = new Map();

const STATE_TTL_MS = 5 * 60_000;
const ALERT_COOLDOWN_MS = 60_000;
const MAX_TRACKED_GUILDS = 2000;
const MAX_JOINERS_PER_GUILD = 150;
let lastPruneAt = 0;

export function setAntiRaidConfig(guildId, config, updatedAt) {
  const timestamp = new Date(updatedAt);
  if (!Number.isFinite(timestamp.getTime())) return false;

  const previous = configurations.get(guildId);
  if (previous && previous.updatedAt >= timestamp.getTime()) return false;

  const settings = config?.antiraid && typeof config.antiraid === "object"
    ? config.antiraid
    : {};

  configurations.set(guildId, {
    updatedAt: timestamp.getTime(),
    moduleEnabled: config?.enabled === true,
    enabled: settings.enabled === true,
    joinLimit: Number.isInteger(settings.join_limit)
      ? Math.min(100, Math.max(3, settings.join_limit))
      : 8,
    intervalSeconds: Number.isInteger(settings.interval_seconds)
      ? Math.min(300, Math.max(5, settings.interval_seconds))
      : 20,
    alertStaff: settings.alert_staff !== false,
    premiumVerificationEnabled: settings.premium_verification_enabled === true,
    logsChannelId: typeof config.logs_channel_id === "string"
      ? config.logs_channel_id
      : null
  });

  return true;
}

function pruneState(now) {
  if (now - lastPruneAt < 60_000) return;
  lastPruneAt = now;

  for (const [guildId, state] of joinActivity) {
    if (now - state.lastSeenAt > STATE_TTL_MS) {
      joinActivity.delete(guildId);
    }
  }
}

async function applyAdditionalVerification(guild, joiners, config) {
  if (!config.premiumVerificationEnabled) return { applied: 0, reason: "disabled" };

  try {
    const guildSettings = await getGuildSettings(guild.id);
    if (guildSettings?.premium_status !== "premium_permanent") {
      return { applied: 0, reason: "premium_required" };
    }

    const verification = await getVerificationSettings(guild.id);
    if (
      !verification?.enabled ||
      !["captcha", "questions"].includes(verification.method) ||
      !/^\\d{17,20}$/.test(verification.unverified_role_id || "") ||
      !/^\\d{17,20}$/.test(verification.verified_role_id || "")
    ) {
      return { applied: 0, reason: "verification_not_configured" };
    }

    const restrictedRole = await guild.roles.fetch(verification.unverified_role_id).catch(() => null);
    if (!restrictedRole || restrictedRole.managed || !restrictedRole.editable) {
      return { applied: 0, reason: "role_unavailable" };
    }

    let applied = 0;
    for (const joiner of joiners) {
      const member = await guild.members.fetch(joiner.userId).catch(() => null);
      if (
        !member ||
        member.user.bot ||
        member.roles.cache.has(restrictedRole.id) ||
        member.roles.cache.has(verification.verified_role_id)
      ) continue;
      try {
        await member.roles.add(
          restrictedRole,
          "Protección Anti-raid PREMIUM: verificación adicional durante una oleada"
        );
        applied += 1;
      } catch (error) {
        console.warn(
          `[ANTI-RAID] No se pudo restringir temporalmente a ${member.id} en ${guild.id}:`,
          error
        );
      }
    }

    return { applied, reason: "applied" };
  } catch (error) {
    console.error("[ANTI-RAID] Error aplicando verificación adicional:", error);
    return { applied: 0, reason: "error" };
  }
}

async function sendRaidAlert(member, config, joinCount, verificationResult) {
  if (!config.alertStaff) return;

  if (!config.logsChannelId) {
    console.warn(
      `[ANTI-RAID] Oleada detectada en ${member.guild.name} (${member.guild.id}): ${joinCount} entradas en ${config.intervalSeconds}s. No hay canal de registros configurado.`
    );
    return;
  }

  const channel = await member.guild.channels.fetch(config.logsChannelId).catch(() => null);
  const botMember = member.guild.members.me;

  if (
    !channel?.isTextBased() ||
    !botMember ||
    !channel.permissionsFor(botMember)?.has("SendMessages")
  ) {
    console.warn(
      `[ANTI-RAID] Oleada detectada en ${member.guild.name}, pero no se pudo enviar la alerta al canal configurado.`
    );
    return;
  }

  const verificationLine = verificationResult?.applied
    ? `\n🔐 Verificación adicional PREMIUM aplicada a **${verificationResult.applied}** miembro(s).`
    : verificationResult?.reason === "premium_required"
      ? "\n🔒 La verificación adicional no se aplicó: el servidor no tiene Premium activo."
      : verificationResult?.reason === "verification_not_configured"
        ? "\n⚠️ Configura Verificación con CAPTCHA o preguntas y sus roles para activar la protección adicional."
        : "";

  await channel.send({
    content:
      `🛡️ **NEXUS BOT · ALERTA ANTI-RAID**\n` +
      `Se han detectado **${joinCount} incorporaciones** en los últimos **${config.intervalSeconds} segundos**.\n` +
      `Umbral configurado: ${config.joinLimit} incorporaciones.${verificationLine}\n` +
      `Revisa las incorporaciones recientes y las medidas de seguridad del servidor.`,
    allowedMentions: { parse: [] }
  }).catch(error => {
    console.error("[ANTI-RAID] No se pudo enviar la alerta:", error);
  });
}

export async function handleAntiRaidMemberAdd(member) {
  if (!member?.guild || !member.user || member.user.bot) return;

  const config = configurations.get(member.guild.id);
  if (!config?.moduleEnabled || !config.enabled) return;

  const now = Date.now();
  pruneState(now);

  let state = joinActivity.get(member.guild.id);
  if (!state) {
    state = { joins: [], lastAlertAt: 0, lastSeenAt: now };
    joinActivity.set(member.guild.id, state);
  }

  state.lastSeenAt = now;
  const intervalMs = config.intervalSeconds * 1000;
  state.joins = state.joins.filter(entry => now - entry.at <= intervalMs);
  state.joins.push({ at: now, userId: member.id });
  if (state.joins.length > MAX_JOINERS_PER_GUILD) {
    state.joins.splice(0, state.joins.length - MAX_JOINERS_PER_GUILD);
  }

  if (joinActivity.size > MAX_TRACKED_GUILDS) {
    const oldestGuildId = joinActivity.keys().next().value;
    if (oldestGuildId) joinActivity.delete(oldestGuildId);
  }

  if (state.joins.length < config.joinLimit) return;
  if (now - state.lastAlertAt < ALERT_COOLDOWN_MS) return;

  state.lastAlertAt = now;
  const verificationResult = await applyAdditionalVerification(
    member.guild,
    state.joins,
    config
  );
  await sendRaidAlert(member, config, state.joins.length, verificationResult);
}
