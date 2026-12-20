import pg from "pg";
import { env } from "../config/env.js";

const { Pool } = pg;

export const pool = new Pool({
  connectionString: env.databaseUrl,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
  ssl: { rejectUnauthorized: false }
});

pool.on("error", (error) => {
  console.error("[POSTGRESQL] Error:", error);
});

export async function connectDatabase() {
  const result = await pool.query("SELECT NOW() AS connected_at");
  console.log("[POSTGRESQL] CONECTADO", result.rows[0].connected_at);

  const { initializeControlStorageDatabase } = await import("./control-storage.js");
  await initializeControlStorageDatabase();
}

export async function closeDatabase() {
  await pool.end();
  console.log("[POSTGRESQL] Conexiones cerradas.");
}
