# NEXUS BOT · Torneos

## Funciones
- Crear un torneo por servidor con nombre, juego, descripción, formato, límite y premio.
- Inscripciones por comando o botón publicado en el canal configurado.
- Un torneo abierto/en curso por servidor para mantener el flujo y el cuadro consistentes.
- FREE: eliminación directa con hasta 16 participantes.
- PREMIUM permanente: eliminación directa hasta 64 participantes y formato todos contra todos hasta 32 participantes, si están habilitados en NEXUS CONTROL.
- Inicio manual por el equipo autorizado, generación automática de emparejamientos y byes.
- Registro de marcador por cualquiera de los participantes y confirmación obligatoria por el rival o por el equipo autorizado.
- Cuadro y clasificación actualizados, ganador, cancelación con motivo e historial de eventos.

## Comandos
- `/torneos crear`
- `/torneos listar`
- `/torneos unirse`
- `/torneos salir`
- `/torneos iniciar`
- `/torneos cuadro`
- `/torneos resultado`
- `/torneos confirmar`
- `/torneos cancelar`

## Configuración
NEXUS CONTROL guarda los canales de inscripción y anuncios, los roles autorizados y los interruptores PREMIUM. El bot consulta la configuración al iniciar y cada minuto a través del endpoint interno autenticado.

## Seguridad e integridad
- Solo el equipo autorizado puede crear, iniciar o cancelar torneos.
- Solo los participantes de un partido pueden proponer el marcador.
- El rival o el equipo autorizado debe confirmar el resultado.
- Los resultados no aceptan empates y tienen un límite de puntuación.
- Las escrituras críticas usan transacciones y bloqueos para evitar dobles avances del cuadro.
- Las recompensas o premios se anuncian como información; el bot no realiza pagos externos.

## Validación pendiente
La CI comprueba sintaxis y compilación. Antes de declarar el módulo probado, hay que probar en un servidor de Discord la inscripción, byes, avance de rondas, confirmación de marcadores y clasificación de todos contra todos. No se ha realizado redeploy de FadeHost.
