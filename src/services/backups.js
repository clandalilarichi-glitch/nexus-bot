import {
  ChannelType,
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder
} from "discord.js";
import { pool } from "../database/database.js";
import { env } from "../config/env.js";
import { isPermanentPremium } from "./antispam.js";

const MAX_SNAPSHOT_BYTES = 2_000_000;
const FREE_HISTORY = 3;
const PREMIUM_HISTORY = 20;
const CONFIG_TABLES = [
  "verification_settings",
  "guild_settings",
  "community_settings",
  "levels_settings",
  "tickets_settings",
  "bump_settings",
  "invites_settings",
  "votes_settings",
  "partners_settings"
];
const SUPPORTED_CHANNEL_TYPES = new Set([
  ChannelType.GuildCategory,
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
  ChannelType.GuildVoice,
  ChannelType.GuildStageVoice,
  ChannelType.GuildForum
]);

export const backupsCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("backup")
    .setDescription("Crear y restaurar copias de seguridad del servidor.")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand(command => command.setName("crear")
      .setDescription("Crear una copia manual del servidor.")
      .addStringOption(option => option.setName("nombre").setDescription("Nombre para identificar la copia.").setMaxLength(80)))
    .addSubcommand(command => command.setName("listar")
      .setDescription("Consultar el historial de copias."))
    .addSubcommand(command => command.setName("previsualizar")
      .setDescription("Ver qué contiene una copia antes de restaurarla.")
      .addIntegerOption(option => option.setName("id").setDescription("ID de la copia.").setRequired(true).setMinValue(1)))
    .addSubcommand(command => command.setName("restaurar")
      .setDescription("Restaurar una copia sin eliminar elementos actuales.")
      .addIntegerOption(option => option.setName("id").setDescription("ID de la copia.").setRequired(true).setMinValue(1))
      .addBooleanOption(option => option.setName("confirmar").setDescription("Confirma la restauración después de revisar la vista previa.").setRequired(true)))
    .toJSON()
];

function safeJson(value) {
  return JSON.parse(JSON.stringify(value, (_key, item) =>
    typeof item === "bigint" ? item.toString() : item
  ));
}

function snapshotRole(role) {
  return {
    id: role.id,
    name: role.name,
    color: role.color,
    hoist: role.hoist,
    mentionable: role.mentionable,
    permissions: role.permissions.bitfield.toString(),
    position: role.position
  };
}

function snapshotChannel(channel) {
  if (!SUPPORTED_CHANNEL_TYPES.has(channel.type)) return null;
  const overwrites = channel.permissionOverwrites.cache.map(item => ({
    id: item.id,
    type: item.type,
    allow: item.allow.bitfield.toString(),
    deny: item.deny.bitfield.toString()
  }));
  return {
    id: channel.id,
    name: channel.name,
    type: channel.type,
    parent_id: channel.parentId || null,
    position: channel.position,
    topic: "topic" in channel ? channel.topic : null,
    nsfw: "nsfw" in channel ? channel.nsfw : false,
    rate_limit_per_user: "rateLimitPerUser" in channel ? channel.rateLimitPerUser : 0,
    bitrate: "bitrate" in channel ? channel.bitrate : null,
    user_limit: "userLimit" in channel ? channel.userLimit : null,
    overwrites
  };
}

async function collectSettings(guildId) {
  const settings = {};
  for (const table of CONFIG_TABLES) {
    const result = await pool.query("SELECT to_jsonb(row_data) AS data FROM " + table + " AS row_data WHERE guild_id = $1", [guildId]);
    if (result.rows[0]?.data) {
      const row = result.rows[0].data;
      // Subscription entitlements are never backed up or restored.
      if (table === "guild_settings") delete row.premium_status;
      settings[table] = row;
    }
  }
  return settings;
}

async function createSnapshot(guild, userId) {
  await guild.roles.fetch();
  await guild.channels.fetch();
  const roles = guild.roles.cache
    .filter(role => role.id !== guild.id && !role.managed)
    .map(snapshotRole)
    .sort((a, b) => a.position - b.position);
  const channels = guild.channels.cache
    .map(snapshotChannel)
    .filter(Boolean)
    .sort((a, b) => (a.type === ChannelType.GuildCategory ? -1 : 0) - (b.type === ChannelType.GuildCategory ? -1 : 0) || a.position - b.position);
  const snapshot = {
    version: 1,
    guild: { id: guild.id, name: guild.name },
    createdBy: userId,
    roles,
    channels,
    settings: await collectSettings(guild.id)
  };
  const encoded = JSON.stringify(safeJson(snapshot));
  const sizeBytes = Buffer.byteLength(encoded, "utf8");
  if (sizeBytes > MAX_SNAPSHOT_BYTES) throw new Error("La copia supera el límite seguro de 2 MB. Reduce la cantidad de canales o permisos y vuelve a intentarlo.");
  return { snapshot, sizeBytes };
}

