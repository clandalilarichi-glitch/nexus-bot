import WebSocket from "ws";
import { env } from "../../config/env.js";

const players = new Map();
const nodes = env.lavalinkNodes ?? [];
let client = null;
let socket = null;
let sessionId = null;
let currentNodeIndex = 0;
let reconnectTimer = null;
let readyTimer = null;
let heartbeatTimer = null;
let lastPongAt = 0;
let reconnectDelay = 5000;
let intentionalClose = false;
let nodeReadyHandler = null;

function currentNode() {
  return nodes[currentNodeIndex] ?? null;
}

function configured() {
  return nodes.length > 0 && nodes.every(node => node.host && node.password);
}

function baseUrl(node = currentNode()) {
  if (!node) throw new Error("No hay ningún nodo Lavalink configurado.");
  const scheme = node.secure ? "https" : "http";
  return `${scheme}://${node.host}:${node.port}`;
}

async function verifyDavesCompatibility(node) {
  const response = await fetch(`${baseUrl(node)}/version`, {
    headers: { Authorization: node.password },
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) {
    throw new Error(`no se pudo verificar /version (HTTP ${response.status})`);
  }

  const version = (await response.text()).trim();
  const match = version.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) {
    throw new Error(`versión Lavalink no verificable: ${version || "vacía"}`);
  }

  const [major, minor, patch] = match.slice(1).map(Number);
  const supportsDave = major > 4 || (major === 4 && (minor > 2 || (minor === 2 && patch >= 0)));
  if (!supportsDave) {
    throw new Error(`Lavalink ${version} no incluye soporte DAVE (se requiere 4.2.0 o superior)`);
  }
  console.log(`[LAVALINK] Nodo ${node.identifier ?? node.host} verificado: Lavalink ${version} (DAVE compatible).`);
}
function rotateNode(failedIndex = currentNodeIndex) {
  if (nodes.length > 1) currentNodeIndex = (failedIndex + 1) % nodes.length;
  const node = currentNode();
  console.warn(`[LAVALINK] Siguiente nodo: ${node?.identifier ?? node?.host ?? "ninguno"}.`);
}

function failCurrentNode(reason) {
  if (intentionalClose) return;
  console.warn(`[LAVALINK] Se descarta el nodo actual: ${reason}`);
  if (socket && socket.readyState !== WebSocket.CLOSED) socket.terminate();
}

async function request(path, options = {}) {
  if (!sessionId) throw new Error("El nodo Lavalink todavía no ha creado una sesión.");
  const node = currentNode();
  let response;
  try {
    response = await fetch(`${baseUrl(node)}/v4/sessions/${sessionId}${path}`, {
      ...options,
      headers: {
        Authorization: node.password,
        "Content-Type": "application/json",
        ...(options.headers ?? {})
      },
      signal: AbortSignal.timeout(15000)
    });
  } catch (error) {
    failCurrentNode(error.message);
    throw error;
  }
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    if (response.status === 401 || response.status === 403 || response.status >= 500) {
      failCurrentNode(`HTTP ${response.status}`);
    }
    throw new Error(`Lavalink HTTP ${response.status}: ${body.slice(0, 300)}`);
  }
  if (response.status === 204) return null;
  return response.json().catch(() => null);
}

async function waitForRemoteVoiceConnection(player, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  let lastState = null;

  while (Date.now() < deadline) {
    const remotePlayer = await request(`/players/${player.guildId}`);
    lastState = remotePlayer?.state ?? null;

    if (lastState?.connected === true) return remotePlayer;

    await new Promise(resolve => setTimeout(resolve, 500));
  }

  throw new Error(
    `Lavalink aceptó los datos de voz, pero no confirmó la conexión (connected=${lastState?.connected ?? "desconocido"}, ` +
    `ping=${lastState?.ping ?? "desconocido"} ms) en ${timeoutMs} ms.`
  );
}

