const configurations = new Map();
const joinActivity = new Map();

const STATE_TTL_MS = 5 * 60_000;
const ALERT_COOLDOWN_MS = 60_000;
const MAX_TRACKED_GUILDS = 2000;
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

async function sendRaidAlert(member, config, joinCount) {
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

  await channel.send({
    content:
      `🛡️ **NEXUS BOT · ALERTA ANTI-RAID**\\n` +
      `Se han detectado **${joinCount} incorporaciones** en los últimos **${config.intervalSeconds} segundos**.\\n` +
      `Umbral configurado: ${config.joinLimit} incorporaciones.\\n` +
      `Revisa las incorporaciones recientes y activa medidas adicionales si es necesario.`,
    allowedMentions: { parse: [] }
  }).catch(error => {
    console.error("[ANTI-RAID] No se pudo enviar la alerta:", error);
  });
}

export async function handleAntiRaidMemberAdd(member) {
  if (!member?.guild || !member.user) return;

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
  state.joins = state.joins.filter(timestamp => now - timestamp <= intervalMs);
  state.joins.push(now);

  if (joinActivity.size > MAX_TRACKED_GUILDS) {
    const oldestGuildId = joinActivity.keys().next().value;
    if (oldestGuildId) joinActivity.delete(oldestGuildId);
  }

  if (state.joins.length < config.joinLimit) return;
  if (now - state.lastAlertAt < ALERT_COOLDOWN_MS) return;

  state.lastAlertAt = now;
  await sendRaidAlert(member, config, state.joins.length);
}
