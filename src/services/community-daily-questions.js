import { EmbedBuilder } from "discord.js";
import { pool } from "../database/database.js";

let publishing = false;

const DEFAULT_QUESTIONS = [
  "¿Qué juego recomendarías a toda la comunidad y por qué?",
  "¿Cuál ha sido tu mejor momento jugando con otras personas?",
  "¿Qué habilidad te gustaría aprender o mejorar?",
  "¿Qué película o serie recomendarías esta semana?",
  "¿Qué canción no te cansas de escuchar?",
  "Si pudieras viajar a cualquier lugar, ¿adónde irías?",
  "¿Qué juego te gustaría que organizáramos en el servidor?",
  "¿Prefieres jugar en equipo o en solitario?",
  "¿Cuál es tu personaje favorito de un videojuego?",
  "¿Qué afición te gustaría compartir con la comunidad?",
  "¿Qué consejo darías a alguien que empieza en tu juego favorito?",
  "¿Qué juego antiguo volverías a jugar?",
  "¿Qué plataforma utilizas más para jugar?",
  "¿Cuál sería tu colaboración soñada dentro del servidor?",
  "¿Qué comida elegirías para una noche de juegos?",
  "¿Qué logro personal te ha hecho sentir orgulloso?",
  "¿Qué tipo de eventos te gustaría ver en la comunidad?",
  "¿Qué videojuego tiene para ti la mejor banda sonora?",
  "¿Eres más de juegos competitivos o cooperativos?",
  "¿Qué tres palabras describen tu día de hoy?"
];

function getLocalParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  return Object.fromEntries(parts.map((part) => [part.type, part.value]));
}

export async function publishScheduledCommunityQuestion(client) {
  if (publishing) return { skipped: true };
  publishing = true;
  let published = 0;

  try {
    const result = await pool.query(`
      SELECT settings.guild_id, settings.daily_questions_channel_id,
             settings.daily_questions_frequency, settings.daily_questions_time,
             settings.daily_questions_custom, settings.daily_questions_image_url, settings.daily_questions_last_sent_date,
             COALESCE(guild_settings.timezone, 'Europe/Madrid') AS timezone
      FROM community_settings AS settings
      LEFT JOIN guild_settings ON guild_settings.guild_id = settings.guild_id
      WHERE settings.daily_questions_enabled = TRUE
        AND settings.daily_questions_channel_id IS NOT NULL
      LIMIT 100
    `);

    for (const config of result.rows) {
      try {
        const now = new Date();
        const local = getLocalParts(now, config.timezone || "Europe/Madrid");
        const localDate = local.year + "-" + local.month + "-" + local.day;
        const localTime = local.hour + ":" + local.minute;
        if (localTime < (config.daily_questions_time || "18:00")) continue;
        if (config.daily_questions_last_sent_date === localDate) continue;
        if (config.daily_questions_frequency === "weekly" && local.weekday !== "Mon") continue;

        const custom = String(config.daily_questions_custom || "")
          .split("\n")
          .map((question) => question.trim())
          .filter(Boolean);
        const poolQuestions = custom.length ? custom : DEFAULT_QUESTIONS;
        const question = poolQuestions[Math.floor(Math.random() * poolQuestions.length)];

        const channel = await client.channels.fetch(config.daily_questions_channel_id);
        if (!channel?.isTextBased() || typeof channel.send !== "function") {
          console.warn("[COMUNIDAD] El canal de preguntas no es válido en " + config.guild_id + ".");
          continue;
        }

        const embed = new EmbedBuilder()
          .setColor(0x5865f2)
          .setTitle("💬 Pregunta de la comunidad")
          .setDescription(question.slice(0, 4000))
          .setFooter({ text: "NEXUS BOT · Participa en la comunidad" })
          .setTimestamp();
        if (config.daily_questions_image_url) embed.setImage(config.daily_questions_image_url);
        await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });

        await pool.query(
          `UPDATE community_settings
           SET daily_questions_last_sent_date = $2::date,
               updated_at = NOW()
           WHERE guild_id = $1`,
          [config.guild_id, localDate]
        );
        published += 1;
        console.log("[COMUNIDAD] Pregunta publicada en " + config.guild_id + ".");
      } catch (error) {
        console.error("[COMUNIDAD] No se pudo publicar la pregunta en " + config.guild_id + ":", error);
      }
    }

    return { success: true, published };
  } finally {
    publishing = false;
  }
}
