# Roles temporales

- `/roltemporal asignar`: miembro, rol, duración en minutos y motivo obligatorio.
- `/roltemporal listar`: lista asignaciones activas, con filtro opcional por miembro.
- `/roltemporal retirar`: retira una asignación por ID y exige motivo.

FREE permite hasta 7 días por asignación; PREMIUM permanente amplía el límite hasta 365 días. PostgreSQL conserva las asignaciones y el bot procesa vencimientos al iniciar y cada minuto. Se comprueban permisos Manage Roles, jerarquía del bot, roles gestionados y lista de roles permitidos. Todas las respuestas se envían en embeds.
