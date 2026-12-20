# NEXUS BOT · API e integraciones

El módulo API entrega eventos seleccionados del servidor a webhooks HTTPS externos. La configuración se administra desde NEXUS CONTROL y se sincroniza con NEXUS BOT cada 60 segundos.

## Planes

- FREE: un destino HTTPS por servidor; eventos `member.join` y `member.leave`.
- PREMIUM: hasta diez destinos y eventos de miembros, mensajes editados/eliminados, canales creados/eliminados y roles creados/eliminados.

La disponibilidad PREMIUM se vuelve a comprobar en NEXUS BOT; la configuración guardada en el panel no permite saltarse el plan.

## Eventos y datos

Cada entrega contiene:

- `id`: identificador único de entrega.
- `event`: nombre del evento.
- `created_at`: fecha ISO 8601.
- `guild`: ID y nombre del servidor.
- `data`: metadatos mínimos del evento.

Los eventos de mensajes solo incluyen ID del mensaje, canal y autor. No se envía el contenido del mensaje, tokens de Discord ni datos de autenticación.

## Firma

Cada petición incluye:

- `X-Nexus-Event`
- `X-Nexus-Delivery`
- `X-Nexus-Timestamp`
- `X-Nexus-Signature: sha256=<hex>`

La firma es HMAC-SHA256 del texto `<timestamp>.<raw request body>`, usando el secreto configurado para ese webhook. Para validar, calcula la misma HMAC sobre el cuerpo HTTP original y compara en tiempo constante. Rechaza marcas temporales antiguas (por ejemplo, más de cinco minutos) y guarda los IDs de entrega para evitar repetir el mismo evento.

## Seguridad de destinos y secretos

- Solo se aceptan destinos HTTPS en el puerto 443, sin credenciales ni direcciones IP directas.
- Antes de enviar, NEXUS BOT resuelve el host, rechaza direcciones no públicas y fija la conexión HTTPS a la dirección validada. No sigue redirecciones.
- Los secretos se cifran con AES-256-GCM en NEXUS CONTROL y permanecen cifrados en PostgreSQL. La clave se deriva de `BOT_STATS_SECRET`; ese secreto compartido debe coincidir entre NEXUS CONTROL y NEXUS BOT.
- El panel nunca devuelve el secreto almacenado. Al crear o renovar un webhook, copia el nuevo secreto y guárdalo en el servicio receptor.
- Las entregas tienen un timeout de diez segundos y se registran en `api_delivery_logs`. Las entradas se conservan hasta 30 días.

## Alcance de esta versión

Esta versión implementa webhooks salientes y eventos del gateway de Discord. No ejecuta código arbitrario, no recibe webhooks entrantes y no reintenta automáticamente las entregas fallidas.
