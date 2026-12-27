// Kirim event ke URL webhook pelanggan, ditandatangani HMAC-SHA256 (header X-Signature).
const crypto = require('crypto');
const cfg = require('../config');
const { q } = require('../db');
const { uuid } = require('../utils/helpers');
const { safeRequest } = require('../utils/safeUrl');

const FLAG = { 'message.in': 'on_message_in', 'message.status': 'on_message_status', connection: 'on_connection' };

async function fire(deviceId, event, data) {
  try {
    const flag = FLAG[event];
    if (!flag) return;
    const hooks = await q(`SELECT * FROM webhooks WHERE device_id=? AND is_active=1 AND ${flag}=1`, [deviceId]);
    if (!hooks.length) return;
    const body = JSON.stringify({ event, device_id: deviceId, ...data, timestamp: new Date().toISOString() });
    for (const h of hooks) deliver(h, event, body, 1);
  } catch (e) {
    console.error('[webhook]', e.message);
  }
}

async function deliver(hook, event, body, attempt) {
  let status = null;
  let error = null;
  try {
    const signature = crypto.createHmac('sha256', hook.secret).update(body).digest('hex');
    const res = await safeRequest(hook.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Signature': signature, 'X-Event': event, 'User-Agent': `${cfg.APP_NAME}-Webhook/1.0` },
      body,
      timeoutMs: 10000,
      maxBytes: 64 * 1024,
    });
    status = res.status;
    if (!res.ok) error = 'HTTP ' + res.status;
  } catch (e) {
    error = e.name === 'TimeoutError' ? 'Timeout 10 detik' : e.message;
  }
  await q('INSERT INTO webhook_logs (id, webhook_id, event, http_status, attempt, error_message) VALUES (?,?,?,?,?,?)',
    [uuid(), hook.id, event, status, attempt, error ? String(error).slice(0, 255) : null]).catch(() => {});
  if (error && attempt < 3) setTimeout(() => deliver(hook, event, body, attempt + 1), attempt * 30000);
  return { status, error };
}

// Tombol "Tes webhook" di dashboard
async function test(hook) {
  const body = JSON.stringify({ event: 'test', device_id: hook.device_id, message: 'Tes webhook berhasil', timestamp: new Date().toISOString() });
  return deliver(hook, 'test', body, 3);
}

module.exports = { fire, test };
