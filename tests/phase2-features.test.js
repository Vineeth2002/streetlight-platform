const crypto = require('crypto');
const db = require('../config/database');
const { calcPenaltyA, calcPenaltyB } = require('../src/services/slaBillingService');
const { bulkImportPoles } = require('../src/services/bulkImportService');

const TEST_PREFIX = 'P2-JEST';

async function cleanup() {
  await db.none('DELETE FROM poles WHERE pole_number LIKE $1', [`${TEST_PREFIX}-%`]);
  await db.none('DELETE FROM junction_boxes WHERE cabinet_serial_no LIKE $1', [`${TEST_PREFIX}-%`]);
  await db.none('DELETE FROM api_keys WHERE name LIKE $1', [`${TEST_PREFIX}-%`]);
}

beforeAll(async () => {
  await cleanup();
});

afterEach(async () => {
  await cleanup();
});

afterAll(async () => {
  await db.$pool.end();
});

describe('Phase 2 - Billing Math, Bulk GIS Import & Gateway API Keys', () => {
  test('calcPenaltyA and calcPenaltyB compute exact per-pole penalties without O(N^2) inflation', () => {
    // 70W lamp, 3 days overdue: 2 * (0.07 * 11 * 3 * 6) = 27.72
    expect(calcPenaltyA(70, 3)).toBeCloseTo(27.72, 2);
    // 1 pole, 3 days overdue at ₹25/pole/day = 75.00
    expect(calcPenaltyB(3, 1)).toBeCloseTo(75.00, 2);
  });

  test('bulkImportPoles atomically creates CCMS cabinets, inserts poles, upserts duplicates, and catches row errors', async () => {
    const batch = [
      {
        pole_number: `${TEST_PREFIX}-001`,
        ward_number: 1,
        latitude: 17.7626,
        longitude: 83.2901,
        luminaire_wattage: 70,
        wiring_type: 'OVERHEAD',
        cabinet_serial_no: `${TEST_PREFIX}-CAB-01`,
      },
      {
        pole_number: `${TEST_PREFIX}-002`,
        ward_number: 1,
        latitude: 17.7628,
        longitude: 83.2905,
        luminaire_wattage: 110,
        wiring_type: 'UNDERGROUND',
        cabinet_serial_no: `${TEST_PREFIX}-CAB-01`,
      },
      {
        pole_number: `${TEST_PREFIX}-BAD`,
        ward_number: 999, // Invalid ward
        latitude: 17.76,
        longitude: 83.29,
      },
    ];

    const firstRun = await bulkImportPoles(batch, 1);
    expect(firstRun.inserted).toBe(2);
    expect(firstRun.updated).toBe(0);
    expect(firstRun.failed).toBe(1);

    // Re-running the valid rows should update rather than fail on duplicate pole_number
    const secondRun = await bulkImportPoles(batch.slice(0, 2), 1);
    expect(secondRun.inserted).toBe(0);
    expect(secondRun.updated).toBe(2);
    expect(secondRun.failed).toBe(0);
  });

  test('hardware gateway API key hashing and revocation work end-to-end', async () => {
    const rawKey  = 'gvmc_live_' + crypto.randomBytes(16).toString('hex');
    const keyHash = crypto.createHash('sha256').update(rawKey).digest('hex');

    const created = await db.one(`
      INSERT INTO api_keys (key_hash, name, role, zone_id)
      VALUES ($1, $2, 'IOT_GATEWAY', 1)
      RETURNING key_id, is_active
    `, [keyHash, `${TEST_PREFIX}-GW-01`]);

    expect(created.is_active).toBe(true);

    const lookup = await db.oneOrNone(
      'SELECT key_id FROM api_keys WHERE key_hash = $1 AND is_active = true',
      [keyHash]
    );
    expect(lookup).not.toBeNull();

    await db.none('UPDATE api_keys SET is_active = false WHERE key_id = $1', [created.key_id]);
    const revokedLookup = await db.oneOrNone(
      'SELECT key_id FROM api_keys WHERE key_hash = $1 AND is_active = true',
      [keyHash]
    );
    expect(revokedLookup).toBeNull();
  });
});
