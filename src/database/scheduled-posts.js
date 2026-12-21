import { pool } from "./database.js";
export async function initializeScheduledPostsDatabase(){
 await pool.query(`
  CREATE TABLE IF NOT EXISTS scheduled_posts_settings(
   guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
   enabled BOOLEAN NOT NULL DEFAULT FALSE,
   default_channel_id VARCHAR(20),
   staff_role_ids JSONB NOT NULL DEFAULT '[]'::JSONB,
   free_pending_limit INTEGER NOT NULL DEFAULT 5,
   premium_pending_limit INTEGER NOT NULL DEFAULT 50,
   control_updated_at TIMESTAMPTZ,
   updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE TABLE IF NOT EXISTS scheduled_posts(
   id BIGSERIAL PRIMARY KEY,
   guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
   channel_id VARCHAR(20) NOT NULL,
   created_by VARCHAR(20) NOT NULL,
   title VARCHAR(180) NOT NULL,
   content TEXT NOT NULL CHECK(char_length(content) BETWEEN 1 AND 4000),
   image_url TEXT,
   timezone VARCHAR(80) NOT NULL,
   scheduled_at TIMESTAMPTZ NOT NULL,
   status VARCHAR(12) NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','publishing','published','cancelled','failed')),
   posted_message_id VARCHAR(20),
   published_at TIMESTAMPTZ,
   last_error VARCHAR(500),
   created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
   updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  ALTER TABLE scheduled_posts DROP CONSTRAINT IF EXISTS scheduled_posts_status_check;
  ALTER TABLE scheduled_posts ADD CONSTRAINT scheduled_posts_status_check CHECK(status IN ('scheduled','publishing','published','cancelled','failed'));
  CREATE INDEX IF NOT EXISTS idx_scheduled_posts_due ON scheduled_posts(status,scheduled_at);
  CREATE INDEX IF NOT EXISTS idx_scheduled_posts_guild_history ON scheduled_posts(guild_id,status,scheduled_at DESC);
  CREATE INDEX IF NOT EXISTS idx_scheduled_posts_creator ON scheduled_posts(guild_id,created_by,status,scheduled_at DESC);
 `);
}
