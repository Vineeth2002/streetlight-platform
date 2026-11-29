const express = require('express');
const bcrypt  = require('bcryptjs');
const Joi     = require('joi');
const router  = express.Router();
const db      = require('../../config/database');
const logger  = require('../utils/logger');
const { requireAuth, requireRole, auditLog } = require('../middleware/auth');

router.use(requireAuth);
router.use(requireRole('SUPER_ADMIN'));

const createUserSchema = Joi.object({
  full_name:     Joi.string().min(2).max(150).required(),
  email:         Joi.string().email().required(),
  password:      Joi.string().min(8).required(),
  role:          Joi.string().valid(
    'SUPER_ADMIN','GVMC_COMMISSIONER','GVMC_EE',
    'CONTRACTOR','FIELD_ENGINEER','READ_ONLY'
  ).required(),
  zone_id:       Joi.number().integer().optional().allow(null),
  contractor_id: Joi.number().integer().optional().allow(null),
});

router.get('/users', async (req, res) => {
  try {
    const users = await db.manyOrNone(`
      SELECT u.user_id, u.full_name, u.email, u.role,
             u.zone_id, u.contractor_id,
             u.is_active, u.last_login, u.created_at,
             z.zone_name, c.company_name
      FROM users u
      LEFT JOIN zones z ON u.zone_id = z.zone_id
      LEFT JOIN contractors c ON u.contractor_id = c.contractor_id
      ORDER BY u.created_at DESC
    `);
    res.json({ ok: true, count: users.length, users });
  } catch (err) {
    logger.error('Get users error', { error: err.message });
    res.status(500).json({ ok: false, error: 'Internal server error' });
  }
});

router.post('/users', async (req, res) => {
  const { error, value } = createUserSchema.validate(req.body);
  if (error) return res.status(400).json({ ok: false, error: error.details[0].message });

  try {
    const existing = await db.oneOrNone(
      'SELECT user_id FROM users WHERE email = $1',
      [value.email.toLowerCase()]
    );
    if (existing) {
      return res.status(409).json({ ok: false, error: 'Email already exists' });
    }

    const hash = await bcrypt.hash(value.password, 10);

    const user = await db.one(`
      INSERT INTO users (full_name, email, password_hash, role, zone_id, contractor_id)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING user_id, full_name, email, role, zone_id, contractor_id, created_at
    `, [
      value.full_name,
      value.email.toLowerCase(),
      hash,
      value.role,
      value.zone_id || null,
      value.contractor_id || null,
    ]);

    await auditLog(req.user.user_id, 'USER_CREATED', 'users', user.user_id, true, {
      created_email: user.email, role: user.role
    }, req);

    logger.info('User created', { created_by: req.user.user_id, new_user: user.email });
    res.status(201).json({ ok: true, user });
  } catch (err) {
    logger.error('Create user error', { error: err.message });
    res.status(500).json({ ok: false, error: 'Internal server error' });
  }
});

router.patch('/users/:id', async (req, res) => {
  const userId = parseInt(req.params.id);
  const { full_name, role, zone_id, contractor_id, is_active } = req.body;

  try {
    const user = await db.oneOrNone(
      'SELECT user_id FROM users WHERE user_id = $1', [userId]
    );
    if (!user) return res.status(404).json({ ok: false, error: 'User not found' });

    const updates = [];
    const params  = [];
    let   idx     = 1;

    if (full_name !== undefined) {
      updates.push(`full_name = $${idx++}`);
      params.push(full_name);
    }
    if (role !== undefined) {
      updates.push(`role = $${idx++}`);
      params.push(role);
    }
    if (zone_id !== undefined) {
      updates.push(`zone_id = $${idx++}`);
      params.push(zone_id || null);
    }
    if (contractor_id !== undefined) {
      updates.push(`contractor_id = $${idx++}`);
      params.push(contractor_id || null);
    }
    if (is_active !== undefined) {
      updates.push(`is_active = $${idx++}`);
      params.push(is_active);
    }

    if (!updates.length) {
      return res.status(400).json({ ok: false, error: 'No fields to update' });
    }

    params.push(userId);
    await db.none(
      `UPDATE users SET ${updates.join(', ')} WHERE user_id = $${idx}`,
      params
    );

    await auditLog(req.user.user_id, 'USER_UPDATED', 'users', userId, true, { role, is_active }, req);
    res.json({ ok: true, message: 'User updated successfully' });
  } catch (err) {
    logger.error('Update user error', { error: err.message });
    res.status(500).json({ ok: false, error: 'Internal server error' });
  }
});

