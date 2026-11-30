const express = require('express');
const router  = express.Router();
const Joi     = require('joi');
const db      = require('../../config/database');
const logger  = require('../utils/logger');
const { requireAuth, requireRole, auditLog } = require('../middleware/auth');

router.use(requireAuth);

const upsertSchema = Joi.object({
  zone_id:           Joi.number().integer().positive().optional(),
  ward_id:           Joi.number().integer().positive().optional().allow(null),
  log_date:          Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).required(),
  energy_kwh:        Joi.number().min(0).max(10000000).required(),
  peak_kw:           Joi.number().min(0).max(1000000).optional().allow(null),
  avg_glow_pct:      Joi.number().min(0).max(100).optional().allow(null),
  weather_condition: Joi.string().valid(
    'CLEAR','RAIN','HEAVY_RAIN','CYCLONE_WIND','HEATWAVE','FOG'
  ).default('CLEAR'),
  temperature_c:     Joi.number().min(-10).max(60).optional().allow(null),
  rainfall_mm:       Joi.number().min(0).max(2000).optional().allow(null),
  event_type:        Joi.string().valid(
    'NONE','FESTIVAL','VIP_MOVEMENT','CIVIC_DRIVE','MAINTENANCE_SHUTDOWN'
  ).default('NONE'),
  event_notes:       Joi.string().max(1000).optional().allow('', null),
});

router.get('/', async (req, res) => {
  try {
    const conditions = [];
    const params     = [];
    let idx          = 1;

    const requestedZone = req.query.zone_id ? parseInt(req.query.zone_id, 10) : null;
    if (['GVMC_EE', 'FIELD_ENGINEER'].includes(req.user.role) && req.user.zone_id) {
      conditions.push(`c.zone_id = $${idx++}`);
      params.push(req.user.zone_id);
    } else if (requestedZone) {
      conditions.push(`c.zone_id = $${idx++}`);
      params.push(requestedZone);
    }

    if (req.query.ward_id) {
      conditions.push(`c.ward_id = $${idx++}`);
      params.push(parseInt(req.query.ward_id, 10));
    }

    const limit = Math.min(Math.max(parseInt(req.query.limit || '30', 10) || 30, 1), 180);
    params.push(limit);

    const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = await db.any(`
      SELECT c.*, z.zone_name, w.ward_number
      FROM area_daily_power_context c
      JOIN zones z ON c.zone_id = z.zone_id
      LEFT JOIN wards w ON c.ward_id = w.ward_id
      ${whereSql}
      ORDER BY c.log_date DESC, c.context_id DESC
      LIMIT $${idx}
    `, params);

    const avgKwh = rows.length
      ? Number((rows.reduce((s, r) => s + (parseFloat(r.energy_kwh) || 0), 0) / rows.length).toFixed(2))
      : 0;

    res.json({ ok: true, data: rows, summary: { count: rows.length, avg_energy_kwh: avgKwh } });
  } catch (err) {
    logger.error('Get area power context error', { error: err.message });
    res.status(500).json({ ok: false, error: 'Internal server error' });
  }
});

router.post('/',
  requireRole('SUPER_ADMIN', 'GVMC_COMMISSIONER', 'GVMC_EE'),
  async (req, res) => {
    const { error, value } = upsertSchema.validate(req.body);
    if (error) return res.status(400).json({ ok: false, error: error.details[0].message });

    const targetZoneId = ['GVMC_EE'].includes(req.user.role) && req.user.zone_id
      ? req.user.zone_id
      : (value.zone_id || req.user.zone_id || 1);

    try {
      const zone = await db.oneOrNone('SELECT zone_id, zone_name FROM zones WHERE zone_id = $1', [targetZoneId]);
      if (!zone) return res.status(404).json({ ok: false, error: 'Zone not found' });

      const wardId = value.ward_id || null;
      if (wardId) {
        const ward = await db.oneOrNone('SELECT ward_id FROM wards WHERE ward_id = $1 AND zone_id = $2', [wardId, targetZoneId]);
        if (!ward) return res.status(400).json({ ok: false, error: 'Ward does not belong to selected zone' });
      }

      const saved = await db.one(`
        INSERT INTO area_daily_power_context (
          zone_id, ward_id, log_date, energy_kwh, peak_kw, avg_glow_pct,
          weather_condition, temperature_c, rainfall_mm, event_type, event_notes, recorded_by
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
        ON CONFLICT ON CONSTRAINT uq_area_daily_context
        DO UPDATE SET
          energy_kwh        = EXCLUDED.energy_kwh,
          peak_kw           = EXCLUDED.peak_kw,
          avg_glow_pct      = EXCLUDED.avg_glow_pct,
          weather_condition = EXCLUDED.weather_condition,
          temperature_c     = EXCLUDED.temperature_c,
          rainfall_mm       = EXCLUDED.rainfall_mm,
          event_type        = EXCLUDED.event_type,
          event_notes       = EXCLUDED.event_notes,
          recorded_by       = EXCLUDED.recorded_by,
          updated_at        = NOW()
        RETURNING *
      `, [
        targetZoneId,
        wardId,
        value.log_date,
        value.energy_kwh,
        value.peak_kw ?? null,
        value.avg_glow_pct ?? null,
        value.weather_condition,
        value.temperature_c ?? null,
        value.rainfall_mm ?? null,
        value.event_type,
        value.event_notes || null,
        req.user.user_id,
      ]);

      await auditLog(req.user.user_id, 'AREA_POWER_CONTEXT_UPSERTED', 'area_daily_power_context',
        saved.context_id, true, { zone_id: targetZoneId, log_date: value.log_date, event_type: value.event_type }, req);

      res.status(201).json({ ok: true, data: saved });
    } catch (err) {
      logger.error('Upsert area power context error', { error: err.message });
      res.status(500).json({ ok: false, error: 'Internal server error' });
    }
  }
);

module.exports = router;
