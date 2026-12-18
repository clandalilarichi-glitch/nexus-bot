import { pool } from "./database.js";

export async function applyInvitesControlConfig(guildId, config, updatedAt) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `INSERT INTO invites_settings (
         guild_id, enabled, vanity_enabled, vanity_levels, welcome_image_url,
         welcome_channel_id, log_channel_id, welcome_message, invite_milestones, control_updated_at, updated_at
       ) VALUES ($1,$2,$3,$4::JSONB,$5,$6,$7,$8,$9::JSONB,$10,NOW())
       ON CONFLICT (guild_id) DO UPDATE SET
         enabled = EXCLUDED.enabled, vanity_enabled = EXCLUDED.vanity_enabled,
         vanity_levels = EXCLUDED.vanity_levels, welcome_image_url = EXCLUDED.welcome_image_url,
         welcome_channel_id = EXCLUDED.welcome_channel_id, log_channel_id = EXCLUDED.log_channel_id,
         welcome_message = EXCLUDED.welcome_message, invite_milestones = EXCLUDED.invite_milestones,
         control_updated_at = EXCLUDED.control_updated_at, updated_at = NOW()
       WHERE invites_settings.control_updated_at IS NULL OR invites_settings.control_updated_at < EXCLUDED.control_updated_at
       RETURNING guild_id`,
      [guildId, config.invites_enabled === true, config.vanity_enabled === true,
        JSON.stringify(Array.isArray(config.vanity_levels) ? config.vanity_levels : []),
        typeof config.welcome_image_url === "string" ? config.welcome_image_url.slice(0, 2048) : "",
        /^\d{17,20}$/.test(config.welcome_channel_id || "") ? config.welcome_channel_id : null,
        /^\d{17,20}$/.test(config.log_channel_id || "") ? config.log_channel_id : null,
        typeof config.welcome_message === "string" ? config.welcome_message.slice(0, 1000) : "¡Bienvenido/a {user}! Invitado por {inviter}.",
        JSON.stringify(Array.isArray(config.invite_milestones) ? config.invite_milestones : [
          { threshold: 3, coins: 300, xp: 150, enabled: true },
          { threshold: 5, coins: 600, xp: 300, enabled: true },
          { threshold: 10, coins: 1500, xp: 750, enabled: true },
          { threshold: 25, coins: 4000, xp: 2000, enabled: true },
          { threshold: 50, coins: 9000, xp: 4500, enabled: true },
          { threshold: 100, coins: 20000, xp: 10000, enabled: true }
        ]),
        new Date(updatedAt)]
    );
    if (result.rowCount) {
      await client.query("DELETE FROM invite_reward_levels WHERE guild_id = $1", [guildId]);
      for (const reward of (Array.isArray(config.invite_rewards) ? config.invite_rewards : [])) {
        await client.query(
          `INSERT INTO invite_reward_role_history (guild_id, role_id)
           VALUES ($1,$2) ON CONFLICT (guild_id, role_id) DO NOTHING`,
          [guildId, reward.roleId]
        );
        await client.query(
          `INSERT INTO invite_reward_levels (guild_id, required_invites, role_id, reward_text, updated_at)
           VALUES ($1,$2,$3,$4,NOW())`,
          [guildId, reward.requiredInvites, reward.roleId, String(reward.rewardText || "").slice(0, 500)]
        );
      }
      for (const level of (Array.isArray(config.vanity_levels) ? config.vanity_levels : [])) {
        await client.query(
          `INSERT INTO vanity_level_rewards (guild_id, level, required_uses, role_id, reward_text, updated_at)
           VALUES ($1,$2,$3,$4,$5,NOW())
           ON CONFLICT (guild_id, level) DO UPDATE SET required_uses = EXCLUDED.required_uses,
             role_id = EXCLUDED.role_id, reward_text = EXCLUDED.reward_text, updated_at = NOW()`,
          [guildId, level.level, level.requiredUses, level.roleId || null, String(level.rewardText || "").slice(0, 500)]
        );
      }
    }
    await client.query("COMMIT");
    return result.rowCount > 0;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}

