import { env } from "../config/env.js";

console.log("[COMUNIDAD] community-channel-sync build=quiet-sync-2026-12-20");

function getCommunityChannelsUrl() {
  if (!env.controlStatsUrl || !env.botStatsSecret) return null;
  try {
    const url = new URL(env.controlStatsUrl);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.replace(/\/api\/internal\/bot-stats$/, "/api/internal/community-channels");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

let syncInProgress = false;

export async function syncCommunityChannels(client) {
  const url = getCommunityChannelsUrl();
  if (!url || !client) return { skipped: true };
  if (syncInProgress) return { skipped: true, reason: "sync_in_progress" };

  syncInProgress = true;
  try {
    const guilds = [];
    for (const guild of client.guilds.cache.values()) {
      try {
        const [channelResult, roleResult] = await Promise.all([
          guild.channels.fetch().then(value => ({ value, source: "Discord" })).catch(error => {
            console.error("[COMUNIDAD] No se pudieron consultar los canales de " + guild.id + "; se usará la caché:", error);
            return { value: guild.channels.cache, source: "caché" };
          }),
          guild.roles.fetch().then(value => ({ value, source: "Discord" })).catch(error => {
            console.error("[COMUNIDAD] No se pudieron consultar los roles de " + guild.id + "; se usará la caché:", error);
            return { value: guild.roles.cache, source: "caché" };
          })
        ]);
        const channels = channelResult.value ?? guild.channels.cache;
        const fetchedRoles = roleResult.value;
        const roles = [...(fetchedRoles?.values?.() ?? guild.roles.cache.values())]
          .filter(role => role.id !== guild.id && !role.managed && role.name !== "@everyone")
          .map(role => ({ id: role.id, name: role.name, position: role.position ?? 0 }));
        const channelList = [...(channels?.values?.() ?? guild.channels.cache.values())];

        guilds.push({
          guildId: guild.id,
          roles,
          channels: channelList
            .filter((channel) => {
              if (!channel || ![0, 4, 5].includes(channel.type)) return false;
              const permissions = channel.permissionsFor(client.user);
              // Incluir todas las categorías del servidor en los selectores de CONTROL,
              // incluso si el bot no puede ver su contenido. Discord permite listar
              // la estructura de canales del servidor aunque existan overwrites privados.
              if (channel.type === 4) return true;
              return Boolean(permissions?.has(["ViewChannel", "SendMessages"]));
            })
            .map((channel) => ({
              id: channel.id,
              name: channel.name,
              type: channel.type,
              position: channel.position ?? 0
            }))
        });
        console.log(`[COMUNIDAD] Servidor ${guild.name} (${guild.id}): ${roles.length} roles y ${channelList.length} canales recopilados; fuente de roles ${roleResult.source}, fuente de canales ${channelResult.source}.`);
      } catch (error) {
        console.error("[COMUNIDAD] No se pudieron consultar los canales de " + guild.id + ":", error);
      }
    }

    console.log(`[COMUNIDAD] Preparando envío a CONTROL: ${guilds.length} servidor(es) con ${guilds.reduce((sum, item) => sum + item.roles.length, 0)} roles y ${guilds.reduce((sum, item) => sum + item.channels.length, 0)} canales.`);
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.botStatsSecret}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ guilds }),
      signal: AbortSignal.timeout(20000)
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`NEXUS CONTROL respondió HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`);
    }
    const result = await response.json();
    const updated = Number(result.guildsUpdated ?? 0);
    if (updated > 0) {
      console.log(`[COMUNIDAD] Canales y roles actualizados en NEXUS CONTROL: ${updated} servidor(es).`);
    } else {
      console.log(`[COMUNIDAD] Canales y roles comprobados en NEXUS CONTROL: ${guilds.length} servidor(es), sin cambios; los datos ya estaban actualizados.`);
    }
    return { success: true, guildsUpdated: result.guildsUpdated ?? 0 };
  } catch (error) {
    console.error("[COMUNIDAD] No se pudieron sincronizar los canales y roles:", error);
    return { success: false, error };
  } finally {
    syncInProgress = false;
  }
}
