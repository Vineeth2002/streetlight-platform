const express = require('express');
const router  = express.Router();
const Joi     = require('joi');
const db      = require('../../config/database');
const logger  = require('../utils/logger');
const { requireAuth, requireRole, auditLog } = require('../middleware/auth');

router.use(requireAuth);

const createPoleSchema = Joi.object({
  pole_number:       Joi.string().max(30).required(),
  cabinet_id:        Joi.number().integer().required(),
  wiring_type:       Joi.string().valid('OVERHEAD','UNDERGROUND').required(),
  luminaire_wattage: Joi.number().valid(20,40,70,110,120,150).required(),
  node_id:           Joi.string().max(50).optional().allow('',null),
  latitude:          Joi.number().min(-90).max(90).required(),
  longitude:         Joi.number().min(-180).max(180).required(),
  road_name:         Joi.string().max(200).optional().allow('',null),
  installation_date: Joi.string().isoDate().optional().allow(null),
});

const updatePoleSchema = Joi.object({
  current_status:    Joi.string().valid(
    'OPERATIONAL','FAULTY','UNDER_REPAIR',
    'DECOMMISSIONED','DAY_BURN','NO_SIGNAL'
  ).optional(),
  node_id:           Joi.string().max(50).optional().allow('',null),
  road_name:         Joi.string().max(200).optional().allow('',null),
  luminaire_wattage: Joi.number().valid(20,40,70,110,120,150).optional(),
  wiring_type:       Joi.string().valid('OVERHEAD','UNDERGROUND').optional(),
  last_maintenance:  Joi.string().isoDate().optional().allow(null),
});

router.get('/zones', async (req, res) => {
  try {
    const zones = await db.manyOrNone(`
      SELECT zone_id, zone_name, total_poles,
             operational_poles, glow_rate_pct,
             faulty_poles, day_burn_poles
      FROM v_zone_glow_rates
      ORDER BY zone_name
    `);

    const cityTotal = await db.oneOrNone(
      `SELECT COUNT(*) AS total FROM poles
       WHERE current_status != 'DECOMMISSIONED'`
    );

    res.json({
      ok: true,
      city_total_poles: parseInt(process.env.TOTAL_POLES) || 200000,
      db_total_poles:   parseInt(cityTotal?.total || 0),
      zones,
    });
  } catch (err) {
    logger.error('Get zones error', { error: err.message });
    res.status(500).json({ ok: false, error: 'Internal server error' });
  }
});

router.get('/glow-history', async (req, res) => {
  try {
    const months = parseInt(req.query.months) || 12;
    const zoneId = req.query.zone_id;

    let snapshots = await db.manyOrNone(`
      SELECT snapshot_month, zone_id, zone_name,
             glow_rate_pct, target_glow_rate,
             met_target, company_name
      FROM monthly_glow_snapshots
      WHERE ($1::int IS NULL OR zone_id = $1)
      ORDER BY snapshot_month DESC
      LIMIT $2
    `, [zoneId || null, months * 7]);

    if(!snapshots || !snapshots.length){
      const current = await db.manyOrNone(`
        SELECT zone_id, zone_name,
               glow_rate_pct,
               total_poles, operational_poles
        FROM v_zone_glow_rates
        ORDER BY zone_name
      `);
      return res.json({
        ok: true,
        has_history: false,
        current_only: true,
        data: current
      });
    }

    res.json({ ok: true, has_history: true, data: snapshots });
  } catch(err){
    logger.error('Glow history error', { error: err.message });
    res.status(500).json({ ok: false, error: 'Internal server error' });
  }
});

