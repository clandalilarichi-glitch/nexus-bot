import { pool } from "./database.js";

const ECONOMY_SCHEMA = `
  CREATE TABLE IF NOT EXISTS economy_settings (
    guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    currency_name VARCHAR(30) NOT NULL DEFAULT 'monedas',
    currency_emoji VARCHAR(20) NOT NULL DEFAULT '🪙',
    settings JSONB NOT NULL DEFAULT '{}'::JSONB,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS economy_wallets (
    guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    user_id VARCHAR(20) NOT NULL,
    balance BIGINT NOT NULL DEFAULT 0 CHECK (balance >= 0),
    lifetime_earned BIGINT NOT NULL DEFAULT 0 CHECK (lifetime_earned >= 0),
    lifetime_spent BIGINT NOT NULL DEFAULT 0 CHECK (lifetime_spent >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (guild_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS economy_transactions (
    id BIGSERIAL PRIMARY KEY,
    guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    user_id VARCHAR(20) NOT NULL,
    amount BIGINT NOT NULL CHECK (amount <> 0),
    balance_after BIGINT NOT NULL CHECK (balance_after >= 0),
    transaction_type VARCHAR(40) NOT NULL,
    idempotency_key VARCHAR(160),
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_economy_transactions_idempotency
    ON economy_transactions(guild_id, user_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

  CREATE INDEX IF NOT EXISTS idx_economy_transactions_history
    ON economy_transactions(guild_id, user_id, created_at DESC);


  CREATE TABLE IF NOT EXISTS economy_weekly_missions (
    guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    week_key VARCHAR(10) NOT NULL,
    mission_key VARCHAR(50) NOT NULL,
    title VARCHAR(100) NOT NULL,
    description VARCHAR(240) NOT NULL,
    mission_type VARCHAR(30) NOT NULL,
    target BIGINT NOT NULL CHECK (target > 0),
    reward BIGINT NOT NULL CHECK (reward >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (guild_id, week_key, mission_key)
  );

  CREATE TABLE IF NOT EXISTS economy_mission_progress (
    guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    user_id VARCHAR(20) NOT NULL,
    week_key VARCHAR(10) NOT NULL,
    mission_key VARCHAR(50) NOT NULL,
    progress BIGINT NOT NULL DEFAULT 0 CHECK (progress >= 0),
    completed_at TIMESTAMPTZ,
    claimed_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (guild_id, user_id, week_key, mission_key),
    FOREIGN KEY (guild_id, week_key, mission_key)
      REFERENCES economy_weekly_missions(guild_id, week_key, mission_key)
      ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_economy_mission_progress_user
    ON economy_mission_progress(guild_id, user_id, week_key);


  CREATE TABLE IF NOT EXISTS economy_shop_items (
    guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    item_key VARCHAR(60) NOT NULL,
    name VARCHAR(100) NOT NULL,
    description VARCHAR(240) NOT NULL DEFAULT '',
    category VARCHAR(30) NOT NULL DEFAULT 'objects',
    price BIGINT NOT NULL CHECK (price > 0),
    stock BIGINT,
    configured_stock BIGINT,
    weekly_only BOOLEAN NOT NULL DEFAULT FALSE,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (guild_id, item_key),
    CHECK (stock IS NULL OR stock >= 0)
  );

  CREATE TABLE IF NOT EXISTS economy_inventory (
    id BIGSERIAL PRIMARY KEY,
    guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    user_id VARCHAR(20) NOT NULL,
    item_key VARCHAR(60) NOT NULL,
    quantity BIGINT NOT NULL DEFAULT 1 CHECK (quantity > 0),
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    acquired_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (guild_id, user_id, item_key)
  );
  ALTER TABLE economy_shop_items ADD COLUMN IF NOT EXISTS configured_stock BIGINT;

  CREATE INDEX IF NOT EXISTS idx_economy_inventory_user
    ON economy_inventory(guild_id, user_id, acquired_at DESC);

  CREATE TABLE IF NOT EXISTS economy_claims (
    guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    user_id VARCHAR(20) NOT NULL,
    claim_type VARCHAR(40) NOT NULL,
    claim_key VARCHAR(120) NOT NULL,
    reward_amount BIGINT NOT NULL CHECK (reward_amount >= 0),
    claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (guild_id, user_id, claim_type, claim_key)
  );

  CREATE TABLE IF NOT EXISTS economy_activity_cooldowns (
    guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    user_id VARCHAR(20) NOT NULL,
    activity_type VARCHAR(10) NOT NULL CHECK (activity_type IN ('chat','voice')),
    last_reward_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    daily_key DATE NOT NULL DEFAULT (NOW() AT TIME ZONE 'Europe/Madrid')::date,
    daily_earned BIGINT NOT NULL DEFAULT 0 CHECK (daily_earned >= 0),
    PRIMARY KEY (guild_id,user_id,activity_type)
  );
  
  CREATE TABLE IF NOT EXISTS economy_role_salaries (
    guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    role_id VARCHAR(20) NOT NULL,
    amount BIGINT NOT NULL CHECK (amount > 0),
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (guild_id,role_id)
  );

  CREATE TABLE IF NOT EXISTS economy_salary_claims (
    guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    user_id VARCHAR(20) NOT NULL,
    claim_day DATE NOT NULL,
    role_id VARCHAR(20) NOT NULL,
    amount BIGINT NOT NULL CHECK (amount > 0),
    claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (guild_id,user_id,claim_day)
  );
`;

