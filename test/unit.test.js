const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sendwa-unit-'));
process.env.COUNTRY_CODE = '62';
process.env.UTC_OFFSET = '+07:00';

const safe = require('../src/utils/safeUrl');
const { splitBubbles } = require('../src/utils/bubbles');
const { normalizePhone, toJid } = require('../src/utils/helpers');
const totp = require('../src/services/totp');
const cfg = require('../src/config');

test('SSRF: private and reserved addresses are blocked', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '172.20.1.1', '192.168.0.1', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', '::ffff:127.0.0.1', '::ffff:7f00:1', 'fe80::1', 'fd12::1', '64:ff9b::7f00:1', '2002:7f00:1::', 'not-an-ip']) assert.equal(safe.isBlockedIp(ip), true, ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.15.0.1', '172.32.0.1', '::ffff:8.8.8.8', '2606:4700:4700::1111']) assert.equal(safe.isBlockedIp(ip), false, ip);
});

test('SSRF: hostnames resolving to a private address are rejected', async () => {
  await assert.rejects(safe.assertPublicUrl('http://evil.example/', async () => [{ address: '10.0.0.5' }]));
  await assert.rejects(safe.assertPublicUrl('http://evil.example/', async () => [{ address: '8.8.8.8' }, { address: '127.0.0.1' }]));
  await assert.rejects(safe.safeRequest('http://127.0.0.1:1/'));
  await assert.rejects(safe.safeRequest('http://2130706433/'));
  await assert.rejects(safe.safeRequest('file:///etc/passwd'));
  assert.equal((await safe.assertPublicUrl('http://ok.example/', async () => [{ address: '8.8.8.8' }])).href, 'http://ok.example/');
});

test('link previews are parsed and never fetched from private addresses', async () => {
  const { linkPreview, parse } = require('../src/utils/linkPreview');
  assert.deepEqual(parse('<title>T</title><meta property="og:title" content="A &amp; B"><meta content=\'It is "ok"\' name="description">'), { title: 'A & B', description: 'It is "ok"' });
  assert.deepEqual(parse('<title> Only  title </title>'), { title: 'Only title', description: '' });
  assert.equal(await linkPreview('no link here'), null);
  assert.equal(await linkPreview('see http://127.0.0.1/admin'), null);
});

test('phone numbers are normalised with the configured country code', () => {
  assert.equal(normalizePhone('0812-3456-7890'), '6281234567890');
  assert.equal(normalizePhone('+62 812 3456 7890'), '6281234567890');
  assert.equal(normalizePhone('81234567890'), '6281234567890');
  assert.equal(normalizePhone('0044 20 7946 0958'), '442079460958');
  assert.equal(toJid('081234567890'), '6281234567890@s.whatsapp.net');
  assert.equal(toJid('12'), null);
});

test('long replies are split, numbered menus are not', () => {
  assert.equal(splitBubbles('Hi').length, 1);
  assert.equal(splitBubbles('Welcome\n\n1. Price\n2. Info\n\n' + 'x '.repeat(200)).length, 1);
  const n = splitBubbles(['a', 'b', 'c', 'd', 'e'].map((c) => (c + ' ').repeat(50)).join('\n\n')).length;
  assert.ok(n > 1 && n <= 3);
});

test('secrets survive an encrypt/decrypt round trip and reject tampering', () => {
  const blob = totp.encrypt('sk-test');
  assert.ok(!blob.includes('sk-test'));
  assert.equal(totp.decrypt(blob), 'sk-test');
  const [iv, tag] = blob.split('.');
  assert.throws(() => totp.decrypt([iv, tag, Buffer.from('zzzzzzz').toString('base64')].join('.')));
});

test('uploads of unknown type are always downloaded, never rendered', () => {
  const { uploadHeaders, SAFE_EXT } = require('../src/utils/upload');
  const get = (f) => { const h = {}; uploadHeaders({ setHeader: (k, v) => { h[k] = v; } }, f); return h; };
  for (const e of ['html', 'xhtml', 'xht', 'shtml', 'svg', 'xml', 'js', 'bin']) { assert.equal(SAFE_EXT.has(e), false, e); assert.equal(get('/x/a.' + e)['Content-Disposition'], 'attachment', e); }
  assert.equal(get('/x/a.pdf')['Content-Disposition'], undefined);
});

test('session secret is generated once with private permissions', () => {
  const f = path.join(process.env.DATA_DIR, 'session.secret');
  if (process.env.SESSION_SECRET) return;
  assert.equal(fs.readFileSync(f, 'utf8'), cfg.SESSION_SECRET);
  if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o077, 0);
  assert.equal(cfg.UTC_OFFSET_MS, 7 * 3600e3);
});

