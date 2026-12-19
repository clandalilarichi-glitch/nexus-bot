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
    energy INTEGER NOT NULL DEFAULT 100 CHECK (energy >= 0),
    max_energy INTEGER NOT NULL DEFAULT 100 CHECK (max_energy >= 1),
    energy_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    total_messages BIGINT NOT NULL DEFAULT 0 CHECK (total_messages >= 0),
    total_voice_minutes BIGINT NOT NULL DEFAULT 0 CHECK (total_voice_minutes >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  ALTER TABLE economy_profiles ADD COLUMN IF NOT EXISTS energy INTEGER NOT NULL DEFAULT 100;
  ALTER TABLE economy_profiles ADD COLUMN IF NOT EXISTS max_energy INTEGER NOT NULL DEFAULT 100;
  ALTER TABLE economy_profiles ADD COLUMN IF NOT EXISTS energy_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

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
    activity_key VARCHAR(128) NOT NULL,
    last_used_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    PRIMARY KEY (user_id, activity_key)
  );
  ALTER TABLE economy_global_cooldowns ALTER COLUMN activity_key TYPE VARCHAR(128);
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
  CREATE INDEX IF NOT EXISTS idx_economy_global_inventory_item ON economy_global_inventory(item_key);

  -- Cofre personal global y registro idempotente de operaciones de objetos.
  CREATE TABLE IF NOT EXISTS economy_personal_chests (
    user_id VARCHAR(20) PRIMARY KEY REFERENCES economy_profiles(user_id) ON DELETE CASCADE,
    capacity BIGINT NOT NULL DEFAULT 5000 CHECK (capacity >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE TABLE IF NOT EXISTS economy_personal_chest_items (
    user_id VARCHAR(20) NOT NULL REFERENCES economy_personal_chests(user_id) ON DELETE CASCADE,
    item_key VARCHAR(80) NOT NULL REFERENCES economy_items(item_key),
    quantity BIGINT NOT NULL DEFAULT 0 CHECK (quantity >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id,item_key)
  );
  CREATE INDEX IF NOT EXISTS idx_economy_personal_chest_items_item ON economy_personal_chest_items(item_key);
  CREATE TABLE IF NOT EXISTS economy_item_action_log (
    interaction_id VARCHAR(32) PRIMARY KEY,
    user_id VARCHAR(20) NOT NULL REFERENCES economy_profiles(user_id) ON DELETE CASCADE,
    target_user_id VARCHAR(20),
    item_key VARCHAR(80) NOT NULL REFERENCES economy_items(item_key),
    action_key VARCHAR(24) NOT NULL CHECK (action_key IN ('use','gift','gift_tool','deposit','withdraw')),
    quantity BIGINT NOT NULL DEFAULT 1 CHECK (quantity > 0),
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS economy_item_instances (
    instance_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id VARCHAR(20) NOT NULL REFERENCES economy_profiles(user_id) ON DELETE CASCADE,
    item_key VARCHAR(80) NOT NULL REFERENCES economy_items(item_key),
    durability INTEGER,
    max_durability INTEGER,
    upgrade_level INTEGER NOT NULL DEFAULT 0 CHECK (upgrade_level >= 0),
    equipped_slot VARCHAR(32),
    custom_data JSONB NOT NULL DEFAULT '{}'::JSONB,
    market_listing_id UUID,
    acquired_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (durability IS NULL OR durability >= 0),
    CHECK (max_durability IS NULL OR max_durability >= 0)
  );
  CREATE INDEX IF NOT EXISTS idx_economy_item_instances_owner ON economy_item_instances(user_id, item_key);
  ALTER TABLE economy_item_instances ADD COLUMN IF NOT EXISTS market_listing_id UUID;
  CREATE INDEX IF NOT EXISTS idx_economy_item_instances_market_listing ON economy_item_instances(market_listing_id) WHERE market_listing_id IS NOT NULL;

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

  CREATE TABLE IF NOT EXISTS economy_bosses (
    boss_key VARCHAR(80) PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    description VARCHAR(500) NOT NULL DEFAULT '',
    required_level INTEGER NOT NULL DEFAULT 1 CHECK (required_level >= 1),
    max_hp BIGINT NOT NULL CHECK (max_hp > 0),
    attack_min INTEGER NOT NULL DEFAULT 0 CHECK (attack_min >= 0),
    attack_max INTEGER NOT NULL DEFAULT 0 CHECK (attack_max >= attack_min),
    energy_cost INTEGER NOT NULL DEFAULT 0 CHECK (energy_cost >= 0),
    cooldown_seconds INTEGER NOT NULL DEFAULT 0 CHECK (cooldown_seconds >= 0),
    reward_coins BIGINT NOT NULL DEFAULT 0 CHECK (reward_coins >= 0),
    reward_xp BIGINT NOT NULL DEFAULT 0 CHECK (reward_xp >= 0),
    reward_items JSONB NOT NULL DEFAULT '[]'::JSONB,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS economy_lottery_rounds (
    round_id BIGSERIAL PRIMARY KEY,
    status VARCHAR(16) NOT NULL DEFAULT 'open' CHECK (status IN ('open','drawn')),
    pot BIGINT NOT NULL DEFAULT 0 CHECK (pot >= 0),
    ticket_price BIGINT NOT NULL DEFAULT 100 CHECK (ticket_price > 0),
    ticket_count INTEGER NOT NULL DEFAULT 0 CHECK (ticket_count >= 0),
    starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    closes_at TIMESTAMPTZ NOT NULL,
    winner_user_id VARCHAR(20) REFERENCES economy_profiles(user_id),
    winning_ticket_id BIGINT,
    drawn_at TIMESTAMPTZ
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_economy_lottery_one_open_round
    ON economy_lottery_rounds(status) WHERE status='open';
  CREATE TABLE IF NOT EXISTS economy_lottery_tickets (
    ticket_id BIGSERIAL PRIMARY KEY,
    round_id BIGINT NOT NULL REFERENCES economy_lottery_rounds(round_id) ON DELETE CASCADE,
    user_id VARCHAR(20) NOT NULL REFERENCES economy_profiles(user_id) ON DELETE CASCADE,
    price_paid BIGINT NOT NULL CHECK (price_paid > 0),
    purchased_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_economy_lottery_tickets_round
    ON economy_lottery_tickets(round_id,ticket_id);
  CREATE INDEX IF NOT EXISTS idx_economy_lottery_tickets_user
    ON economy_lottery_tickets(round_id,user_id);
  
  CREATE TABLE IF NOT EXISTS economy_races (
    race_key VARCHAR(80) PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    description VARCHAR(500) NOT NULL DEFAULT '',
    required_level INTEGER NOT NULL DEFAULT 1 CHECK (required_level >= 1),
    energy_cost INTEGER NOT NULL DEFAULT 0 CHECK (energy_cost >= 0),
    cooldown_seconds INTEGER NOT NULL DEFAULT 0 CHECK (cooldown_seconds >= 0),
    entry_fee BIGINT NOT NULL DEFAULT 0 CHECK (entry_fee >= 0),
    reward_coins BIGINT NOT NULL DEFAULT 0 CHECK (reward_coins >= 0),
    reward_xp BIGINT NOT NULL DEFAULT 0 CHECK (reward_xp >= 0),
    reward_items JSONB NOT NULL DEFAULT '[]'::JSONB,
    pet_bonus_percent INTEGER NOT NULL DEFAULT 0 CHECK (pet_bonus_percent BETWEEN 0 AND 100),
    active BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE TABLE IF NOT EXISTS economy_race_runs (
    interaction_id VARCHAR(32) PRIMARY KEY,
    user_id VARCHAR(20) NOT NULL REFERENCES economy_profiles(user_id) ON DELETE CASCADE,
    race_key VARCHAR(80) NOT NULL REFERENCES economy_races(race_key),
    result_score BIGINT NOT NULL CHECK (result_score >= 0),
    won BOOLEAN NOT NULL,
    entry_fee BIGINT NOT NULL DEFAULT 0,
    reward_coins BIGINT NOT NULL DEFAULT 0,
    reward_xp BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_economy_race_runs_user ON economy_race_runs(user_id,created_at DESC);

  CREATE TABLE IF NOT EXISTS economy_boss_fights (
    interaction_id VARCHAR(32) PRIMARY KEY,
    user_id VARCHAR(20) NOT NULL REFERENCES economy_profiles(user_id) ON DELETE CASCADE,
    boss_key VARCHAR(80) NOT NULL REFERENCES economy_bosses(boss_key),
    victory BOOLEAN NOT NULL,
    rounds INTEGER NOT NULL DEFAULT 0,
    reward_coins BIGINT NOT NULL DEFAULT 0,
    reward_xp BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_economy_boss_fights_user ON economy_boss_fights(user_id,created_at DESC);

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
  ALTER TABLE economy_user_professions ADD COLUMN IF NOT EXISTS shift_started_at TIMESTAMPTZ;

  CREATE TABLE IF NOT EXISTS economy_pet_settings (
    settings_key VARCHAR(32) PRIMARY KEY,
    settings JSONB NOT NULL DEFAULT '{}'::JSONB,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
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

  CREATE TABLE IF NOT EXISTS economy_pet_game_runs (
    interaction_id VARCHAR(32) PRIMARY KEY,
    user_id VARCHAR(20) NOT NULL REFERENCES economy_profiles(user_id) ON DELETE CASCADE,
    pet_id UUID NOT NULL REFERENCES economy_pets(pet_id) ON DELETE CASCADE,
    game_key VARCHAR(24) NOT NULL CHECK (game_key IN ('fetch','treasure')),
    required_item_key VARCHAR(80) NOT NULL REFERENCES economy_items(item_key),
    reward_item_key VARCHAR(80) NOT NULL REFERENCES economy_items(item_key),
    pet_xp INTEGER NOT NULL CHECK (pet_xp > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_economy_pet_game_runs_user
    ON economy_pet_game_runs(user_id,created_at DESC);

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

  CREATE TABLE IF NOT EXISTS economy_user_titles (
    user_id VARCHAR(20) NOT NULL REFERENCES economy_profiles(user_id) ON DELETE CASCADE,
    title_key VARCHAR(100) NOT NULL,
    title VARCHAR(120) NOT NULL,
    source_mission_key VARCHAR(100) REFERENCES economy_missions(mission_key) ON DELETE SET NULL,
    unlocked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id,title_key)
  );
  CREATE INDEX IF NOT EXISTS idx_economy_user_titles_user ON economy_user_titles(user_id,unlocked_at DESC);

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
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    instance_id UUID REFERENCES economy_item_instances(instance_id) ON DELETE SET NULL
  );
  ALTER TABLE economy_market_listings ADD COLUMN IF NOT EXISTS instance_id UUID REFERENCES economy_item_instances(instance_id) ON DELETE SET NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_economy_market_instance_listing ON economy_market_listings(instance_id) WHERE instance_id IS NOT NULL AND status='active';
  CREATE INDEX IF NOT EXISTS idx_economy_market_active
    ON economy_market_listings(status, created_at DESC);

  CREATE TABLE IF NOT EXISTS economy_market_stalls (
    owner_id VARCHAR(20) PRIMARY KEY REFERENCES economy_profiles(user_id) ON DELETE CASCADE,
    stall_name VARCHAR(60) NOT NULL,
    description VARCHAR(240) NOT NULL DEFAULT '',
    level INTEGER NOT NULL DEFAULT 1 CHECK (level BETWEEN 1 AND 10),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_economy_market_stall_name_ci
    ON economy_market_stalls(LOWER(stall_name));

  CREATE TABLE IF NOT EXISTS economy_market_bids (
    bid_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    listing_id UUID NOT NULL REFERENCES economy_market_listings(listing_id) ON DELETE CASCADE,
    bidder_id VARCHAR(20) NOT NULL REFERENCES economy_profiles(user_id),
    amount BIGINT NOT NULL CHECK (amount > 0),
    status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','accepted','outbid','refunded','cancelled')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_economy_market_one_active_bid
    ON economy_market_bids(listing_id) WHERE status='active';

  CREATE TABLE IF NOT EXISTS economy_market_history (
    history_id BIGSERIAL PRIMARY KEY,
    listing_id UUID,
    actor_id VARCHAR(20) NOT NULL REFERENCES economy_profiles(user_id),
    counterparty_id VARCHAR(20) REFERENCES economy_profiles(user_id),
    item_key VARCHAR(80) NOT NULL,
    event_type VARCHAR(24) NOT NULL CHECK (event_type IN ('listed','purchased','cancelled','expired')),
    quantity BIGINT NOT NULL CHECK (quantity > 0),
    total_price BIGINT NOT NULL DEFAULT 0 CHECK (total_price >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB
  );
  CREATE INDEX IF NOT EXISTS idx_economy_market_history_actor
    ON economy_market_history(actor_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_economy_market_history_listing
    ON economy_market_history(listing_id, created_at DESC);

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

  ALTER TABLE economy_clubs ADD COLUMN IF NOT EXISTS created_guild_id VARCHAR(20);
  ALTER TABLE economy_clubs ADD COLUMN IF NOT EXISTS settings_snapshot JSONB NOT NULL DEFAULT '{}'::JSONB;

  CREATE TABLE IF NOT EXISTS economy_club_members (
    club_id UUID NOT NULL REFERENCES economy_clubs(club_id) ON DELETE CASCADE,
    user_id VARCHAR(20) NOT NULL REFERENCES economy_profiles(user_id) ON DELETE CASCADE,
    role_key VARCHAR(32) NOT NULL DEFAULT 'member',
    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (club_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_economy_club_members_user ON economy_club_members(user_id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_economy_club_members_one_club ON economy_club_members(user_id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_economy_clubs_name_ci ON economy_clubs(LOWER(name));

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
  ALTER TABLE economy_golems ADD COLUMN IF NOT EXISTS club_id UUID REFERENCES economy_clubs(club_id) ON DELETE SET NULL;
  ALTER TABLE economy_golems ADD COLUMN IF NOT EXISTS settings_snapshot JSONB NOT NULL DEFAULT '{}'::JSONB;
  ALTER TABLE economy_golems ADD COLUMN IF NOT EXISTS created_guild_id VARCHAR(20);
  CREATE INDEX IF NOT EXISTS idx_economy_golems_owner ON economy_golems(owner_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_economy_golems_club ON economy_golems(club_id) WHERE club_id IS NOT NULL;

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


  INSERT INTO economy_items (item_key,name,description,item_type,rarity,base_value)
  VALUES
    ('fish_sardine','Sardina','Un pez pequeño y común del río.','fish','common',8),
    ('fish_trout','Trucha','Una captura ágil y apreciada.','fish','uncommon',22),
    ('fish_golden','Pez dorado','Una captura brillante y poco frecuente.','fish','rare',90),
    ('bait_worm','Gusano','Cebo sencillo para pescar.','bait','common',2),
    ('ore_copper','Mineral de cobre','Un mineral común extraído de las vetas superficiales.','ore','common',12),
    ('ore_iron','Mineral de hierro','Metal resistente encontrado en galerías profundas.','ore','uncommon',28),
    ('ore_crystal','Cristal azul','Un cristal poco frecuente con brillo propio.','ore','rare',100),
    ('explore_herb','Hierba silvestre','Una planta útil encontrada durante expediciones.','material','common',7),
    ('explore_relic','Fragmento de reliquia','Un fragmento antiguo de origen desconocido.','treasure','uncommon',45),
    ('explore_amulet','Amuleto antiguo','Un hallazgo excepcional de una expedición.','treasure','epic',180),
    ('wood_oak','Madera de roble','Madera resistente obtenida de robles de la arboleda.','wood','common',14),
    ('wood_pine','Madera de pino','Madera ligera y aromática.','wood','uncommon',24),
    ('wood_ancient','Madera ancestral','Una madera muy rara de árboles centenarios.','wood','rare',110),
    ('fish_silver_carp','Carpa plateada','Un pez resistente de aguas profundas.','fish','uncommon',38),
    ('fish_moon_eel','Anguila lunar','Una captura extraña que brilla bajo la luna.','fish','epic',165),
    ('fish_abyssal','Pez abisal','Una especie extraordinariamente difícil de encontrar.','fish','legendary',420),
    ('ore_silver','Mineral de plata','Una veta de plata hallada en galerías profundas.','ore','uncommon',52),
    ('ore_gold','Pepita de oro','Un metal valioso poco frecuente.','ore','rare',145),
    ('ore_obsidian','Obsidiana','Una roca volcánica muy resistente.','ore','epic',210),
    ('ore_mithril','Fragmento de mitril','Un metal legendario de enorme pureza.','ore','legendary',520),
    ('explore_fossil','Fósil antiguo','Un fósil parcialmente conservado.','treasure','uncommon',58),
    ('explore_compass','Brújula olvidada','Una brújula antigua que aún conserva su magia.','collectible','rare',155),
    ('explore_dragon_scale','Escama de dragón','Una escama extraordinaria de una criatura misteriosa.','treasure','legendary',560),
    ('wood_ebony','Madera de ébano','Una madera oscura, densa y muy resistente.','wood','uncommon',48),
    ('wood_redwood','Madera roja','Madera de árboles gigantes de gran calidad.','wood','rare',135),
    ('wood_worldtree','Madera del árbol mundo','Una madera mítica casi imposible de obtener.','wood','legendary',500),
    ('hunt_wolf_pelt','Piel de lobo','Una piel resistente obtenida durante una cacería.','material','common',35),
    ('hunt_boar_tusk','Colmillo de jabalí','Un colmillo duro y apreciado por artesanos.','material','uncommon',65),
    ('hunt_shadow_fang','Colmillo sombrío','Un raro trofeo de una criatura de las zonas más peligrosas.','treasure','epic',240)
  ON CONFLICT (item_key) DO NOTHING;

  INSERT INTO economy_items (item_key,name,description,item_type,rarity,base_value,stackable,max_stack,active,metadata)
  VALUES
    ('tool_wooden_rod','Caña de pesca sencilla','Una caña básica fabricada en el taller.','tool','common',45,FALSE,1,TRUE,'{"max_durability":30,"tool_category":"fishing"}'::jsonb),
    ('tool_wooden_pickaxe','Pico de madera reforzado','Un pico artesanal para trabajos mineros básicos.','tool','common',65,FALSE,1,TRUE,'{"max_durability":35,"tool_category":"mining"}'::jsonb),
    ('tool_wooden_axe','Hacha de madera reforzada','Un hacha artesanal para trabajos de tala.','tool','common',55,FALSE,1,TRUE,'{"max_durability":35,"tool_category":"woodcutting"}'::jsonb)
  ON CONFLICT (item_key) DO NOTHING;

  INSERT INTO economy_bosses
    (boss_key,name,description,required_level,max_hp,attack_min,attack_max,energy_cost,cooldown_seconds,reward_coins,reward_xp,reward_items,active)
  VALUES
    ('alpha_wolf','Lobo alfa','Un depredador que protege la pradera de caza.',3,140,8,16,20,21600,180,65,'[{"item_key":"hunt_wolf_pelt","quantity":2}]'::jsonb,TRUE),
    ('iron_boar','Jabalí acorazado','Una bestia resistente que habita en los claros profundos.',8,320,15,28,30,43200,420,140,'[{"item_key":"hunt_boar_tusk","quantity":2}]'::jsonb,TRUE),
    ('shadow_stalker','Acechador sombrío','Una criatura legendaria que aparece en las zonas más peligrosas.',15,650,25,42,45,86400,900,320,'[{"item_key":"hunt_shadow_fang","quantity":1}]'::jsonb,TRUE)
  ON CONFLICT (boss_key) DO NOTHING;

  INSERT INTO economy_locations (location_key,name,description,activity_type,required_level,energy_cost,cooldown_seconds,active,metadata)
  VALUES
    ('riverbank','Ribera tranquila','Una zona segura para aprender a pescar.','fishing',1,0,300,TRUE,'{}'::jsonb),
    ('copper_mine','Mina de cobre','Galerías iniciales con vetas de cobre y hierro.','mining',1,0,360,TRUE,'{}'::jsonb),
    ('whispering_forest','Bosque susurrante','Un bosque antiguo lleno de pequeños hallazgos.','exploration',1,0,420,TRUE,'{}'::jsonb),
    ('forest_grove','Arboleda del roble','Una arboleda tranquila con robles, pinos y árboles centenarios.','woodcutting',1,0,360,TRUE,'{}'::jsonb),
    ('silver_lake','Lago de plata','Un lago frío y profundo donde habitan peces poco comunes.','fishing',5,10,600,TRUE,'{"requires_location_key":"riverbank"}'::jsonb),
    ('moonlit_coast','Costa lunar','Una costa remota donde aparecen criaturas marinas excepcionales.','fishing',10,20,900,TRUE,'{"requires_location_key":"silver_lake"}'::jsonb),
    ('deep_iron_mine','Galería de hierro','Una mina profunda con vetas de metales valiosos.','mining',5,10,600,TRUE,'{"requires_location_key":"copper_mine"}'::jsonb),
    ('obsidian_depths','Profundidades de obsidiana','Cavernas volcánicas con minerales extremadamente raros.','mining',10,20,900,TRUE,'{"requires_location_key":"deep_iron_mine"}'::jsonb),
    ('ancient_ruins','Ruinas antiguas','Restos de una civilización perdida entre la vegetación.','exploration',5,10,600,TRUE,'{"requires_location_key":"whispering_forest"}'::jsonb),
    ('dragon_vale','Valle del dragón','Un valle remoto lleno de vestigios de criaturas legendarias.','exploration',10,20,900,TRUE,'{"requires_location_key":"ancient_ruins"}'::jsonb),
    ('redwood_grove','Arboleda roja','Un bosque de árboles gigantes y madera resistente.','woodcutting',5,10,600,TRUE,'{"requires_location_key":"forest_grove"}'::jsonb),
    ('worldtree_sanctuary','Santuario del árbol mundo','Un santuario protegido donde crecen árboles ancestrales.','woodcutting',10,20,900,TRUE,'{"requires_location_key":"redwood_grove"}'::jsonb),
    ('starter_hunting_grounds','Pradera de caza','Una pradera segura donde rastrear pequeñas criaturas.','hunting',1,10,900,TRUE,'{}'::jsonb)
  ON CONFLICT (location_key) DO UPDATE SET
    name=EXCLUDED.name,
    description=EXCLUDED.description,
    activity_type=EXCLUDED.activity_type,
    required_level=EXCLUDED.required_level,
    energy_cost=EXCLUDED.energy_cost,
    cooldown_seconds=EXCLUDED.cooldown_seconds,
    active=TRUE,
    metadata=EXCLUDED.metadata;

  UPDATE economy_locations
  SET metadata = metadata || '{"required_tool_key":"tool_wooden_rod"}'::jsonb
  WHERE location_key IN ('silver_lake','moonlit_coast');
  UPDATE economy_locations
  SET metadata = metadata || '{"required_tool_key":"tool_wooden_pickaxe"}'::jsonb
  WHERE location_key IN ('deep_iron_mine','obsidian_depths');
  UPDATE economy_locations
  SET metadata = metadata || '{"required_tool_key":"tool_wooden_axe"}'::jsonb
  WHERE location_key IN ('redwood_grove','worldtree_sanctuary');

  INSERT INTO economy_loot_tables (location_key,item_key,min_quantity,max_quantity,drop_weight)
  VALUES
    ('riverbank','fish_sardine',1,2,70),
    ('riverbank','fish_trout',1,1,25),
    ('riverbank','fish_golden',1,1,5),
    ('copper_mine','ore_copper',1,3,65),
    ('copper_mine','ore_iron',1,2,28),
    ('copper_mine','ore_crystal',1,1,7),
    ('whispering_forest','explore_herb',1,3,65),
    ('whispering_forest','explore_relic',1,1,28),
    ('whispering_forest','explore_amulet',1,1,7),
    ('forest_grove','wood_oak',1,3,68),
    ('forest_grove','wood_pine',1,2,27),
    ('forest_grove','wood_ancient',1,1,5),
    ('silver_lake','fish_silver_carp',1,2,70),
    ('silver_lake','fish_moon_eel',1,1,25),
    ('silver_lake','fish_abyssal',1,1,5),
    ('moonlit_coast','fish_moon_eel',1,2,75),
    ('moonlit_coast','fish_abyssal',1,1,25),
    ('deep_iron_mine','ore_silver',1,2,65),
    ('deep_iron_mine','ore_gold',1,1,28),
    ('deep_iron_mine','ore_obsidian',1,1,7),
    ('obsidian_depths','ore_gold',1,2,60),
    ('obsidian_depths','ore_obsidian',1,1,32),
    ('obsidian_depths','ore_mithril',1,1,8),
    ('ancient_ruins','explore_fossil',1,2,65),
    ('ancient_ruins','explore_compass',1,1,30),
    ('ancient_ruins','explore_dragon_scale',1,1,5),
    ('dragon_vale','explore_compass',1,2,70),
    ('dragon_vale','explore_dragon_scale',1,1,30),
    ('redwood_grove','wood_ebony',1,2,65),
    ('redwood_grove','wood_redwood',1,1,30),
    ('redwood_grove','wood_worldtree',1,1,5),
    ('worldtree_sanctuary','wood_redwood',1,2,70),
    ('worldtree_sanctuary','wood_worldtree',1,1,30),
    ('starter_hunting_grounds','hunt_wolf_pelt',1,2,65),
    ('starter_hunting_grounds','hunt_boar_tusk',1,1,30),
    ('starter_hunting_grounds','hunt_shadow_fang',1,1,5)
  ON CONFLICT (location_key,item_key) DO NOTHING;

  INSERT INTO economy_recipes (recipe_key,output_item_key,output_quantity,required_level,duration_seconds,active,metadata)
  VALUES
    ('wooden_fishing_rod','tool_wooden_rod',1,1,0,TRUE,'{"crafting_xp":12}'::jsonb),
    ('wooden_pickaxe','tool_wooden_pickaxe',1,2,0,TRUE,'{"crafting_xp":16}'::jsonb),
    ('wooden_axe','tool_wooden_axe',1,2,0,TRUE,'{"crafting_xp":14}'::jsonb)
  ON CONFLICT (recipe_key) DO NOTHING;

  INSERT INTO economy_recipe_ingredients (recipe_key,item_key,quantity)
  VALUES
    ('wooden_fishing_rod','wood_pine',3),
    ('wooden_fishing_rod','bait_worm',1),
    ('wooden_pickaxe','wood_oak',3),
    ('wooden_pickaxe','ore_copper',2),
    ('wooden_pickaxe','explore_herb',1),
    ('wooden_axe','wood_oak',3),
    ('wooden_axe','ore_copper',1)
  ON CONFLICT (recipe_key,item_key) DO NOTHING;


  INSERT INTO economy_items(item_key,name,description,item_type,rarity,stackable,max_stack,base_value,sellable,tradable,metadata)
  VALUES
    ('egg_mysterious','Huevo misterioso','Un huevo que puede incubar una mascota de distintas rarezas.','egg','rare',FALSE,1,500,FALSE,FALSE,'{"hatch_minutes":30}'::jsonb),
    ('pet_food','Comida para mascotas','Alimento nutritivo para cuidar a tus compañeros.','consumable','common',TRUE,99,15,TRUE,TRUE,'{"pet_food":true}'::jsonb)
  ON CONFLICT(item_key) DO NOTHING;

  INSERT INTO economy_pet_species(species_key,name,rarity,hatch_seconds,metadata,active)
  VALUES
    ('pet_fox','Zorrito','common',1800,'{"emoji":"🦊","weight":55}'::jsonb,TRUE),
    ('pet_owl','Búho','uncommon',1800,'{"emoji":"🦉","weight":27}'::jsonb,TRUE),
    ('pet_wolf','Lobo lunar','rare',1800,'{"emoji":"🐺","weight":13}'::jsonb,TRUE),
    ('pet_dragon','Dragón celestial','epic',1800,'{"emoji":"🐉","weight":4}'::jsonb,TRUE),
    ('pet_phoenix','Fénix','legendary',1800,'{"emoji":"🔥","weight":1}'::jsonb,TRUE)
  ON CONFLICT(species_key) DO NOTHING;

  INSERT INTO economy_rpg_schema_version(version)
  VALUES (1)
  ON CONFLICT (version) DO NOTHING;
`;

export async function initializeEconomyRpgDatabase() {
  await pool.query(ECONOMY_RPG_SCHEMA);
  const locations = await pool.query("SELECT COUNT(*)::INTEGER AS total FROM economy_locations WHERE active=TRUE");
  const activeLocations = Number(locations.rows[0]?.total || 0);
  if (activeLocations === 0) {
    throw new Error("La inicialización RPG terminó sin zonas activas. Revisa las semillas de economy_locations.");
  }
  console.log("[ECONOMÍA RPG] Esquema global preparado; zonas activas: " + activeLocations + ".");
}


function validateDiscordUserId(userId) {
  if (!/^\d{17,20}$/.test(String(userId))) {
    throw new TypeError("El usuario no tiene un ID de Discord válido.");
  }
}

export async function ensureGlobalEconomyProfile(userId) {
  validateDiscordUserId(userId);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "INSERT INTO economy_profiles (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING",
      [userId]
    );
    await client.query(
      "INSERT INTO economy_global_wallets (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING",
      [userId]
    );
    await client.query(
      "INSERT INTO economy_bank_accounts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING",
      [userId]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function getGlobalEconomyWallet(userId) {
  validateDiscordUserId(userId);
  await ensureGlobalEconomyProfile(userId);
  const result = await pool.query(
    `SELECT w.user_id, w.balance, w.lifetime_earned, w.lifetime_spent,
            b.balance AS bank_balance, b.capacity,
            p.level, p.xp, p.reputation
     FROM economy_global_wallets w
     JOIN economy_bank_accounts b USING (user_id)
     JOIN economy_profiles p USING (user_id)
     WHERE w.user_id = $1`,
    [userId]
  );
  const row = result.rows[0];
  return {
    ...row,
    balance: Number(row.balance),
    lifetime_earned: Number(row.lifetime_earned),
    lifetime_spent: Number(row.lifetime_spent),
    bank_balance: Number(row.bank_balance),
    capacity: Number(row.capacity),
    level: Number(row.level),
    xp: Number(row.xp),
    reputation: Number(row.reputation)
  };
}

export async function applyGlobalEconomyTransaction({
  userId, amount, transactionType, idempotencyKey = null,
  sourceGuildId = null, metadata = {}
}) {
  validateDiscordUserId(userId);
  if (!Number.isSafeInteger(amount) || amount === 0) throw new TypeError("La cantidad debe ser un entero seguro distinto de cero.");
  if (typeof transactionType !== "string" || !/^[a-z][a-z0-9_]{1,47}$/.test(transactionType)) {
    throw new TypeError("El tipo de transacción no es válido.");
  }
  if (idempotencyKey !== null && (typeof idempotencyKey !== "string" || idempotencyKey.length < 1 || idempotencyKey.length > 180)) {
    throw new TypeError("La clave de idempotencia no es válida.");
  }
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) throw new TypeError("Los metadatos deben ser un objeto.");

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO economy_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
    await client.query("INSERT INTO economy_global_wallets (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
    const wallet = await client.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE", [userId]);
    if (idempotencyKey) {
      const duplicate = await client.query(
        "SELECT id, amount, balance_after FROM economy_global_transactions WHERE user_id=$1 AND idempotency_key=$2",
        [userId, idempotencyKey]
      );
      if (duplicate.rowCount) {
        await client.query("COMMIT");
        return { success: true, duplicate: true, balance: Number(duplicate.rows[0].balance_after), transactionId: Number(duplicate.rows[0].id) };
      }
    }
    const current = Number(wallet.rows[0].balance);
    const next = current + amount;
    if (!Number.isSafeInteger(next) || next < 0) {
      await client.query("ROLLBACK");
      return { success: false, reason: "insufficient_funds", balance: current };
    }
    const tx = await client.query(
      `INSERT INTO economy_global_transactions
       (user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb) RETURNING id`,
      [userId, amount, next, transactionType, sourceGuildId, idempotencyKey, JSON.stringify(metadata)]
    );
    await client.query(
      `UPDATE economy_global_wallets SET balance=$2,
       lifetime_earned=lifetime_earned+CASE WHEN $3>0 THEN $3 ELSE 0 END,
       lifetime_spent=lifetime_spent+CASE WHEN $3<0 THEN ABS($3) ELSE 0 END,
       updated_at=NOW() WHERE user_id=$1`,
      [userId, next, amount]
    );
    await client.query("COMMIT");
    return { success: true, duplicate: false, balance: next, transactionId: Number(tx.rows[0].id) };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function transferGlobalEconomyCoins({ fromUserId, toUserId, amount, sourceGuildId = null, idempotencyKey }) {
  validateDiscordUserId(fromUserId);
  validateDiscordUserId(toUserId);
  if (fromUserId === toUserId) throw new TypeError("No puedes transferirte monedas a ti mismo.");
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new TypeError("La cantidad debe ser un entero positivo.");
  if (typeof idempotencyKey !== "string" || idempotencyKey.length < 1 || idempotencyKey.length > 180) throw new TypeError("La clave de idempotencia no es válida.");

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const ids = [fromUserId, toUserId].sort();
    for (const id of ids) {
      await client.query("INSERT INTO economy_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [id]);
      await client.query("INSERT INTO economy_global_wallets (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [id]);
    }
    const wallets = await client.query(
      "SELECT user_id,balance FROM economy_global_wallets WHERE user_id=ANY($1::varchar[]) ORDER BY user_id FOR UPDATE",
      [ids]
    );
    const duplicate = await client.query(
      "SELECT id FROM economy_global_transactions WHERE user_id=$1 AND idempotency_key=$2",
      [fromUserId, idempotencyKey]
    );
    if (duplicate.rowCount) {
      await client.query("COMMIT");
      return { success: true, duplicate: true };
    }
    const balances = new Map(wallets.rows.map(row => [row.user_id, Number(row.balance)]));
    const senderNext = balances.get(fromUserId) - amount;
    const recipientNext = balances.get(toUserId) + amount;
    if (!Number.isSafeInteger(senderNext) || !Number.isSafeInteger(recipientNext)) {
      await client.query("ROLLBACK");
      return { success: false, reason: "invalid_amount", balance: balances.get(fromUserId) };
    }
    if (senderNext < 0) {
      await client.query("ROLLBACK");
      return { success: false, reason: "insufficient_funds", balance: balances.get(fromUserId) };
    }
    await client.query(
      `INSERT INTO economy_global_transactions
       (user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata)
       VALUES
       ($1,$2,$3,'transfer_sent',$5,$6,$7::jsonb),
       ($4,$8,$9,'transfer_received',$5,$10,$7::jsonb)`,
      [fromUserId,-amount,senderNext,toUserId,sourceGuildId,idempotencyKey,
       JSON.stringify({fromUserId,toUserId}),amount,recipientNext,`received:${idempotencyKey}`]
    );
    await client.query(
      "UPDATE economy_global_wallets SET balance=CASE WHEN user_id=$1 THEN $2 ELSE $3 END, lifetime_spent=lifetime_spent+CASE WHEN user_id=$1 THEN $4 ELSE 0 END, lifetime_earned=lifetime_earned+CASE WHEN user_id=$5 THEN $4 ELSE 0 END, updated_at=NOW() WHERE user_id=ANY($6::varchar[])",
      [fromUserId,senderNext,recipientNext,amount,toUserId,ids]
    );
    await client.query("COMMIT");
    return { success: true, duplicate: false, senderBalance: senderNext, recipientBalance: recipientNext };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function moveGlobalEconomyCoinsToBank({ userId, amount, direction, idempotencyKey }) {
  validateDiscordUserId(userId);
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new TypeError("La cantidad debe ser un entero positivo.");
  if (!["deposit","withdraw"].includes(direction)) throw new TypeError("La operación bancaria no es válida.");
  if (typeof idempotencyKey !== "string" || !idempotencyKey) throw new TypeError("Falta la clave de idempotencia.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO economy_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
    await client.query("INSERT INTO economy_global_wallets (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
    await client.query("INSERT INTO economy_bank_accounts (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
    const wallet = await client.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE", [userId]);
    const bank = await client.query("SELECT balance,capacity FROM economy_bank_accounts WHERE user_id=$1 FOR UPDATE", [userId]);
    const duplicate = await client.query("SELECT id FROM economy_global_transactions WHERE user_id=$1 AND idempotency_key=$2", [userId,idempotencyKey]);
    if (duplicate.rowCount) {
      await client.query("COMMIT");
      return { success: true, duplicate: true };
    }
    const cash = Number(wallet.rows[0].balance);
    const stored = Number(bank.rows[0].balance);
    const capacity = Number(bank.rows[0].capacity);
    const nextCash = direction === "deposit" ? cash-amount : cash+amount;
    const nextBank = direction === "deposit" ? stored+amount : stored-amount;
    if (!Number.isSafeInteger(nextCash) || !Number.isSafeInteger(nextBank) || nextCash < 0 || nextBank < 0 || nextBank > capacity) {
      await client.query("ROLLBACK");
      return { success: false, reason: direction === "deposit" && nextBank > capacity ? "bank_capacity" : "insufficient_funds", balance: cash, bankBalance: stored };
    }
    const signed = direction === "deposit" ? -amount : amount;
    await client.query(
      "INSERT INTO economy_global_transactions (user_id,amount,balance_after,transaction_type,idempotency_key,metadata) VALUES ($1,$2,$3,$4,$5,$6::jsonb)",
      [userId,signed,nextCash,direction === "deposit" ? "bank_deposit" : "bank_withdraw",idempotencyKey,JSON.stringify({bankBalanceAfter:nextBank})]
    );
    await client.query("UPDATE economy_global_wallets SET balance=$2,updated_at=NOW() WHERE user_id=$1",[userId,nextCash]);
    await client.query("UPDATE economy_bank_accounts SET balance=$2,updated_at=NOW() WHERE user_id=$1",[userId,nextBank]);
    await client.query("COMMIT");
    return { success: true, balance: nextCash, bankBalance: nextBank };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}


export async function claimGlobalDailyReward({ userId, reward = 100, cooldownHours = 24, idempotencyKey, sourceGuildId = null }) {
  validateDiscordUserId(userId);
  if (!Number.isSafeInteger(reward) || reward <= 0) throw new TypeError("La recompensa diaria no es válida.");
  if (!Number.isSafeInteger(cooldownHours) || cooldownHours < 1 || cooldownHours > 168) throw new TypeError("El cooldown diario no es válido.");
  if (typeof idempotencyKey !== "string" || !idempotencyKey) throw new TypeError("Falta la clave de idempotencia.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO economy_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
    await client.query("INSERT INTO economy_global_wallets (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
    const wallet = await client.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE", [userId]);
    const cooldown = await client.query(
      "SELECT expires_at FROM economy_global_cooldowns WHERE user_id=$1 AND activity_key='daily' FOR UPDATE",
      [userId]
    );
    const now = new Date();
    if (cooldown.rowCount && new Date(cooldown.rows[0].expires_at) > now) {
      await client.query("ROLLBACK");
      return { success: false, nextClaimAt: new Date(cooldown.rows[0].expires_at) };
    }
    const balance = Number(wallet.rows[0].balance) + reward;
    if (!Number.isSafeInteger(balance)) throw new Error("El saldo supera el límite admitido.");
    await client.query(
      "INSERT INTO economy_global_transactions (user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata) VALUES ($1,$2,$3,'daily_reward',$4,$5,$6::jsonb)",
      [userId,reward,balance,sourceGuildId,idempotencyKey,JSON.stringify({source:"daily_command"})]
    );
    await client.query(
      "UPDATE economy_global_wallets SET balance=$2,lifetime_earned=lifetime_earned+$3,updated_at=NOW() WHERE user_id=$1",
      [userId,balance,reward]
    );
    await client.query(
      `INSERT INTO economy_global_cooldowns (user_id,activity_key,last_used_at,expires_at)
       VALUES ($1,'daily',NOW(),NOW()+($2::integer * INTERVAL '1 hour'))
       ON CONFLICT (user_id,activity_key) DO UPDATE
       SET last_used_at=NOW(),expires_at=EXCLUDED.expires_at`,
      [userId,cooldownHours]
    );
    await client.query("COMMIT");
    return { success: true, balance };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}


export async function settleGlobalCasinoBet({ userId, bet, payout, game, choice = "", sourceGuildId = null, idempotencyKey }) {
  validateDiscordUserId(userId);
  if (!Number.isSafeInteger(bet) || bet <= 0 || !Number.isSafeInteger(payout) || payout < 0) throw new TypeError("Apuesta o premio no válido.");
  if (typeof idempotencyKey !== "string" || !idempotencyKey) throw new TypeError("Falta la clave de idempotencia.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO economy_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
    await client.query("INSERT INTO economy_global_wallets (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
    const wallet = await client.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE", [userId]);
    const duplicate = await client.query("SELECT balance_after FROM economy_global_transactions WHERE user_id=$1 AND idempotency_key=$2", [userId,idempotencyKey]);
    if (duplicate.rowCount) {
      await client.query("COMMIT");
      return { success: true, duplicate: true, balanceAfter: Number(duplicate.rows[0].balance_after), net: 0 };
    }
    const before = Number(wallet.rows[0].balance);
    if (before < bet) {
      await client.query("ROLLBACK");
      return { success: false, reason: "insufficient_funds", balance: before };
    }
    const net = payout - bet;
    const after = before + net;
    if (!Number.isSafeInteger(after) || after < 0) throw new Error("Saldo de casino no válido.");
    await client.query(
      "INSERT INTO economy_global_transactions (user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata) VALUES ($1,$2,$3,'casino_play',$4,$5,$6::jsonb)",
      [userId,net,after,sourceGuildId,idempotencyKey,JSON.stringify({game,bet,payout,choice})]
    );
    await client.query(
      "UPDATE economy_global_wallets SET balance=$2,lifetime_earned=lifetime_earned+$3,lifetime_spent=lifetime_spent+$4,updated_at=NOW() WHERE user_id=$1",
      [userId,after,payout,bet]
    );
    await client.query("COMMIT");
    return { success: true, payout, balanceAfter: after, net };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}


export async function purchaseGuildShopItem({ guildId, userId, itemKey, quantity = 1, idempotencyKey }) {
  validateDiscordUserId(guildId);
  validateDiscordUserId(userId);
  if (typeof itemKey !== "string" || !/^[a-z0-9_-]{1,80}$/i.test(itemKey)) throw new TypeError("Artículo no válido.");
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100) throw new TypeError("Cantidad no válida.");
  if (typeof idempotencyKey !== "string" || !idempotencyKey) throw new TypeError("Falta la clave de idempotencia.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO economy_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
    await client.query("INSERT INTO economy_global_wallets (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
    const duplicate = await client.query("SELECT balance_after FROM economy_global_transactions WHERE user_id=$1 AND idempotency_key=$2", [userId,idempotencyKey]);
    if (duplicate.rowCount) {
      await client.query("COMMIT");
      return { success: true, duplicate: true, balance: Number(duplicate.rows[0].balance_after) };
    }
    const itemResult = await client.query(
      "SELECT item_key,name,description,category,price,stock,active,metadata FROM economy_shop_items WHERE guild_id=$1 AND item_key=$2 AND active=TRUE FOR UPDATE",
      [guildId,itemKey]
    );
    const item = itemResult.rows[0];
    if (!item) {
      await client.query("ROLLBACK");
      return { success: false, reason: "item_not_found" };
    }
    if (item.stock !== null && Number(item.stock) < quantity) {
      await client.query("ROLLBACK");
      return { success: false, reason: "out_of_stock" };
    }
    const total = Number(item.price) * quantity;
    if (!Number.isSafeInteger(total) || total <= 0) throw new Error("Importe de compra no válido.");
    const wallet = await client.query("SELECT balance FROM economy_global_wallets WHERE user_id=$1 FOR UPDATE", [userId]);
    const before = Number(wallet.rows[0].balance);
    if (before < total) {
      await client.query("ROLLBACK");
      return { success: false, reason: "insufficient_funds", balance: before, total };
    }
    const after = before-total;
    await client.query(
      `INSERT INTO economy_items (item_key,name,description,item_type,base_value,metadata)
       VALUES ($1,$2,$3,'other',$4,$5::jsonb)
       ON CONFLICT (item_key) DO UPDATE SET name=EXCLUDED.name,description=EXCLUDED.description,
         base_value=EXCLUDED.base_value,metadata=EXCLUDED.metadata,updated_at=NOW()`,
      [itemKey,item.name,item.description || "",Number(item.price),JSON.stringify({guildShopCategory:item.category,sourceGuildId:guildId,shopMetadata:item.metadata || {}})]
    );
    await client.query(
      "INSERT INTO economy_global_transactions (user_id,amount,balance_after,transaction_type,source_guild_id,idempotency_key,metadata) VALUES ($1,$2,$3,'shop_purchase',$4,$5,$6::jsonb)",
      [userId,-total,after,guildId,idempotencyKey,JSON.stringify({itemKey,quantity,unitPrice:Number(item.price),shopGuildId:guildId})]
    );
    await client.query(
      "UPDATE economy_global_wallets SET balance=$2,lifetime_spent=lifetime_spent+$3,updated_at=NOW() WHERE user_id=$1",
      [userId,after,total]
    );
    await client.query(
      `INSERT INTO economy_global_inventory (user_id,item_key,quantity)
       VALUES ($1,$2,$3)
       ON CONFLICT (user_id,item_key) DO UPDATE
       SET quantity=economy_global_inventory.quantity+EXCLUDED.quantity,updated_at=NOW()`,
      [userId,itemKey,quantity]
    );
    if (item.stock !== null) {
      await client.query("UPDATE economy_shop_items SET stock=stock-$3,updated_at=NOW() WHERE guild_id=$1 AND item_key=$2", [guildId,itemKey,quantity]);
    }
    await client.query("COMMIT");
    return { success:true, name:item.name, quantity, total, balance:after };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
}