router.post('/crisis-status/simulate',
  requireRole('SUPER_ADMIN'),
  async (req, res) => {
    const { tier } = req.body;
    const validTiers = ['NORMAL', 'ELEVATED', 'SEVERE', 'CRITICAL', 'CATASTROPHIC'];
    if (!validTiers.includes(tier)) {
      return res.status(400).json({ ok: false, error: `tier must be one of: ${validTiers.join(', ')}` });
    }

    const simulatedResponses = {
      NORMAL: {
        overall_tier: 'NORMAL',
        war_room_active: false,
        active_patterns: [],
      },
      SEVERE: {
        overall_tier: 'SEVERE',
        war_room_active: true,
        active_patterns: [{
          pattern: 'ZONE_SEVERE',
          severity: 'SEVERE',
          summary: '[SIMULATED] 1 zone(s) individually at severe fault levels — Titli-scale single-zone event',
          detail: [{ zone_id: 2, zone_name: 'South Zone (Srikakulam-style)', total_poles_in_zone: '28000', poles_faulted_last_hour: '1540', pct_zone_affected_1hr: '5.50' }],
        }],
      },
      CRITICAL: {
        overall_tier: 'CRITICAL',
        war_room_active: true,
        active_patterns: [
          {
            pattern: 'LIFE_SAFETY_HAZARD',
            severity: 'CRITICAL',
            summary: '[SIMULATED] 2 unresolved downed/exposed-wire hazard(s) — public safety risk',
            detail: [
              { pole_number: 'VSP-N-04521', zone_name: 'North Zone', ward_number: 7, minutes_open: '12.4' },
              { pole_number: 'VSP-E-01893', zone_name: 'East Zone', ward_number: 45, minutes_open: '6.1' },
            ],
          },
          {
            pattern: 'COMMUNICATION_BLACKOUT',
            severity: 'CRITICAL',
            summary: '[SIMULATED] 2 ward(s) have lost communication with a cluster of junction boxes',
            detail: [
              { ward_id: 7, zone_id: 1, silent_box_count: '5', total_boxes_in_ward: '6', pct_ward_silent: '83.3' },
            ],
          },
        ],
      },
      CATASTROPHIC: {
        overall_tier: 'CATASTROPHIC',
        war_room_active: true,
        active_patterns: [
          {
            pattern: 'CITY_WIDE_CATASTROPHIC',
            severity: 'CATASTROPHIC',
            summary: '[SIMULATED] 4 zones simultaneously at severe tier — city-wide event (Hudhud-scale)',
            detail: [{ zones_at_severe_tier: 4, affected_zone_names: ['North Zone', 'South Zone', 'Central Zone', 'Gajuwaka Zone'], worst_zone_pct_affected: '18.20' }],
          },
          {
            pattern: 'LIFE_SAFETY_HAZARD',
            severity: 'CRITICAL',
            summary: '[SIMULATED] 6 unresolved downed/exposed-wire hazard(s) — public safety risk',
            detail: [
              { pole_number: 'VSP-N-01122', zone_name: 'North Zone', ward_number: 3, minutes_open: '38.0' },
              { pole_number: 'VSP-C-00871', zone_name: 'Central Zone', ward_number: 33, minutes_open: '22.5' },
            ],
          },
          {
            pattern: 'COMMUNICATION_BLACKOUT',
            severity: 'CRITICAL',
            summary: '[SIMULATED] 5 ward(s) have lost communication with a cluster of junction boxes',
            detail: [
              { ward_id: 3, zone_id: 1, silent_box_count: '8', total_boxes_in_ward: '9', pct_ward_silent: '88.9' },
            ],
          },
        ],
      },
    };

    logger.warn('War Room simulation triggered', { tier, by: req.user.user_id });

    res.json({
      ok: true,
      simulated: true,
      checked_at: new Date().toISOString(),
      ...(simulatedResponses[tier] || simulatedResponses.NORMAL),
    });
  }
);

