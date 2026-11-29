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
];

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

    const check = await client.query(`SELECT to_regclass('public.poles') AS exists`);
    const alreadyInitialized = Boolean(check.rows[0]?.exists);

    for (const file of migrations) {
      if (file === '001_schema.sql' && alreadyInitialized) {
        console.log('Skipping 001_schema.sql (base schema already exists)');
        continue;
      }
      const sql = fs.readFileSync(path.join(__dirname, file), 'utf8').replace(/^\uFEFF/, '');
      console.log(`Running: ${file}`);
      await client.query(sql);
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

