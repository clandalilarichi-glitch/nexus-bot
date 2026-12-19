# NEXUS BOT · Boosters

## Funciones FREE
- Detecta automáticamente cuándo un miembro empieza o deja de impulsar el servidor mediante los cambios de `premiumSince` de Discord.
- Publica agradecimientos y avisos en el canal configurado.
- Permite personalizar los mensajes con `{user}`, `{server}` y `{boost_count}`.
- Mantiene el historial y el ranking de boosters detectados.
- Comandos `/boosters estado`, `/boosters top` y `/boosters beneficios`.

## Funciones PREMIUM
- Recompensas automáticas por cada nuevo ciclo de boost: monedas y XP de la economía global.
- Las recompensas solo se conceden en servidores con Premium permanente y con la opción activada en NEXUS CONTROL.
- Cada boost se registra con una clave única para evitar duplicados por reintentos o eventos repetidos.
- Los anuncios de recompensas pueden publicarse en un canal de beneficios separado.

## NEXUS CONTROL
La configuración se guarda por servidor: módulo activo, canal de anuncios, canal de beneficios opcional, mensaje de inicio y finalización, y cantidades de monedas/XP PREMIUM. El bot consulta el endpoint interno autenticado cada minuto.

## Permisos de Discord
NEXUS BOT solicita únicamente: Ver canales, Añadir reacciones, Enviar mensajes, Insertar enlaces, Adjuntar archivos y Leer historial de mensajes. No solicita Administrador, Gestionar canales, Gestionar mensajes, Gestionar roles ni permisos para mencionar @everyone.

## Limitaciones
- Discord debe entregar el evento de actualización del miembro para detectar el inicio o fin de un boost.
- Los boosts anteriores a la activación del módulo no se reconstruyen retroactivamente.
- Puede asignar automáticamente un rol Booster configurable al iniciar un boost y retirarlo al finalizar.
- Para ofrecer canales exclusivos, configura los permisos de esos canales para permitir acceso al rol Booster.
- El bot necesita Gestionar roles y su rol más alto debe estar por encima del rol Booster.
- La CI valida sintaxis; falta probar los eventos y recompensas en un servidor Discord real.
