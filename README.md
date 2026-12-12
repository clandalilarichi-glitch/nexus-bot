# NEXUS BOT

Bot multipropósito para Discord, diseñado para comunidades de cualquier tamaño.

## Tecnología

- Node.js 20 o superior
- discord.js 14
- PostgreSQL
- Neon
- JavaScript ES Modules

## Instalación

```bash
npm install
```

## Inicio

```bash
npm start
```

## Variables de entorno

- DISCORD_TOKEN
- CLIENT_ID
- DATABASE_URL
- CONTROL_STATS_URL (opcional)
- BOT_STATS_SECRET (opcional; secreto compartido con NEXUS CONTROL)
- DEFAULT_LANGUAGE
- DEFAULT_TIMEZONE
- NODE_ENV

## Integración con NEXUS CONTROL

Cuando estén configuradas `CONTROL_STATS_URL` y `BOT_STATS_SECRET`, el bot enviará las cifras globales de servidores activos y usuarios estimados:

- Al iniciar y terminar de sincronizar los servidores.
- Cuando el bot entre o salga de un servidor.
- Cada cinco minutos como actualización periódica.

El endpoint receptor valida el secreto y solo almacena cifras agregadas. No se envían nombres, IDs ni datos individuales de servidores.

Configura el mismo valor secreto en `BOT_STATS_SECRET` de NEXUS BOT y en el secreto `BOT_STATS_SECRET` de Cloudflare Pages para NEXUS CONTROL. Nunca lo incluyas en el código ni lo publiques en GitHub.

## Seguridad

Nunca publiques tokens, contraseñas ni cadenas de conexión.

## Proyecto

NEXUS BOT se desarrolla de forma independiente y se integra con NEXUS CONTROL.