async function trimHistory(guildId, limit) {
  await pool.query(`
    DELETE FROM guild_backups
    WHERE guild_id = $1 AND id NOT IN (
      SELECT id FROM guild_backups WHERE guild_id = $1
      ORDER BY created_at DESC, id DESC LIMIT $2
    )
  `, [guildId, limit]);
}

function isManager(interaction) {
  return interaction.guild && (
    interaction.user.id === interaction.guild.ownerId ||
    interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) ||
    interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)
  );
}

function summaryEmbed(row) {
  const snapshot = row.snapshot || {};
  const roles = Array.isArray(snapshot.roles) ? snapshot.roles.length : 0;
  const channels = Array.isArray(snapshot.channels) ? snapshot.channels.length : 0;
  const settings = Object.keys(snapshot.settings || {}).length;
  return new EmbedBuilder()
    .setColor(0x397ce2)
    .setTitle("NEXUS BOT · Copia de seguridad #" + row.id)
    .setDescription("**" + String(row.label || "Copia manual") + "**\nServidor: " + String(snapshot.guild?.name || "Servidor") + "\nCreada: <t:" + Math.floor(new Date(row.created_at).getTime() / 1000) + ":F>")
    .addFields(
      { name: "Roles", value: String(roles), inline: true },
      { name: "Canales", value: String(channels), inline: true },
      { name: "Configuraciones", value: String(settings), inline: true }
    )
    .setFooter({ text: "La restauración nunca elimina roles ni canales existentes." });
}

async function fetchBackup(guildId, id) {
  const result = await pool.query(
    "SELECT id, label, snapshot, created_at FROM guild_backups WHERE guild_id = $1 AND id = $2",
    [guildId, id]
  );
  return result.rows[0] || null;
}