router.get('/crisis-status', async (req, res) => {
  try {
    const [
      zoneSeverity,
      cityWideCrisis,
      lifeSafety,
      sustainedDecline,
      commsBlackout,
    ] = await Promise.all([
      db.manyOrNone(`SELECT * FROM v_zone_severity WHERE severity_tier IN ('ELEVATED','SEVERE') ORDER BY pct_zone_affected_1hr DESC`),
      db.manyOrNone(`SELECT * FROM v_city_wide_crisis`),
      db.manyOrNone(`SELECT * FROM v_life_safety_hazards ORDER BY minutes_open ASC`),
      db.manyOrNone(`SELECT * FROM v_sustained_decline ORDER BY faults_last_6hr DESC`),
      db.manyOrNone(`SELECT * FROM v_communication_blackout ORDER BY pct_ward_silent DESC`),
    ]);

    let overallTier = 'NORMAL';
    const activePatterns = [];

    if (lifeSafety.length > 0) {
      overallTier = 'CRITICAL';
      activePatterns.push({
        pattern: 'LIFE_SAFETY_HAZARD',
        severity: 'CRITICAL',
        summary: `${lifeSafety.length} unresolved downed/exposed-wire hazard(s) — public safety risk`,
        detail: lifeSafety,
      });
    }

    if (commsBlackout.length > 0) {
      overallTier = 'CRITICAL';
      activePatterns.push({
        pattern: 'COMMUNICATION_BLACKOUT',
        severity: 'CRITICAL',
        summary: `${commsBlackout.length} ward(s) have lost communication with a cluster of junction boxes — visibility lost, not just faults`,
        detail: commsBlackout,
      });
    }

    if (cityWideCrisis.length > 0) {
      overallTier = 'CATASTROPHIC';
      activePatterns.push({
        pattern: 'CITY_WIDE_CATASTROPHIC',
        severity: 'CATASTROPHIC',
        summary: `${cityWideCrisis[0].zones_at_severe_tier} zones simultaneously at severe tier — city-wide event`,
        detail: cityWideCrisis,
      });
    }

    const severeZones = zoneSeverity.filter(z => z.severity_tier === 'SEVERE');
    if (severeZones.length > 0 && !['CATASTROPHIC', 'CRITICAL'].includes(overallTier)) {
      overallTier = 'SEVERE';
    }
    if (severeZones.length > 0) {
      activePatterns.push({
        pattern: 'ZONE_SEVERE',
        severity: 'SEVERE',
        summary: `${severeZones.length} zone(s) individually at severe fault levels`,
        detail: severeZones,
      });
    }

    const elevatedZones = zoneSeverity.filter(z => z.severity_tier === 'ELEVATED');
    if (elevatedZones.length > 0 && overallTier === 'NORMAL') {
      overallTier = 'ELEVATED';
    }
    if (elevatedZones.length > 0) {
      activePatterns.push({
        pattern: 'ZONE_ELEVATED',
        severity: 'ELEVATED',
        summary: `${elevatedZones.length} zone(s) showing early warning signs`,
        detail: elevatedZones,
      });
    }

    if (sustainedDecline.length > 0) {
      activePatterns.push({
        pattern: 'SUSTAINED_DECLINE',
        severity: 'WATCH',
        summary: `${sustainedDecline.length} zone(s) showing gradual multi-hour degradation`,
        detail: sustainedDecline,
      });
    }

    const warRoomActive = ['CRITICAL', 'SEVERE', 'CATASTROPHIC'].includes(overallTier);

    res.json({
      ok: true,
      overall_tier: overallTier,
      war_room_active: warRoomActive,
      active_patterns: activePatterns,
      checked_at: new Date().toISOString(),
    });
  } catch (err) {
    logger.error('Crisis status check error', { error: err.message });
    res.status(500).json({ ok: false, error: 'Internal server error' });
  }
});