export async function initializeEconomyDatabase() {
  await pool.query(ECONOMY_SCHEMA);
  console.log("[ECONOMÍA] Base de datos preparada.");
}

function validateTransaction(guildId, userId, amount, transactionType) {
  if (!/^\d{17,20}$/.test(String(guildId)) || !/^\d{17,20}$/.test(String(userId))) {
    throw new TypeError("El servidor o el usuario no tiene un ID de Discord válido.");
  }
  if (!Number.isSafeInteger(amount) || amount === 0) {
    throw new TypeError("La cantidad debe ser un entero seguro distinto de cero.");
  }
  if (typeof transactionType !== "string" || !/^[a-z][a-z0-9_]{1,39}$/.test(transactionType)) {
    throw new TypeError("El tipo de transacción no es válido.");
  }
}

/**
 * Registra un movimiento en el monedero central.
 * Los importes positivos añaden monedas y los negativos las descuentan.
 * Una clave de idempotencia impide procesar dos veces la misma recompensa.
 */
export async function applyEconomyTransaction({
  guildId,
  userId,
  amount,
  transactionType,
  idempotencyKey = null,
  metadata = {}
}) {
  validateTransaction(guildId, userId, amount, transactionType);
  if (idempotencyKey !== null && (typeof idempotencyKey !== "string" || idempotencyKey.length < 1 || idempotencyKey.length > 160)) {
    throw new TypeError("La clave de idempotencia no es válida.");
  }
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    throw new TypeError("Los metadatos deben ser un objeto.");
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO economy_wallets (guild_id, user_id)
       VALUES ($1, $2)
       ON CONFLICT (guild_id, user_id) DO NOTHING`,
      [guildId, userId]
    );

    const walletResult = await client.query(
      "SELECT balance FROM economy_wallets WHERE guild_id = $1 AND user_id = $2 FOR UPDATE",
      [guildId, userId]
    );

    if (idempotencyKey) {
      const duplicateResult = await client.query(
        `SELECT id, amount, balance_after
         FROM economy_transactions
         WHERE guild_id = $1 AND user_id = $2 AND idempotency_key = $3`,
        [guildId, userId, idempotencyKey]
      );
      if (duplicateResult.rowCount > 0) {
        await client.query("COMMIT");
        const duplicate = duplicateResult.rows[0];
        return {
          success: true,
          duplicate: true,
          balance: Number(duplicate.balance_after),
          transactionId: Number(duplicate.id)
        };
      }
    }

    const currentBalance = Number(walletResult.rows[0].balance);
    const nextBalance = currentBalance + amount;
    if (!Number.isSafeInteger(nextBalance) || nextBalance < 0) {
      await client.query("ROLLBACK");
      return { success: false, reason: "insufficient_funds", balance: currentBalance };
    }

    const transactionResult = await client.query(
      `INSERT INTO economy_transactions (
         guild_id, user_id, amount, balance_after, transaction_type, idempotency_key, metadata
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
       RETURNING id`,
      [guildId, userId, amount, nextBalance, transactionType, idempotencyKey, JSON.stringify(metadata)]
    );

    await client.query(
      `UPDATE economy_wallets
       SET balance = $3,
           lifetime_earned = lifetime_earned + CASE WHEN $4 > 0 THEN $4 ELSE 0 END,
           lifetime_spent = lifetime_spent + CASE WHEN $4 < 0 THEN ABS($4) ELSE 0 END,
           updated_at = NOW()
       WHERE guild_id = $1 AND user_id = $2`,
      [guildId, userId, nextBalance, amount]
    );

    await client.query("COMMIT");
    return {
      success: true,
      duplicate: false,
      balance: nextBalance,
      transactionId: Number(transactionResult.rows[0].id)
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function getEconomyWallet(guildId, userId) {
  const result = await pool.query(
    `INSERT INTO economy_wallets (guild_id, user_id)
     VALUES ($1, $2)
     ON CONFLICT (guild_id, user_id) DO UPDATE SET user_id = EXCLUDED.user_id
     RETURNING guild_id, user_id, balance, lifetime_earned, lifetime_spent, created_at, updated_at`,
    [guildId, userId]
  );
  const wallet = result.rows[0];
  return {
    ...wallet,
    balance: Number(wallet.balance),
    lifetime_earned: Number(wallet.lifetime_earned),
    lifetime_spent: Number(wallet.lifetime_spent)
  };
}

export async function getEconomyHistory(guildId, userId, limit = 10) {
  const safeLimit = Math.min(50, Math.max(1, Math.trunc(Number(limit) || 10)));
  const result = await pool.query(
    `SELECT id, amount, balance_after, transaction_type, metadata, created_at
     FROM economy_transactions
     WHERE guild_id = $1 AND user_id = $2
     ORDER BY created_at DESC, id DESC
     LIMIT $3`,
    [guildId, userId, safeLimit]
  );
  return result.rows.map(row => ({
    ...row,
    id: Number(row.id),
    amount: Number(row.amount),
    balance_after: Number(row.balance_after)
  }));
}


/**
 * Transfiere monedas entre dos miembros en una única transacción.
 * Bloquea los monederos siempre en el mismo orden para evitar deadlocks.
 */
export async function transferEconomyCoins({ guildId, fromUserId, toUserId, amount, idempotencyKey }) {
  if (!/^\d{17,20}$/.test(String(guildId)) ||
      !/^\d{17,20}$/.test(String(fromUserId)) ||
      !/^\d{17,20}$/.test(String(toUserId))) {
    throw new TypeError("El servidor o alguno de los usuarios no tiene un ID de Discord válido.");
  }
  if (fromUserId === toUserId) throw new TypeError("No puedes transferirte monedas a ti mismo.");
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new TypeError("La cantidad debe ser un entero positivo.");
  if (typeof idempotencyKey !== "string" || idempotencyKey.length < 1 || idempotencyKey.length > 160) {
    throw new TypeError("La clave de idempotencia no es válida.");
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const userIds = [fromUserId, toUserId].sort();
    for (const userId of userIds) {
      await client.query(
        `INSERT INTO economy_wallets (guild_id, user_id)
         VALUES ($1, $2) ON CONFLICT (guild_id, user_id) DO NOTHING`,
        [guildId, userId]
      );
    }
    const wallets = await client.query(
      `SELECT user_id, balance FROM economy_wallets
       WHERE guild_id = $1 AND user_id = ANY($2::varchar[])
       ORDER BY user_id FOR UPDATE`,
      [guildId, userIds]
    );
    const balances = new Map(wallets.rows.map(row => [row.user_id, Number(row.balance)]));

    const duplicate = await client.query(
      `SELECT id, amount FROM economy_transactions
       WHERE guild_id = $1 AND user_id = $2 AND idempotency_key = $3`,
      [guildId, fromUserId, idempotencyKey]
    );
    if (duplicate.rowCount) {
      await client.query("COMMIT");
      return { success: true, duplicate: true };
    }

    const senderBalance = balances.get(fromUserId);
    const recipientBalance = balances.get(toUserId);
    if (!Number.isSafeInteger(senderBalance - amount)) {
      await client.query("ROLLBACK");
      return { success: false, reason: "invalid_amount", balance: senderBalance };
    }
    if (senderBalance < amount) {
      await client.query("ROLLBACK");
      return { success: false, reason: "insufficient_funds", balance: senderBalance };
    }
    const newSenderBalance = senderBalance - amount;
    const newRecipientBalance = recipientBalance + amount;
    if (!Number.isSafeInteger(newRecipientBalance)) {
      await client.query("ROLLBACK");
      return { success: false, reason: "invalid_amount", balance: senderBalance };
    }

    await client.query(
      `INSERT INTO economy_transactions
       (guild_id, user_id, amount, balance_after, transaction_type, idempotency_key, metadata)
       VALUES
       ($1, $2, $3, $4, 'transfer_sent', $5, $7::jsonb),
       ($1, $6, $8, $9, 'transfer_received', $10, $7::jsonb)`,
      [guildId, fromUserId, -amount, newSenderBalance, idempotencyKey,
       toUserId, JSON.stringify({ fromUserId, toUserId }), amount,
       newRecipientBalance, `received:${idempotencyKey}`]
    );
    await client.query(
      `UPDATE economy_wallets
       SET balance = CASE WHEN user_id = $2 THEN $3 ELSE $4 END,
           lifetime_spent = lifetime_spent + CASE WHEN user_id = $2 THEN $5 ELSE 0 END,
           lifetime_earned = lifetime_earned + CASE WHEN user_id = $6 THEN $5 ELSE 0 END,
           updated_at = NOW()
       WHERE guild_id = $1 AND user_id = ANY($7::varchar[])`,
      [guildId, fromUserId, newSenderBalance, newRecipientBalance, amount, toUserId, userIds]
    );
    await client.query("COMMIT");
    return { success: true, duplicate: false, senderBalance: newSenderBalance, recipientBalance: newRecipientBalance };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
