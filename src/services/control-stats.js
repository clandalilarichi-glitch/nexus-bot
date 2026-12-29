const MIN_PUBLISH_INTERVAL = 14 * 60 * 1000;
let syncInProgress = false;
let lastPublishAttemptAt = 0;
let connectedThisProcess = false;

function makeTemplate() {
  return { canal: "", titulo: "", texto: "", color: "#5865F2", imagen: "" };
}

function makeServerSnapshot(guild) {
  const templateNames = [
    "bienvenida", "despedida", "reglas", "guia", "anuncio", "roles",
    "sancion", "verificacion", "nivel", "invitacion", "vanity", "boost",
    "beneficios", "solicitud", "alianza", "solicitud_afi", "afiliacion",
    "solicitud_soc", "socio", "ticket_panel", "ticket_abierto",
    "ticket_cerrado", "post_panel", "post_abierta", "post_cerrada"
  ];
  const plantillas = Object.fromEntries(templateNames.map((name) => [name, makeTemplate()]));
  return {
    id: guild.id,
    nombre: guild.name,
    premium: false,
    roles: guild.roles.cache
      .filter((role) => role.id !== guild.id)
      .map((role) => ({ id: role.id, nombre: role.name })),
    canales: guild.channels.cache
      .filter((channel) => typeof channel.name === "string")
      .map((channel) => ({ id: channel.id, nombre: channel.name })),
    autoroles: [],
    plantillas,
    seg: { pendientes: [], casos: [], sanciones: "", registros: "", apelaciones: "", antispam: false, antiraid: false },
    verif: { canal: "", verificado: "", miembro: "", nuevo: "", noverificado: "" }
  };
}

export async function publishGlobalStats(client) {
  const baseUrl = process.env.CONTROL_API_URL?.trim()?.replace(/\/+$/, "");
  const botKey = process.env.BOT_KEY?.trim();

  if (!baseUrl || !botKey) {
    return { skipped: true, reason: "worker_connection_not_configured" };
  }
  if (connectedThisProcess) {
    return { skipped: true, reason: "already_connected_this_process" };
  }
  if (syncInProgress) {
    return { skipped: true, reason: "sync_in_progress" };
  }
  if (Date.now() - lastPublishAttemptAt < MIN_PUBLISH_INTERVAL) {
    return { skipped: true, reason: "rate_limited" };
  }

  syncInProgress = true;
  lastPublishAttemptAt = Date.now();

  try {
    if (!client?.isReady?.()) {
      throw new Error("El cliente de Discord todavía no está listo.");
    }

    const guilds = [...client.guilds.cache.values()];
    const ids = guilds.map((guild) => guild.id);
    if (ids.some((id) => !/^\d{17,20}$/.test(id)) || new Set(ids).size !== ids.length) {
      throw new Error("La lista de servidores contiene identificadores no válidos.");
    }

    const servidores = guilds.map(makeServerSnapshot);
    const response = await fetch(`${baseUrl}/api/sync`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${botKey}`,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({ ids, servidores, resultados: [] }),
      signal: AbortSignal.timeout(15000)
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error("NEXUS CONTROL respondió HTTP " + response.status +
        (detail ? ": " + detail.slice(0, 250) : ""));
    }

    const payload = await response.json();
    if (!payload || !Array.isArray(payload.tareas)) {
      throw new Error("La respuesta de /api/sync no contiene una lista de tareas válida.");
    }

    // Este primer enlace registra los servidores en D1. La cola de tareas requiere
    // un procesador específico antes de habilitar ediciones desde el panel.
    if (payload.tareas.length > 0) {
      console.warn("[NEXUS CONTROL] Se recibieron " + payload.tareas.length +
        " tareas; el procesador de tareas aún no está habilitado en el bot.");
    }

    connectedThisProcess = true;
    const estimatedUserCount = guilds.reduce((total, guild) =>
      total + (Number.isSafeInteger(guild.memberCount) ? guild.memberCount : 0), 0);

    console.log("[NEXUS CONTROL] Conexión inicial completada: " +
      guilds.length + " servidores registrados en el Worker.");
    return { success: true, guildCount: guilds.length, estimatedUserCount };
  } catch (error) {
    console.error("[NEXUS CONTROL] No se pudo conectar con el Worker:", error);
    return { success: false, error };
  } finally {
    syncInProgress = false;
  }
}
