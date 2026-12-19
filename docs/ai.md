# Inteligencia artificial de NEXUS BOT

El módulo usa una API compatible con OpenAI Chat Completions. No almacena claves de proveedor en NEXUS CONTROL ni en la base de datos.

Variables opcionales del entorno de FadeHost:

- `AI_API_KEY`: clave privada del proveedor elegido.
- `AI_MODEL`: identificador exacto del modelo.
- `AI_API_URL`: URL completa del endpoint Chat Completions; por defecto `https://api.openai.com/v1/chat/completions`.

El proveedor y su plan de uso son responsabilidad del administrador que configura la clave. Puede utilizarse un proveedor con nivel gratuito si ofrece una API compatible; los límites y disponibilidad dependen de dicho proveedor.

Sin clave o modelo configurados, el comando responde con un embed explicativo y no consume cuota.

FREE: 5 preguntas diarias por miembro y servidor, respuesta privada por defecto y canal opcional.

PREMIUM: hasta 50 preguntas diarias por miembro y servidor, instrucciones adicionales del servidor y temperatura configurable.

La clave nunca se introduce en el panel web. El panel solo guarda ajustes funcionales en KV y los sincroniza con el bot mediante el endpoint interno autenticado.
