# Afiliaciones

Afiliaciones es un módulo independiente de Alianzas y Socios.

## Configuración

Configura el módulo desde NEXUS CONTROL por servidor:

- Activa el módulo.
- Selecciona el canal del panel público.
- Selecciona un canal privado para revisar solicitudes.
- Selecciona el canal donde se publicarán las afiliaciones aprobadas.
- Asigna los roles del equipo que puede revisar (el propietario y los administradores también pueden gestionar).
- Personaliza el embed del panel.

El bot necesita permisos para ver y enviar mensajes, insertar enlaces y gestionar los mensajes que publica en esos canales.

## Solicitudes

El formulario solicita:

- Nombre de la comunidad.
- Invitación válida de Discord.
- ID de Discord del representante.
- ID del servidor destinatario (opcional).
- Propuesta de afiliación.

Se permite una única solicitud pendiente por servidor solicitante y se aplica un cooldown de tres días por servidor.

Si el servidor destinatario está dentro de NEXUS BOT y tiene configurado un canal de revisión de Afiliaciones, la solicitud se envía a ambos equipos y necesita las dos aprobaciones. Si el destinatario no tiene el bot o no ha configurado la revisión, la solicitud se revisa únicamente en el servidor solicitante.

## Comandos

- `/afiliaciones activas`: lista afiliaciones aprobadas.
- `/afiliaciones historial`: consulta solicitudes y cierres.
- `/afiliaciones responder id informacion`: el solicitante o representante envía la información solicitada desde uno de los servidores participantes.
- `/afiliaciones estadisticas`: muestra estadísticas básicas.
- `/afiliaciones cerrar id motivo`: finaliza una afiliación aprobada.

La revisión está disponible para el propietario, administradores y roles configurados en NEXUS CONTROL.

## PREMIUM permanente

- Recordatorios automáticos de solicitudes pendientes cada 24 horas, tras el primer día.
- Filtros de historial por estado y nombre.
- Estadísticas ampliadas, tasa de aprobación y tiempo medio de resolución.

Las funciones PREMIUM requieren entitlement `premium_permanent` sincronizado desde NEXUS CONTROL y la opción correspondiente activada.

## Verificación pendiente

La CI comprueba sintaxis, tipos y compilación. La interacción real con Discord, los permisos de canales, los mensajes privados y el flujo de doble aprobación deben validarse tras el redeploy autorizado.
