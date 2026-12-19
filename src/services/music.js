import { EmbedBuilder, SlashCommandBuilder, ChannelType } from "discord.js";
import { pool } from "../database/database.js";
import {
  createOrGetPlayer, getPlayer, loadTracks, playNext, skipPlayer, pausePlayer,
  stopPlayer, setPlayerVolume, setPlayerFilters, disconnectPlayer
} from "./audio/lavalink.js";

export const musicCommandDefinitions = [
  new SlashCommandBuilder().setName("play").setDescription("Reproducir música o añadir canciones a la cola.")
    .addStringOption(o => o.setName("consulta").setDescription("Búsqueda, enlace de YouTube o playlist de YouTube/Spotify.").setRequired(true).setMaxLength(500)),
  new SlashCommandBuilder().setName("pause").setDescription("Pausar la reproducción."),
  new SlashCommandBuilder().setName("resume").setDescription("Reanudar la reproducción."),
  new SlashCommandBuilder().setName("skip").setDescription("Saltar la canción actual."),
  new SlashCommandBuilder().setName("stop").setDescription("Detener la música y vaciar la cola."),
  new SlashCommandBuilder().setName("queue").setDescription("Mostrar la cola de reproducción."),
  new SlashCommandBuilder().setName("nowplaying").setDescription("Mostrar la canción que está sonando."),
  new SlashCommandBuilder().setName("volume").setDescription("Cambiar el volumen de la música.")
    .addIntegerOption(o => o.setName("nivel").setDescription("Volumen entre 0 y 100.").setRequired(true).setMinValue(0).setMaxValue(100)),
  new SlashCommandBuilder().setName("filter").setDescription("Aplicar un filtro de audio (PREMIUM).")
    .addStringOption(o => o.setName("tipo").setDescription("Filtro de audio.").setRequired(true)
      .addChoices(
        { name: "Desactivar filtros", value: "off" },
        { name: "Bassboost", value: "bassboost" },
        { name: "Nightcore", value: "nightcore" },
        { name: "Vaporwave", value: "vaporwave" },
        { name: "8D", value: "8d" }
      ))
].map(command => command.toJSON());

async function getMusicSettings(guildId) {
  const [settings, premium] = await Promise.all([
    pool.query("SELECT enabled, max_playlist_tracks FROM music_settings WHERE guild_id = $1", [guildId]),
    pool.query("SELECT premium_status FROM guild_settings WHERE guild_id = $1", [guildId])
  ]);
  return {
    enabled: settings.rows[0]?.enabled !== false,
    maxPlaylistTracks: premium.rows[0]?.premium_status === "premium_permanent" ? 500 : 100
  };
}

function trackTitle(track) {
  const title = track?.info?.title || "Pista sin título";
  const author = track?.info?.author;
  return author ? `${title} — ${author}` : title;
}

async function reply(interaction, content, ephemeral = true) {
  if (interaction.deferred) return interaction.editReply({ content });
  if (interaction.replied) return interaction.followUp({ content, ephemeral });
  return interaction.reply({ content, ephemeral });
}

function requirePlayer(interaction) {
  const player = getPlayer(interaction.guildId);
  if (!player) return null;
  const memberChannel = interaction.member?.voice?.channelId;
  if (!memberChannel || memberChannel !== player.voiceChannelId) return false;
  return player;
}

