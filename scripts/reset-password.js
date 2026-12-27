// Lupa password: node scripts/reset-password.js email@anda.com [--reset-2fa]
// Forgot password. Prints a new random password and signs out every session.
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { q, one, pool } = require('../src/db');

(async () => {
  const email = String(process.argv[2] || '').trim().toLowerCase();
  if (!email) { console.error('Usage: node scripts/reset-password.js <email> [--reset-2fa]'); process.exitCode = 1; return; }
  const u = await one('SELECT id FROM users WHERE email=?', [email]);
  if (!u) { console.error('User not found: ' + email); process.exitCode = 1; return; }
  const pw = 'S' + crypto.randomBytes(9).toString('base64url') + '!7';
  await q('UPDATE users SET password_hash=? WHERE id=?', [await bcrypt.hash(pw, 10), u.id]);
  if (process.argv.includes('--reset-2fa')) {
    await q('UPDATE users SET totp_enabled=0, totp_secret=NULL, totp_last_step=0 WHERE id=?', [u.id]);
    await q('DELETE FROM user_recovery_codes WHERE user_id=?', [u.id]);
  }
  await q('DELETE FROM sessions WHERE data LIKE ?', [`%"userId":"${u.id}"%`]);
  console.log('New password: ' + pw);
})().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => pool.end());
