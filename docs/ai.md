# Inteligencia artificial de NEXUS BOT

El módulo usa una API compatible con OpenAI Chat Completions. No almacena claves de proveedor en NEXUS CONTROL ni en la base de datos.

## Proveedor recomendado: Cloudflare Workers AI

Para mantener el coste inicial en 0 €, se recomienda Cloudflare Workers AI, ya que el plan Free incluye una asignación de 10.000 Neurons al día. Es un presupuesto compartido por toda la cuenta de Cloudflare, no 10.000 consultas, y al agotarse las operaciones pueden fallar hasta el siguiente reinicio diario.

El modelo recomendado para empezar es `@cf/zai-org/glm-4.7-flash`, disponible en el plan Free y compatible con generación de texto multilingüe.

Configura estas variables privadas en FadeHost:

- `AI_API_KEY`: token API de Cloudflare con permisos para Workers AI.
- `AI_MODEL`: `@cf/zai-org/glm-4.7-flash`.
- `AI_API_URL`: `https://api.cloudflare.com/client/v4/accounts/ID_DE_CUENTA/ai/v1/chat/completions`, sustituyendo `ID_DE_CUENTA` por el identificador de tu cuenta Cloudflare.

La clave nunca debe introducirse en NEXUS CONTROL, GitHub ni en archivos del repositorio. Solo debe guardarse como variable secreta en FadeHost.

Cloudflare puede cambiar modelos, límites y disponibilidad. Si el proveedor devuelve un error, NEXUS BOT muestra un embed y devuelve la consulta al contador diario del usuario.

## Otros proveedores compatibles

También se puede usar cualquier proveedor que implemente OpenAI Chat Completions, cambiando `AI_API_URL`, `AI_API_KEY` y `AI_MODEL`. Comprueba sus límites y condiciones antes de activarlo; no todos ofrecen un nivel gratuito.

## Límites de NEXUS BOT

- FREE: 5 preguntas diarias por miembro y servidor por defecto. El administrador puede ajustar el límite desde NEXUS CONTROL entre 1 y 10.
- PREMIUM: 50 preguntas diarias por miembro y servidor por defecto. El panel permite configurar entre 10 y 200, además de instrucciones adicionales y temperatura.
- Los contadores se reinician a medianoche según la zona horaria configurada para el servidor.
- Las consultas se contabilizan de forma atómica en PostgreSQL. Las solicitudes fallidas al proveedor devuelven su consulta al mismo día de uso.
- Hay un cooldown de 5 segundos por miembro y servidor.
- Las respuestas son privadas por defecto y pueden hacerse públicas con la opción del comando.

## Variables de entorno

- `AI_API_KEY`: clave privada del proveedor.
- `AI_MODEL`: identificador exacto del modelo.
- `AI_API_URL`: endpoint Chat Completions; si se omite, usa `https://api.openai.com/v1/chat/completions`.

Sin clave o modelo configurados, el comando responde con un embed explicativo y no consume cuota.