router.get('/search/:query', async (req, res) => {
  try {
    const query = req.params.query.trim();
    if (query.length < 2) {
      return res.status(400).json({ ok: false, error: 'Search query too short' });
    }

    const params = [`%${query}%`];
    let zoneFilter = '';
    if (['GVMC_EE', 'FIELD_ENGINEER'].includes(req.user.role) && req.user.zone_id) {
      zoneFilter = 'AND w.zone_id = $2';
      params.push(req.user.zone_id);
    }

    const poles = await db.manyOrNone(`
      SELECT p.pole_id, p.pole_number, p.current_status,
             p.luminaire_wattage, p.wiring_type,
             ST_Y(p.geolocation::geometry) AS latitude,
             ST_X(p.geolocation::geometry) AS longitude,
             z.zone_name, w.ward_number
      FROM poles p
      JOIN junction_boxes jb ON p.cabinet_id = jb.cabinet_id
      JOIN wards w ON jb.ward_id = w.ward_id
      JOIN zones z ON w.zone_id = z.zone_id
      WHERE (p.pole_number ILIKE $1 OR p.road_name ILIKE $1)
        ${zoneFilter}
      ORDER BY p.pole_number
      LIMIT 20
    `, params);

    res.json({ ok: true, count: poles.length, data: poles });
  } catch (err) {
    logger.error('Pole search error', { error: err.message });
    res.status(500).json({ ok: false, error: 'Internal server error' });
  }
});

router.get('/', async (req, res) => {
  try {
    const limit    = Math.min(parseInt(req.query.limit)  || 50, 500);
    const offset   = parseInt(req.query.offset) || 0;
    const status   = req.query.status;
    const zoneId   = req.query.zone_id;
    const wardId   = req.query.ward_id;
    const cabinetId = req.query.cabinet_id;

    const conditions = [];
    const params     = [];
    let   idx        = 1;

    if (['GVMC_EE', 'FIELD_ENGINEER'].includes(req.user.role) && req.user.zone_id) {
      conditions.push(`w.zone_id = $${idx++}`);
      params.push(req.user.zone_id);
    } else if (zoneId) {
      conditions.push(`w.zone_id = $${idx++}`);
      params.push(parseInt(zoneId));
    }

    if (status) {
      conditions.push(`p.current_status = $${idx++}`);
      params.push(status);
    }
    if (wardId) {
      conditions.push(`jb.ward_id = $${idx++}`);
      params.push(parseInt(wardId));
    }
    if (cabinetId) {
      conditions.push(`p.cabinet_id = $${idx++}`);
      params.push(parseInt(cabinetId));
    }

    const whereClause = conditions.length
      ? 'WHERE ' + conditions.join(' AND ')
      : '';

    params.push(limit, offset);

    const poles = await db.manyOrNone(`
      SELECT p.pole_id, p.pole_number, p.cabinet_id,
             p.wiring_type, p.luminaire_wattage, p.node_id,
             p.road_name, p.installation_date, p.last_maintenance,
             p.current_status, p.created_at,
             ST_Y(p.geolocation::geometry) AS latitude,
             ST_X(p.geolocation::geometry) AS longitude,
             jb.cabinet_serial_no, jb.ward_id,
             w.ward_number, w.secretariat_code,
             z.zone_id, z.zone_name
      FROM poles p
      JOIN junction_boxes jb ON p.cabinet_id = jb.cabinet_id
      JOIN wards w ON jb.ward_id = w.ward_id
      JOIN zones z ON w.zone_id = z.zone_id
      ${whereClause}
      ORDER BY p.pole_number
      LIMIT $${idx++} OFFSET $${idx++}
    `, params);

    res.json({ ok: true, count: poles.length, data: poles });
  } catch (err) {
    logger.error('Get poles error', { error: err.message });
    res.status(500).json({ ok: false, error: 'Internal server error' });
  }
});

