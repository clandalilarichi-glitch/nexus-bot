import { pool } from "../database/database.js";
import { applyLevelRoleRewards } from "./levels.js";

const SOURCES = new Set(["bump", "invite"]);

function safeAmount(value) {
  const amount = Number(value);
  return Number.isSafeInteger(amount) && amount >= 0 && amount <= 1000000000 ? amount : 0;
}

export function normalizeRewardMilestones(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  return value
    .map(item => ({
      threshold: Number(item?.threshold),
      coins: safeAmount(item?.coins),
      xp: safeAmount(item?.xp),
      enabled: item?.enabled !== false
    }))
    .filter(item => Number.isSafeInteger(item.threshold) && item.threshold > 0 && item.threshold <= 1000000)
    .filter(item => {
      if (seen.has(item.threshold)) return false;
      seen.add(item.threshold);
      return item.enabled && (item.coins > 0 || item.xp > 0);
    })
    .sort((a, b) => a.threshold - b.threshold);
}

/**
 * Claims a milestone exactly once and applies its coin/XP reward in one DB transaction.
 * The unique claim key protects against repeated event processing and timer overlap.
 */
export async function grantCommunityMilestone({ guildId, userId, source, threshold, coins, xp }) {
  if (!/^\\d{17,20}$/.test(String(guildId)) || !/^\\d{17,20}$/.test(String(userId))) return { granted: false, reason: "invalid_ids" };
  if (!SOURCES.has(source) || !Number.isSafeInteger(threshold) || threshold < 1) return { granted: false, reason: "invalid_milestone" };
  const safeCoins = safeAmount(coins);
  const safeXp = safeAmount(xp);
  if (!safeCoins && !safeXp) return { granted: false, reason: "empty_reward" };

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const claim = await client.query(
      `INSERT INTO community_reward_claims
         (guild_id, source, user_id, threshold, coins, xp)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (guild_id, source, user_id, threshold) DO NOTHING
       RETURNING id`,
      [guildId, source, userId, threshold, safeCoins, safeXp]
    );
    if (!claim.rowCount) {
      await client.query("COMMIT");
      return { granted: false, duplicate: true };
    }

    if (safeCoins) {
      await client.query(
        `INSERT INTO economy_wallets (guild_id, user_id)
         VALUES ($1,$2) ON CONFLICT (guild_id,user_id) DO NOTHING`,
        [guildId, userId]
      );
      const wallet = await client.query(
        "SELECT balance FROM economy_wallets WHERE guild_id=$1 AND user_id=$2 FOR UPDATE",
        [guildId, userId]
      );
      const nextBalance = Number(wallet.rows[0]?.balance || 0) + safeCoins;
      if (!Number.isSafeInteger(nextBalance)) throw new Error("El saldo resultante no es válido.");
      await client.query(
        `INSERT INTO economy_transactions
           (guild_id,user_id,amount,balance_after,transaction_type,idempotency_key,metadata)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
        [guildId,userId,safeCoins,nextBalance,source + "_milestone",source + ":" + threshold,JSON.stringify({ source, threshold })]
      );
      await client.query(
        `UPDATE economy_wallets SET balance=$3,lifetime_earned=lifetime_earned+$4,updated_at=NOW()
         WHERE guild_id=$1 AND user_id=$2`,
        [guildId,userId,nextBalance,safeCoins]
      );
    }

    let previousLevel = 0;
    let currentLevel = 0;
    let configuredLevelRewards = [];
    if (safeXp) {
      const before = await client.query(
        "SELECT total_xp FROM levels_members WHERE guild_id=$1 AND user_id=$2 FOR UPDATE",
        [guildId,userId]
      );
      const levelSettings = await client.query(
        "SELECT enabled, role_rewards FROM levels_settings WHERE guild_id=$1",
        [guildId]
      );
      const previousXp = Number(before.rows[0]?.total_xp || 0);
      previousLevel = Math.floor(Math.sqrt(Math.max(0, previousXp) / 100));
      const updated = await client.query(
        `INSERT INTO levels_members (guild_id,user_id,total_xp,current_level)
         VALUES ($1,$2,$3,FLOOR(SQRT($3::NUMERIC/100))::INTEGER)
         ON CONFLICT (guild_id,user_id) DO UPDATE SET
           total_xp=levels_members.total_xp+EXCLUDED.total_xp,
           current_level=FLOOR(SQRT((levels_members.total_xp+EXCLUDED.total_xp)::NUMERIC/100))::INTEGER,
           updated_at=NOW()
         RETURNING total_xp`,
        [guildId,userId,safeXp]
      );
      currentLevel = Math.floor(Math.sqrt(Math.max(0, Number(updated.rows[0]?.total_xp || 0)) / 100));
      configuredLevelRewards = levelSettings.rows[0]?.enabled ? (levelSettings.rows[0]?.role_rewards || []) : [];
    }

    await client.query("COMMIT");
    return { granted: true, coins: safeCoins, xp: safeXp, previousLevel, currentLevel, configuredLevelRewards };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function grantReachedMilestones({ guildId, userId, source, total, milestones, guild = null }) {
  const configured = normalizeRewardMilestones(milestones);
  const results = [];
  for (const milestone of configured) {
    if (total < milestone.threshold) continue;
    const result = await grantCommunityMilestone({
      guildId, userId, source, threshold: milestone.threshold,
      coins: milestone.coins, xp: milestone.xp
    });
    if (result.granted) {
      if (guild && result.xp > 0 && result.currentLevel > result.previousLevel) {
        await applyLevelRoleRewards(guild, userId, result.previousLevel, result.currentLevel, result.configuredLevelRewards);
      }
      results.push({ threshold: milestone.threshold, coins: result.coins, xp: result.xp });
    }
  }
  return results;
}