export async function handleMusicInteraction(interaction) {
  if (!interaction.isChatInputCommand() || !["play", "pause", "resume", "skip", "stop", "queue", "nowplaying", "volume", "filter"].includes(interaction.commandName)) return;
  if (!interaction.guildId) return reply(interaction, "Este comando solo se puede utilizar dentro de un servidor.");
  try {
    const musicSettings = await getMusicSettings(interaction.guildId);
    if (!musicSettings.enabled) return reply(interaction, "El módulo Música está desactivado en este servidor.");
    const voiceChannel = interaction.member?.voice?.channel;
    if (interaction.commandName === "play") {
      if (!voiceChannel || ![ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(voiceChannel.type)) {
        return reply(interaction, "Entra primero en un canal de voz.");
      }
      const query = interaction.options.getString("consulta", true).trim();
      await interaction.deferReply();
      const identifier = /^https?:\/\//i.test(query) ? query : `ytsearch:${query}`;
      const result = await loadTracks(identifier);
      if (result.loadType === "empty" || result.loadType === "error") {
        return interaction.editReply("No he encontrado ninguna pista reproducible para esa consulta.");
      }
      const player = await createOrGetPlayer(interaction.guild, voiceChannel, interaction.channel);
      if (player.mode === "radio") await stopPlayer(player);
      player.mode = "music";
      const playlist = result.loadType === "playlist";
      const tracks = playlist ? (result.data?.tracks ?? []) : result.loadType === "search" ? (result.data ?? []) : [result.data].filter(Boolean);
      if (!tracks.length) return interaction.editReply("La búsqueda no ha devuelto pistas reproducibles.");
      const remaining = Math.max(0, musicSettings.maxPlaylistTracks - player.queue.length);
      const accepted = tracks.filter(track => track?.encoded).slice(0, remaining);
      if (!accepted.length) return interaction.editReply(`La cola ha alcanzado el límite de ${musicSettings.maxPlaylistTracks} canciones. Usa /queue o /stop para gestionarla.`);
      const wasIdle = !player.current && player.queue.length === 0;
      player.queue.push(...accepted);
      if (wasIdle) await playNext(player);
      const playlistName = result.data?.info?.name;
      const title = playlist ? `Playlist **${playlistName || "sin nombre"}**` : `**${trackTitle(accepted[0])}**`;
      const skipped = tracks.length - accepted.length;
      return interaction.editReply(`🎵 ${title} añadida a la cola. ${accepted.length} pista(s) cargadas.${skipped > 0 ? ` Se han omitido ${skipped} por el límite de cola.` : ""}`);
    }

    const player = requirePlayer(interaction);
    if (player === false) return reply(interaction, "Debes estar en el mismo canal de voz que NEXUS BOT.");
    if (!player) return reply(interaction, "No hay ninguna sesión de Música activa.");
    if (player.mode !== "music") return reply(interaction, "Radio FM está utilizando el reproductor. Gestiona esa emisión con los comandos /radio.");\n    if (player.mode !== "music") return reply(interaction, "Radio FM está utilizando el reproductor. Gestiona esa emisión con los comandos /radio.");
    if (interaction.commandName === "pause") {
      await pausePlayer(player, true);
      return reply(interaction, "⏸️ Reproducción pausada.", false);
    }
    if (interaction.commandName === "resume") {
      await pausePlayer(player, false);
      return reply(interaction, "▶️ Reproducción reanudada.", false);
    }
    if (interaction.commandName === "skip") {
      if (player.queue.length <= 1) {
        await stopPlayer(player);
        return reply(interaction, "No había más canciones. La reproducción se ha detenido.", false);
      }
      await skipPlayer(player);
      return reply(interaction, "⏭️ Canción saltada.", false);
    }
    if (interaction.commandName === "stop") {
      await stopPlayer(player);
      await disconnectPlayer(player);
      return reply(interaction, "⏹️ Música detenida y cola vaciada.", false);
    }
    if (interaction.commandName === "queue") {
      const current = player.current ? `**Sonando:** ${trackTitle(player.current)}\n` : "";
      const upcoming = player.queue.slice(player.current ? 1 : 0, 11)
        .map((track, index) => `${index + 1}. ${trackTitle(track)}`).join("\n");
      return reply(interaction, current + (upcoming || "La cola está vacía.") + (player.queue.length > 11 ? `\n… y ${player.queue.length - 11} más.` : ""), false);
    }
    if (interaction.commandName === "nowplaying") {
      if (!player.current) return reply(interaction, "No hay ninguna canción sonando.");
      const embed = new EmbedBuilder().setColor(0x5865F2).setTitle("NEXUS BOT · Música")
        .setDescription(`**${trackTitle(player.current)}**`)
        .addFields({ name: "En cola", value: String(Math.max(0, player.queue.length - 1)), inline: true })
        .setTimestamp();
      return interaction.reply({ embeds: [embed] });
    }
    if (interaction.commandName === "volume") {
      const volume = await setPlayerVolume(player, interaction.options.getInteger("nivel", true));
      return reply(interaction, `🔊 Volumen ajustado al ${volume}%.`, false);
    }
    if (interaction.commandName === "filter") {
      const premium = await pool.query("SELECT premium_status FROM guild_settings WHERE guild_id = $1", [interaction.guildId]);
      if (premium.rows[0]?.premium_status !== "premium_permanent") {
        return reply(interaction, "Los filtros de audio requieren NEXUS BOT PREMIUM.");
      }
      const type = interaction.options.getString("tipo", true);
      const filters = {
        off: {},
        bassboost: { equalizer: Array.from({ length: 6 }, (_, band) => ({ band, gain: 0.15 })) },
        nightcore: { timescale: { speed: 1.2, pitch: 1.2, rate: 1 } },
        vaporwave: { timescale: { speed: 0.85, pitch: 0.85, rate: 1 } },
        "8d": { rotation: { rotationHz: 0.2 } }
      }[type];
      await setPlayerFilters(player, filters);
      return reply(interaction, `🎚️ Filtro ${type === "off" ? "desactivado" : "**" + type + "**"} aplicado.`, false);
    }
  } catch (error) {
    console.error("[MÚSICA] Error procesando comando:", error);
    return reply(interaction, error.message || "No se ha podido completar la operación de Música.");
  }
}
