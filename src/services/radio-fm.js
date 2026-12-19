import { SlashCommandBuilder, PermissionFlagsBits } from "discord.js";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { pool } from "../database/database.js";
import {
  createOrGetPlayer, getPlayer, loadTracks, playEncoded, stopPlayer, disconnectPlayer
} from "./audio/lavalink.js";

export const radioFmCommandDefinitions = [
  new SlashCommandBuilder().setName("radio").setDescription("Gestionar las emisoras de Radio FM.")
    .addSubcommand(s => s.setName("play").setDescription("Escuchar una emisora guardada.").addStringOption(o => o.setName("emisora").setDescription("Nombre de la emisora.").setRequired(true).setMaxLength(80)))
    .addSubcommand(s => s.setName("list").setDescription("Mostrar las emisoras guardadas."))
    .addSubcommand(s => s.setName("add").setDescription("Añadir una emisora al catálogo del servidor.").addStringOption(o => o.setName("nombre").setDescription("Nombre de la emisora.").setRequired(true).setMaxLength(80)).addStringOption(o => o.setName("url").setDescription("URL pública del stream de radio (HTTPS recomendado).").setRequired(true).setMaxLength(500)))
    .addSubcommand(s => s.setName("remove").setDescription("Eliminar una emisora del catálogo.").addStringOption(o => o.setName("nombre").setDescription("Nombre de la emisora.").setRequired(true).setMaxLength(80)))
    .addSubcommand(s => s.setName("now").setDescription("Mostrar la emisora que está sonando."))
    .addSubcommand(s => s.setName("stop").setDescription("Detener Radio FM."))
    .addSubcommand(s => s.setName("favorite").setDescription("Guardar una emisora en tus favoritos.").addStringOption(o => o.setName("emisora").setDescription("Nombre de la emisora.").setRequired(true).setMaxLength(80)))
    .addSubcommand(s => s.setName("favorites").setDescription("Mostrar tus emisoras favoritas."))
].map(command => command.toJSON());

function isPrivateAddress(address) {
  if (isIP(address) === 4) {
    const p = address.split(".").map(Number);
    return p[0] === 10 || p[0] === 127 || p[0] === 0 || p[0] >= 224 ||
      (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
      (p[0] === 192 && p[1] === 168) ||
      (p[0] === 169 && p[1] === 254);
  }
  if (isIP(address) === 6) {
    const v = address.toLowerCase();
    if (v.startsWith("::ffff:")) return isPrivateAddress(v.slice(7));
    return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80:");
  }
  return true;
}

async function validateStreamUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error("La URL de la emisora no es válida."); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("La emisora debe usar una URL HTTP/HTTPS pública y no puede incluir credenciales.");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("No se permiten direcciones locales o privadas.");
  }
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (!addresses.length || addresses.some(item => isPrivateAddress(item.address))) {
    throw new Error("La emisora debe resolver exclusivamente a direcciones IP públicas.");
  }
  return url.toString();
}

async function reply(interaction, content, ephemeral = true) {
  if (interaction.deferred) return interaction.editReply({ content });
  if (interaction.replied) return interaction.followUp({ content, ephemeral });
  return interaction.reply({ content, ephemeral });
}

async function isPremium(guildId) {
  const result = await pool.query("SELECT premium_status FROM guild_settings WHERE guild_id = $1", [guildId]);
  return result.rows[0]?.premium_status === "premium_permanent";
}

async function getStation(guildId, name) {
  const result = await pool.query(
    "SELECT id, name, stream_url FROM radio_fm_stations WHERE guild_id = $1 AND LOWER(name) = LOWER($2)",
    [guildId, name]
  );
  return result.rows[0] ?? null;
}