async function sendVoiceData(player) {
  if (!player.voice.sessionId || !player.voice.token || !player.voice.endpoint || !player.voice.channelId || !sessionId) return false;
  if (player.voiceSending) return player.voiceSending;
  const sending = (async () => {
    player.voiceReady = false;

    await request(`/players/${player.guildId}?noReplace=true`, {
      method: "PATCH",
      body: JSON.stringify({
        voice: {
          sessionId: player.voice.sessionId,
          token: player.voice.token,
          endpoint: player.voice.endpoint,
          channelId: player.voice.channelId
        }
      })
    });

    // A successful PATCH only means Lavalink accepted the voice payload.
    // Wait until Lavalink reports an established Discord voice connection.
    const remotePlayer = await waitForRemoteVoiceConnection(player);
    player.voiceReady = true;
    player.voiceFailoverCount = 0;
    for (const resolve of player.voiceReadyWaiters ?? []) resolve();
    player.voiceReadyWaiters?.clear();

    console.log(
      `[LAVALINK] Conexión de voz confirmada para el servidor ${player.guildId} (ping: ${remotePlayer.state?.ping ?? "desconocido"} ms).`
    );
    return true;
  })();
  player.voiceSending = sending;
  try {
    return await sending;
  } catch (error) {
    // A node can accept the PATCH but fail to establish Discord voice.
    // Try the other configured node once instead of leaving music stuck.
    if (
      error.message?.includes("no confirmó la conexión") &&
      nodes.length > 1 &&
      (player.voiceFailoverCount ?? 0) < nodes.length - 1
    ) {
      player.voiceFailoverCount = (player.voiceFailoverCount ?? 0) + 1;
      console.warn(
        `[LAVALINK] Falló la conexión de voz en ${currentNode()?.identifier ?? currentNode()?.host}; probando el siguiente nodo (${player.voiceFailoverCount}/${nodes.length - 1}).`
      );
      failCurrentNode("el nodo no estableció la conexión de voz de Discord");
    }
    throw error;
  } finally {
    if (player.voiceSending === sending) player.voiceSending = null;
  }
}

function waitForVoiceData(player, timeoutMs = 60000) {
  if (player.voiceReady && player.voice.sessionId && player.voice.token && player.voice.endpoint && player.voice.channelId) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const waiters = player.voiceReadyWaiters ??= new Set();
    const finish = () => {
      clearTimeout(timeout);
      waiters.delete(finish);
      resolve();
    };
    const timeout = setTimeout(() => {
      waiters.delete(finish);
      reject(new Error("Discord/Lavalink no establecieron la conexión de voz tras probar los nodos disponibles. Comprueba el estado de los nodos de audio."));
    }, timeoutMs);
    waiters.add(finish);
  });
}

async function restoreConnectedPlayers() {
  for (const player of players.values()) {
    try {
      await sendVoiceData(player);
      // Music can be restored from its in-memory queue. Persistent Radio FM
      // sessions are restored by the database-backed ready handler below.
      if (player.mode === "music" && player.current?.encoded) {
        await request(`/players/${player.guildId}?noReplace=false`, {
          method: "PATCH",
          body: JSON.stringify({
            track: { encoded: player.current.encoded },
            volume: player.volume,
            paused: false
          })
        });
      }
    } catch (error) {
      console.error(`[LAVALINK] No se pudo recuperar el reproductor ${player.guildId}:`, error.message);
    }
  }
}

async function logPlaybackDiagnostics(player) {
  if (!sessionId || !player) return;
  try {
    const [remotePlayer, statsResponse] = await Promise.all([
      request(`/players/${player.guildId}`),
      fetch(`${baseUrl()}/v4/stats`, {
        headers: { Authorization: currentNode().password, Accept: "application/json" },
        signal: AbortSignal.timeout(10000)
      })
    ]);
    const stats = statsResponse.ok ? await statsResponse.json().catch(() => null) : null;
    const frameStats = stats?.frameStats ?? null;
    console.log("[LAVALINK] Diagnóstico de audio:", JSON.stringify({
      guildId: player.guildId,
      remotePlayerExists: Boolean(remotePlayer),
      hasRemoteTrack: Boolean(remotePlayer?.track),
      paused: remotePlayer?.paused ?? null,
      volume: remotePlayer?.volume ?? null,
      position: remotePlayer?.state?.position ?? null,
      connected: remotePlayer?.state?.connected ?? null,
      node: currentNode()?.identifier ?? currentNode()?.host ?? null,
      players: stats?.players ?? null,
      playingPlayers: stats?.playingPlayers ?? null,
      frameStats: frameStats ? {
        sent: frameStats.sent ?? null,
        nulled: frameStats.nulled ?? null,
        deficit: frameStats.deficit ?? null
      } : null,
      statsHttpStatus: statsResponse.status
    }));
  } catch (error) {
    console.error("[LAVALINK] No se pudo obtener el diagnóstico de audio:", error.message);
  }
}

