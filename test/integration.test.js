// Menjalankan aplikasi sungguhan terhadap MariaDB/MySQL kosong. Aktif bila TEST_DB_NAME diisi.
// PERINGATAN: semua tabel di database TEST_DB_NAME akan dihapus.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const http = require('http');
const os = require('os');
const path = require('path');
const fs = require('fs');

const DB = process.env.TEST_DB_NAME;
const PORT = Number(process.env.TEST_PORT || 3999);
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sendwa-int-'));
const env = { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), APP_URL: BASE, DEFAULT_LANG: 'en', DB_NAME: DB || '', SESSION_SECRET: '' };
const PW = 'Correct-Horse1!';

class Client {
  constructor() { this.cookie = ''; }
  async req(method, url, body, headers = {}) {
    const res = await fetch(BASE + url, { method, redirect: 'manual', headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(this.cookie ? { Cookie: this.cookie } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const k = kv.split('=')[0]; this.cookie = [...this.cookie.split('; ').filter((x) => x && !x.startsWith(k + '=')), kv].join('; '); }
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* halaman HTML */ }
    return { status: res.status, location: res.headers.get('location'), text, json };
  }
}

let app; let log = '';
async function start() {
  log = '';
  app = spawn(process.execPath, ['app.js'], { cwd: path.join(__dirname, '..'), env });
  app.stdout.on('data', (d) => { log += d; }); app.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 100; i++) {
    if (app.exitCode !== null) break;
    if (await fetch(BASE + '/healthz').then((r) => r.ok, () => false)) return;
    await new Promise((ok) => setTimeout(ok, 200));
  }
  throw new Error('App did not start:\n' + log);
}
const stop = () => new Promise((ok) => { if (!app || app.exitCode !== null) return ok(); app.once('exit', ok); app.kill('SIGTERM'); });

