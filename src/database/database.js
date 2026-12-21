import pg from "pg";
import { env } from "../config/env.js";

const { Pool } = pg;

function getBotConnectionString(connectionString) {
  try {
    const url = new URL(connectionString);
    if (url.hostname.endsWith(".neon.tech")) {
      url.hostname = url.hostname.replace(/-pooler(?=\.)/, "");
    }
    return url.toString();
  } catch {
    return connectionString;
  }
}

const sharedPoolOptions = {
  connectionString: env.databaseUrl,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
  ssl: { rejectUnauthorized: false }
};

// The BOT pool uses Neon’s direct endpoint because its startup search_path
// must remain reliable. Neon’s pooled endpoint uses transaction-mode PgBouncer,
// which does not support arbitrary session state consistently.
export const pool = new Pool({
  ...sharedPoolOptions,
  connectionString: getBotConnectionString(env.databaseUrl),
  max: 10,
  options: "-c search_path=nexus_bot,public"
});

// CONTROL keeps the pooled endpoint and its shared tables in public.
export const controlPool = new Pool({
  ...sharedPoolOptions,
  max: 3
});

for (const [name, targetPool] of [["BOT", pool], ["CONTROL", controlPool]]) {
  targetPool.on("error", (error) => {
    console.error("[POSTGRESQL] Error en pool " + name + ":", error);
  });
}

export async function connectDatabase() {
  const result = await controlPool.query("SELECT NOW() AS connected_at");
  await controlPool.query("CREATE SCHEMA IF NOT EXISTS nexus_bot");

  console.log("[POSTGRESQL] CONECTADO", result.rows[0].connected_at);
  console.log("[POSTGRESQL] Esquema aislado de NEXUS BOT preparado.");

  const { initializeControlStorageDatabase } = await import("./control-storage.js");
  await initializeControlStorageDatabase();
}

export async function closeDatabase() {
  await Promise.all([pool.end(), controlPool.end()]);
  console.log("[POSTGRESQL] Conexiones cerradas.");
}
