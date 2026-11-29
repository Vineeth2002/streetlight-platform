require('dotenv').config();
const fs     = require('fs');
const path   = require('path');
const bcrypt = require('bcryptjs');
const db     = require('../config/database');

const VALID_ROLES = new Set([
  'SUPER_ADMIN',
  'GVMC_COMMISSIONER',
  'GVMC_EE',
  'CONTRACTOR',
  'FIELD_ENGINEER',
  'READ_ONLY',
]);

async function importUsersFromCsv(csvPath) {
  const resolved = path.resolve(csvPath || path.join(__dirname, 'gvmc_staff_template.csv'));
  if (!fs.existsSync(resolved)) {
    console.error(`CSV file not found: ${resolved}`);
    process.exit(1);
  }

  const lines = fs.readFileSync(resolved, 'utf8')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);

  if (lines.length < 2) {
    console.log('No data rows found in CSV.');
    process.exit(0);
  }

  const headers = lines[0].split(',').map(h => h.trim().toLowerCase());
  let created = 0;
  let skipped = 0;
  let failed  = 0;

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',').map(c => c.trim());
    const row  = {};
    headers.forEach((h, idx) => { row[h] = cols[idx] || ''; });

    const email = (row.email || '').toLowerCase();
    const role  = (row.role || '').toUpperCase();

    if (!row.full_name || !email || !row.password || !VALID_ROLES.has(role)) {
      console.log(`Row ${i + 1}: Invalid data (${email || 'missing email'})`);
      failed++;
      continue;
    }

    try {
      const existing = await db.oneOrNone('SELECT user_id FROM users WHERE email = $1', [email]);
      if (existing) {
        console.log(`Skipped (exists): ${email}`);
        skipped++;
        continue;
      }

      const hash         = await bcrypt.hash(row.password, 10);
      const zoneId       = row.zone_id ? parseInt(row.zone_id, 10) : null;
      const contractorId = row.contractor_id ? parseInt(row.contractor_id, 10) : null;

      await db.none(`
        INSERT INTO users (full_name, email, password_hash, role, zone_id, contractor_id)
        VALUES ($1, $2, $3, $4, $5, $6)
      `, [row.full_name, email, hash, role, Number.isNaN(zoneId) ? null : zoneId, Number.isNaN(contractorId) ? null : contractorId]);

      console.log(`Created: ${email} (${role})`);
      created++;
    } catch (err) {
      console.log(`Failed: ${email} - ${err.message}`);
      failed++;
    }
  }

  console.log(`\nSummary -> Created: ${created}, Skipped: ${skipped}, Failed: ${failed}`);
  process.exit(0);
}

importUsersFromCsv(process.argv[2]);
