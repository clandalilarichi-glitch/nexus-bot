import { pool } from "./database.js";

const ECONOMY_RPG_SCHEMA = `
  CREATE TABLE IF NOT EXISTS economy_rpg_schema_version (
    version INTEGER PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  -- Identidad económica global: el mismo usuario conserva progreso entre servidores.
  CREATE TABLE IF NOT EXISTS economy_profiles (
    user_id VARCHAR(20) PRIMARY KEY CHECK (user_id ~ '^[0-9]{17,20}$'),
    level INTEGER NOT NULL DEFAULT 1 CHECK (level >= 1),
    xp BIGINT NOT NULL DEFAULT 0 CHECK (xp >= 0),
    reputation BIGINT NOT NULL DEFAULT 0,
    total_messages BIGINT NOT NULL DEFAULT 0 CHECK (total_messages >= 0),
    total_voice_minutes BIGINT NOT NULL DEFAULT 0 CHECK (total_voice_minutes >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS economy_global_wallets (
    user_id VARCHAR(20) PRIMARY KEY REFERENCES economy_profiles(user_id) ON DELETE CASCADE,
    balance BIGINT NOT NULL DEFAULT 0 CHECK (balance >= 0),
    lifetime_earned BIGINT NOT NULL DEFAULT 0 CHECK (lifetime_earned >= 0),
    lifetime_spent BIGINT NOT NULL DEFAULT 0 CHECK (lifetime_spent >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS economy_bank_accounts (
    user_id VARCHAR(20) PRIMARY KEY REFERENCES economy_profiles(user_id) ON DELETE CASCADE,
    balance BIGINT NOT NULL DEFAULT 0 CHECK (balance >= 0),
    capacity BIGINT NOT NULL DEFAULT 100000 CHECK (capacity >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS economy_global_transactions (
    id BIGSERIAL PRIMARY KEY,
    user_id VARCHAR(20) NOT NULL REFERENCES economy_profiles(user_id) ON DELETE CASCADE,
    amount BIGINT NOT NULL CHECK (amount <> 0),
    balance_after BIGINT NOT NULL CHECK (balance_after >= 0),
    transaction_type VARCHAR(48) NOT NULL,
    source_guild_id VARCHAR(20),
    idempotency_key VARCHAR(180),
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_economy_global_tx_idempotency
    ON economy_global_transactions(user_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_economy_global_tx_history
    ON economy_global_transactions(user_id, created_at DESC, id DESC);

  CREATE TABLE IF NOT EXISTS economy_global_cooldowns (
    user_id VARCHAR(20) NOT NULL REFERENCES economy_profiles(user_id) ON DELETE CASCADE,
    activity_key VARCHAR(64) NOT NULL,
    last_used_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    PRIMARY KEY (user_id, activity_key)
  );
  CREATE INDEX IF NOT EXISTS idx_economy_global_cooldowns_expiry
    ON economy_global_cooldowns(expires_at);

  -- Catálogo de objetos compartido por todos los servidores.
  CREATE TABLE IF NOT EXISTS economy_items (
    item_key VARCHAR(80) PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    description VARCHAR(500) NOT NULL DEFAULT '',
    item_type VARCHAR(32) NOT NULL CHECK (item_type IN
      ('material','fish','ore','wood','tool','bait','consumable','egg','pet','recipe','treasure','furniture','collectible','other')),
    rarity VARCHAR(24) NOT NULL DEFAULT 'common',
    stackable BOOLEAN NOT NULL DEFAULT TRUE,
    max_stack BIGINT NOT NULL DEFAULT 999 CHECK (max_stack > 0),
    base_value BIGINT NOT NULL DEFAULT 0 CHECK (base_value >= 0),
    sellable BOOLEAN NOT NULL DEFAULT TRUE,
    tradable BOOLEAN NOT NULL DEFAULT TRUE,
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS economy_global_inventory (
    user_id VARCHAR(20) NOT NULL REFERENCES economy_profiles(user_id) ON DELETE CASCADE,
    item_key VARCHAR(80) NOT NULL REFERENCES economy_items(item_key),
    quantity BIGINT NOT NULL DEFAULT 0 CHECK (quantity >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, item_key)
  );
  CREATE INDEX IF NOT EXISTS idx_economy_global_inventory_item ON economy_inventory(item_key);

  CREATE TABLE IF NOT EXISTS economy_item_instances (
    instance_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id VARCHAR(20) NOT NULL REFERENCES economy_profiles(user_id) ON DELETE CASCADE,
    item_key VARCHAR(80) NOT NULL REFERENCES economy_items(item_key),
    durability INTEGER,
    max_durability INTEGER,
    upgrade_level INTEGER NOT NULL DEFAULT 0 CHECK (upgrade_level >= 0),
    equipped_slot VARCHAR(32),
    custom_data JSONB NOT NULL DEFAULT '{}'::JSONB,
    acquired_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (durability IS NULL OR durability >= 0),
    CHECK (max_durability IS NULL OR max_durability >= 0)
  );
  CREATE INDEX IF NOT EXISTS idx_economy_item_instances_owner ON economy_item_instances(user_id, item_key);

  -- Zonas y actividades de recolección / exploración.
  CREATE TABLE IF NOT EXISTS economy_locations (
    location_key VARCHAR(80) PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    description VARCHAR(500) NOT NULL DEFAULT '',
    activity_type VARCHAR(32) NOT NULL CHECK (activity_type IN ('fishing','mining','foraging','woodcutting','exploration','hunting','other')),
    required_level INTEGER NOT NULL DEFAULT 1 CHECK (required_level >= 1),
    energy_cost INTEGER NOT NULL DEFAULT 0 CHECK (energy_cost >= 0),
    cooldown_seconds INTEGER NOT NULL DEFAULT 60 CHECK (cooldown_seconds >= 0),
    active BOOLEAN NOT NULL DEFAULT TRUE,
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB
  );

  CREATE TABLE IF NOT EXISTS economy_user_locations (
    user_id VARCHAR(20) NOT NULL REFERENCES economy_profiles(user_id) ON DELETE CASCADE,
    location_key VARCHAR(80) NOT NULL REFERENCES economy_locations(location_key) ON DELETE CASCADE,
    unlocked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, location_key)
  );

  CREATE TABLE IF NOT EXISTS economy_loot_tables (
    id BIGSERIAL PRIMARY KEY,
    location_key VARCHAR(80) NOT NULL REFERENCES economy_locations(location_key) ON DELETE CASCADE,
    item_key VARCHAR(80) NOT NULL REFERENCES economy_items(item_key),
    min_quantity INTEGER NOT NULL DEFAULT 1 CHECK (min_quantity > 0),
    max_quantity INTEGER NOT NULL DEFAULT 1 CHECK (max_quantity >= min_quantity),
    drop_weight INTEGER NOT NULL DEFAULT 1 CHECK (drop_weight > 0),
    required_tool_key VARCHAR(80),
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    UNIQUE (location_key, item_key)
  );

  -- Fabricación y mejora de objetos.
  CREATE TABLE IF NOT EXISTS economy_recipes (
    recipe_key VARCHAR(80) PRIMARY KEY,
    output_item_key VARCHAR(80) NOT NULL REFERENCES economy_items(item_key),
    output_quantity INTEGER NOT NULL DEFAULT 1 CHECK (output_quantity > 0),
    required_level INTEGER NOT NULL DEFAULT 1 CHECK (required_level >= 1),
    duration_seconds INTEGER NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0),
    active BOOLEAN NOT NULL DEFAULT TRUE,
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB
  );

  CREATE TABLE IF NOT EXISTS economy_recipe_ingredients (
    recipe_key VARCHAR(80) NOT NULL REFERENCES economy_recipes(recipe_key) ON DELETE CASCADE,
    item_key VARCHAR(80) NOT NULL REFERENCES economy_items(item_key),
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (recipe_key, item_key)
  );

  -- Profesiones y empleo RPG.
  CREATE TABLE IF NOT EXISTS economy_professions (
    profession_key VARCHAR(80) PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    description VARCHAR(500) NOT NULL DEFAULT '',
    max_level INTEGER NOT NULL DEFAULT 100 CHECK (max_level >= 1),
    active BOOLEAN NOT NULL DEFAULT TRUE,
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB
  );

  CREATE TABLE IF NOT EXISTS economy_user_professions (
    user_id VARCHAR(20) NOT NULL REFERENCES economy_profiles(user_id) ON DELETE CASCADE,
    profession_key VARCHAR(80) NOT NULL REFERENCES economy_professions(profession_key),
    profession_level INTEGER NOT NULL DEFAULT 1 CHECK (profession_level >= 1),
    xp BIGINT NOT NULL DEFAULT 0 CHECK (xp >= 0),
    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_worked_at TIMESTAMPTZ,
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    PRIMARY KEY (user_id, profession_key)
  );

  -- Mascotas, huevos e incubación.
  CREATE TABLE IF NOT EXISTS economy_pet_species (
    species_key VARCHAR(80) PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    rarity VARCHAR(24) NOT NULL DEFAULT 'common',
    hatch_seconds INTEGER NOT NULL DEFAULT 0 CHECK (hatch_seconds >= 0),
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    active BOOLEAN NOT NULL DEFAULT TRUE
  );

  CREATE TABLE IF NOT EXISTS economy_pets (
    pet_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id VARCHAR(20) NOT NULL REFERENCES economy_profiles(user_id) ON DELETE CASCADE,
    species_key VARCHAR(80) NOT NULL REFERENCES economy_pet_species(species_key),
    nickname VARCHAR(80),
    level INTEGER NOT NULL DEFAULT 1 CHECK (level >= 1),
    xp BIGINT NOT NULL DEFAULT 0 CHECK (xp >= 0),
    happiness INTEGER NOT NULL DEFAULT 100 CHECK (happiness BETWEEN 0 AND 100),
    hunger INTEGER NOT NULL DEFAULT 0 CHECK (hunger BETWEEN 0 AND 100),
    active BOOLEAN NOT NULL DEFAULT FALSE,
    acquired_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_cared_at TIMESTAMPTZ,
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_economy_one_active_pet
    ON economy_pets(owner_id) WHERE active = TRUE;
  CREATE INDEX IF NOT EXISTS idx_economy_pets_owner ON economy_pets(owner_id);

  CREATE TABLE IF NOT EXISTS economy_eggs (
    egg_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id VARCHAR(20) NOT NULL REFERENCES economy_profiles(user_id) ON DELETE CASCADE,
    egg_item_key VARCHAR(80) NOT NULL REFERENCES economy_items(item_key),
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    hatches_at TIMESTAMPTZ NOT NULL,
    hatched_at TIMESTAMPTZ,
    result_pet_id UUID REFERENCES economy_pets(pet_id),
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB
  );

  -- Misiones y desafíos programables.
  CREATE TABLE IF NOT EXISTS economy_missions (
    mission_key VARCHAR(100) PRIMARY KEY,
    title VARCHAR(160) NOT NULL,
    description VARCHAR(500) NOT NULL DEFAULT '',
    mission_type VARCHAR(32) NOT NULL CHECK (mission_type IN ('daily','weekly','event','achievement','story')),
    objective_type VARCHAR(64) NOT NULL,
    target BIGINT NOT NULL CHECK (target > 0),
    reward_coins BIGINT NOT NULL DEFAULT 0 CHECK (reward_coins >= 0),
    reward_xp BIGINT NOT NULL DEFAULT 0 CHECK (reward_xp >= 0),
    reward_items JSONB NOT NULL DEFAULT '[]'::JSONB,
    starts_at TIMESTAMPTZ,
    ends_at TIMESTAMPTZ,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB
  );

  CREATE TABLE IF NOT EXISTS economy_user_missions (
    user_id VARCHAR(20) NOT NULL REFERENCES economy_profiles(user_id) ON DELETE CASCADE,
    mission_key VARCHAR(100) NOT NULL REFERENCES economy_missions(mission_key) ON DELETE CASCADE,
    cycle_key VARCHAR(40) NOT NULL DEFAULT 'once',
    progress BIGINT NOT NULL DEFAULT 0 CHECK (progress >= 0),
    completed_at TIMESTAMPTZ,
    claimed_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, mission_key, cycle_key)
  );
  CREATE INDEX IF NOT EXISTS idx_economy_user_missions_active
    ON economy_user_missions(user_id, completed_at, claimed_at);

  -- Mercado entre jugadores con reserva/escrow y pujas.
  CREATE TABLE IF NOT EXISTS economy_market_listings (
    listing_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    seller_id VARCHAR(20) NOT NULL REFERENCES economy_profiles(user_id),
    item_key VARCHAR(80) NOT NULL REFERENCES economy_items(item_key),
    quantity BIGINT NOT NULL CHECK (quantity > 0),
    unit_price BIGINT NOT NULL CHECK (unit_price > 0),
    status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','sold','cancelled','expired')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ,
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB
  );
  CREATE INDEX IF NOT EXISTS idx_economy_market_active
    ON economy_market_listings(status, created_at DESC);

  CREATE TABLE IF NOT EXISTS economy_market_bids (
    bid_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    listing_id UUID NOT NULL REFERENCES economy_market_listings(listing_id) ON DELETE CASCADE,
    bidder_id VARCHAR(20) NOT NULL REFERENCES economy_profiles(user_id),
    amount BIGINT NOT NULL CHECK (amount > 0),
    status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','accepted','outbid','refunded','cancelled')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  -- Clubs y recursos compartidos.
  CREATE TABLE IF NOT EXISTS economy_clubs (
    club_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(80) NOT NULL UNIQUE,
    owner_id VARCHAR(20) NOT NULL REFERENCES economy_profiles(user_id),
    description VARCHAR(500) NOT NULL DEFAULT '',
    level INTEGER NOT NULL DEFAULT 1 CHECK (level >= 1),
    xp BIGINT NOT NULL DEFAULT 0 CHECK (xp >= 0),
    bank_balance BIGINT NOT NULL DEFAULT 0 CHECK (bank_balance >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB
  );

  CREATE TABLE IF NOT EXISTS economy_club_members (
    club_id UUID NOT NULL REFERENCES economy_clubs(club_id) ON DELETE CASCADE,
    user_id VARCHAR(20) NOT NULL REFERENCES economy_profiles(user_id) ON DELETE CASCADE,
    role_key VARCHAR(32) NOT NULL DEFAULT 'member',
    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (club_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_economy_club_members_user ON economy_club_members(user_id);

  CREATE TABLE IF NOT EXISTS economy_club_storage (
    club_id UUID NOT NULL REFERENCES economy_clubs(club_id) ON DELETE CASCADE,
    item_key VARCHAR(80) NOT NULL REFERENCES economy_items(item_key),
    quantity BIGINT NOT NULL DEFAULT 0 CHECK (quantity >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (club_id, item_key)
  );

  CREATE TABLE IF NOT EXISTS economy_club_upgrades (
    club_id UUID NOT NULL REFERENCES economy_clubs(club_id) ON DELETE CASCADE,
    upgrade_key VARCHAR(80) NOT NULL,
    level INTEGER NOT NULL DEFAULT 1 CHECK (level >= 1),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (club_id, upgrade_key)
  );

  -- Recolectores automáticos (gólems) con límites y mantenimiento.
  CREATE TABLE IF NOT EXISTS economy_golems (
    golem_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id VARCHAR(20) NOT NULL REFERENCES economy_profiles(user_id) ON DELETE CASCADE,
    location_key VARCHAR(80) NOT NULL REFERENCES economy_locations(location_key),
    name VARCHAR(80) NOT NULL,
    level INTEGER NOT NULL DEFAULT 1 CHECK (level >= 1),
    active BOOLEAN NOT NULL DEFAULT TRUE,
    last_collected_at TIMESTAMPTZ,
    maintenance_due_at TIMESTAMPTZ,
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  -- Configuración local del servidor; no almacena saldos personales locales.
  CREATE TABLE IF NOT EXISTS economy_guild_settings (
    guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    currency_name VARCHAR(30) NOT NULL DEFAULT 'monedas',
    currency_emoji VARCHAR(20) NOT NULL DEFAULT '🪙',
    settings JSONB NOT NULL DEFAULT '{}'::JSONB,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS economy_guild_shop_items (
    guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    item_key VARCHAR(80) NOT NULL REFERENCES economy_items(item_key),
    price BIGINT NOT NULL CHECK (price > 0),
    stock BIGINT CHECK (stock IS NULL OR stock >= 0),
    active BOOLEAN NOT NULL DEFAULT TRUE,
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (guild_id, item_key)
  );

  CREATE TABLE IF NOT EXISTS economy_guild_role_salaries (
    guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    role_id VARCHAR(20) NOT NULL,
    amount BIGINT NOT NULL CHECK (amount > 0),
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (guild_id, role_id)
  );

  CREATE TABLE IF NOT EXISTS economy_guild_activity_rewards (
    guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    activity_key VARCHAR(64) NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    reward BIGINT NOT NULL DEFAULT 0 CHECK (reward >= 0),
    cooldown_seconds INTEGER NOT NULL DEFAULT 0 CHECK (cooldown_seconds >= 0),
    daily_limit BIGINT NOT NULL DEFAULT 0 CHECK (daily_limit >= 0),
    settings JSONB NOT NULL DEFAULT '{}'::JSONB,
    PRIMARY KEY (guild_id, activity_key)
  );

  CREATE TABLE IF NOT EXISTS economy_guild_events (
    event_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    event_key VARCHAR(100) NOT NULL,
    title VARCHAR(160) NOT NULL,
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ,
    rewards JSONB NOT NULL DEFAULT '{}'::JSONB,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (guild_id, event_key)
  );

  CREATE TABLE IF NOT EXISTS economy_audit_log (
    id BIGSERIAL PRIMARY KEY,
    actor_user_id VARCHAR(20),
    target_user_id VARCHAR(20),
    guild_id VARCHAR(20),
    action_key VARCHAR(64) NOT NULL,
    details JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_economy_audit_created ON economy_audit_log(created_at DESC);

  INSERT INTO economy_rpg_schema_version(version)
  VALUES (1)
  ON CONFLICT (version) DO NOTHING;
`;

export async function initializeEconomyRpgDatabase() {
  await pool.query(ECONOMY_RPG_SCHEMA);
  console.log("[ECONOMÍA RPG] Esquema global preparado.");
}
