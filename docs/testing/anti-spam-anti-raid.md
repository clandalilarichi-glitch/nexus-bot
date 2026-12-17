# Plan de pruebas controladas — Anti-spam y Anti-raid

Este plan valida las funciones de Anti-spam FREE y Anti-raid FREE/PREMIUM en **NEXUS GAMING**, sin probarlas en servidores de terceros.

## Estado y condiciones

- Las pruebas requieren que los PR de NEXUS BOT y NEXUS CONTROL estén integrados y desplegados en sus servicios. Mientras sigan abiertos, este documento es preparación; no hay ejecución real en Discord.
- Confirmar que NEXUS GAMING tiene Premium permanente antes de activar las pruebas PREMIUM.
- Usar un canal exclusivo, por ejemplo `#nexus-pruebas-seguridad`, y un canal de registros dedicado.
- Avisar a los participantes de prueba. No usar miembros reales ni provocar oleadas fuera de la ventana acordada.
- Guardar la configuración actual antes de modificarla para poder restaurarla.

## A. Anti-spam FREE

Configurar temporalmente en NEXUS CONTROL:
- Moderación general: activada.
- Anti-spam: activado.
- Mensajes repetidos: activado.
- Límite: 5 mensajes.
- Intervalo: 8 segundos.
- Menciones masivas: activadas; umbral 5.
- Borrar mensajes: activado.
- Avisos automáticos: desactivados inicialmente; activarlos solo en la prueba específica.
- Canal de registros: canal de pruebas.

Pruebas:
1. Enviar 4 mensajes normales distintos en más de 8 segundos: no debe haber detección.
2. Enviar 3 veces el mismo texto (de al menos 3 caracteres) rápidamente: debe detectar repetición en el tercer mensaje.
3. Enviar 5 mensajes de texto distintos dentro de 8 segundos: debe detectar flood al alcanzar el quinto.
4. Enviar un mensaje con 5 menciones válidas: debe detectar menciones masivas.
5. Enviar únicamente un archivo o imagen sin texto: no debe contarlo como flood textual.
6. Repetir una detección inmediatamente: el cooldown de 30 segundos debe evitar acciones repetidas sobre ese usuario.
7. Activar avisos automáticos con los avisos generales habilitados: debe guardar un registro `warn` y enviar DM si los avisos por DM están habilitados.
8. Desactivar los avisos generales y repetir la detección: no debe crear un aviso automático.
9. Repetir las pruebas con una cuenta moderadora y con el propietario: no deben ser sancionados por Anti-spam.

Verificar en cada caso: mensaje eliminado cuando corresponda, registro en el canal correcto, motivo correcto y ausencia de menciones involuntarias.

## B. Anti-raid FREE

Configurar temporalmente:
- Anti-raid: activado.
- Umbral: 3 incorporaciones.
- Intervalo: 60 segundos.
- Alertas al equipo: activadas.
- Canal de registros: canal de pruebas.

Pruebas:
1. Incorporar 2 cuentas de prueba dentro de 60 segundos: no debe alertar.
2. Incorporar una tercera cuenta dentro de la misma ventana: debe detectar la oleada y enviar una alerta.
3. Comprobar que la alerta indica el número de incorporaciones y el umbral configurado.
4. Comprobar que no menciona masivamente a roles ni a @everyone.
5. Esperar al cooldown de alerta antes de repetir la prueba.

No usar invitaciones públicas ni reclutar usuarios ajenos para estas pruebas.

## C. Anti-raid PREMIUM — verificación adicional

Requisitos previos:
- Premium permanente activo en NEXUS GAMING.
- Módulo Verificación activo con CAPTCHA o preguntas.
- Roles de no verificado y verificado configurados.
- Rol de no verificado editable por el bot y situado por debajo del rol del bot en la jerarquía.
- Cuentas de prueba sin rol verificado.

Pruebas:
1. Activar `premium_verification_enabled` y provocar una oleada controlada de 3 incorporaciones.
2. Confirmar que los miembros de esa ventana reciben el rol de no verificado.
3. Confirmar que un miembro que ya tenga el rol verificado no pierde su estado ni recibe el rol restrictivo.
4. Confirmar que los bots no reciben el rol.
5. Desactivar la opción y repetir: no debe aplicar la verificación adicional.
6. Desactivar Premium en un entorno de prueba, si existe uno seguro: la función debe negarse a actuar.

## D. Anti-raid PREMIUM — endurecimiento temporal

Requisitos previos:
- Premium permanente activo.
- NEXUS BOT con permiso Gestionar servidor.
- Nivel de verificación del servidor anotado antes de empezar.
- Duración configurada en 1 minuto para la prueba.

Pruebas:
1. Activar `premium_join_lock_enabled` y provocar una oleada controlada.
2. Confirmar que el nivel de verificación sube a `VERY_HIGH`.
3. Confirmar que la alerta informa de la duración.
4. Esperar el minuto y confirmar que se restaura el nivel anterior.
5. Repetir y reiniciar el bot durante el bloqueo: al volver a iniciar, debe recuperar el bloqueo pendiente y restaurar el nivel al vencer.
6. Repetir y cambiar manualmente el nivel de verificación durante el bloqueo: al vencer, el bot debe respetar el cambio manual y no sobrescribirlo.
7. Retirar temporalmente el permiso Gestionar servidor: la función debe fallar de forma controlada y la alerta debe indicar el permiso que falta.

**Limitación de Discord:** `VERY_HIGH` endurece el requisito de verificación; no pausa ni invalida todas las invitaciones y no garantiza impedir absolutamente todas las incorporaciones.

## E. Sincronización NEXUS CONTROL → NEXUS BOT

1. Guardar una configuración nueva en NEXUS CONTROL.
2. Comprobar que el endpoint interno devuelve el servidor y los mismos valores, usando la autenticación interna ya configurada; no copiar ni mostrar el secreto.
3. Comprobar en los registros del bot que sincroniza la configuración.
4. Cambiar un límite y verificar que el bot lo aplica en el siguiente ciclo de sincronización (máximo aproximado: 60 segundos).
5. Confirmar que un servidor ajeno a la caché del bot se omite.
6. Confirmar que una configuración antigua no sobrescribe otra más reciente.

## F. Cierre y restauración

- Restaurar todos los valores originales de NEXUS CONTROL.
- Desactivar Anti-spam y Anti-raid si estaban desactivados antes.
- Confirmar el nivel de verificación original o el cambio manual deliberado.
- Eliminar roles restrictivos de las cuentas de prueba solo después de comprobar el flujo de Verificación.
- Revisar y retirar los avisos de prueba si procede.
- Registrar cada resultado como **APROBADO**, **FALLIDO** o **NO EJECUTADO**, con fecha y evidencia.

## Criterio de aceptación

No marcar el módulo como validado hasta completar A, B y E. Las funciones PREMIUM se consideran validadas únicamente después de completar C y D. Los checks de CI por sí solos no sustituyen estas pruebas reales.
