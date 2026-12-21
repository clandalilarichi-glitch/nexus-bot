import { pool } from "./database.js";
export async function initializeTemporaryRolesDatabase() {
 await pool.query(`
 CREATE TABLE IF NOT EXISTS temporary_roles_settings (
 guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
 enabled BOOLEAN NOT NULL DEFAULT FALSE, staff_role_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
 allowed_role_ids JSONB NOT NULL DEFAULT '[]'::jsonb, excluded_role_ids JSONB NOT NULL DEFAULT '[]'::jsonb, premium_options JSONB NOT NULL DEFAULT '{}'::jsonb,
 control_updated_at TIMESTAMPTZ, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
 ALTER TABLE temporary_roles_settings ADD COLUMN IF NOT EXISTS excluded_role_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
 CREATE TABLE IF NOT EXISTS temporary_role_assignments (
 id BIGSERIAL PRIMARY KEY, guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
 user_id VARCHAR(20) NOT NULL, role_id VARCHAR(20) NOT NULL, assigned_by VARCHAR(20) NOT NULL,
 reason VARCHAR(500) NOT NULL, starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), expires_at TIMESTAMPTZ NOT NULL,
 status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK(status IN ('active','scheduled','activating','expired','revoked','failed')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
 ALTER TABLE temporary_role_assignments ADD COLUMN IF NOT EXISTS starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
 ALTER TABLE temporary_role_assignments DROP CONSTRAINT IF EXISTS temporary_role_assignments_status_check;
 ALTER TABLE temporary_role_assignments ADD CONSTRAINT temporary_role_assignments_status_check CHECK(status IN ('active','scheduled','activating','expired','revoked','failed'));
 CREATE INDEX IF NOT EXISTS idx_temp_roles_due ON temporary_role_assignments(status,expires_at);
 CREATE INDEX IF NOT EXISTS idx_temp_roles_guild ON temporary_role_assignments(guild_id,status,expires_at);
 `);
}