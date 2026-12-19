# NEXUS BOT · Infraestructura de audio

Música y Radio FM son módulos independientes a nivel de comandos, configuración y datos. Comparten únicamente el nodo Lavalink y la conexión de voz: Discord solo admite una reproducción de audio simultánea por servidor/canal del bot.

## Requisitos del nodo

- Lavalink v4 en un servicio accesible desde FadeHost.
- Java 17 o superior en el host del nodo.
- Plugin YouTube Source para búsquedas/enlaces de YouTube.
- Plugin LavaSrc para resolver enlaces y playlists de Spotify mediante fuentes espejo compatibles. Spotify no se reproduce directamente ni se extrae su audio.
- Activar la fuente HTTP en Lavalink para streams de radio.

La instalación del nodo es independiente del proceso Node.js de NEXUS BOT. No se debe asumir que FadeHost puede alojar ambos procesos en el plan actual.

## Integración con NEXUS CONTROL

Música y Radio FM tienen páginas de configuración independientes en NEXUS CONTROL. El bot consulta los endpoints internos protegidos con `BOT_STATS_SECRET` y sincroniza los cambios cada 60 segundos. Las emisoras guardadas desde CONTROL se identifican por separado de las emisoras añadidas manualmente mediante comandos.

Para activar un módulo, entra en NEXUS CONTROL, abre el servidor y activa Música o Radio FM. Los módulos quedan desactivados por defecto hasta que se habilitan.

## Variables del bot

- `LAVALINK_HOST`: hostname o IP pública del nodo.
- `LAVALINK_PORT`: puerto del nodo (por defecto 2333).
- `LAVALINK_PASSWORD`: contraseña compartida.
- `LAVALINK_SECURE`: `true` si el nodo usa TLS/WSS.
- `LAVALINK_CLIENT_NAME`: nombre enviado en la conexión (opcional).
- `CONTROL_MUSIC_CONFIG_URL`: endpoint interno de configuración de Música (opcional; tiene valor por defecto).
- `CONTROL_RADIO_FM_CONFIG_URL`: endpoint interno de configuración de Radio FM (opcional; tiene valor por defecto).
- `BOT_STATS_SECRET`: secreto compartido para consultar los endpoints internos de NEXUS CONTROL.

## Plugins y plantilla del nodo

La plantilla de referencia está en `docs/lavalink-application.yml.example`. Está fijada a YouTube Source 1.18.2 y LavaSrc 4.8.3. El plugin YouTube sustituye a la fuente YouTube integrada, que se deja desactivada. Revisa las versiones antes de instalar, porque los plugins publican actualizaciones por separado.

LavaSrc resuelve enlaces y playlists de Spotify mediante metadatos y una fuente espejo reproducible; NEXUS BOT no accede directamente al audio de Spotify ni lo descarga. Las búsquedas de Spotify que requieran `spsearch` pueden necesitar credenciales de Spotify Developer; la plantilla no incluye secretos.

La fuente HTTP es necesaria para Radio FM. Mantén el nodo aislado, usa una contraseña larga y limita el puerto 2333 en el firewall para que solo pueda conectarse el host del bot. No expongas el nodo abierto a Internet.

## Música

- FREE: reproducción y búsqueda de YouTube, enlaces y playlists compatibles de YouTube/Spotify, cola de hasta 100 pistas, pausa, reanudación, salto, parada, volumen y canción actual.
- PREMIUM: cola ampliada hasta 500 pistas y filtros Bassboost, Nightcore, Vaporwave y 8D.
- Spotify usa LavaSrc para resolver metadatos y localizar una fuente espejo reproducible; no se extrae audio directamente de Spotify.

Comandos principales: `/play`, `/pause`, `/resume`, `/skip`, `/stop`, `/queue`, `/nowplaying`, `/volume` y `/filter`.

## Radio FM

- Catálogo y favoritos independientes por servidor.
- FREE: hasta 3 emisoras guardadas por servidor.
- PREMIUM: hasta 100 emisoras guardadas por servidor.
- Comandos: `/radio add`, `/radio remove`, `/radio list`, `/radio play`, `/radio now`, `/radio stop`, `/radio favorite` y `/radio favorites`.

Las emisoras se guardan por servidor en PostgreSQL. `/radio add` valida URLs HTTP/HTTPS y rechaza direcciones locales/privadas; aun así, se recomienda que el nodo Lavalink esté aislado en red y no tenga acceso a servicios internos. Cada servidor tiene su propio catálogo y favoritos.


## Radio FM 24/7 (PREMIUM)

La opción **Mantener Radio FM activa 24/7** se configura desde la página Radio FM de NEXUS CONTROL y solo se aplica a servidores con entitlement `premium_permanent`.

Cuando está activada y se inicia una emisora, NEXUS BOT guarda el canal de voz, el canal de texto y la emisora seleccionada. La conexión permanece activa aunque el canal quede vacío. Si el proceso del bot se reinicia, el nodo Lavalink se reconecta o Discord desconecta al bot, NEXUS BOT intenta recuperar la emisora y el canal guardados.

El comando `/radio stop` detiene la emisión y borra la sesión persistida. Desactivar 24/7 en NEXUS CONTROL también borra los datos de recuperación; la radio que ya esté sonando termina solo cuando se detenga o se desconecte.

La disponibilidad 24/7 depende de que FadeHost mantenga el proceso del bot activo y de que el nodo Lavalink y el stream de la emisora estén disponibles. No se puede garantizar continuidad durante una caída del hosting, del nodo o del proveedor de radio.