router.get('/:id', async (req, res) => {
  try {
    const pole = await db.oneOrNone(`
      SELECT p.*,
             ST_Y(p.geolocation::geometry) AS latitude,
             ST_X(p.geolocation::geometry) AS longitude,
             jb.cabinet_serial_no, jb.ward_id,
             jb.contactor_status, jb.last_heartbeat,
             w.ward_number, w.secretariat_code,
             w.ward_amenity_sec_name, w.ward_amenity_sec_phone,
             z.zone_id, z.zone_name
      FROM poles p
      JOIN junction_boxes jb ON p.cabinet_id = jb.cabinet_id
      JOIN wards w ON jb.ward_id = w.ward_id
      JOIN zones z ON w.zone_id = z.zone_id
      WHERE p.pole_id = $1
    `, [parseInt(req.params.id)]);

    if (!pole) return res.status(404).json({ ok: false, error: 'Pole not found' });

    if (['GVMC_EE', 'FIELD_ENGINEER'].includes(req.user.role) &&
        req.user.zone_id &&
        pole.zone_id !== req.user.zone_id) {
      return res.status(403).json({ ok: false, error: 'Access denied' });
    }

    res.json({ ok: true, data: pole });
  } catch (err) {
    logger.error('Get pole error', { error: err.message });
    res.status(500).json({ ok: false, error: 'Internal server error' });
  }
});

router.post('/',
  requireRole('SUPER_ADMIN', 'GVMC_COMMISSIONER', 'GVMC_EE'),
  async (req, res) => {
    const { error, value } = createPoleSchema.validate(req.body);
    if (error) return res.status(400).json({ ok: false, error: error.details[0].message });

    try {
      const existing = await db.oneOrNone(
        'SELECT pole_id FROM poles WHERE pole_number = $1', [value.pole_number]
      );
      if (existing) {
        return res.status(409).json({
          ok: false, error: 'Pole number already exists'
        });
      }

      const cabinet = await db.oneOrNone(`
        SELECT jb.cabinet_id, w.zone_id
        FROM junction_boxes jb
        JOIN wards w ON jb.ward_id = w.ward_id
        WHERE jb.cabinet_id = $1
      `, [value.cabinet_id]);

      if (!cabinet) {
        return res.status(404).json({ ok: false, error: 'Junction box not found' });
      }

      if (req.user.role === 'GVMC_EE' && req.user.zone_id && cabinet.zone_id !== req.user.zone_id) {
        return res.status(403).json({ ok: false, error: 'Access denied for this zone' });
      }

      const pole = await db.one(`
        INSERT INTO poles
          (pole_number, cabinet_id, wiring_type, luminaire_wattage,
           node_id, geolocation, road_name, installation_date)
        VALUES ($1, $2, $3, $4, $5,
                ST_SetSRID(ST_MakePoint($7, $6), 4326),
                $8, $9)
        RETURNING pole_id, pole_number, current_status, created_at
      `, [
        value.pole_number,
        value.cabinet_id,
        value.wiring_type,
        value.luminaire_wattage,
        value.node_id || null,
        value.latitude,
        value.longitude,
        value.road_name || null,
        value.installation_date || null,
      ]);

      await auditLog(req.user.user_id, 'POLE_CREATED', 'poles',
        pole.pole_id, true, { pole_number: value.pole_number }, req);

      logger.info('Pole created', { pole_id: pole.pole_id, by: req.user.user_id });
      res.status(201).json({ ok: true, data: pole });
    } catch (err) {
      logger.error('Create pole error', { error: err.message });
      res.status(500).json({ ok: false, error: 'Internal server error' });
    }
  }
);