router.delete('/users/:id', async (req, res) => {
  const userId = parseInt(req.params.id);
  if (userId === req.user.user_id) {
    return res.status(400).json({ ok: false, error: 'Cannot deactivate your own account' });
  }
  try {
    await db.none('UPDATE users SET is_active = false WHERE user_id = $1', [userId]);
    await auditLog(req.user.user_id, 'USER_DEACTIVATED', 'users', userId, true, {}, req);
    res.json({ ok: true, message: 'User deactivated' });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'Internal server error' });
  }
});

router.post('/users/:id/reset-password', async (req, res) => {
  const userId = parseInt(req.params.id);
  const { new_password } = req.body;
  if (!new_password || new_password.length < 8) {
    return res.status(400).json({ ok: false, error: 'Password must be at least 8 characters' });
  }
  try {
    const hash = await bcrypt.hash(new_password, 10);
    await db.none('UPDATE users SET password_hash = $1 WHERE user_id = $2', [hash, userId]);
    await auditLog(req.user.user_id, 'PASSWORD_RESET', 'users', userId, true, {}, req);
    res.json({ ok: true, message: 'Password reset successfully' });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'Internal server error' });
  }
});

router.get('/audit-log', async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit) || 50, 200);
  try {
    const logs = await db.manyOrNone(`
      SELECT al.*, u.full_name, u.email
      FROM audit_log al
      LEFT JOIN users u ON al.user_id = u.user_id
      ORDER BY al.created_at DESC
      LIMIT $1
    `, [limit]);
    res.json({ ok: true, count: logs.length, logs });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'Internal server error' });
  }
});

const crypto = require('crypto');

router.get('/api-keys', async (req, res) => {
  try {
    const keys = await db.manyOrNone(`
      SELECT k.key_id, k.name, k.role, k.zone_id, k.last_used,
             k.expires_at, k.is_active, k.created_at, z.zone_name
      FROM api_keys k
      LEFT JOIN zones z ON k.zone_id = z.zone_id
      ORDER BY k.created_at DESC
    `);
    res.json({ ok: true, count: keys.length, keys });
  } catch (err) {
    logger.error('Get API keys error', { error: err.message });
    res.status(500).json({ ok: false, error: 'Internal server error' });
  }
});

router.post('/api-keys', async (req, res) => {
  const { name, zone_id, expires_days } = req.body;
  if (!name || String(name).trim().length < 2) {
    return res.status(400).json({ ok: false, error: 'Gateway/key name is required' });
  }

  try {
    const rawKey  = 'gvmc_live_' + crypto.randomBytes(24).toString('hex');
    const keyHash = crypto.createHash('sha256').update(rawKey).digest('hex');
    const expiresAt = expires_days
      ? new Date(Date.now() + parseInt(expires_days, 10) * 86400000)
      : null;

    const created = await db.one(`
      INSERT INTO api_keys (key_hash, name, role, zone_id, expires_at)
      VALUES ($1, $2, 'IOT_GATEWAY', $3, $4)
      RETURNING key_id, name, role, zone_id, expires_at, created_at
    `, [keyHash, String(name).trim(), zone_id ? parseInt(zone_id, 10) : null, expiresAt]);

    await auditLog(req.user.user_id, 'API_KEY_CREATED', 'api_keys', created.key_id, true, {
      name: created.name, zone_id: created.zone_id
    }, req);

    res.status(201).json({
      ok: true,
      api_key: rawKey,
      note: 'Copy this key now — it will not be shown again.',
      key: created,
    });
  } catch (err) {
    logger.error('Create API key error', { error: err.message });
    res.status(500).json({ ok: false, error: 'Internal server error' });
  }
});

router.delete('/api-keys/:id', async (req, res) => {
  const keyId = parseInt(req.params.id, 10);
  try {
    await db.none('UPDATE api_keys SET is_active = false WHERE key_id = $1', [keyId]);
    await auditLog(req.user.user_id, 'API_KEY_REVOKED', 'api_keys', keyId, true, {}, req);
    res.json({ ok: true, message: 'API key revoked' });
  } catch (err) {
    logger.error('Revoke API key error', { error: err.message });
    res.status(500).json({ ok: false, error: 'Internal server error' });
  }
});

module.exports = router;