async function restoreSettings(guildId, settings) {
  for (const table of CONFIG_TABLES) {
    const row = settings?.[table];
    if (!row || typeof row !== "object") continue;
    const columnsResult = await pool.query(
      "SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 ORDER BY ordinal_position",
      [table]
    );
    const columns = columnsResult.rows.map(item => item.column_name);
    const columnTypes = new Map(columnsResult.rows.map(item => [item.column_name, item.data_type]));
    if (!columns.includes("guild_id")) continue;
    const allowed = columns.filter(column => column !== "guild_id" && column !== "premium_status" && Object.prototype.hasOwnProperty.call(row, column));
    const updateSql = allowed.map(column => '"' + column.replace(/"/g, '""') + '" = source."' + column.replace(/"/g, '""') + '"').join(", ");
    const json = JSON.stringify(row);
    if (!updateSql) {
      await pool.query("INSERT INTO " + table + " (guild_id) VALUES ($1) ON CONFLICT (guild_id) DO NOTHING", [guildId]);
      continue;
    }
    await pool.query(
      "UPDATE " + table + " AS target SET " + updateSql +
      " FROM (SELECT (jsonb_populate_record(NULL::" + table + ", $1::jsonb)).*) AS source WHERE target.guild_id = $2",
      [json, guildId]
    );
    const names = ["guild_id", ...allowed];
    const values = [guildId, ...allowed.map(column => columnTypes.get(column) === "jsonb" ? JSON.stringify(row[column]) : row[column])];
    const placeholders = values.map((_value, index) => "$" + (index + 1));
    await pool.query(
      "INSERT INTO " + table + " (" + names.map(name => '"' + name.replace(/"/g, '""') + '"').join(",") + ") VALUES (" + placeholders.join(",") + ") ON CONFLICT (guild_id) DO NOTHING",
      values
    );
  }
}

async function restoreStructure(guild, snapshot) {
  const botMember = guild.members.me;
  if (!botMember?.permissions.has(PermissionFlagsBits.ManageRoles) || !botMember.permissions.has(PermissionFlagsBits.ManageChannels)) {
    throw new Error("NEXUS BOT necesita Gestionar roles y Gestionar canales para restaurar la estructura.");
  }
  const roleMap = new Map([[guild.id, guild.id]]);
  const roles = [...(snapshot.roles || [])].sort((a, b) => a.position - b.position);
  for (const item of roles) {
    let role = await guild.roles.fetch(item.id).catch(() => null);
    if (!role) {
      role = await guild.roles.create({
        name: String(item.name || "Rol restaurado").slice(0, 100),
        color: Number(item.color) || 0,
        hoist: Boolean(item.hoist),
        mentionable: Boolean(item.mentionable),
        permissions: BigInt(item.permissions || "0"),
        reason: "Restauración de copia NEXUS BOT"
      });
    } else if (!role.managed && role.editable) {
      await role.edit({
        name: String(item.name || role.name).slice(0, 100),
        color: Number(item.color) || 0,
        hoist: Boolean(item.hoist),
        mentionable: Boolean(item.mentionable),
        permissions: BigInt(item.permissions || "0"),
        reason: "Restauración de copia NEXUS BOT"
      }).catch(() => null);
    }
    if (role) roleMap.set(item.id, role.id);
  }

  const channelMap = new Map();
  const channels = [...(snapshot.channels || [])].sort((a, b) =>
    (a.type === ChannelType.GuildCategory ? 0 : 1) - (b.type === ChannelType.GuildCategory ? 0 : 1) || a.position - b.position
  );
  for (const item of channels) {
    let channel = await guild.channels.fetch(item.id).catch(() => null);
    const parentId = item.parent_id ? channelMap.get(item.parent_id) || null : null;
    const permissionOverwrites = (item.overwrites || []).flatMap(overwrite => {
      const targetId = overwrite.type === 0 ? roleMap.get(overwrite.id) : null;
      return targetId ? [{ id: targetId, allow: BigInt(overwrite.allow || "0"), deny: BigInt(overwrite.deny || "0") }] : [];
    });
    const options = {
      name: String(item.name || "canal-restaurado").slice(0, 100),
      type: item.type,
      parent: parentId,
      permissionOverwrites,
      reason: "Restauración de copia NEXUS BOT"
    };
    if (item.topic !== null && item.topic !== undefined) options.topic = String(item.topic).slice(0, 1024);
    if (item.nsfw !== undefined) options.nsfw = Boolean(item.nsfw);
    if (item.rate_limit_per_user !== undefined) options.rateLimitPerUser = Number(item.rate_limit_per_user) || 0;
    if (item.bitrate !== null && item.bitrate !== undefined) options.bitrate = Number(item.bitrate);
    if (item.user_limit !== null && item.user_limit !== undefined) options.userLimit = Number(item.user_limit);
    if (!channel) {
      channel = await guild.channels.create(options);
    } else {
      await channel.edit(options).catch(() => null);
    }
    if (channel) channelMap.set(item.id, channel.id);
  }
  return { roles: roleMap.size - 1, channels: channelMap.size, roleMap, channelMap };
}

function remapReferences(value, roleMap, channelMap) {
  if (typeof value === "string") return channelMap.get(value) || roleMap.get(value) || value;
  if (Array.isArray(value)) return value.map(item => remapReferences(item, roleMap, channelMap));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, remapReferences(item, roleMap, channelMap)]));
  }
  return value;
}

async function restoreBackup(guild, row) {
  const snapshot = row.snapshot;
  if (!snapshot || snapshot.version !== 1) throw new Error("La versión de esta copia no es compatible.");
  const structure = await restoreStructure(guild, snapshot);
  const settings = remapReferences(snapshot.settings || {}, structure.roleMap, structure.channelMap);
  await restoreSettings(guild.id, settings);
  return { roles: structure.roles, channels: structure.channels };
}