test('fresh install to working bot', { skip: !DB && 'set TEST_DB_NAME to run' }, async (t) => {
  const mysql = require('mysql2/promise');
  const db = await mysql.createConnection({ host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER, password: process.env.DB_PASS, database: DB });
  await db.query("SET time_zone='+07:00'");
  await db.query('SET FOREIGN_KEY_CHECKS=0');
  for (const r of (await db.query('SHOW TABLES'))[0]) await db.query('DROP TABLE `' + Object.values(r)[0] + '`');
  await db.query('SET FOREIGN_KEY_CHECKS=1');

  // penyedia AI tiruan yang kompatibel OpenAI
  let aiCalls = 0;
  const ai = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'good' }, { id: 'broken' }] }));
      aiCalls++;
      const p = JSON.parse(b);
      if (p.model === 'broken') { res.statusCode = 429; return res.end(JSON.stringify({ error: { message: 'quota exceeded' } })); }
      const ask = p.messages[p.messages.length - 1].content;
      const m = ask.includes('PERMINTAAN:') ? JSON.stringify({ ringkasan: ['Added a node'], upsert_nodes: [{ id: 'promo', type: 'message', name: 'Promo', msg_type: 'text', body: 'Promo!', x: 0, y: 700 }], delete_nodes: [], edges_of: {} }) : 'We open at nine.';
      return res.end(JSON.stringify({ choices: [{ message: { content: m } }] }));
    });
  });
  await new Promise((ok) => ai.listen(0, '127.0.0.1', ok));
  t.after(async () => { await stop(); ai.close(); await db.end(); });

  await start();
  const c = new Client();

  await t.test('everything redirects to setup until an admin exists', async () => {
    for (const p of ['/', '/devices', '/login']) { const r = await c.req('GET', p); assert.equal(r.status, 302); assert.equal(r.location, '/setup'); }
    assert.equal((await c.req('GET', '/setup')).status, 200);
    assert.equal((await c.req('GET', '/api/v1/devices')).status, 401);
  });

  const code = fs.readFileSync(path.join(dataDir, 'setup-code.txt'), 'utf8').trim();
  await t.test('setup needs the code, a strong password, and runs once', async () => {
    assert.ok(log.includes(code));
    const body = { name: 'Admin', email: 'admin@example.com', password: PW };
    assert.equal((await c.req('POST', '/auth/setup', { ...body, code: 'WRONG' })).status, 403);
    assert.equal((await c.req('POST', '/auth/setup', { ...body, code, password: 'weak' })).status, 422);
    const both = await Promise.all([c.req('POST', '/auth/setup', { ...body, code }), new Client().req('POST', '/auth/setup', { ...body, email: 'second@example.com', code })]);
    assert.deepEqual(both.map((r) => r.status).filter((s) => s === 200).length, 1);
    const [[n]] = await db.query("SELECT COUNT(*) AS n FROM users WHERE role='admin'");
    assert.equal(Number(n.n), 1);
    assert.equal((await new Client().req('POST', '/auth/setup', { ...body, code })).status, 409);
    assert.equal(fs.existsSync(path.join(dataDir, 'setup-code.txt')), false);
    const [[u]] = await db.query("SELECT email FROM users WHERE role='admin'");
    c.cookie = '';
    assert.equal((await c.req('POST', '/auth/login', { email: u.email, password: PW })).status, 200);
  });

  await t.test('registration does not exist', async () => {
    assert.equal((await new Client().req('POST', '/auth/register', { name: 'x', email: 'x@example.com', password: PW })).json?.ok ?? false, false);
    assert.equal((await db.query('SELECT COUNT(*) AS n FROM users'))[0][0].n, 1);
  });

  let deviceId; let key;
  await t.test('device, API key, messages, flood limit', async () => {
    let r = await c.req('POST', '/ajax/devices', { name: 'Main' }); assert.equal(r.status, 200, r.text); deviceId = r.json.id;
    r = await c.req('POST', '/ajax/api-keys', { name: 'k' }); key = r.json.key;
    const H = { 'X-API-Key': key };
    assert.equal((await new Client().req('GET', '/api/v1/devices', null, H)).json.data.length, 1);
    assert.equal((await new Client().req('GET', '/api/v1/devices', null, { 'X-API-Key': 'nope' })).status, 401);
    r = await c.req('PATCH', '/ajax/devices/' + deviceId, { name: 'Main', flood_chat_10min: 2 }); assert.equal(r.status, 200, r.text);
    const send = (extra) => new Client().req('POST', '/api/v1/messages', { device_id: deviceId, to: '081234567890', text: 'hi', queue_if_offline: true, ...extra }, H);
    r = await send(); assert.equal(r.status, 201, r.text); assert.equal(r.json.data.to, '6281234567890');
    assert.equal((await send()).status, 201);
    r = await send(); assert.equal(r.status, 429); assert.ok(r.json.retry_after > 0);
    r = await send({ priority: 'high' }); assert.equal(r.status, 201); assert.equal(r.json.data.priority, 'high');
    assert.equal((await send({ to: '081200000001', type: 'image', media_url: 'http://169.254.169.254/x.png' })).status, 422);
    assert.equal((await send({ to: '081200000002', type: 'buttons', text: 'Pick', buttons: [{ type: 'reply', id: 'a', label: 'A' }] })).status, 201);
    assert.equal((await c.req('POST', '/ajax/webhooks', { device_id: deviceId, url: 'http://127.0.0.1/hook' })).status, 422);
  });

  let botId;
  await t.test('shared AI models with failover serve AI Chat and the bot', async () => {
    let r = await c.req('POST', '/ajax/ai/providers', { kind: 'compat', name: 'Local', base_url: `http://127.0.0.1:${ai.address().port}/v1`, api_key: 'sk-local-123456' });
    assert.equal(r.status, 200, r.text); const pid = r.json.id;
    assert.ok(!(await c.req('GET', '/ai/providers')).text.includes('sk-local-123456'));
    assert.deepEqual((await c.req('GET', `/ajax/ai/providers/${pid}/models`)).json.models.sort(), ['broken', 'good']);
    r = await c.req('POST', '/ajax/ai/models', { provider_id: pid, models: 'broken\ngood' }); assert.equal(r.json.added, 2);
    r = await c.req('POST', '/ajax/bot', { device_id: deviceId }); assert.equal(r.status, 200, r.text); botId = r.json.id;
    const page = (await c.req('GET', '/bot')).text; assert.ok(page.includes(botId));
    const flow = (await c.req('GET', `/ajax/bot/${botId}/export`)).json; assert.equal(flow.format, 'sendwa-bot-flow');
    const id = '11111111-1111-4111-8111-111111111111'; const st = '22222222-2222-4222-8222-222222222222';
    const graph = { nodes: [{ id: st, type: 'start', name: 'Start', x: 0, y: 0 }, { id, type: 'ai', name: 'AI', x: 300, y: 0, ai_knowledge: 'Open at nine', is_fallback: true }], edges: [{ from: st, to: id, match_type: 'any' }] };
    r = await c.req('POST', `/ajax/bot/${botId}/simulate`, { graph, state: { mode: 'ai', nodeId: id, miss: 0 }, input: { text: 'When do you open?' }, history: [] });
    assert.equal(r.status, 200, r.text); assert.ok(JSON.stringify(r.json.out).includes('We open at nine.'), r.text);
    r = await c.req('POST', `/ajax/bot/${botId}/assist`, { message: 'add a promo step', graph, history: [] }); assert.equal(r.status, 202, r.text);
    let j; for (let i = 0; i < 40; i++) { j = (await c.req('GET', `/ajax/bot/${botId}/assist/${r.json.job_id}`)).json; if (j.status !== 'running') break; await new Promise((ok) => setTimeout(ok, 150)); }
    assert.equal(j.status, 'done', JSON.stringify(j)); assert.equal(j.added.length, 1);
    assert.ok(aiCalls >= 3);
    const [logs] = await db.query('SELECT source, status, error_type FROM ai_logs');
    assert.ok(logs.some((l) => l.source === 'bot' && l.status === 'error' && l.error_type === 'quota') && logs.some((l) => l.source === 'chat_ai' && l.status === 'ok'));
  });

  await t.test('every page renders in both languages', async () => {
    for (const lang of ['id', 'en']) {
      await c.req('GET', '/?lang=' + lang);
      for (const p of ['/', '/devices', '/send', '/messages', '/groups', '/inbox', '/broadcasts', '/bot', '/contacts', '/forms', '/sumber-data', '/auto-replies', '/n8n', '/developer', '/docs', '/ai/providers', '/ai/models', '/ai/logs', '/team', '/settings']) {
        const r = await c.req('GET', p); assert.equal(r.status, 200, `${lang} ${p}: ${r.text.slice(0, 300)}`);
      }
    }
    assert.equal((await c.req('GET', '/nope')).status, 404);
  });

  await t.test('real messages: order flow, contact data, labels, STOP, follow-up, tickets', async () => {
    Object.assign(process.env, env);
    await require('../src/wa/baileys').loadBaileys();
    const bot = require('../src/services/bot'); const contacts = require('../src/services/contacts'); const bc = require('../src/services/broadcast');
    const { pool } = require('../src/db');
    try {
      const g = (await c.req('GET', '/ajax/bot-templates/order')).json.graph;
      let r = await c.req('PUT', `/ajax/bot/${botId}/graph`, g); assert.equal(r.status, 200, r.text); assert.deepEqual(r.json.issues, []);
      const vs = (await c.req('GET', `/ajax/bot/${botId}/versions`)).json.versions; assert.equal(vs.length, 1);
      assert.ok((await c.req('GET', `/ajax/bot/${botId}/versions/${vs[0].id}`)).json.graph.nodes.length > 3);
      assert.equal((await c.req('GET', `/ajax/bot/${botId}/versions/..%2f..%2fsession`)).status, 404);
      r = await c.req('POST', `/ajax/bot/${botId}/active`, { active: true }); assert.equal(r.status, 200, r.text);
      const [[dev]] = await db.query('SELECT * FROM devices WHERE id=?', [deviceId]);
      const key = '6281377700001'; const jid = key + '@s.whatsapp.net';
      const say = async (body) => { const parsed = { type: 'text', body }; if (!(await contacts.onIncoming(dev, { key, chatJid: jid, name: 'Ani', parsed }))) await bot.handleIncoming(dev, { key, chatJid: jid, name: 'Ani', group: false, parsed }); };
      const last = async (src = 'bot') => (await db.query("SELECT body FROM messages WHERE remote_jid=? AND source=? AND direction='out' ORDER BY created_at DESC, seq DESC LIMIT 1", [jid, src]))[0][0].body;
      for (const m of ['hi', 'Shoes', '3', 'Main street 1']) await say(m);
      assert.match(await last(), /Quantity: \*3\*/);
      let [[bcRow]] = await db.query('SELECT * FROM bot_contacts WHERE contact_key=?', [key]); assert.ok(bcRow.node_id); assert.equal(bcRow.timeout_at, null);
      await say('1');
      const [[entry]] = await db.query('SELECT * FROM form_entries WHERE contact_key=?', [key]); assert.ok(entry); assert.ok((await last()).includes(entry.ticket_no));
      assert.equal((await db.query('SELECT field_value FROM form_entry_fields WHERE entry_id=? ORDER BY sort_order', [entry.id]))[0].map((x) => x.field_value).join('|'), 'Shoes|3|Main street 1');
      assert.ok((await c.req('GET', '/forms')).text.includes(entry.ticket_no));
      r = await c.req('PATCH', '/ajax/forms/' + entry.id, { status: 'process', note: 'packing' }); assert.equal(r.status, 200, r.text);
      assert.deepEqual(await require('../src/services/forms').find(dev.user_id, entry.ticket_no.toLowerCase()), { status: 'In progress', note: 'packing' });
      const visits = (await c.req('GET', `/ajax/bot/${botId}/stats?days=7`)).json.visits; assert.ok(Object.values(visits).every((n) => n >= 1) && Object.keys(visits).length >= 7);
      // tindak lanjut saat pelanggan diam
      await say('hello'); [[bcRow]] = await db.query('SELECT * FROM bot_contacts WHERE contact_key=?', [key]); assert.ok(bcRow.timeout_at);
      await bot.runTimeouts(); assert.match(await last(), /Which product/);
      await db.query('UPDATE bot_contacts SET timeout_at=NOW() - INTERVAL 1 MINUTE WHERE contact_key=?', [key]);
      await Promise.all([bot.runTimeouts(), bot.runTimeouts()]);
      assert.equal(Number((await db.query("SELECT COUNT(*) AS n FROM messages WHERE remote_jid=? AND body LIKE '%isn''t finished%'", [jid]))[0][0].n), 1);
      // label -> broadcast, STOP -> dilewati
      const label = (await c.req('GET', '/ajax/labels')).json.labels.find((l) => l.name === 'Buyer'); assert.equal(Number(label.total), 1);
      r = await c.req('POST', '/ajax/broadcasts', { device_id: deviceId, name: 'x', text: 'Hi {{nama}}, {{product}} {{none}}!', labels: [label.id], numbers: '081377700002' }); assert.equal(r.json.data.total, 2, r.text);
      assert.equal(await last('broadcast'), 'Hi Ani, Shoes !');
      await say('stop'); assert.match(await last('auto_reply'), /won't receive/);
      const [[q1]] = await db.query("SELECT status FROM messages WHERE remote_jid=? AND source='broadcast'", [jid]); assert.equal(q1.status, 'failed');
      r = await c.req('POST', '/ajax/broadcasts', { device_id: deviceId, name: 'x', text: 'Hi', labels: [label.id] }); assert.equal(r.status, 422);
      r = await c.req('POST', '/ajax/broadcasts', { device_id: deviceId, name: 'x', text: 'Hi', numbers: key + ' 081377700002' }); assert.equal(r.json.data.skipped, 1); assert.equal(r.json.data.total, 1);
      await say('START'); assert.equal((await contacts.optedOut(dev.user_id, [key])).size, 0);
      // kontak: impor, ubah, ekspor
      r = await c.req('POST', '/ajax/contacts/import', { text: '081377700009, Budi, VIP|Buyer\nabc' }); assert.deepEqual([r.json.added, r.json.bad_total], [1, 1]);
      assert.ok((await c.req('GET', '/contacts/export')).text.includes('"6281377700009","Budi","'));
      assert.ok((await c.req('GET', '/contacts?q=Budi')).text.includes('+6281377700009'));
      await c.req('POST', `/ajax/bot/${botId}/active`, { active: false });
    } finally { await pool.end(); void bc; }
  });

  await t.test('support agents only reach the chat', async () => {
    let r = await c.req('POST', '/ajax/team', { name: 'Agent', email: 'cs@example.com', password: PW }); assert.equal(r.status, 200, r.text);
    const cs = new Client();
    assert.equal((await cs.req('POST', '/auth/login', { email: 'cs@example.com', password: PW })).status, 200);
    assert.equal((await cs.req('GET', '/inbox')).status, 200);
    for (const p of ['/', '/devices', '/ai/providers', '/settings', '/team', '/contacts', '/forms']) assert.equal((await cs.req('GET', p)).location, '/inbox', p);
    for (const [m, p, b] of [['POST', '/ajax/api-keys', { name: 'x' }], ['DELETE', '/ajax/devices/' + deviceId], ['PATCH', '/ajax/account', { name: 'x' }], ['POST', '/ajax/ai/providers', {}], ['PUT', '/ajax/contacts/optout', {}], ['DELETE', '/ajax/contacts/x'], ['PATCH', '/ajax/forms/x', {}]]) assert.equal((await cs.req(m, p, b)).status, 403, p);
    r = await c.req('DELETE', '/ajax/team/' + r.json.id); assert.equal(r.status, 200);
    assert.equal((await cs.req('GET', '/inbox')).location, '/login');
  });

  await t.test('password change needs the current one and signs out other sessions', async () => {
    const [[u]] = await db.query("SELECT email FROM users WHERE role='admin'");
    const other = new Client(); await other.req('POST', '/auth/login', { email: u.email, password: PW });
    assert.equal((await c.req('PATCH', '/ajax/account', { current_password: 'x', new_password: 'New-Password2!' })).status, 422);
    assert.equal((await c.req('PATCH', '/ajax/account', { current_password: PW, new_password: 'New-Password2!' })).status, 200);
    assert.equal((await other.req('GET', '/devices')).location, '/login');
    assert.equal((await c.req('GET', '/devices')).status, 200);
  });

  await t.test('restart keeps data, sessions and encrypted keys', async () => {
    await stop(); await start();
    assert.equal((await c.req('GET', '/devices')).status, 200);
    assert.ok(!log.includes('setup'));
    const [[m]] = await db.query("SELECT id FROM ai_models WHERE model='good'");
    assert.equal((await c.req('POST', `/ajax/ai/models/${m.id}/test`)).status, 200);
  });
});
