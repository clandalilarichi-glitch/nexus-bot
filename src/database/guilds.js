import { pool } from "./database.js";

export async function registerGuild(guild) {
  const memberCount = Number.isInteger(guild.memberCount)
    ? guild.memberCount
    : 0;

  const db = await pool.connect();

  try {
    await db.query("BEGIN");

    await db.query(
      `
        INSERT INTO guilds (
          id,
          name,
          owner_id,
          member_count,
          is_active,
          bot_joined_at,
          bot_left_at,
          last_seen_at
        )
        VALUES ($1, $2, $3, $4, TRUE, NOW(), NULL, NOW())
        ON CONFLICT (id)
        DO UPDATE SET
          name = EXCLUDED.name,
          owner_id = COALESCE(EXCLUDED.owner_id, guilds.owner_id),
          member_count = EXCLUDED.member_count,
          is_active = TRUE,
          bot_left_at = NULL,
          last_seen_at = NOW(),
          updated_at = NOW()
      `,
      [guild.id, guild.name, guild.ownerId ?? null, memberCount]
    );

    const permanentPremiumGuildIds = [
      "1557156491130175500",
      "1580645905869054167",
      "1575161563474694184"
    ];

    await db.query(
      `
        INSERT INTO guild_settings (guild_id, premium_status)
        VALUES (
          $1::VARCHAR(20),
          CASE
            WHEN $1::VARCHAR(20) = ANY($2::VARCHAR[])
              OR EXISTS (
                SELECT 1 FROM control_premium_entitlements
                WHERE guild_id = $1::VARCHAR(20) AND status = 'premium_permanent'
              )
            THEN 'premium_permanent'
            ELSE 'free'
          END
        )
        ON CONFLICT (guild_id)
        DO UPDATE SET
          premium_status = CASE
            WHEN guild_settings.guild_id = ANY($2::VARCHAR[])
              OR EXISTS (
                SELECT 1 FROM control_premium_entitlements
                WHERE guild_id = $1::VARCHAR(20) AND status = 'premium_permanent'
              )
            THEN 'premium_permanent'
            ELSE guild_settings.premium_status
          END,
          updated_at = NOW()
      `,
      [guild.id, permanentPremiumGuildIds]
    );

    await db.query(
      `
        INSERT INTO module_settings (guild_id, module_key, enabled)
        VALUES ($1, 'community', FALSE)
        ON CONFLICT (guild_id, module_key) DO NOTHING
      `,
      [guild.id]
    );

    await db.query(
      `
        INSERT INTO community_settings (guild_id)
        VALUES ($1)
        ON CONFLICT (guild_id) DO NOTHING
      `,
      [guild.id]
    );

    await db.query(
      `
        INSERT INTO module_settings (guild_id, module_key, enabled)
        VALUES ($1, 'levels', FALSE)
        ON CONFLICT (guild_id, module_key) DO NOTHING
      `,
      [guild.id]
    );

    await db.query(
      `
        INSERT INTO levels_settings (guild_id)
        VALUES ($1)
        ON CONFLICT (guild_id) DO NOTHING
      `,
      [guild.id]
    );

    await db.query("COMMIT");

    console.log(
      `[GUILD] Servidor registrado: ${guild.name} (${guild.id}) | Miembros estimados: ${memberCount}`
    );

    return true;
  } catch (error) {
    await db.query("ROLLBACK");
    console.error("[GUILD] Error al registrar servidor:", error);
    throw error;
  } finally {
    db.release();
  }
}

export async function updateGuildMemberCount(guild) {
  const memberCount = Number(guild.memberCount);

  if (!Number.isSafeInteger(memberCount) || memberCount < 0) {
    throw new Error(`Recuento de miembros no válido para el servidor ${guild.id}.`);
  }

  await pool.query(
    `
      UPDATE guilds
      SET member_count = $2,
          last_seen_at = NOW(),
          updated_at = NOW()
      WHERE id = $1 AND is_active = TRUE
    `,
    [guild.id, memberCount]
  );

  return memberCount;
}

export async function markGuildAsLeft(guildId) {
  await pool.query(
    `
      UPDATE guilds
      SET is_active = FALSE,
          bot_left_at = NOW(),
          updated_at = NOW()
      WHERE id = $1
    `,
    [guildId]
  );

  console.log(`[GUILD] El bot salió del servidor ${guildId}.`);
}

export async function getGuildUsageStats() {
  const result = await pool.query(
    `
      SELECT
        COUNT(*) FILTER (WHERE is_active = TRUE)::INTEGER AS total_servers,
        COALESCE(
          SUM(member_count) FILTER (WHERE is_active = TRUE),
          0
        )::BIGINT AS estimated_users
      FROM guilds
    `
  );

  return result.rows[0];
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