test('every template and script parses, English dictionaries load', () => {
  const ejs = require('ejs');
  const tr = require('../src/i18n/transform');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  for (const f of walk(path.join(__dirname, '..', 'src', 'views')).filter((x) => x.endsWith('.ejs'))) {
    const src = fs.readFileSync(f, 'utf8');
    ejs.compile(src, { filename: f, client: false });
    ejs.compile(tr.translateSourceFor(f, src), { filename: f, client: false });
  }
  for (const f of ['ui.js', 'bot-editor.js']) new Function(tr.translateJsFile(path.join(cfg.PUBLIC_DIR, 'js', f))); // eslint-disable-line no-new-func
});

// ---------- mesin bot v1.1.0 ----------
const engine = require('../src/services/botEngine');
const botSvc = require('../src/services/bot');
const F = require('../src/services/botFields');
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const flow = (nodes, edges, bot = {}) => {
  const id = new Map(nodes.map((n, i) => [n.id, uid(i + 1)]));
  const g = botSvc.normalizeGraph({ nodes: nodes.map((n) => ({ x: 0, y: 0, name: n.id, ...n, id: id.get(n.id) })), edges: edges.map(([a, b, match_type = 'any', match_value = '']) => ({ from: id.get(a), to: id.get(b), match_type, match_value })) });
  return botSvc.buildCfg({ fallback_mode: 'repeat', miss_limit: 3, ...bot }, g.nodes, g.edges);
};
const chat = (cfg, io = {}) => {
  let state = {};
  return async (text, extra = {}) => { const r = await engine.runStep(cfg, state, { text, type: 'text', name: 'Ani', phone: '628111111111', ...extra }, { buttons: true, saveEntry: async () => 'T1', findEntry: async () => null, ...io }); state = r.state; r.text = r.out.map((o) => o.text || o.type); return r; };
};

test('bot: ask validates, stores, saves an entry and sends the ticket', async () => {
  let saved;
  const cfg = flow([{ id: 's', type: 'start' }, { id: 'q1', type: 'ask', body: 'Email?', input_type: 'email', var_name: 'email' }, { id: 'q2', type: 'ask', body: 'Qty?', input_type: 'number', var_name: 'qty' }, { id: 'sv', type: 'save', form_name: 'Order', var_value: 'qty, email' }, { id: 'l', type: 'label', label_name: 'Buyer' }, { id: 'e', type: 'end', body: '{{no_tiket}} {{qty}} {{email}} [{{missing}}]' }],
    [['s', 'q1'], ['q1', 'q2', 'ok'], ['q2', 'sv', 'ok'], ['sv', 'l'], ['l', 'e']]);
  const say = chat(cfg, { saveEntry: async (n, d) => { saved = d; return 'TX9'; } });
  assert.deepEqual((await say('hi')).text, ['Email?']);
  assert.equal((await say('nope')).state.miss, 1);
  assert.deepEqual((await say('Ani@Mail.com')).text, ['Qty?']);
  const r = await say('1.500');
  assert.deepEqual(r.text, ['TX9 1500 ani@mail.com []']);
  assert.deepEqual(saved, [['qty', '1500'], ['email', 'ani@mail.com']]);
  assert.deepEqual(r.state.labels, ['Buyer']); assert.equal(r.state.nodeId, null);
});

test('bot: too many wrong answers follow "fail", or hand over without that path', async () => {
  const nodes = [{ id: 's', type: 'start' }, { id: 'q', type: 'ask', body: 'N?', input_type: 'number', var_name: 'n', max_try: 2 }, { id: 'm', type: 'message', body: 'sorry' }];
  let say = chat(flow(nodes, [['s', 'q'], ['q', 'm', 'fail']])); await say('hi'); await say('x'); assert.deepEqual((await say('y')).text, ['sorry']);
  say = chat(flow(nodes, [['s', 'q']])); await say('hi'); await say('x'); assert.equal((await say('y')).state.mode, 'human');
});

test('bot: answer types', () => {
  const a = (t, text) => engine.parseAnswer(t, { text });
  assert.equal(a('number', 'Rp 1.250.000'), '1250000'); assert.equal(a('number', '2,5'), '2.5'); assert.equal(a('number', '12 pcs'), null);
  assert.equal(a('phone', '0812-3456-7890'), '6281234567890'); assert.equal(a('phone', 'abc'), null);
  assert.equal(a('date', '1/2/2026'), '01/02/2026'); assert.equal(a('date', '31/02/2026'), null); assert.equal(a('date', '2026-12-31'), '31/12/2026');
  assert.equal(a('media', 'text'), null); assert.equal(a('text', '  '), null);
});

test('bot: opening hours, holidays and ranges past midnight', () => {
  const at = (iso) => ({ now: () => Date.parse(iso + '+07:00') });
  const n = { hours: [{ day: 1, open: '08:00', close: '17:00' }, { day: 6, open: '20:00', close: '02:00' }], holidays: ['2026-12-21'] };
  for (const [t, want] of [['2026-12-28T08:00:00', true], ['2026-12-28T17:00:00', false], ['2026-12-28T07:59:00', false], ['2026-12-21T10:00:00', false], ['2026-12-26T23:00:00', true], ['2026-12-27T01:59:00', true], ['2026-12-27T02:00:00', false]]) assert.equal(engine.isOpen(n, at(t)), want, t);
});