export async function cacheGuildInvites(guildId, invites) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const invite of invites) {
      await client.query(
        `INSERT INTO guild_invites
           (guild_id, invite_code, inviter_id, uses, max_uses, expires_at, is_vanity, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
         ON CONFLICT (guild_id, invite_code) DO UPDATE SET
           inviter_id = EXCLUDED.inviter_id,
           uses = EXCLUDED.uses,
           max_uses = EXCLUDED.max_uses,
           expires_at = EXCLUDED.expires_at,
           is_vanity = EXCLUDED.is_vanity,
           updated_at = NOW()`,
        [guildId, invite.code, invite.inviterId ?? null, invite.uses ?? 0,
          invite.maxUses ?? 0, invite.expiresAt ?? null, invite.isVanity === true]
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function getCachedGuildInvites(guildId) {
  const result = await pool.query(
    "SELECT invite_code, inviter_id, uses, is_vanity FROM guild_invites WHERE guild_id = $1",
    [guildId]
  );
  return result.rows;
}

export async function recordInviteJoin({ guildId, userId, inviteCode, inviterId, inviteType, accountCreatedAt }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Serializa las entradas/reincorporaciones del mismo miembro dentro del servidor.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))", [guildId, userId]);
    const previous = await client.query(
      `SELECT id, left_at, inviter_id, invite_type FROM invite_uses
       WHERE guild_id = $1 AND invited_user_id = $2
       ORDER BY joined_at DESC LIMIT 1 FOR UPDATE`,
      [guildId, userId]
    );
    let row;
    if (previous.rows[0]) {
      const existing = previous.rows[0];
      if (existing.left_at) {
        const updated = await client.query(
          `UPDATE invite_uses SET left_at = NULL, joined_at = NOW(), account_created_at = $5,
             rejoin_count = rejoin_count + 1, invite_code = $2,
             inviter_id = COALESCE(inviter_id, $3),
             invite_type = CASE WHEN $4 = 'unknown' THEN invite_type ELSE $4 END
           WHERE id = $1 RETURNING id, rejoin_count, inviter_id, invite_type`,
          [existing.id, inviteCode ?? "unknown", inviterId ?? null,
            ["regular", "vanity"].includes(inviteType) ? inviteType : "unknown",
            accountCreatedAt ? new Date(accountCreatedAt) : null]
        );
        row = updated.rows[0];
      } else {
        row = existing;
      }
    } else {
      const inserted = await client.query(
        `INSERT INTO invite_uses
           (guild_id, invite_code, inviter_id, invited_user_id, invite_type, account_created_at)
         VALUES ($1,$2,$3,$4,$5,$6)
         RETURNING id, rejoin_count, inviter_id, invite_type`,
        [guildId, inviteCode ?? "unknown", inviterId ?? null, userId,
          ["regular", "vanity"].includes(inviteType) ? inviteType : "unknown",
          accountCreatedAt ? new Date(accountCreatedAt) : null]
      );
      row = inserted.rows[0];
    }
    await client.query("COMMIT");
    return row;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}

export async function recordInviteLeave(guildId, userId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Usa el mismo bloqueo que recordInviteJoin para evitar carreras entre salida y reincorporación.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))", [guildId, userId]);
    const result = await client.query(
      `UPDATE invite_uses SET left_at = NOW()
       WHERE id = (
         SELECT id FROM invite_uses
         WHERE guild_id = $1 AND invited_user_id = $2 AND left_at IS NULL
         ORDER BY joined_at DESC LIMIT 1
       )
       RETURNING id, inviter_id, invite_type`,
      [guildId, userId]
    );
    await client.query("COMMIT");
    return result.rows[0] ?? null;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function getInvitesSettings(guildId) {
  const result = await pool.query("SELECT * FROM invites_settings WHERE guild_id = $1", [guildId]);
  return result.rows[0] ?? null;
}

export async function getVanityProgress(guildId) {
  const result = await pool.query(
    "SELECT vanity_code, total_uses, current_level, last_verified_at FROM vanity_progress WHERE guild_id = $1",
    [guildId]
  );
  return result.rows[0] ?? null;
}

export async function getVanityCurrentLevel(guildId) {
  const result = await pool.query("SELECT current_level FROM vanity_progress WHERE guild_id = $1", [guildId]);
  return Number(result.rows[0]?.current_level || 0);
}

