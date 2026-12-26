import pg from "pg";
import { logger } from "../logger.js";

// each service logs in with its own role and only sees its own schema (search_path), so one
// service can never read or write another's tables by accident
export function buildDbPool(): pg.Pool {
  const pool = new pg.Pool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT ?? 5432),
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    ssl: process.env.DB_SSL === "true" ? { rejectUnauthorized: false } : undefined,
    max: Number(process.env.DB_POOL_MAX ?? 5),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    statement_timeout: Number(process.env.DB_STATEMENT_TIMEOUT_MS ?? 10_000),
    application_name: "payment-service",
    options: `-c search_path=${process.env.DB_SCHEMA ?? "payments"}`,
  });
  pool.on("error", (err) => logger.warn({ err: err.message }, "idle database connection dropped"));
  return pool;
}

// runs fn inside one transaction; rolls back on any throw
export async function inTx<T>(pool: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}
