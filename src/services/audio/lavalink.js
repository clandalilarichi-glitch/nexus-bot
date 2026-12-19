import WebSocket from "ws";
import { env } from "../../config/env.js";

const players = new Map();
let client = null;
let socket = null;
let sessionId = null;
let reconnectTimer = null;
let reconnectDelay = 5000;
let intentionalClose = false;
let nodeReadyHandler = null;

function configured() {
  return Boolean(env.lavalinkHost && env.lavalinkPassword);
}

function baseUrl() {
  const scheme = env.lavalinkSecure ? "https" : "http";
  return `${scheme}://${env.lavalinkHost}:${env.lavalinkPort}`;
}

async function request(path, options = {}) {
  if (!sessionId) throw new Error("El nodo Lavalink todavía no ha creado una sesión.");
  const response = await fetch(`${baseUrl()}/v4/sessions/${sessionId}${path}`, {
    ...options,
    headers: {
      Authorization: env.lavalinkPassword,
      "Content-Type": "application/json",
      ...(options.headers ?? {})
    },
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Lavalink HTTP ${response.status}: ${body.slice(0, 300)}`);
  }
  if (response.status === 204) return null;
  return response.json().catch(() => null);
}

function sendVoiceData(player) {
  if (!player.voice.sessionId || !player.voice.token || !player.voice.endpoint || !sessionId) return;
  void request(`/players/${player.guildId}?noReplace=true`, {
    method: "PATCH",
    body: JSON.stringify({
      voice: {
        sessionId: player.voice.sessionId,
        token: player.voice.token,
        endpoint: player.voice.endpoint
      }
    })
  }).catch(error => console.error("[LAVALINK] No se pudo enviar la conexión de voz:", error));
}

function handleNodeMessage(raw) {
  let payload;
  try { payload = JSON.parse(String(raw)); } catch { return; }
  if (payload.op === "ready") {
    sessionId = payload.sessionId;
    reconnectDelay = 5000;
    console.log("[LAVALINK] Sesión de audio preparada.");
    for (const player of players.values()) sendVoiceData(player);
    if (nodeReadyHandler) {
      Promise.resolve().then(() => nodeReadyHandler()).catch(error =>
        console.error("[LAVALINK] Error restaurando sesiones persistentes:", error)
      );
    }
    return;
  }
  if (payload.op === "event") {
    const player = players.get(payload.guildId);
    if (!player) return;
    if (payload.type === "TrackStartEvent") {
      player.current = player.queue.length ? player.queue[0] : player.current;
      player.onTrackStart?.(player.current);
    } else if (payload.type === "TrackEndEvent") {
      if (payload.reason === "FINISHED" || payload.reason === "LOAD_FAILED" || payload.reason === "CLEANUP") {
        if (player.mode === "music" && player.queue.length) player.queue.shift();
        player.current = null;
        if (player.mode === "music") void playNext(player);
        else Promise.resolve(player.onTrackEnd?.()).catch(error => console.error("[RADIO FM] Error recuperando stream:", error));
      }
    } else if (payload.type === "TrackExceptionEvent" || payload.type === "TrackStuckEvent") {
      console.error("[LAVALINK] Error de pista:", payload.exception?.message ?? payload.type);
      if (player.mode === "music" && player.queue.length) {
        player.queue.shift();
        player.current = null;
        void playNext(player);
      } else if (player.mode === "radio") {
        player.current = null;
        Promise.resolve(player.onTrackEnd?.()).catch(error => console.error("[RADIO FM] Error recuperando stream:", error));
      }
    }
    return;
  }
  if (payload.op === "playerUpdate") {
    const player = players.get(payload.guildId);
    if (player) player.position = payload.state?.position ?? 0;
  }
}

function scheduleReconnect() {
  if (intentionalClose || reconnectTimer || !configured()) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectNode();
  }, reconnectDelay);
  reconnectTimer.unref?.();
  reconnectDelay = Math.min(reconnectDelay * 2, 30000);
}

function connectNode() {
  if (!configured() || socket?.readyState === WebSocket.OPEN || socket?.readyState === WebSocket.CONNECTING) return;
  const protocol = env.lavalinkSecure ? "wss" : "ws";
  const url = `${protocol}://${env.lavalinkHost}:${env.lavalinkPort}/v4/websocket`;
  socket = new WebSocket(url, {
    headers: {
      Authorization: env.lavalinkPassword,
      "User-Id": client.user.id,
      "Client-Name": env.lavalinkClientName
    },
    handshakeTimeout: 10000
  });
  socket.on("open", () => console.log("[LAVALINK] Conectado al nodo."));
  socket.on("message", handleNodeMessage);
  socket.on("error", error => console.error("[LAVALINK] Error de conexión:", error.message));
  socket.on("close", () => {
    sessionId = null;
    console.warn("[LAVALINK] Conexión cerrada; se intentará reconectar.");
    scheduleReconnect();
  });
}

export function setLavalinkReadyHandler(handler) {
  nodeReadyHandler = typeof handler === "function" ? handler : null;
}

export function initializeLavalink(discordClient) {
  client = discordClient;
  if (!configured()) {
    console.warn("[LAVALINK] No configurado. Define LAVALINK_HOST y LAVALINK_PASSWORD para activar el audio.");
    return false;
  }
  intentionalClose = false;
  connectNode();
  return true;
}

export function handleDiscordRawPacket(packet) {
  if (!packet?.t || !packet.d || !client?.user) return;
  if (packet.t === "VOICE_STATE_UPDATE" && packet.d.user_id === client.user.id) {
    const player = players.get(packet.d.guild_id);
    if (!player) return;
    player.voice.sessionId = packet.d.session_id;
    if (!packet.d.channel_id) player.voice = { sessionId: null, token: null, endpoint: null };
    else sendVoiceData(player);
  } else if (packet.t === "VOICE_SERVER_UPDATE") {
    const player = players.get(packet.d.guild_id);
    if (!player) return;
    player.voice.token = packet.d.token;
    player.voice.endpoint = packet.d.endpoint;
    sendVoiceData(player);
  }
}

export async function loadTracks(identifier) {
  if (!sessionId) throw new Error("El sistema de audio no está conectado. Comprueba el nodo Lavalink.");
  const response = await fetch(`${baseUrl()}/v4/loadtracks?identifier=${encodeURIComponent(identifier)}`, {
    headers: { Authorization: env.lavalinkPassword, "Accept": "application/json" },
    signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) throw new Error(`Lavalink no pudo buscar el contenido (HTTP ${response.status}).`);
  return response.json();
}

export function getPlayer(guildId) {
  return players.get(guildId) ?? null;
}

export async function createOrGetPlayer(guild, voiceChannel, textChannel) {
  if (!sessionId) throw new Error("El nodo de audio no está disponible. Inténtalo de nuevo en unos segundos.");
  let player = players.get(guild.id);
  if (!player) {
    player = {
      guildId: guild.id,
      guild,
      voiceChannelId: voiceChannel.id,
      textChannelId: textChannel.id,
      voice: { sessionId: null, token: null, endpoint: null },
      queue: [],
      current: null,
      mode: "music",
      volume: 80,
      position: 0,
      onTrackStart: null,
      onTrackEnd: null
    };
    players.set(guild.id, player);
  } else {
    player.voiceChannelId = voiceChannel.id;
    player.textChannelId = textChannel.id;
  }
  const me = guild.members.me ?? await guild.members.fetchMe();
  if (me.voice.channelId !== voiceChannel.id) await me.voice.setChannel(voiceChannel);
  return player;
}

export async function playEncoded(player, encoded, mode = "music") {
  player.mode = mode;
  if (mode !== "radio") player.onTrackEnd = null;
  await request(`/players/${player.guildId}?noReplace=false`, {
    method: "PATCH",
    body: JSON.stringify({
      track: { encoded },
      volume: player.volume,
      paused: false
    })
  });
}

export async function playNext(player) {
  if (!player || player.mode !== "music" || !player.queue.length) {
    if (player) player.current = null;
    return;
  }
  const next = player.queue[0];
  player.current = next;
  try {
    await playEncoded(player, next.encoded, "music");
  } catch (error) {
    console.error("[MÚSICA] No se pudo iniciar la siguiente pista:", error);
    player.queue.shift();
    player.current = null;
    await playNext(player);
  }
}

export async function pausePlayer(player, paused) {
  await request(`/players/${player.guildId}`, {
    method: "PATCH",
    body: JSON.stringify({ paused })
  });
}

export async function skipPlayer(player) {
  if (!player) return;
  if (player.queue.length) player.queue.shift();
  player.current = null;
  if (player.queue.length) await playNext(player);
  else await stopPlayer(player);
}

export async function stopPlayer(player) {
  await request(`/players/${player.guildId}`, {
    method: "PATCH",
    body: JSON.stringify({ track: { encoded: null } })
  });
  player.queue = [];
  player.current = null;
  player.mode = "music";
}

export async function setPlayerVolume(player, volume) {
  const safeVolume = Math.max(0, Math.min(100, Number(volume) || 0));
  await request(`/players/${player.guildId}`, {
    method: "PATCH",
    body: JSON.stringify({ volume: safeVolume })
  });
  player.volume = safeVolume;
  return safeVolume;
}

export async function disconnectPlayer(player) {
  if (!player) return;
  await request(`/players/${player.guildId}`, {
    method: "DELETE"
  }).catch(() => {});
  players.delete(player.guildId);
  const me = player.guild.members.me;
  if (me?.voice.channelId) await me.voice.disconnect().catch(() => {});
}

export function closeLavalink() {
  intentionalClose = true;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  socket?.close();
  socket = null;
  sessionId = null;
}

export async function setPlayerFilters(player, filters) {
  await request(`/players/${player.guildId}`, {
    method: "PATCH",
    body: JSON.stringify({ filters })
  });
}