export async function handleBackupsInteraction(interaction) {
  if (!interaction.isChatInputCommand() || interaction.commandName !== "backup") return;
  if (!isManager(interaction)) {
    await interaction.reply({ embeds: [new EmbedBuilder().setColor(0xed4245).setTitle("NEXUS BOT · Sin permisos").setDescription("Necesitas ser propietario, administrador o tener Gestionar servidor.")], ephemeral: true });
    return;
  }
  const subcommand = interaction.options.getSubcommand();
  const guild = interaction.guild;
  try {
    if (subcommand === "crear") {
      await interaction.deferReply({ ephemeral: true });
      const premium = await isPermanentPremium(guild.id);
      const { snapshot, sizeBytes } = await createSnapshot(guild, interaction.user.id);
      const result = await pool.query(
        "INSERT INTO guild_backups (guild_id, created_by, label, snapshot, size_bytes) VALUES ($1,$2,$3,$4::jsonb,$5) RETURNING id,label,created_at,snapshot",
        [guild.id, interaction.user.id, interaction.options.getString("nombre")?.trim() || "Copia manual", JSON.stringify(snapshot), sizeBytes]
      );
      const preferences = await pool.query("SELECT retention_count FROM backups_settings WHERE guild_id = $1", [guild.id]);
      const historyLimit = premium ? Number(preferences.rows[0]?.retention_count) || 5 : FREE_HISTORY;
      await trimHistory(guild.id, historyLimit);
      await interaction.editReply({ embeds: [summaryEmbed(result.rows[0])] });
      return;
    }
    if (subcommand === "listar") {
      const premium = await isPermanentPremium(guild.id);
      const result = await pool.query(
        "SELECT id,label,created_at,snapshot FROM guild_backups WHERE guild_id = $1 ORDER BY created_at DESC,id DESC LIMIT $2",
        [guild.id, premium ? PREMIUM_HISTORY : FREE_HISTORY]
      );
      const embed = new EmbedBuilder().setColor(0x397ce2).setTitle("NEXUS BOT · Historial de copias")
        .setDescription(result.rows.length ? result.rows.map(row => {
          const snap = row.snapshot || {};
          return "**#" + row.id + " · " + String(row.label).slice(0, 80) + "**\n<t:" + Math.floor(new Date(row.created_at).getTime() / 1000) + ":R> · " + (snap.roles?.length || 0) + " roles · " + (snap.channels?.length || 0) + " canales";
        }).join("\n\n") : "Todavía no hay copias de seguridad.")
        .setFooter({ text: "FREE: 3 copias · PREMIUM: hasta 20 copias" });
      await interaction.reply({ embeds: [embed], ephemeral: true });
      return;
    }
    const id = interaction.options.getInteger("id", true);
    const row = await fetchBackup(guild.id, id);
    if (!row) {
      await interaction.reply({ embeds: [new EmbedBuilder().setColor(0xed4245).setTitle("NEXUS BOT · Copia no encontrada").setDescription("No existe esa copia en este servidor.")], ephemeral: true });
      return;
    }
    if (subcommand === "previsualizar") {
      await interaction.reply({ embeds: [summaryEmbed(row).setDescription(summaryEmbed(row).data.description + "\n\nLa restauración actualizará configuraciones y elementos con el mismo ID; creará los que falten. No eliminará nada.")], ephemeral: true });
      return;
    }
    if (subcommand === "restaurar") {
      if (!interaction.options.getBoolean("confirmar", true)) {
        await interaction.reply({ embeds: [summaryEmbed(row).setDescription(summaryEmbed(row).data.description + "\n\n**Vista previa:** no se ha aplicado ningún cambio. Ejecuta de nuevo con confirmar activado tras revisar la copia.")], ephemeral: true });
        return;
      }
      await interaction.deferReply({ ephemeral: true });
      const restored = await restoreBackup(guild, row);
      const embed = new EmbedBuilder().setColor(0x57f287).setTitle("NEXUS BOT · Restauración aplicada")
        .setDescription("La copia #" + row.id + " se ha aplicado. No se ha eliminado ningún rol ni canal.")
        .addFields(
          { name: "Roles procesados", value: String(restored.roles), inline: true },
          { name: "Canales procesados", value: String(restored.channels), inline: true }
        ).setTimestamp();
      await interaction.editReply({ embeds: [embed] });
    }
  } catch (error) {
    console.error("[COPIAS] Error procesando copia:", error);
    const message = error?.message || "No se pudo completar la operación.";
    const payload = { embeds: [new EmbedBuilder().setColor(0xed4245).setTitle("NEXUS BOT · Error en copias").setDescription(message.slice(0, 3500))], ephemeral: true };
    if (interaction.deferred || interaction.replied) await interaction.editReply({ embeds: payload.embeds }).catch(() => null);
    else await interaction.reply(payload).catch(() => null);
  }
}


function backupsEndpoint() {
  const configured = env.controlStatsUrl;
  if (!configured) return null;
  try {
    const url = new URL(configured);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.slice(0, -"/api/internal/bot-stats".length) + "/api/internal/backups-config";
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return null; }
}