export async function updateVanityProgress(guildId, vanityCode, discordUses, levels = []) {
  const safeUses = Math.max(0, Math.trunc(Number(discordUses) || 0));
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const previous = await client.query(
      "SELECT vanity_code, last_discord_uses, total_uses, current_level FROM vanity_progress WHERE guild_id = $1 FOR UPDATE",
      [guildId]
    );
    const old = previous.rows[0] ?? null;
    const changed = Boolean(old && old.vanity_code !== (vanityCode ?? null));
    const baseline = !old || changed ? safeUses : Number(old.last_discord_uses || 0);
    const delta = !old || changed ? 0 : Math.max(0, safeUses - baseline);
    const total = changed ? 0 : Number(old?.total_uses || 0) + delta;
    const thresholds = [1,2,3].map(level => {
      const configured = Array.isArray(levels) ? levels.find(item => Number(item.level) === level) : null;
      return Number(configured?.requiredUses) > 0 ? Number(configured.requiredUses) : [25,100,250][level-1];
    });
    const level = total >= thresholds[2] ? 3 : total >= thresholds[1] ? 2 : total >= thresholds[0] ? 1 : 0;
    if (changed) {
      await client.query(
        "INSERT INTO vanity_change_logs (guild_id, previous_code, new_code) VALUES ($1,$2,$3)",
        [guildId, old.vanity_code, vanityCode ?? null]
      );
    }
    await client.query(
      `INSERT INTO vanity_progress (guild_id, vanity_code, total_uses, current_level, last_discord_uses, last_verified_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,NOW(),NOW())
       ON CONFLICT (guild_id) DO UPDATE SET vanity_code = EXCLUDED.vanity_code,
         total_uses = EXCLUDED.total_uses, current_level = EXCLUDED.current_level,
         last_discord_uses = EXCLUDED.last_discord_uses, last_verified_at = NOW(), updated_at = NOW()`,
      [guildId, vanityCode ?? null, total, level, safeUses]
    );
    await client.query("COMMIT");
    return { totalUses: total, currentLevel: level, previousLevel: Number(old?.current_level || 0), delta, changed };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}

export async function getManagedInviteRewardRoleIds(guildId) {
  const result = await pool.query(
    "SELECT role_id FROM invite_reward_role_history WHERE guild_id = $1",
    [guildId]
  );
  return result.rows.map(row => row.role_id);
}

export async function getInviteRewardLevels(guildId) {
  const result = await pool.query(
    "SELECT required_invites, role_id, reward_text FROM invite_reward_levels WHERE guild_id = $1 ORDER BY required_invites ASC",
    [guildId]
  );
  return result.rows;
}

export async function getActiveRegularInvites(guildId, inviterId) {
  const result = await pool.query(
    `SELECT COUNT(*)::INTEGER AS count
     FROM invite_uses
     WHERE guild_id = $1 AND inviter_id = $2
       AND invite_type = 'regular' AND left_at IS NULL
       AND account_created_at IS NOT NULL
       AND account_created_at <= joined_at - INTERVAL '7 days'
       AND joined_at <= NOW() - INTERVAL '7 days'`,
    [guildId, inviterId]
  );
  return Number(result.rows[0]?.count || 0);
}

export async function getInviteLeaderboard(guildId, limit = 10) {
  const safeLimit = Math.min(25, Math.max(1, Math.trunc(Number(limit) || 10)));
  const result = await pool.query(
    `SELECT inviter_id,
            COUNT(*) FILTER (WHERE left_at IS NULL AND invite_type = 'regular')::INTEGER AS active_invites,
            COUNT(*) FILTER (WHERE invite_type = 'regular')::INTEGER AS total_invites,
            COUNT(*) FILTER (WHERE left_at IS NOT NULL AND invite_type = 'regular')::INTEGER AS left_invites
     FROM invite_uses
     WHERE guild_id = $1 AND inviter_id IS NOT NULL
     GROUP BY inviter_id
     ORDER BY active_invites DESC, total_invites DESC
     LIMIT $2`,
    [guildId, safeLimit]
  );
  return result.rows;
}
