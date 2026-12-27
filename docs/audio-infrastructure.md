# NEXUS BOT · Infraestructura de audio

Música y Radio FM son módulos independientes a nivel de comandos, configuración y datos. Comparten la conexión de voz de Discord y el servicio de audio Lavalink. Discord solo admite una reproducción de audio simultánea por servidor/canal del bot.

## Nodos Lavalink gratuitos

NEXUS BOT usa una lista de nodos públicos Lavalink v4, con selección secuencial y failover automático cuando la conexión WebSocket se cierra o una petición REST detecta errores de autenticación/servidor:

1. **TriniumHost V4 SSL** — `lavalink-v4.triniumhost.com:443`, contraseña pública `free` (nodo prioritario).
2. **Zenlerk V4 SSL** — `llssl.zenlerk.com:443`, contraseña pública `zenlerklavalink1`.
3. **Serenetia V4 SSL** — `lavalinkv4.serenetia.com:443`, contraseña pública actual publicada por el proveedor: `https://seretia.link/discord`.

Los proveedores publican soporte HTTP en sus listados/documentación, requisito necesario para Radio FM. La lista, las contraseñas, las fuentes instaladas y el estado de cada nodo pueden cambiar sin aviso. No se garantiza que todos estén operativos ni que acepten conexiones en todo momento.

El bot cambia al siguiente nodo cuando detecta una desconexión, un fallo de autenticación o un error 5xx. Aplica espera progresiva y vuelve a probar los nodos. Al establecer una nueva sesión, vuelve a enviar los datos de voz de Discord, restaura la pista actual de Música desde memoria y solicita a la recuperación persistente de Radio FM que vuelva a cargar las emisiones 24/7 PREMIUM. El failover no puede mantener el audio sin cortes: durante el cambio habrá una interrupción y los nodos pueden tener fuentes/plugins distintos.

## Configuración de nodos

La variable preferida es `LAVALINK_NODES`, un JSON array. Cada entrada contiene:

- `identifier`: nombre para los registros.
- `host`: hostname público.
- `port`: puerto.
- `password`: contraseña compartida publicada por el proveedor.
- `secure`: `true` para TLS/WSS.

Si `LAVALINK_NODES` no está definida, el bot conserva compatibilidad con el nodo único configurado mediante `LAVALINK_HOST`, `LAVALINK_PORT`, `LAVALINK_PASSWORD` y `LAVALINK_SECURE`. No guardes contraseñas privadas ni tokens de Discord dentro del JSON del repositorio. Las contraseñas de estos nodos públicos son datos compartidos del proveedor, no secretos de NEXUS BOT.

## Requisitos y límites

- No se instala Java ni Lavalink en FadeHost; el nodo de audio es un servicio externo.
- Un nodo público compartido puede sufrir saturación, límites de uso, cambios de contraseña o caídas.
- El failover solo actúa cuando NEXUS BOT detecta que la conexión o una petición al nodo ha fallado. No garantiza detectar todos los fallos de fuente ni migrar sin interrupción.
- El proceso de NEXUS BOT debe permanecer activo en FadeHost. Si FadeHost detiene el bot, no puede supervisar ni reconectar la radio durante la caída.
- El stream de la emisora también debe permanecer disponible y ser compatible con HTTP Source.
- Esta arquitectura mejora la recuperación, pero no ofrece SLA ni garantiza continuidad absoluta 24/7. No se debe anunciar una garantía contractual de disponibilidad usando nodos gratuitos.

## Integración con NEXUS CONTROL

Música y Radio FM tienen páginas de configuración independientes en NEXUS CONTROL. El bot consulta los endpoints internos protegidos con `BOT_STATS_SECRET` y sincroniza los cambios cada 60 segundos. Las emisoras guardadas desde CONTROL se identifican por separado de las emisoras añadidas manualmente mediante comandos.

Para activar un módulo, entra en NEXUS CONTROL, abre el servidor y activa Música o Radio FM. Los módulos quedan desactivados por defecto hasta que se habilitan.

## Música

- FREE: reproducción y búsqueda de YouTube, enlaces y playlists compatibles de YouTube/Spotify, cola de hasta 100 pistas, pausa, reanudación, salto, parada, volumen y canción actual.
- PREMIUM: cola ampliada hasta 500 pistas y filtros Bassboost, Nightcore, Vaporwave y 8D.
- Spotify usa LavaSrc para resolver metadatos y localizar una fuente espejo reproducible; NEXUS BOT no descarga ni extrae directamente el audio de Spotify.

Comandos principales: `/play`, `/pause`, `/resume`, `/skip`, `/stop`, `/queue`, `/nowplaying`, `/volume` y `/filter`.

## Radio FM independiente

- Catálogo y favoritos independientes por servidor.
- FREE: hasta 3 emisoras guardadas por servidor.
- PREMIUM: hasta 100 emisoras guardadas por servidor.
- Comandos: `/radio add`, `/radio remove`, `/radio list`, `/radio play`, `/radio now`, `/radio stop`, `/radio favorite` y `/radio favorites`.

Las emisoras se guardan por servidor en PostgreSQL. `/radio add` valida URLs HTTP/HTTPS y rechaza direcciones locales/privadas. Radio FM necesita que el nodo Lavalink activo admita HTTP Source.

## Radio FM 24/7 (PREMIUM)

La opción **Mantener Radio FM activa 24/7** se configura desde la página Radio FM de NEXUS CONTROL y solo se aplica a servidores con entitlement `premium_permanent`.

Cuando está activada y se inicia una emisora, NEXUS BOT guarda el canal de voz, el canal de texto y la emisora seleccionada. La conexión permanece activa aunque el canal quede vacío. Si el proceso del bot se reinicia, el nodo Lavalink se reconecta o Discord desconecta al bot, NEXUS BOT intenta recuperar la emisora y el canal guardados.

El comando `/radio stop` detiene la emisión y borra la sesión persistida. Desactivar 24/7 en NEXUS CONTROL también borra los datos de recuperación.

**Límite de disponibilidad:** la recuperación depende de que FadeHost mantenga el proceso activo, de que al menos un nodo Lavalink gratuito acepte la conexión y de que el stream siga disponible. El failover reduce el tiempo de recuperación, pero no evita todos los cortes ni puede mantener la radio durante una caída del bot/hosting. No existe garantía absoluta 24/7 con esta infraestructura gratuita.