router.patch('/:id',
  requireRole('SUPER_ADMIN', 'GVMC_COMMISSIONER', 'GVMC_EE'),
  async (req, res) => {
    const { error, value } = updatePoleSchema.validate(req.body);
    if (error) return res.status(400).json({ ok: false, error: error.details[0].message });

    try {
      const pole = await db.oneOrNone(`
        SELECT p.pole_id, w.zone_id
        FROM poles p
        JOIN junction_boxes jb ON p.cabinet_id = jb.cabinet_id
        JOIN wards w ON jb.ward_id = w.ward_id
        WHERE p.pole_id = $1
      `, [parseInt(req.params.id)]);

      if (!pole) return res.status(404).json({ ok: false, error: 'Pole not found' });

      if (req.user.role === 'GVMC_EE' && req.user.zone_id && pole.zone_id !== req.user.zone_id) {
        return res.status(403).json({ ok: false, error: 'Access denied for this zone' });
      }

      const updates = [];
      const params  = [];
      let   idx     = 1;

      if (value.current_status) {
        updates.push(`current_status = $${idx++}`);
        params.push(value.current_status);
      }
      if (value.node_id !== undefined) {
        updates.push(`node_id = $${idx++}`);
        params.push(value.node_id);
      }
      if (value.road_name !== undefined) {
        updates.push(`road_name = $${idx++}`);
        params.push(value.road_name);
      }
      if (value.luminaire_wattage) {
        updates.push(`luminaire_wattage = $${idx++}`);
        params.push(value.luminaire_wattage);
      }
      if (value.wiring_type) {
        updates.push(`wiring_type = $${idx++}`);
        params.push(value.wiring_type);
      }
      if (value.last_maintenance !== undefined) {
        updates.push(`last_maintenance = $${idx++}`);
        params.push(value.last_maintenance);
      }

      if (!updates.length) {
        return res.status(400).json({ ok: false, error: 'No fields to update' });
      }

      params.push(parseInt(req.params.id));
      await db.none(
        `UPDATE poles SET ${updates.join(', ')} WHERE pole_id = $${idx}`,
        params
      );

      await auditLog(req.user.user_id, 'POLE_UPDATED', 'poles',
        parseInt(req.params.id), true, { changes: value }, req);

      res.json({ ok: true, message: 'Pole updated successfully' });
    } catch (err) {
      logger.error('Update pole error', { error: err.message });
      res.status(500).json({ ok: false, error: 'Internal server error' });
    }
  }
);

router.delete('/:id',
  requireRole('SUPER_ADMIN', 'GVMC_COMMISSIONER'),
  async (req, res) => {
    try {
      const pole = await db.oneOrNone(
        'SELECT pole_id, pole_number, current_status FROM poles WHERE pole_id = $1',
        [parseInt(req.params.id)]
      );
      if (!pole) return res.status(404).json({ ok: false, error: 'Pole not found' });

      if (pole.current_status === 'DECOMMISSIONED') {
        return res.status(400).json({ ok: false, error: 'Pole already decommissioned' });
      }

      await db.none(
        `UPDATE poles SET current_status = 'DECOMMISSIONED' WHERE pole_id = $1`,
        [parseInt(req.params.id)]
      );

      await auditLog(req.user.user_id, 'POLE_DECOMMISSIONED', 'poles',
        parseInt(req.params.id), true,
        { pole_number: pole.pole_number }, req);

      logger.warn('Pole decommissioned', {
        pole_id: parseInt(req.params.id),
        by: req.user.user_id
      });

      res.json({ ok: true, message: `Pole ${pole.pole_number} decommissioned` });
    } catch (err) {
      logger.error('Decommission pole error', { error: err.message });
      res.status(500).json({ ok: false, error: 'Internal server error' });
    }
  }
);

const { bulkImportPoles } = require('../services/bulkImportService');

router.post('/bulk-import',
  requireRole('SUPER_ADMIN'),
  async (req, res) => {
    try {
      const records = req.body?.poles || req.body;
      const summary = await bulkImportPoles(records, req.user.user_id);
      await auditLog(req.user.user_id, 'POLE_BULK_IMPORT', 'poles', null, true, {
        inserted: summary.inserted,
        updated: summary.updated,
        failed: summary.failed,
      }, req);
      res.status(201).json({ ok: true, ...summary });
    } catch (err) {
      logger.error('Bulk import error', { error: err.message });
      res.status(400).json({ ok: false, error: err.message });
    }
  }
);