test('bot: delay, continue immediately, timeout path, random split, conditions on stored data', async () => {
  const cfg = flow([{ id: 's', type: 'start' }, { id: 'a', type: 'message', body: 'A' }, { id: 'd', type: 'delay', delay_seconds: 7 }, { id: 'v', type: 'set', var_name: 'score', var_value: '4' }, { id: 'i', type: 'if', conds: [{ field: 'var:score', operator: 'between', value: '4-5' }] }, { id: 'b', type: 'message', body: 'B', timeout_minutes: 10 }, { id: 'z', type: 'message', body: 'still there?' }],
    [['s', 'a'], ['a', 'd', 'next'], ['d', 'v'], ['v', 'i'], ['i', 'b', 'yes'], ['b', 'z', 'timeout']]);
  const say = chat(cfg); const r = await say('hi');
  assert.deepEqual(r.out.map((o) => o.type === '_wait' ? o.seconds : o.text), ['A', 7, 'B']); assert.equal(r.state.timeout, 10); assert.equal(r.path.length, 6);
  assert.deepEqual((await say('', { timeout: true })).text, ['still there?']);
  const g = botSvc.normalizeGraph({ nodes: [{ id: uid(1), type: 'start' }, { id: uid(2), type: 'random', conds: [{ id: uid(8), value: '0' }, { id: uid(9), value: '100' }] }, { id: uid(3), type: 'message', body: 'one' }, { id: uid(4), type: 'message', body: 'two' }], edges: [{ from: uid(1), to: uid(2) }, { from: uid(2), to: uid(3), match_type: 'case', match_value: uid(8) }, { from: uid(2), to: uid(4), match_type: 'case', match_value: uid(9) }] });
  for (let i = 0; i < 20; i++) assert.deepEqual((await chat(botSvc.buildCfg({}, g.nodes, g.edges))('x')).text, ['two']);
});

test('bot: an endless loop stops and names reserved by the system cannot be overwritten', async () => {
  const r = await chat(flow([{ id: 's', type: 'start' }, { id: 'a', type: 'message', body: 'A' }, { id: 'b', type: 'message', body: 'B' }], [['s', 'a'], ['a', 'b', 'next'], ['b', 'a', 'next']]))('hi');
  assert.ok(r.out.length <= 12);
  for (const x of ['nama', 'Nomor', '__proto__', '1', '']) assert.ok(!['nama', 'nomor', '__proto__'].includes(F.varName(x)), x);
  assert.equal(F.varName('Alamat Rumah'), 'alamat_rumah');
});

test('bot: every template is valid and survives export and import', () => {
  const T = require('../src/services/botTemplates'); const P = require('../src/services/botPortable'); const { fullNode } = require('../src/services/botAssist');
  for (const lang of ['id', 'en']) for (const t of T.list(lang)) {
    const round = (flowJson) => { const { gNodes, gEdges } = P.portableToGraph(flowJson, lang); const g = botSvc.normalizeGraph({ nodes: gNodes, edges: gEdges }); return { cfg: botSvc.buildCfg({}, g.nodes, g.edges, true), graph: { nodes: g.nodes.map((n) => fullNode({ ...n, type: n.node_type, x: n.pos_x, y: n.pos_y })), edges: g.edges.map((e) => ({ from: e.from_node_id, to: e.to_node_id, match_type: e.match_type, match_value: e.match_value })) } }; };
    const a = round(T.get(lang, t.id)); assert.deepEqual(botSvc.analyze(a.cfg), [], t.id);
    const f1 = P.toPortable(a.graph, 'x').flow; const f2 = P.toPortable(round(f1).graph, 'x').flow; assert.deepEqual(f2, f1, t.id);
  }
});

test('CSV cells cannot start a spreadsheet formula', () => {
  const { csvCell } = require('../src/services/contacts');
  assert.equal(csvCell('=1+1'), '"\'=1+1"'); assert.equal(csvCell('a"b'), '"a""b"');
});

test('private webhook addresses are blocked unless ALLOW_PRIVATE_URLS=1', () => {
  const { isSafeWebhookUrl } = require('../src/utils/helpers'); const old = process.env.ALLOW_PRIVATE_URLS;
  try {
    delete process.env.ALLOW_PRIVATE_URLS; assert.equal(isSafeWebhookUrl('http://localhost:5678/webhook/x'), false);
    process.env.ALLOW_PRIVATE_URLS = '1'; assert.equal(isSafeWebhookUrl('http://localhost:5678/webhook/x'), true); assert.equal(isSafeWebhookUrl('file:///etc/passwd'), false);
  } finally { if (old === undefined) delete process.env.ALLOW_PRIVATE_URLS; else process.env.ALLOW_PRIVATE_URLS = old; }
});
