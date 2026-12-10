import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';

let pool: pg.Pool | null = null;
export const postgisConfigured = () => !!env.POSTGRES_URL;
export function getPool(): pg.Pool | null {
  if (!env.POSTGRES_URL) return null;
  pool ??= new pg.Pool({ connectionString: env.POSTGRES_URL, max: 10 });
  pool.on('error', (err) => logger.error({ err }, 'pg pool error'));
  return pool;
}
export async function closePg() { await pool?.end(); pool = null; }

/** Idempotent schema bootstrap. Mongo stays the system of record; these tables are a spatial mirror. */
export async function ensureGeoSchema() {
  const p = getPool(); if (!p) return false;
  await p.query('CREATE EXTENSION IF NOT EXISTS postgis');
  await p.query(`
    CREATE TABLE IF NOT EXISTS asset_geo (
      mongo_id text PRIMARY KEY, asset_id text NOT NULL, name text NOT NULL, category text NOT NULL,
      risk_level text NOT NULL, health_score real, is_demo boolean NOT NULL DEFAULT false,
      geom geometry(Point,4326) NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS asset_geo_gix ON asset_geo USING GIST (geom);
    CREATE INDEX IF NOT EXISTS asset_geo_cat ON asset_geo (category);
    CREATE TABLE IF NOT EXISTS incident_geo (
      mongo_id text PRIMARY KEY, title text NOT NULL, severity text NOT NULL, status text NOT NULL,
      asset_mongo_id text, is_demo boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL,
      geom geometry(Point,4326) NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS incident_geo_gix ON incident_geo USING GIST (geom);
    CREATE INDEX IF NOT EXISTS incident_geo_created ON incident_geo (created_at);`);
  return true;
}
