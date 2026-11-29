const express  = require('express');
const router   = express.Router();
const db       = require('../../config/database');
const logger   = require('../utils/logger');
const { runMonthlyBillingAudit, calcPenaltyA, calcPenaltyB } = require('../services/slaBillingService');
const { sendMonthlyReport, generateReportPreview }           = require('../services/reportService');
const { requireAuth, requireRole }                           = require('../middleware/auth');

// ─── Protect ALL billing routes ───────────────────────────────────────────────
router.use(requireAuth);

// ─── POST /api/v1/billing/audit ───────────────────────────────────────────────
router.post('/audit', requireRole('SUPER_ADMIN'), async (req, res) => {
  try {
    const report = await runMonthlyBillingAudit({ dryRun: false });
    res.json({ ok: true, report });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ─── POST /api/v1/billing/audit/dry-run ──────────────────────────────────────
router.post('/audit/dry-run', requireRole('SUPER_ADMIN', 'GVMC_COMMISSIONER'), async (req, res) => {
  try {
    const report = await runMonthlyBillingAudit({ dryRun: true });
    res.json({ ok: true, dry_run: true, report });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ─── GET /api/v1/billing/penalties ───────────────────────────────────────────
router.get('/penalties', requireRole('SUPER_ADMIN', 'GVMC_COMMISSIONER', 'GVMC_EE'), async (req, res) => {
  try {
    const rows = await db.manyOrNone(`
      SELECT wo.work_order_id, wo.fault_category, wo.reported_timestamp,
             wo.sla_deadline, wo.days_overdue, wo.penalty_deducted, wo.penalty_type,
             p.pole_number, p.luminaire_wattage,
             c.company_name AS contractor_name, z.zone_name
      FROM work_orders wo
      JOIN poles p ON wo.pole_id = p.pole_id
      JOIN junction_boxes jb ON p.cabinet_id = jb.cabinet_id
      JOIN wards w ON jb.ward_id = w.ward_id
      JOIN zones z ON w.zone_id = z.zone_id
      LEFT JOIN contractors c ON wo.contractor_id = c.contractor_id
      WHERE wo.penalty_deducted > 0
        AND wo.reported_timestamp >= date_trunc('month', NOW())
      ORDER BY wo.penalty_deducted DESC
    `);
    const total = rows.reduce((s, r) => s + parseFloat(r.penalty_deducted), 0);
    res.json({ ok: true, count: rows.length, total_penalties_inr: total.toFixed(2), data: rows });
  } catch (err) {
    logger.error('Penalties fetch error', { error: err.message });
    res.status(500).json({ ok: false, error: 'Internal server error' });
  }
});

// ─── GET /api/v1/billing/summary ─────────────────────────────────────────────
router.get('/summary', requireRole('SUPER_ADMIN', 'GVMC_COMMISSIONER', 'GVMC_EE'), async (req, res) => {
  try {
    const summary = await db.manyOrNone(`
      SELECT z.zone_name, c.company_name AS contractor_name,
             c.monthly_invoice_base, c.total_penalty_mtd,
             ROUND(c.monthly_invoice_base - c.total_penalty_mtd, 2) AS net_payable,
             ROUND(c.total_penalty_mtd / NULLIF(c.monthly_invoice_base, 0) * 100, 2) AS penalty_pct
      FROM contractors c
      LEFT JOIN zones z ON c.assigned_zone_id = z.zone_id
      ORDER BY c.total_penalty_mtd DESC
    `);
    res.json({ ok: true, by_contractor: summary });
  } catch (err) {
    logger.error('Billing summary error', { error: err.message });
    res.status(500).json({ ok: false, error: 'Internal server error' });
  }
});

// ─── POST /api/v1/billing/reset-counters ─────────────────────────────────────
router.post('/reset-counters', requireRole('SUPER_ADMIN'), async (req, res) => {
  try {
    await db.none(`UPDATE contractors SET total_penalty_mtd = 0, total_solved_daily = 0`);
    logger.warn('Monthly counters reset manually', { by: req.user.user_id });
    res.json({ ok: true, message: 'Monthly counters reset' });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'Internal server error' });
  }
});

// ─── GET /api/v1/billing/simulate ────────────────────────────────────────────
router.get('/simulate', (req, res) => {
  const w = parseInt(req.query.wattage       || 70);
  const d = parseInt(req.query.days_overdue  || 3);
  const u = parseInt(req.query.unresolved_poles || 10);
  const a = calcPenaltyA(w, d);
  const b = calcPenaltyB(d, u);
  res.json({
    ok: true,
    inputs: { wattage: w, days_overdue: d, unresolved_poles: u },
    penalty_a_energy_inr:    a.toFixed(2),
    penalty_b_demurrage_inr: b.toFixed(2),
    applied_penalty:         a >= b ? 'ENERGY' : 'DEMURRAGE',
    final_penalty_inr:       Math.max(a, b).toFixed(2),
  });
});

// ─── GET /api/v1/billing/report/preview ──────────────────────────────────────
router.get('/report/preview',
  requireRole('SUPER_ADMIN', 'GVMC_COMMISSIONER'),
  async (req, res) => {
    try {
      const html = await generateReportPreview();
      res.setHeader('Content-Type', 'text/html');
      res.send(html);
    } catch (err) {
      logger.error('Report preview error', { error: err.message });
      res.status(500).json({ ok: false, error: err.message });
    }
  }
);

// ─── POST /api/v1/billing/report/send ────────────────────────────────────────
router.post('/report/send',
  requireRole('SUPER_ADMIN'),
  async (req, res) => {
    try {
      const result = await sendMonthlyReport();
      res.json(result);
    } catch (err) {
      logger.error('Report send error', { error: err.message });
      res.status(500).json({ ok: false, error: err.message });
    }
  }
);

const { auditLog } = require('../middleware/auth');

router.get('/export/csv',
  requireRole('SUPER_ADMIN', 'GVMC_COMMISSIONER', 'GVMC_EE'),
  async (req, res) => {
    try {
      const params = [];
      let zoneFilter = '';
      if (req.user.role === 'GVMC_EE' && req.user.zone_id) {
        zoneFilter = 'AND w.zone_id = $1';
        params.push(req.user.zone_id);
      }

      const rows = await db.manyOrNone(`
        SELECT wo.work_order_id, p.pole_number, z.zone_name, w.ward_number,
               w.secretariat_code, w.ward_amenity_sec_name, w.ward_amenity_sec_phone,
               p.wiring_type, p.luminaire_wattage, wo.fault_category,
               wo.recommended_fault, wo.confidence_pct, wo.verified_fault,
               c.company_name AS contractor_name,
               wo.reported_timestamp, wo.sla_deadline, wo.resolved_timestamp,
               wo.ticket_status, wo.days_overdue, wo.penalty_type, wo.penalty_deducted
        FROM work_orders wo
        JOIN poles p ON wo.pole_id = p.pole_id
        JOIN junction_boxes jb ON p.cabinet_id = jb.cabinet_id
        JOIN wards w ON jb.ward_id = w.ward_id
        JOIN zones z ON w.zone_id = z.zone_id
        LEFT JOIN contractors c ON wo.contractor_id = c.contractor_id
        WHERE wo.reported_timestamp >= date_trunc('month', NOW())
          ${zoneFilter}
        ORDER BY wo.reported_timestamp DESC
      `, params);

      const headers = [
        'Work Order ID','Pole Number','Zone','Ward','Secretariat Code',
        'WAS Name','WAS Phone','Wiring','Wattage (W)','Fault Category',
        'Recommended Fault','Confidence (%)','Verified Fault','Contractor',
        'Reported At','SLA Deadline','Resolved At','Status',
        'Days Overdue','Penalty Type','Penalty Deducted (INR)'
      ];

      const esc = (val) => {
        if (val === null || val === undefined) return '';
        const s = val instanceof Date ? val.toISOString() : String(val);
        return `"${s.replace(/"/g, '""')}"`;
      };

      const csvLines = [headers.join(',')];
      for (const r of rows) {
        csvLines.push([
          r.work_order_id, r.pole_number, r.zone_name, r.ward_number, r.secretariat_code,
          r.ward_amenity_sec_name, r.ward_amenity_sec_phone, r.wiring_type, r.luminaire_wattage,
          r.fault_category, r.recommended_fault, r.confidence_pct, r.verified_fault,
          r.contractor_name, r.reported_timestamp, r.sla_deadline, r.resolved_timestamp,
          r.ticket_status, r.days_overdue, r.penalty_type, r.penalty_deducted
        ].map(esc).join(','));
      }

      await auditLog(req.user.user_id, 'SLA_REPORT_EXPORTED', 'work_orders', null, true, {
        row_count: rows.length, role: req.user.role
      }, req);

      const stamp = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="GVMC_Live_SLA_Audit_${stamp}.csv"`);
      res.send('\uFEFF' + csvLines.join('\r\n'));
    } catch (err) {
      logger.error('CSV export error', { error: err.message });
      res.status(500).json({ ok: false, error: 'Internal server error' });
    }
  }
);

module.exports = router;