router.get('/cabinets', async (req, res) => {
  try {
    const params = [];
    let zoneClause = '';
    if (req.user.role === 'GVMC_EE' && req.user.zone_id) {
      zoneClause = 'WHERE w.zone_id = $1';
      params.push(req.user.zone_id);
    } else if (req.query.zone_id) {
      zoneClause = 'WHERE w.zone_id = $1';
      params.push(parseInt(req.query.zone_id, 10));
    }

    const cabinets = await db.manyOrNone(`
      SELECT jb.cabinet_id, jb.cabinet_serial_no, jb.contactor_status,
             jb.last_heartbeat, jb.updated_at,
             w.ward_id, w.ward_number, w.secretariat_code,
             w.ward_amenity_sec_name, w.ward_amenity_sec_phone,
             z.zone_id, z.zone_name,
             ST_Y(jb.installation_location::geometry) AS latitude,
             ST_X(jb.installation_location::geometry) AS longitude,
             COUNT(p.pole_id)::int AS total_poles,
             COUNT(p.pole_id) FILTER (WHERE p.current_status != 'OPERATIONAL')::int AS faulty_poles,
             CASE
               WHEN jb.last_heartbeat IS NULL THEN true
               WHEN jb.last_heartbeat < NOW() - INTERVAL '15 minutes' THEN true
               ELSE false
             END AS is_stale
      FROM junction_boxes jb
      JOIN wards w ON jb.ward_id = w.ward_id
      JOIN zones z ON w.zone_id = z.zone_id
      LEFT JOIN poles p ON p.cabinet_id = jb.cabinet_id
      ${zoneClause}
      GROUP BY jb.cabinet_id, w.ward_id, z.zone_id
      ORDER BY faulty_poles DESC, is_stale DESC, z.zone_name, w.ward_number
    `, params);

    res.json({ ok: true, count: cabinets.length, cabinets });
  } catch (err) {
    logger.error('Get CCMS cabinets error', { error: err.message });
    res.status(500).json({ ok: false, error: 'Internal server error' });
  }
});

router.get('/chronic', async (req, res) => {
  try {
    const params = [];
    let zoneClause = '';
    if (req.user.role === 'GVMC_EE' && req.user.zone_id) {
      zoneClause = 'AND z.zone_id = $1';
      params.push(req.user.zone_id);
    } else if (req.query.zone_id) {
      zoneClause = 'AND z.zone_id = $1';
      params.push(parseInt(req.query.zone_id, 10));
    }

    const minFaults = Math.max(1, parseInt(req.query.min_faults || '2', 10));
    params.push(minFaults);
    const limitParamIdx = params.length;

    const poles = await db.manyOrNone(`
      SELECT p.pole_id, p.pole_number, p.wiring_type, p.luminaire_wattage,
             p.current_status, p.prior_faults, p.road_name, p.feeder_sequence,
             jb.cabinet_serial_no, w.ward_number, z.zone_name,
             ST_Y(p.geolocation::geometry) AS latitude,
             ST_X(p.geolocation::geometry) AS longitude,
             COUNT(wo.work_order_id)::int AS total_tickets,
             COUNT(wo.work_order_id) FILTER (WHERE wo.ticket_status != 'RESOLVED')::int AS open_tickets
      FROM poles p
      JOIN junction_boxes jb ON p.cabinet_id = jb.cabinet_id
      JOIN wards w ON jb.ward_id = w.ward_id
      JOIN zones z ON w.zone_id = z.zone_id
      LEFT JOIN work_orders wo ON wo.pole_id = p.pole_id
      WHERE p.prior_faults >= $${limitParamIdx}
        ${zoneClause}
      GROUP BY p.pole_id, jb.cabinet_serial_no, w.ward_number, z.zone_name
      ORDER BY p.prior_faults DESC, open_tickets DESC, p.pole_number
      LIMIT 100
    `, params);

    res.json({ ok: true, min_faults: minFaults, count: poles.length, poles });
  } catch (err) {
    logger.error('Get chronic poles error', { error: err.message });
    res.status(500).json({ ok: false, error: 'Internal server error' });
  }
});

module.exports = router;



