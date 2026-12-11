# NEXUS BOT

Bot multipropósito para Discord, diseñado para comunidades de cualquier tamaño.

## Tecnología

- Node.js 20 o superior
- discord.js 14
- PostgreSQL
- JavaScript con módulos ES

## Preparación

1. Instala las dependencias:

   ```bash
   npm install
   ```

2. Crea un archivo local llamado `.env` a partir de `.env.example`.
3. Completa las variables de entorno en `.env`.
4. Comprueba la sintaxis:

   ```bash
   npm run check
   ```

5. Inicia el bot:

   ```bash
   npm start
   ```

## Variables de entorno

- `DISCORD_TOKEN`: token privado del bot.
- `CLIENT_ID`: ID de la aplicación de Discord.
- `DATABASE_URL`: cadena de conexión de PostgreSQL.
- `BOT_STATS_SECRET`: secreto compartido con NEXUS CONTROL; opcional para ejecutar el bot, pero necesario para enviar estadísticas.
- `NEXUS_CONTROL_STATS_URL`: endpoint de estadísticas de NEXUS CONTROL (por defecto, el endpoint oficial del panel).
- `DEFAULT_LANGUAGE`: idioma predeterminado (por defecto, `es`).
- `DEFAULT_TIMEZONE`: zona horaria predeterminada (por defecto, `Europe/Madrid`).
- `NODE_ENV`: entorno de ejecución.

## Estadísticas de NEXUS CONTROL

Cuando el bot está conectado a Discord y `BOT_STATS_SECRET` está configurada, envía el número de servidores al panel al iniciar y cada cinco minutos. La clave se transmite únicamente en la cabecera HTTPS `Authorization: Bearer` y nunca se registra en los logs.

## Seguridad

No publiques nunca el archivo `.env`, tokens de Discord, contraseñas ni cadenas de conexión. El repositorio incluye reglas para excluir los archivos de entorno.

## Estado del desarrollo

La estructura inicial está preparada. Los módulos se incorporarán progresivamente y se integrarán con NEXUS CONTROL sin mezclar ambos proyectos.
