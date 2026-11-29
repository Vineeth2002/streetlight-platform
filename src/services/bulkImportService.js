const db     = require('../../config/database');
const logger = require('../utils/logger');

const VALID_WIRING   = new Set(['OVERHEAD', 'UNDERGROUND']);
const VALID_WATTAGES = new Set([20, 40, 70, 110, 120, 150]);

async function bulkImportPoles(records, importedByUserId) {
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error('records must be a non-empty array');
  }
  if (records.length > 5000) {
    throw new Error('Maximum 5,000 poles per batch');
  }

  return db.tx(async (t) => {
    const wards = await t.manyOrNone('SELECT ward_id, ward_number FROM wards');
    const wardByNum = new Map(wards.map(w => [w.ward_number, w.ward_id]));

    const cabinets = await t.manyOrNone('SELECT cabinet_id, cabinet_serial_no FROM junction_boxes');
    const cabBySerial = new Map(cabinets.map(c => [c.cabinet_serial_no, c.cabinet_id]));

    let inserted = 0;
    let updated  = 0;
    const errors = [];

    for (let i = 0; i < records.length; i++) {
      const r = records[i];
      try {
        await t.tx(async (sp) => {
          const poleNumber = String(r.pole_number || '').trim();
          const wardNumber = parseInt(r.ward_number, 10);
          const lat        = parseFloat(r.latitude);
          const lng        = parseFloat(r.longitude);
          const wattage    = parseInt(r.luminaire_wattage || 70, 10);
          const wiring     = String(r.wiring_type || 'OVERHEAD').toUpperCase();
          const cabSerial  = String(r.cabinet_serial_no || `CCMS-W${String(wardNumber).padStart(2, '0')}-01`).trim();
          const feederSeq  = r.feeder_sequence !== undefined && r.feeder_sequence !== ''
            ? parseInt(r.feeder_sequence, 10)
            : null;

          if (!poleNumber) throw new Error('Missing pole_number');
          if (!wardByNum.has(wardNumber)) throw new Error(`Invalid ward_number: ${wardNumber}`);
          if (Number.isNaN(lat) || Number.isNaN(lng)) throw new Error('Invalid latitude/longitude');
          if (!VALID_WIRING.has(wiring)) throw new Error(`Invalid wiring_type: ${wiring}`);
          if (!VALID_WATTAGES.has(wattage)) throw new Error(`Invalid wattage: ${wattage}`);

          let cabinetId = cabBySerial.get(cabSerial);
          if (!cabinetId) {
            const newCab = await sp.one(`
              INSERT INTO junction_boxes (ward_id, cabinet_serial_no, installation_location)
              VALUES ($1, $2, ST_SetSRID(ST_MakePoint($4, $3), 4326))
              ON CONFLICT (cabinet_serial_no) DO UPDATE SET updated_at = NOW()
              RETURNING cabinet_id
            `, [wardByNum.get(wardNumber), cabSerial, lat, lng]);
            cabinetId = newCab.cabinet_id;
            cabBySerial.set(cabSerial, cabinetId);
          }

          const res = await sp.one(`
            INSERT INTO poles
              (pole_number, cabinet_id, wiring_type, luminaire_wattage, node_id, geolocation, road_name, feeder_sequence)
            VALUES ($1, $2, $3, $4, $5, ST_SetSRID(ST_MakePoint($7, $6), 4326), $8, $9)
            ON CONFLICT (pole_number) DO UPDATE SET
              cabinet_id        = EXCLUDED.cabinet_id,
              wiring_type       = EXCLUDED.wiring_type,
              luminaire_wattage = EXCLUDED.luminaire_wattage,
              node_id           = COALESCE(EXCLUDED.node_id, poles.node_id),
              geolocation       = EXCLUDED.geolocation,
              road_name         = COALESCE(EXCLUDED.road_name, poles.road_name),
              feeder_sequence   = COALESCE(EXCLUDED.feeder_sequence, poles.feeder_sequence),
              updated_at        = NOW()
            RETURNING (xmax = 0) AS is_insert
          `, [poleNumber, cabinetId, wiring, wattage, r.node_id || null, lat, lng, r.road_name || null, Number.isNaN(feederSeq) ? null : feederSeq]);

          if (res.is_insert) inserted++;
          else updated++;
        });
      } catch (rowErr) {
        errors.push({ row: i + 1, pole_number: r?.pole_number || null, error: rowErr.message });
      }
    }

    logger.info('Bulk pole import completed', {
      by: importedByUserId,
      inserted,
      updated,
      failed: errors.length,
    });

    return { inserted, updated, failed: errors.length, errors: errors.slice(0, 50) };
  });
}

module.exports = { bulkImportPoles };
