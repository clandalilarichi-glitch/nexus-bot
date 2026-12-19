# NEXUS BOT · Sorteos

## FREE
- Un sorteo activo por servidor.
- Hasta tres ganadores.
- Un sorteo activo a la vez por servidor.
- Participación gratuita con botones; una participación por usuario.
- Premio, descripción/condiciones públicas, canal y duración configurables.
- Cierre automático, selección aleatoria con `crypto.randomInt` y publicación de ganadores.
- El staff puede editar, cancelar y volver a sortear.

## PREMIUM permanente
- Hasta 25 sorteos activos por servidor.
- Hasta diez ganadores por sorteo.
- Requisitos personalizados: rol obligatorio, antigüedad mínima de cuenta y antigüedad mínima en el servidor (se habilitan desde NEXUS CONTROL).
- Las opciones Premium de capacidad y requisitos deben activarse por servidor desde NEXUS CONTROL.

## Comandos
- `/sorteo crear`: publica e inicia un sorteo.
- `/sorteo editar`: cambia premio, descripción o añade tiempo.
- `/sorteo cancelar`: cancela un sorteo activo.
- `/sorteo reroll`: elige nuevos ganadores sin repetir los ya anunciados.
- `/sorteo activos`: lista los sorteos activos del servidor.

La administración requiere Administrador, Gestionar servidor o uno de los roles autorizados seleccionados en NEXUS CONTROL. Los sorteos y participantes están aislados por servidor. Las publicaciones, confirmaciones, errores y resultados se muestran mediante embeds; los botones son componentes de Discord fuera del embed.

## Persistencia y recuperación
Los sorteos, participaciones y eventos se guardan en PostgreSQL. Un proceso periódico cierra los sorteos vencidos y vuelve a publicar el resultado al reiniciar el bot. Los sorteos activos no dependen de que el proceso permanezca vivo durante toda su duración.

## Limitaciones de esta primera integración
La configuración por servidor se gestiona desde NEXUS CONTROL (activación, canal de anuncios, roles autorizados y opciones PREMIUM). El cierre automático, la selección y la persistencia necesitan CI y pruebas de ejecución antes de considerarse verificados.