export function armAlwaysOnStreamRecovery(player, guildId, station) {
  if (player.radioRecoveryTimer) clearTimeout(player.radioRecoveryTimer);
  player.radioRecoveryTimer = null;
  const scheduleRecovery = async () => {
    if (player.radioRecoveryTimer) return;
    const state = await pool.query(
      "SELECT r.enabled, r.always_on, g.premium_status FROM radio_fm_settings r JOIN guild_settings g ON g.guild_id = r.guild_id WHERE r.guild_id = $1",
      [guildId]
    );
    const active = state.rows[0]?.enabled === true &&
      state.rows[0]?.always_on === true &&
      state.rows[0]?.premium_status === "premium_permanent";
    if (!active || player.mode !== "radio" || player.radioStationId !== station.id) return;
    player.radioRecoveryTimer = setTimeout(async () => {
      player.radioRecoveryTimer = null;
      if (player.mode !== "radio" || player.radioStationId !== station.id) return;
      try {
        const loaded = await loadTracks(station.stream_url);
        const track = loaded.data?.encoded ? loaded.data : loaded.data?.tracks?.[0];
        if (!track?.encoded) throw new Error("El stream de radio no está disponible.");
        player.current = track;
        await playEncoded(player, track.encoded, "radio");
      } catch (error) {
        console.error("[RADIO FM] Se reintentará la emisora " + station.name + ":", error.message);
        void scheduleRecovery();
      }
    }, 5000);
    player.radioRecoveryTimer.unref?.();
  };
  player.onTrackEnd = scheduleRecovery;
}
export async function handleRadioFmInteraction(interaction) {
  if (!interaction.isChatInputCommand() || interaction.commandName !== "radio") return;
  if (!interaction.guildId) return reply(interaction, "Radio FM solo está disponible dentro de un servidor.");
  const sub = interaction.options.getSubcommand();
  try {
    const settings = await pool.query("SELECT enabled FROM radio_fm_settings WHERE guild_id = $1", [interaction.guildId]);
    if (settings.rows[0]?.enabled !== true) return reply(interaction, "El módulo Radio FM está desactivado en este servidor.");
    if ((sub === "add" || sub === "remove") && !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return reply(interaction, "Necesitas el permiso Gestionar servidor para modificar el catálogo.");
    if (sub === "add") {
      const name = interaction.options.getString("nombre", true).trim();
      const url = await validateStreamUrl(interaction.options.getString("url", true).trim());
      const premium = await isPremium(interaction.guildId);
      const count = await pool.query("SELECT COUNT(*)::int AS total FROM radio_fm_stations WHERE guild_id = $1", [interaction.guildId]);
      const limit = premium ? 100 : 3;
      if (count.rows[0].total >= limit) return reply(interaction, premium ? "El catálogo ha alcanzado el límite de 100 emisoras." : "El plan FREE permite guardar hasta 3 emisoras. NEXUS PREMIUM amplía el límite a 100.");
      await pool.query(
        "INSERT INTO radio_fm_stations (guild_id, name, stream_url, added_by) VALUES ($1, $2, $3, $4) ON CONFLICT (guild_id, name) DO UPDATE SET stream_url = EXCLUDED.stream_url, added_by = EXCLUDED.added_by",
        [interaction.guildId, name, url, interaction.user.id]
      );
      return reply(interaction, `📻 Emisora **${name}** guardada en Radio FM.`, false);
    }
    if (sub === "list") {
      const rows = await pool.query("SELECT name FROM radio_fm_stations WHERE guild_id = $1 ORDER BY name LIMIT 100", [interaction.guildId]);
      return reply(interaction, rows.rows.length ? "**Emisoras de Radio FM:**\n" + rows.rows.map((row, i) => `${i + 1}. ${row.name}`).join("\n") : "Todavía no hay emisoras guardadas. Un administrador puede añadirlas con /radio add.", false);
    }
    if (sub === "remove") {
      const name = interaction.options.getString("nombre", true);
      const result = await pool.query("DELETE FROM radio_fm_stations WHERE guild_id = $1 AND LOWER(name) = LOWER($2)", [interaction.guildId, name]);
      return reply(interaction, result.rowCount ? `Emisora **${name}** eliminada.` : "No he encontrado esa emisora.", false);
    }
    if (sub === "favorite") {
      const station = await getStation(interaction.guildId, interaction.options.getString("emisora", true));
      if (!station) return reply(interaction, "No encuentro esa emisora. Consulta /radio list.");
      await pool.query("INSERT INTO radio_fm_favorites (guild_id, user_id, station_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [interaction.guildId, interaction.user.id, station.id]);
      return reply(interaction, `⭐ **${station.name}** añadida a tus favoritos.`, false);
    }
    if (sub === "favorites") {
      const rows = await pool.query(
        "SELECT s.name FROM radio_fm_favorites f JOIN radio_fm_stations s ON s.id = f.station_id WHERE f.guild_id = $1 AND f.user_id = $2 ORDER BY s.name",
        [interaction.guildId, interaction.user.id]
      );
      return reply(interaction, rows.rows.length ? "**Tus emisoras favoritas:**\n" + rows.rows.map(row => `• ${row.name}`).join("\n") : "Todavía no tienes emisoras favoritas.", false);
    }
    if (sub === "now") {
      const player = getPlayer(interaction.guildId);
      if (!player || player.mode !== "radio" || !player.current) return reply(interaction, "No hay ninguna emisora de Radio FM sonando.");
      return reply(interaction, `📻 Ahora suena **${player.current.info?.title || player.radioName || "Radio FM"}**.`, false);
    }
    if (sub === "stop") {
      const player = getPlayer(interaction.guildId);
      if (player?.mode === "radio") {
        const memberChannel = interaction.member?.voice?.channelId;
        if (memberChannel !== player.voiceChannelId) return reply(interaction, "Debes estar en el mismo canal de voz que NEXUS BOT.");
      }
      await pool.query(
        "UPDATE radio_fm_settings SET station_id = NULL, voice_channel_id = NULL, text_channel_id = NULL, updated_at = NOW() WHERE guild_id = $1",
        [interaction.guildId]
      );
      if (!player || player.mode !== "radio") return reply(interaction, "No había una emisión activa. También he desactivado su recuperación 24/7.", false);
      await stopPlayer(player);
      await disconnectPlayer(player);
      return reply(interaction, "📻 Radio FM detenida.", false);
    }
    if (sub === "play") {
      const voiceChannel = interaction.member?.voice?.channel;
      if (!voiceChannel) return reply(interaction, "Entra primero en un canal de voz.");
      const station = await getStation(interaction.guildId, interaction.options.getString("emisora", true));
      if (!station) return reply(interaction, "No encuentro esa emisora. Consulta /radio list o pide a un administrador que la añada.");
      await interaction.deferReply();
      const loaded = await loadTracks(station.stream_url);
      const track = loaded.data?.encoded ? loaded.data : loaded.data?.tracks?.[0];
      if (!track?.encoded) return interaction.editReply("Lavalink no ha podido abrir este stream. Comprueba que la URL sea un flujo de audio compatible.");
      const player = await createOrGetPlayer(interaction.guild, voiceChannel, interaction.channel);
      player.queue = [];
      player.current = track;
      player.radioName = station.name;
      player.radioStationId = station.id;
      await playEncoded(player, track.encoded, "radio");
      if (settings.rows[0]?.always_on === true && await isPremium(interaction.guildId)) {
        armAlwaysOnStreamRecovery(player, interaction.guildId, station);
        await pool.query(
          "UPDATE radio_fm_settings SET station_id = $2, voice_channel_id = $3, text_channel_id = $4, updated_at = NOW() WHERE guild_id = $1",
          [interaction.guildId, station.id, voiceChannel.id, interaction.channelId]
        );
      } else {
        player.onTrackEnd = null;
        await pool.query(
          "UPDATE radio_fm_settings SET station_id = NULL, voice_channel_id = NULL, text_channel_id = NULL WHERE guild_id = $1",
          [interaction.guildId]
        );
      }
      return interaction.editReply(`📻 Conectado a **${station.name}**.`);
    }
  } catch (error) {
    console.error("[RADIO FM] Error procesando comando:", error);
    return reply(interaction, error.message || "No se ha podido completar la operación de Radio FM.");
  }
}


const restoringRadioGuilds = new Set();

async function restoreGuildAlwaysOnRadio(client, guildId) {
  if (restoringRadioGuilds.has(guildId)) return false;
  restoringRadioGuilds.add(guildId);
  try {
  const result = await pool.query(
    `SELECT r.station_id, r.voice_channel_id, r.text_channel_id, s.name, s.stream_url
     FROM radio_fm_settings r
     JOIN radio_fm_stations s ON s.id = r.station_id AND s.guild_id = r.guild_id
     JOIN guild_settings g ON g.guild_id = r.guild_id
     WHERE r.guild_id = $1 AND r.enabled = TRUE AND r.always_on = TRUE
       AND g.premium_status = 'premium_permanent'`,
    [guildId]
  );
  const saved = result.rows[0];
  if (!saved?.voice_channel_id) return false;

  const guild = client.guilds.cache.get(guildId) ?? await client.guilds.fetch(guildId).catch(() => null);
  if (!guild) return false;
  const voiceChannel = guild.channels.cache.get(saved.voice_channel_id) ??
    await guild.channels.fetch(saved.voice_channel_id).catch(() => null);
  if (!voiceChannel?.isVoiceBased?.()) {
    console.warn(`[RADIO FM] No se pudo restaurar ${guildId}: el canal de voz guardado ya no existe o no es válido.`);
    return false;
  }
  const textChannel = saved.text_channel_id
    ? (guild.channels.cache.get(saved.text_channel_id) ?? await guild.channels.fetch(saved.text_channel_id).catch(() => null))
    : null;
  const loaded = await loadTracks(saved.stream_url);
  const track = loaded.data?.encoded ? loaded.data : loaded.data?.tracks?.[0];
  if (!track?.encoded) throw new Error(`No se pudo volver a cargar la emisora ${saved.name}.`);
  const player = await createOrGetPlayer(guild, voiceChannel, textChannel?.isTextBased?.() ? textChannel : voiceChannel);
  player.queue = [];
  player.current = track;
  player.radioName = saved.name;
  player.radioStationId = saved.station_id;
  await playEncoded(player, track.encoded, "radio");
  armAlwaysOnStreamRecovery(player, guildId, { id: saved.station_id, name: saved.name, stream_url: saved.stream_url });
  console.log(`[RADIO FM] Emisión 24/7 restaurada en ${guild.name}: ${saved.name}.`);
  return true;
  } finally {
    restoringRadioGuilds.delete(guildId);
  }
}

export async function restoreAlwaysOnRadios(client) {
  const result = await pool.query(
    `SELECT r.guild_id
     FROM radio_fm_settings r
     JOIN guild_settings g ON g.guild_id = r.guild_id
     WHERE r.enabled = TRUE AND r.always_on = TRUE
       AND r.station_id IS NOT NULL AND r.voice_channel_id IS NOT NULL
       AND g.premium_status = 'premium_permanent'`
  );
  for (const row of result.rows) {
    try {
      await restoreGuildAlwaysOnRadio(client, row.guild_id);
    } catch (error) {
      console.error(`[RADIO FM] No se pudo restaurar la emisión 24/7 de ${row.guild_id}:`, error.message);
    }
  }
}

export async function handleRadioBotVoiceStateUpdate(oldState, newState, client) {
  if (!client?.user || newState.id !== client.user.id) return;
  if (!oldState.channelId || newState.channelId) return;
  const guildId = newState.guild.id;
  const result = await pool.query(
    `SELECT r.always_on, g.premium_status
     FROM radio_fm_settings r JOIN guild_settings g ON g.guild_id = r.guild_id
     WHERE r.guild_id = $1 AND r.enabled = TRUE`,
    [guildId]
  );
  if (result.rows[0]?.always_on !== true || result.rows[0]?.premium_status !== "premium_permanent") return;
  const timer = setTimeout(() => {
    void restoreGuildAlwaysOnRadio(client, guildId).catch(error =>
      console.error(`[RADIO FM] Error reconectando emisión 24/7 de ${guildId}:`, error.message)
    );
  }, 5000);
  timer.unref?.();
}
