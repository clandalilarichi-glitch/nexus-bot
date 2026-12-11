import pg from "pg";
import { env } from "../config/env.js";

const { Pool } = pg;

export const pool = new Pool({
  connectionString: env.databaseUrl,
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
  ssl: process.env.DATABASE_SSL === "true"
    ? { rejectUnauthorized: false }
    : undefined
});

pool.on("error", (error) => {
  console.error("[POSTGRESQL] Error en una conexión inactiva:", error);
});

export async function connectDatabase() {
  const result = await pool.query("SELECT NOW() AS connected_at");
  console.log("[POSTGRESQL] CONECTADO", result.rows[0].connected_at);
}

export async function closeDatabase() {
  await pool.end();
  console.log("[POSTGRESQL] Conexiones cerradas.");
}
