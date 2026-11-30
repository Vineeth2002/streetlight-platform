require('dotenv').config();
const { Client } = require('pg');
const fs = require('fs');
const path = require('path');

const migrations = [
  '001_schema.sql',
  '002_triggers.sql',
  '003_seed.sql',
  '004_security.sql',
  '005_ai_recommendation.sql',
  '006_war_room.sql',
  '007_login_attempts.sql',
  '008_feeder_topology.sql',
  '009_gvmc_wards_expansion.sql',
  '010_work_order_photo_verification.sql',
  '011_area_power_weather_events.sql',
  '012_gvmc_zones_expansion.sql',
];

function makeSqlIdempotent(sql) {
  return sql.replace(
    /CREATE\s+TRIGGER\s+([a-zA-Z0-9_]+)\s+([\s\S]*?)\s+ON\s+([a-zA-Z0-9_.]+)/gi,
    (_, trigName, clause, tableName) =>
      `DROP TRIGGER IF EXISTS ${trigName} ON ${tableName};\nCREATE TRIGGER ${trigName} ${clause} ON ${tableName}`
  );
}

async function runMigrations() {
  const host = process.env.DB_HOST || '';
  const useSSL = process.env.DB_SSL === 'true'
    || host.includes('neon.tech')
    || host.includes('supabase.co')
    || process.env.NODE_ENV === 'production';

  const client = new Client({
    host:     process.env.DB_HOST,
    port:     parseInt(process.env.DB_PORT) || 5432,
    database: process.env.DB_NAME,
    user:     process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    ssl:      useSSL ? { rejectUnauthorized: false } : false,
  });

  try {
    await client.connect();
    console.log(`Connected to: ${process.env.DB_NAME}`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename VARCHAR(255) PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const check = await client.query(`SELECT to_regclass('public.poles') AS exists`);
    const alreadyInitialized = Boolean(check.rows[0]?.exists);

    for (const file of migrations) {
      if (file === '001_schema.sql' && alreadyInitialized) {
        await client.query(
          `INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING`,
          [file]
        );
        console.log('Skipping 001_schema.sql (base schema already exists)');
        continue;
      }

      const applied = await client.query(
        `SELECT 1 FROM schema_migrations WHERE filename = $1`,
        [file]
      );
      if (applied.rowCount > 0) {
        console.log(`Skipping ${file} (already applied)`);
        continue;
      }

      const rawSql = fs.readFileSync(path.join(__dirname, file), 'utf8').replace(/^\uFEFF/, '');
      const sql = makeSqlIdempotent(rawSql);
      console.log(`Running: ${file}`);
      await client.query(sql);
      await client.query(
        `INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING`,
        [file]
      );
      console.log(`Done: ${file}`);
    }

    console.log('\nAll migrations complete.');
  } catch (err) {
    console.error('Migration failed:', err.message);
    process.exit(1);
  } finally {
    await client.end();
  }
}

runMigrations();

