import { pool } from "./database.js";

export async function registerGuild(guild) {
  const db = await pool.connect();

  try {
    await db.query("BEGIN");

    await db.query(
      `
        INSERT INTO guilds (id, name, owner_id)
        VALUES ($1, $2, $3)
        ON CONFLICT (id)
        DO UPDATE SET
          name = EXCLUDED.name,
          owner_id = EXCLUDED.owner_id,
          updated_at = NOW()
      `,
      [guild.id, guild.name, guild.ownerId ?? null]
    );

    await db.query(
      `
        INSERT INTO guild_settings (guild_id)
        VALUES ($1)
        ON CONFLICT (guild_id) DO NOTHING
      `,
      [guild.id]
    );

    await db.query("COMMIT");

    console.log(`[GUILD] Servidor registrado: ${guild.name} (${guild.id})`);

    return true;
  } catch (error) {
    await db.query("ROLLBACK");
    console.error("[GUILD] Error al registrar servidor:", error);
    throw error;
  } finally {
    db.release();
  }
}

export async function getGuildSettings(guildId) {
  const result = await pool.query(
    `
      SELECT *
      FROM guild_settings
      WHERE guild_id = $1
    `,
    [guildId]
  );

  return result.rows[0] ?? null;
}

export async function updateGuildSettings(guildId, settings) {
  const allowedFields = ["language", "timezone"];

  const updates = Object.entries(settings).filter(
    ([key, value]) =>
      allowedFields.includes(key) &&
      typeof value === "string" &&
      value.trim().length > 0
  );

  if (updates.length === 0) {
    throw new Error("No hay ajustes válidos para actualizar.");
  }

  const values = [guildId];
  const assignments = updates.map(([key, value], index) => {
    values.push(value.trim());
    return `${key} = $${index + 2}`;
  });

  assignments.push("updated_at = NOW()");

  const result = await pool.query(
    `
      UPDATE guild_settings
      SET ${assignments.join(", ")}
      WHERE guild_id = $1
      RETURNING *
    `,
    values
  );

  return result.rows[0] ?? null;
}