function schedulePlaybackDiagnostics(player) {
  if (player.diagnosticTimer) clearTimeout(player.diagnosticTimer);
  player.diagnosticTimer = setTimeout(() => {
    player.diagnosticTimer = null;
    void logPlaybackDiagnostics(player);
  }, 12000);
  player.diagnosticTimer.unref?.();
}

function handleNodeMessage(raw) {
  let payload;
  try { payload = JSON.parse(String(raw)); } catch { return; }
  if (payload.op === "ready") {
    if (readyTimer) clearTimeout(readyTimer);
    readyTimer = null;
    const readySocket = socket;
    const readyNode = currentNode();
    void (async () => {
      await verifyDavesCompatibility(readyNode);
      if (socket !== readySocket || readySocket?.readyState !== WebSocket.OPEN) return;
      sessionId = payload.sessionId;
      reconnectDelay = 5000;
      console.log(`[LAVALINK] Sesión preparada en ${readyNode?.identifier ?? readyNode?.host}.`);
      await restoreConnectedPlayers();
      if (nodeReadyHandler) await nodeReadyHandler();
    })().catch(error => {
      console.warn(`[LAVALINK] Nodo ${readyNode?.identifier ?? readyNode?.host} descartado: ${error.message}`);
      if (socket === readySocket) readySocket?.terminate();
    });
    return;
  }
  if (payload.op === "event") {
    const player = players.get(payload.guildId);
    if (!player) return;
    if (payload.type === "WebSocketClosedEvent") {
      console.error("[LAVALINK] Discord cerró la conexión de voz:", JSON.stringify({
        guildId: player.guildId,
        code: payload.code ?? null,
        reason: payload.reason ?? null,
        byRemote: payload.byRemote ?? null,
        node: currentNode()?.identifier ?? currentNode()?.host ?? null
      }));
    } else if (payload.type === "TrackStartEvent") {
      player.current = player.queue.length ? player.queue[0] : player.current;
      console.log(`[LAVALINK] TrackStart confirmado en ${player.guildId}: ${player.current?.info?.title ?? "pista sin título"}.`);
      schedulePlaybackDiagnostics(player);
      player.onTrackStart?.(player.current);
    } else if (payload.type === "TrackEndEvent") {
      if (payload.reason === "FINISHED" || payload.reason === "LOAD_FAILED" || payload.reason === "CLEANUP") {
        if (player.mode === "music" && player.queue.length) player.queue.shift();
        player.current = null;
        if (player.mode === "music") void playNext(player);
        else Promise.resolve(player.onTrackEnd?.()).catch(error => console.error("[RADIO FM] Error recuperando stream:", error));
      }
    } else if (payload.type === "TrackExceptionEvent" || payload.type === "TrackStuckEvent") {
      console.error("[LAVALINK] Error de pista:", JSON.stringify({
        guildId: player.guildId,
        type: payload.type,
        reason: payload.exception?.message ?? payload.exception?.cause ?? payload.type,
        severity: payload.exception?.severity,
        stuckMs: payload.thresholdMs
      }));
      if (player.mode === "music" && player.queue.length) {
        player.queue.shift();
        player.current = null;
        void playNext(player);
      } else if (player.mode === "radio") {
        player.current = null;
        failCurrentNode(`fallo de reproducción Radio FM (${payload.type})`);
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
  if (!configured() || !client?.user || socket?.readyState === WebSocket.OPEN || socket?.readyState === WebSocket.CONNECTING) return;
  const nodeIndex = currentNodeIndex;
  const node = nodes[nodeIndex];
  const protocol = node.secure ? "wss" : "ws";
  const url = `${protocol}://${node.host}:${node.port}/v4/websocket`;
  const candidate = new WebSocket(url, {
    headers: {
      Authorization: node.password,
      "User-Id": client.user.id,
      "Client-Name": env.lavalinkClientName
    },
    handshakeTimeout: 10000
  });
  socket = candidate;
  candidate.on("open", () => {
    console.log(`[LAVALINK] Conectado a ${node.identifier ?? node.host}; esperando sesión.`);
    lastPongAt = Date.now();
    candidate.on("pong", () => { lastPongAt = Date.now(); });
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(() => {
      if (socket !== candidate || candidate.readyState !== WebSocket.OPEN) return;
      if (Date.now() - lastPongAt > 70000) {
        console.warn("[LAVALINK] El nodo no responde al heartbeat; se cambiará de nodo.");
        candidate.terminate();
        return;
      }
      candidate.ping();
    }, 30000);
    heartbeatTimer.unref?.();
    if (readyTimer) clearTimeout(readyTimer);
    readyTimer = setTimeout(() => {
      if (socket === candidate && !sessionId) candidate.terminate();
    }, 12000);
    readyTimer.unref?.();
  });
  candidate.on("message", handleNodeMessage);
  candidate.on("error", error => console.error(`[LAVALINK] Error en ${node.identifier ?? node.host}:`, error.message));
  candidate.on("close", () => {
    if (socket !== candidate) return;
    if (readyTimer) clearTimeout(readyTimer);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    readyTimer = null;
    heartbeatTimer = null;
    socket = null;
    sessionId = null;
    if (intentionalClose) return;
    console.warn(`[LAVALINK] Nodo ${node.identifier ?? node.host} desconectado.`);
    rotateNode(nodeIndex);
    scheduleReconnect();
  });
}

export function setLavalinkReadyHandler(handler) {
  nodeReadyHandler = typeof handler === "function" ? handler : null;
}

export function initializeLavalink(discordClient) {
  client = discordClient;
  if (!configured()) {
    console.warn("[LAVALINK] No hay nodos configurados. Define LAVALINK_NODES o LAVALINK_*.");
    return false;
  }
  intentionalClose = false;
  console.log(`[LAVALINK] ${nodes.length} nodo(s) gratuito(s) configurado(s) para failover.`);
  connectNode();
  return true;
}

export function handleDiscordRawPacket(packet) {
  if (!packet?.t || !packet.d || !client?.user) return;

  if (packet.t === "VOICE_STATE_UPDATE" && packet.d.user_id === client.user.id) {
    const player = players.get(packet.d.guild_id);
    if (!player) return;

    const nextChannelId = packet.d.channel_id ?? null;
    if (player.voice.channelId !== nextChannelId) {
      // Never reuse a previous channel's Discord voice token/endpoint.
      player.voice.token = null;
      player.voice.endpoint = null;
      player.voiceReady = false;
    }
    player.voice.sessionId = packet.d.session_id ?? null;
    player.voice.channelId = nextChannelId;
    if (!packet.d.channel_id) {
      player.voice = { sessionId: null, token: null, endpoint: null, channelId: null };
      player.voiceReady = false;
      return;
    }

    console.log("[LAVALINK] Recibido VOICE_STATE_UPDATE del bot:", JSON.stringify({
      guildId: packet.d.guild_id,
      channelId: packet.d.channel_id,
      hasSessionId: Boolean(packet.d.session_id)
    }));
    void sendVoiceData(player).catch(error =>
      console.error("[LAVALINK] Error enviando VOICE_STATE_UPDATE a Lavalink:", error.message)
    );
    return;
  }

  if (packet.t === "VOICE_SERVER_UPDATE") {
    const player = players.get(packet.d.guild_id);
    if (!player) return;

    player.voice.token = packet.d.token ?? null;
    player.voice.endpoint = packet.d.endpoint ?? null;
    console.log("[LAVALINK] Recibido VOICE_SERVER_UPDATE:", JSON.stringify({
      guildId: packet.d.guild_id,
      endpoint: packet.d.endpoint ?? null,
      hasToken: Boolean(packet.d.token)
    }));
    void sendVoiceData(player).catch(error =>
      console.error("[LAVALINK] Error enviando VOICE_SERVER_UPDATE a Lavalink:", error.message)
    );
  }
}
export async function loadTracks(identifier) {
  if (!sessionId) throw new Error("El sistema de audio no está conectado. Comprueba los nodos Lavalink.");
  const node = currentNode();
  let response;
  try {
    response = await fetch(`${baseUrl(node)}/v4/loadtracks?identifier=${encodeURIComponent(identifier)}`, {
      headers: { Authorization: node.password, "Accept": "application/json" },
      signal: AbortSignal.timeout(20000)
    });
  } catch (error) {
    failCurrentNode(error.message);
    throw error;
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403 || response.status >= 500) {
      failCurrentNode(`loadtracks HTTP ${response.status}`);
    }
    throw new Error(`Lavalink no pudo buscar el contenido (HTTP ${response.status}).`);
  }
  return response.json();
}

export function getPlayer(guildId) {
  return players.get(guildId) ?? null;
}

function updateBotVoiceState(guild, channelId) {
  const shard = guild.shard;
  if (!shard || typeof shard.send !== "function") {
    throw new Error("No se pudo acceder al Gateway de Discord para conectar el bot al canal de voz.");
  }
  shard.send({
    op: 4,
    d: {
      guild_id: guild.id,
      channel_id: channelId,
      self_mute: false,
      self_deaf: false
    }
  });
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
      voice: { sessionId: null, token: null, endpoint: null, channelId: null },
      voiceReady: false,
      voiceReadyWaiters: new Set(),
      voiceSending: null,
      voiceFailoverCount: 0,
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
  if (me.voice.channelId !== voiceChannel.id) {
    player.voice = { sessionId: null, token: null, endpoint: null, channelId: null };
    player.voiceReady = false;
    player.voiceFailoverCount = 0;
  }
  if (!player.voiceReady || !player.voice.sessionId || !player.voice.token || !player.voice.endpoint || !player.voice.channelId) {
    // Register the waiter before requesting the Gateway voice connection so
    // fast VOICE_STATE_UPDATE / VOICE_SERVER_UPDATE packets cannot be missed.
    const ready = waitForVoiceData(player);
    // Bots must join/move voice channels through Gateway opcode 4, not the
    // Guild Member REST endpoint (which can return Discord error 40032).
    updateBotVoiceState(guild, voiceChannel.id);
    await ready;
  }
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
    const message = String(error?.message ?? error);
    const transientNodeFailure =
      /Lavalink HTTP 5\d\d/i.test(message) ||
      /fetch failed|network|timeout|timed out|socket|ECONNRESET|ECONNREFUSED|EHOSTUNREACH|UND_ERR/i.test(message);

    if (transientNodeFailure && player.queue[0] === next) {
      // Keep the current track at the head of the queue. request() already
      // invalidates a failed node; when its WebSocket reconnects,
      // restoreConnectedPlayers() retries player.current without losing it.
      player.current = next;
      console.warn(
        `[MÚSICA] Fallo temporal de Lavalink al iniciar "${next.info?.title ?? "la pista"}". Se conserva en cola para reintentar tras la reconexión: ${message.slice(0, 240)}`
      );
      return;
    }

    console.error("[MÚSICA] No se pudo iniciar la siguiente pista:", error);
    if (player.queue[0] === next) player.queue.shift();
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
  if (player.radioRecoveryTimer) clearTimeout(player.radioRecoveryTimer);
  player.radioRecoveryTimer = null;
  player.onTrackEnd = null;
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
  if (player.radioRecoveryTimer) clearTimeout(player.radioRecoveryTimer);
  player.radioRecoveryTimer = null;
  player.onTrackEnd = null;
  await request(`/players/${player.guildId}`, {
    method: "DELETE"
  }).catch(() => {});
  players.delete(player.guildId);
  const me = player.guild.members.me;
  if (me?.voice.channelId) {
    try {
      updateBotVoiceState(player.guild, null);
    } catch (error) {
      console.error("[MÚSICA] No se pudo solicitar la desconexión del canal de voz:", error.message);
    }
  }
}

export function closeLavalink() {
  intentionalClose = true;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  if (readyTimer) clearTimeout(readyTimer);
  if (heartbeatTimer) clearInterval(heartbeatTimer);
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
