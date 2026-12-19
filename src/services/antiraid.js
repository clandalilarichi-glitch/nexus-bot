import { getGuildSettings } from "../database/guilds.js";
import { getVerificationSettings } from "../database/verification.js";
import { pool } from "../database/database.js";
import { EmbedBuilder, GuildVerificationLevel } from "discord.js";

const configurations = new Map();
const joinActivity = new Map();
const lockTimers = new Map();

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
    premiumJoinLockEnabled: settings.premium_join_lock_enabled === true,
    joinLockDurationMinutes: Number.isInteger(settings.join_lock_duration_minutes)
      ? Math.min(60, Math.max(1, settings.join_lock_duration_minutes))
      : 10,
    excludedRoleIds: Array.isArray(settings.excluded_role_ids) ? settings.excluded_role_ids.filter((id) => /^\d{17,20}$/.test(id)) : [],
    excludedUserIds: Array.isArray(settings.excluded_user_ids) ? settings.excluded_user_ids.filter((id) => /^\d{17,20}$/.test(id)) : [],
    protectionLevel: ["standard", "high", "strict"].includes(settings.protection_level) ? settings.protection_level : "standard",
    automaticAction: ["none", "kick", "ban"].includes(settings.automatic_action) ? settings.automatic_action : "none",
    logsChannelId: typeof config.logs_channel_id === "string"
      ? config.logs_channel_id
      : null,
    securityLogsEnabled: config.logs?.security_events === true,
    securityLogsChannelId: typeof config.logs?.channels?.security_events === "string" &&
      /^\d{17,20}$/.test(config.logs.channels.security_events)
      ? config.logs.channels.security_events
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
      !/^\d{17,20}$/.test(verification.unverified_role_id || "") ||
      !/^\d{17,20}$/.test(verification.verified_role_id || "")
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
        config.excludedUserIds.includes(member.id) ||
        config.excludedRoleIds.some((roleId) => member.roles.cache.has(roleId)) ||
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


async function restoreGuildJoinLock(guildId, client) {
  const result = await pool.query(
    "SELECT previous_verification_level FROM antiraid_join_locks WHERE guild_id=$1",
    [guildId]
  );
  const lock = result.rows[0];
  if (!lock) return { restored: false, reason: "not_locked" };

  const guild = client.guilds.cache.get(guildId)
    || await client.guilds.fetch(guildId).catch(() => null);
  if (!guild) {
    return { restored: false, reason: "guild_unavailable" };
  }

  try {
    const freshGuild = await guild.fetch();
    if (freshGuild.verificationLevel === GuildVerificationLevel.VeryHigh) {
      await freshGuild.edit({
        verificationLevel: lock.previous_verification_level,
        reason: "Fin del bloqueo temporal Anti-raid PREMIUM de NEXUS BOT"
      });
    }
    await pool.query("DELETE FROM antiraid_join_locks WHERE guild_id=$1", [guildId]);
    return { restored: true, reason: "restored_or_changed_manually" };
  } catch (error) {
    console.error(`[ANTI-RAID] No se pudo restaurar el nivel de verificación de ${guildId}:`, error);
    return { restored: false, reason: "restore_failed" };
  }
}

function scheduleJoinLockRestore(guildId, client, unlockAt) {
  const previousTimer = lockTimers.get(guildId);
  if (previousTimer) clearTimeout(previousTimer);

  const delay = Math.max(0, Math.min(2_147_000_000, unlockAt - Date.now()));
  const timer = setTimeout(async () => {
    lockTimers.delete(guildId);
    const result = await restoreGuildJoinLock(guildId, client);
    if (!result.restored && ["restore_failed", "guild_unavailable"].includes(result.reason)) {
      scheduleJoinLockRestore(guildId, client, Date.now() + 30_000);
    }
  }, delay);
  timer.unref?.();
  lockTimers.set(guildId, timer);
}