export async function syncBackupsConfigurations(client) {
  const url = backupsEndpoint();
  const secret = env.botStatsSecret;
  if (!url || !secret) return { skipped: true };
  try {
    const response = await fetch(url, { headers: { Authorization: "Bearer " + secret }, signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error("NEXUS CONTROL respondió HTTP " + response.status);
    const data = await response.json();
    if (!Array.isArray(data?.configs)) throw new Error("Configuración de Copias no válida.");
    let applied = 0;
    for (const item of data.configs) {
      if (!/^[0-9]{17,20}$/.test(item?.guildId || "") || !item.config || !item.updatedAt) continue;
      if (client && !client.guilds.cache.has(item.guildId)) continue;
      const config = item.config;
      const updated = await pool.query(`
        INSERT INTO backups_settings
          (guild_id, enabled, scheduled_enabled, interval_hours, retention_count, control_updated_at, next_run_at, updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,
          CASE WHEN $3 THEN NOW() + ($4::integer * INTERVAL '1 hour') ELSE NULL END,NOW())
        ON CONFLICT (guild_id) DO UPDATE SET
          enabled = EXCLUDED.enabled,
          scheduled_enabled = EXCLUDED.scheduled_enabled,
          interval_hours = EXCLUDED.interval_hours,
          retention_count = EXCLUDED.retention_count,
          control_updated_at = EXCLUDED.control_updated_at,
          next_run_at = CASE
            WHEN EXCLUDED.scheduled_enabled AND NOT backups_settings.scheduled_enabled
              THEN NOW() + (EXCLUDED.interval_hours * INTERVAL '1 hour')
            WHEN NOT EXCLUDED.scheduled_enabled THEN NULL
            WHEN backups_settings.interval_hours <> EXCLUDED.interval_hours
              THEN NOW() + (EXCLUDED.interval_hours * INTERVAL '1 hour')
            ELSE backups_settings.next_run_at
          END,
          updated_at = NOW()
        WHERE backups_settings.control_updated_at IS NULL
           OR backups_settings.control_updated_at < EXCLUDED.control_updated_at
        RETURNING guild_id
      `, [item.guildId, config.enabled === true, config.scheduled_enabled === true,
        [24,168].includes(Number(config.interval_hours)) ? Number(config.interval_hours) : 24,
        [5,10,20].includes(Number(config.retention_count)) ? Number(config.retention_count) : 5,
        item.updatedAt]);
      if (updated.rowCount) applied++;
    }
    console.log("[COPIAS] Configuraciones sincronizadas: " + applied + " servidor(es).");
    return { success: true, applied };
  } catch (error) {
    console.error("[COPIAS] Error sincronizando NEXUS CONTROL:", error);
    return { success: false };
  }
}

export async function processScheduledBackups(client) {
  if (!client) return { processed: 0 };
  const due = await pool.query(`
    SELECT guild_id, interval_hours, retention_count
    FROM backups_settings
    WHERE enabled = TRUE AND scheduled_enabled = TRUE
      AND next_run_at IS NOT NULL AND next_run_at <= NOW()
    ORDER BY next_run_at ASC
    LIMIT 10
  `);
  let processed = 0;
  for (const item of due.rows) {
    const claimed = await pool.query(`
      UPDATE backups_settings
      SET next_run_at = NOW() + (interval_hours * INTERVAL '1 hour'), updated_at = NOW()
      WHERE guild_id = $1 AND enabled = TRUE AND scheduled_enabled = TRUE AND next_run_at <= NOW()
      RETURNING interval_hours, retention_count
    `, [item.guild_id]);
    if (!claimed.rowCount) continue;
    const guild = client.guilds.cache.get(item.guild_id);
    if (!guild || !(await isPermanentPremium(item.guild_id))) continue;
    try {
      const { snapshot, sizeBytes } = await createSnapshot(guild, client.user.id);
      await pool.query(
        "INSERT INTO guild_backups (guild_id, created_by, label, snapshot, size_bytes) VALUES ($1,$2,$3,$4::jsonb,$5)",
        [guild.id, client.user.id, "Copia programada", JSON.stringify(snapshot), sizeBytes]
      );
      await trimHistory(guild.id, Number(claimed.rows[0].retention_count) || PREMIUM_HISTORY);
      processed++;
      console.log("[COPIAS] Copia programada creada para " + guild.id + ".");
    } catch (error) {
      console.error("[COPIAS] Falló la copia programada de " + guild.id + ":", error?.message || error);
    }
  }
  return { processed };
}
