# NEXUS BOT · Calendario y eventos

## FREE
- Hasta 3 eventos programados o en curso por servidor.
- Crear, listar, editar y cancelar eventos.
- Publicación en embeds con fecha, duración, descripción, aforo y número de confirmaciones.
- Inscripción y retirada mediante botones.
- Recordatorio automático 15 minutos antes.
- Aviso en el canal cuando el evento comienza.

## PREMIUM permanente
- Hasta 25 eventos activos por servidor, si se habilita desde NEXUS CONTROL.
- Antelación de recordatorio configurable entre 15 y 1440 minutos.
- La capacidad ampliada y el recordatorio personalizado requieren PREMIUM permanente.

## Comandos
- \`/evento crear\`: título, fecha ISO 8601 con zona horaria, duración, canal opcional, descripción y aforo opcional.
- \`/evento listar\`: muestra hasta 15 próximos eventos.
- \`/evento editar\`: actualiza título, descripción, fecha o duración de un evento programado.
- \`/evento cancelar\`: cancela un evento y publica el motivo.
- Los miembros confirman o retiran su asistencia con los botones del embed del evento.

Ejemplo de fecha: \`2026-12-20T19:00:00+01:00\`. Se exige zona horaria explícita para evitar confusiones entre servidores y países.

La gestión requiere Administrador, Gestionar servidor o uno de los roles autorizados desde NEXUS CONTROL. Los eventos, inscripciones y cambios se guardan en PostgreSQL. Un scheduler revisa recordatorios, inicio y finalización de eventos.

Las publicaciones y respuestas del módulo usan embeds; los botones son componentes de Discord independientes del embed.