export async function initializeAntiRaidLocks(client) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS antiraid_join_locks (
      guild_id VARCHAR(20) PRIMARY KEY,
      previous_verification_level SMALLINT NOT NULL,
      unlock_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const result = await pool.query(
    "SELECT guild_id, unlock_at FROM antiraid_join_locks"
  );
  for (const lock of result.rows) {
    scheduleJoinLockRestore(
      lock.guild_id,
      client,
      new Date(lock.unlock_at).getTime()
    );
  }
  console.log(`[ANTI-RAID] Bloqueos temporales recuperados: ${result.rowCount}.`);
}

async function applyTemporaryJoinLock(guild, config, client) {
  if (!config.premiumJoinLockEnabled) return { applied: false, reason: "disabled" };

  try {
    const guildSettings = await getGuildSettings(guild.id);
    if (guildSettings?.premium_status !== "premium_permanent") {
      return { applied: false, reason: "premium_required" };
    }

    const existing = await pool.query(
      "SELECT unlock_at FROM antiraid_join_locks WHERE guild_id=$1",
      [guild.id]
    );
    if (existing.rowCount > 0) {
      return {
        applied: false,
        reason: "already_locked",
        unlockAt: new Date(existing.rows[0].unlock_at).getTime()
      };
    }

    const freshGuild = await guild.fetch();
    const previousLevel = freshGuild.verificationLevel;
    if (previousLevel === GuildVerificationLevel.VeryHigh) {
      return { applied: false, reason: "already_high" };
    }

    const botMember = guild.members.me;
    if (!botMember?.permissions.has("ManageGuild")) {
      return { applied: false, reason: "missing_manage_guild" };
    }

    const unlockAt = Date.now() + config.joinLockDurationMinutes * 60_000;
    const savedLock = await pool.query(
      `INSERT INTO antiraid_join_locks (guild_id, previous_verification_level, unlock_at)
       VALUES ($1,$2,$3)
       ON CONFLICT (guild_id) DO NOTHING
       RETURNING guild_id`,
      [guild.id, previousLevel, new Date(unlockAt).toISOString()]
    );
    if (savedLock.rowCount === 0) {
      return { applied: false, reason: "already_locked" };
    }

    try {
      await freshGuild.edit({
        verificationLevel: GuildVerificationLevel.VeryHigh,
        reason: "Oleada Anti-raid detectada: endurecimiento temporal de acceso PREMIUM"
      });
    } catch (error) {
      await pool.query("DELETE FROM antiraid_join_locks WHERE guild_id=$1", [guild.id]);
      throw error;
    }

    scheduleJoinLockRestore(guild.id, client, unlockAt);
    return { applied: true, reason: "applied", unlockAt };
  } catch (error) {
    console.error(`[ANTI-RAID] No se pudo activar el bloqueo temporal en ${guild.id}:`, error);
    return { applied: false, reason: "error" };
  }
}

async function applyAutomaticRaidAction(guild, joiners, config) {
  if (config.automaticAction === "none") return { applied: 0, reason: "disabled" };
  const settings = await getGuildSettings(guild.id).catch(() => null);
  if (settings?.premium_status !== "premium_permanent") return { applied: 0, reason: "premium_required" };
  let applied = 0;
  for (const joiner of joiners) {
    if (config.excludedUserIds.includes(joiner.userId)) continue;
    const member = await guild.members.fetch(joiner.userId).catch(() => null);
    if (!member || member.user.bot || config.excludedRoleIds.some((id) => member.roles.cache.has(id))) continue;
    try {
      if (config.automaticAction === "kick" && member.kickable) {
        await member.kick("NEXUS BOT Anti-raid PREMIUM: oleada de incorporaciones detectada");
        applied += 1;
      } else if (config.automaticAction === "ban" && guild.members.me?.permissions.has("BanMembers")) {
        await guild.members.ban(member.id, {
          reason: "NEXUS BOT Anti-raid PREMIUM: oleada de incorporaciones detectada",
          deleteMessageSeconds: 0
        });
        applied += 1;
      }
    } catch (error) {
      console.warn("[ANTI-RAID] No se pudo aplicar la medida automática a " + joiner.userId + ":", error);
    }
  }
  return { applied, reason: "applied" };
}

async function sendRaidAlert(member, config, joinCount, effectiveJoinLimit, verificationResult, joinLockResult, automaticActionResult) {
  if (!config.alertStaff) return;

  let targetChannelId = config.logsChannelId;
  if (config.securityLogsEnabled && config.securityLogsChannelId) {
    const premiumSettings = await getGuildSettings(member.guild.id).catch(() => null);
    if (premiumSettings?.premium_status === "premium_permanent") {
      targetChannelId = config.securityLogsChannelId;
    }
  }
  if (!targetChannelId) {
    console.warn(
      `[ANTI-RAID] Oleada detectada en ${member.guild.name} (${member.guild.id}): ${joinCount} entradas en ${config.intervalSeconds}s. No hay canal de registros configurado.`
    );
    return;
  }

  const channel = await member.guild.channels.fetch(targetChannelId).catch(() => null);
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

  const joinLockLine = joinLockResult?.applied
    ? `\n⛔ Bloqueo temporal de acceso activado durante **${config.joinLockDurationMinutes} minutos**. El nivel de verificación se restaurará automáticamente.`
    : joinLockResult?.reason === "missing_manage_guild"
      ? "\n⚠️ No se pudo endurecer el acceso: NEXUS BOT necesita el permiso Gestionar servidor."
      : joinLockResult?.reason === "premium_required"
        ? "\n🔒 El bloqueo temporal requiere Premium permanente."
        : joinLockResult?.reason === "already_locked"
          ? "\n⛔ Ya hay un bloqueo temporal activo en este servidor."
          : "";
  const automaticActionLine = automaticActionResult?.applied
    ? `\n⚠️ Medida automática PREMIUM aplicada a **${automaticActionResult.applied}** miembro(s): ${config.automaticAction}.`
    : automaticActionResult?.reason === "premium_required"
      ? "\n🔒 Las medidas automáticas requieren Premium permanente."
      : "";


  const embed = new EmbedBuilder()
    .setColor(0xed4245)
    .setTitle("🛡️ NEXUS BOT · Alerta Anti-raid")
    .setDescription(
      "Se han detectado **" + joinCount + " incorporaciones** en los últimos **" + config.intervalSeconds + " segundos**.\\n" +
      "Umbral efectivo: " + effectiveJoinLimit + " incorporaciones." + verificationLine + joinLockLine + automaticActionLine + "\\n" +
      "Revisa las incorporaciones recientes y las medidas de seguridad del servidor."
    )
    .setTimestamp();
  await channel.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch(error => {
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
  const guildSettings = config.protectionLevel !== "standard" ? await getGuildSettings(member.guild.id).catch(() => null) : null;
  const premiumProtection = guildSettings?.premium_status === "premium_permanent";
  const protectionMultiplier = premiumProtection
    ? (config.protectionLevel === "strict" ? 0.75 : config.protectionLevel === "high" ? 0.9 : 1)
    : 1;
  const effectiveJoinLimit = Math.max(3, Math.ceil(config.joinLimit * protectionMultiplier));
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

  // El límite es el máximo permitido: la alerta se activa al superarlo.
  if (state.joins.length <= effectiveJoinLimit) return;
  if (now - state.lastAlertAt < ALERT_COOLDOWN_MS) return;

  state.lastAlertAt = now;
  const [verificationResult, joinLockResult, automaticActionResult] = await Promise.all([
    applyAdditionalVerification(member.guild, state.joins, config),
    applyTemporaryJoinLock(member.guild, config, member.client),
    applyAutomaticRaidAction(member.guild, state.joins, config)
  ]);
  await sendRaidAlert(member, config, state.joins.length, effectiveJoinLimit, verificationResult, joinLockResult, automaticActionResult);
}
