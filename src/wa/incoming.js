// Event dari WhatsApp: pesan masuk, klik tombol, dan status centang pesan keluar.
const fs = require('fs');
const path = require('path');
const pino = require('pino');
const cfg = require('../config');
const { q, one } = require('../db');
const rt = require('../realtime');
const { B } = require('./baileys');
const { uuid, jidToPhone, isGroup, isPhoneJid } = require('../utils/helpers');
const { UPLOAD_DIR, SAFE_EXT } = require('../utils/upload');

const logger = pino({ level: 'silent' });
const STATUS_BY_CODE = { 2: 'sent', 3: 'delivered', 4: 'read', 5: 'played' };
const RANK = { queued: 0, sending: 1, sent: 2, delivered: 3, read: 4, played: 5 };
const EXT = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'application/pdf': 'pdf',
};

function unwrap(message) {
  let m = message;
  for (let i = 0; i < 5; i++) {
    const inner = m?.ephemeralMessage?.message || m?.viewOnceMessage?.message || m?.viewOnceMessageV2?.message
      || m?.viewOnceMessageV2Extension?.message || m?.documentWithCaptionMessage?.message || m?.editedMessage?.message;
    if (!inner) break;
    m = inner;
  }
  return m;
}

// Pesan Baileys -> bentuk sederhana untuk disimpan
function parse(message) {
  const m = unwrap(message);
  if (!m) return null;
  if (m.conversation) return { type: 'text', body: m.conversation };
  if (m.extendedTextMessage?.text) return { type: 'text', body: m.extendedTextMessage.text };
  if (m.imageMessage) return { type: 'image', body: m.imageMessage.caption, mime: m.imageMessage.mimetype, media: true };
  if (m.videoMessage) return { type: 'video', body: m.videoMessage.caption, mime: m.videoMessage.mimetype, media: true };
  if (m.audioMessage) return { type: 'audio', mime: m.audioMessage.mimetype, ptt: !!m.audioMessage.ptt, media: true };
  if (m.documentMessage) return { type: 'document', body: m.documentMessage.caption, mime: m.documentMessage.mimetype, filename: m.documentMessage.fileName, media: true };
  if (m.stickerMessage) return { type: 'sticker', mime: m.stickerMessage.mimetype, media: true };
  if (m.locationMessage) {
    const l = m.locationMessage;
    return { type: 'location', lat: l.degreesLatitude, lng: l.degreesLongitude, name: l.name || l.address || null };
  }
  if (m.buttonsResponseMessage) {
    return { type: 'button_reply', body: m.buttonsResponseMessage.selectedDisplayText, reply: m.buttonsResponseMessage.selectedButtonId };
  }
  if (m.templateButtonReplyMessage) {
    return { type: 'button_reply', body: m.templateButtonReplyMessage.selectedDisplayText, reply: m.templateButtonReplyMessage.selectedId };
  }
  if (m.listResponseMessage) {
    return { type: 'list_reply', body: m.listResponseMessage.title, reply: m.listResponseMessage.singleSelectReply?.selectedRowId };
  }
  if (m.interactiveResponseMessage) {
    const nf = m.interactiveResponseMessage.nativeFlowResponseMessage;
    let id = null;
    try { id = JSON.parse(nf?.paramsJson || '{}').id || null; } catch { /* abaikan */ }
    return { type: 'button_reply', body: m.interactiveResponseMessage.body?.text || id, reply: id };
  }
  if (m.pollCreationMessage || m.pollCreationMessageV2 || m.pollCreationMessageV3) {
    const pc = m.pollCreationMessage || m.pollCreationMessageV2 || m.pollCreationMessageV3;
    return { type: 'poll', body: pc.name, poll: (pc.options || []).map((o) => o.optionName).filter(Boolean) };
  }
  if (m.contactMessage) return { type: 'other', body: 'Kontak: ' + (m.contactMessage.displayName || '') };
  return null; // reaksi, pesan protokol, dsb. diabaikan
}

async function saveMedia(sock, waMsg, parsed) {
  try {
    const { downloadMediaMessage } = B();
    const buf = await downloadMediaMessage(waMsg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
    if (!buf || buf.length > cfg.MAX_UPLOAD_MB * 1024 * 1024) return null;
    const mime = String(parsed.mime || '').split(';')[0];
    let ext = EXT[mime] || path.extname(parsed.filename || '').slice(1).toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin';
    if (!SAFE_EXT.has(ext)) ext = 'bin'; // nama file dari pengirim tidak dipercaya: .xhtml, .shtml, dsb. bisa menjalankan skrip di domain ini
    const dir = path.join(UPLOAD_DIR, 'in', new Date().toISOString().slice(0, 7));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${uuid()}.${ext}`);
    fs.writeFileSync(file, buf);
    return `${cfg.APP_URL}/uploads/${path.relative(UPLOAD_DIR, file).split(path.sep).join('/')}`;
  } catch (e) {
    console.warn('[wa] gagal unduh media:', e.message);
    return null;
  }
}

// Balasan angka atas pesan tombol yang terkirim sebagai teks -> dianggap klik tombol
async function mapNumberedReply(deviceId, chatJid, parsed) {
  if (parsed.type !== 'text' || !/^\d{1,2}$/.test(String(parsed.body || '').trim())) return;
  const last = await one(`SELECT id, message_type FROM messages
    WHERE device_id=? AND remote_jid=? AND direction='out' AND used_fallback=1 AND message_type IN ('buttons','list')
      AND created_at >= NOW() - INTERVAL 1 DAY ORDER BY created_at DESC LIMIT 1`, [deviceId, chatJid]);
  if (!last) return;
  const options = last.message_type === 'list'
    ? await q('SELECT row_key AS v, title AS l FROM message_list_items WHERE message_id=? ORDER BY sort_order', [last.id])
    : await q("SELECT value AS v, label AS l FROM message_buttons WHERE message_id=? AND button_type='reply' ORDER BY sort_order", [last.id]);
  const pick = options[Number(parsed.body) - 1];
  if (!pick) return;
  parsed.type = last.message_type === 'list' ? 'list_reply' : 'button_reply';
  parsed.reply = pick.v;
  parsed.body = pick.l;
}

// Pesan keluar dari HP pemilik sendiri (bukan lewat dashboard/API): bot berhenti membalas kontak itu
async function onOwnMessage(device, m) {
  const chatJid = m.key.remoteJid;
  if (!chatJid || isGroup(chatJid) || chatJid === 'status@broadcast' || chatJid.endsWith('@newsletter') || chatJid.endsWith('@broadcast')) return;
  if (!parse(m.message)) return; // reaksi, pesan protokol, dsb.
  const ts = m.messageTimestamp && typeof m.messageTimestamp === 'object' && m.messageTimestamp.toNumber ? m.messageTimestamp.toNumber() : Number(m.messageTimestamp);
  if (ts && Date.now() / 1000 - ts > 120) return; // riwayat lama, bukan balasan baru
  if (await one('SELECT id FROM messages WHERE device_id=? AND wa_message_id=? LIMIT 1', [device.id, m.key.id])) return; // dikirim lewat sistem ini
  const phoneJid = isPhoneJid(chatJid) ? chatJid : (m.key.remoteJidAlt || null);
  let key = phoneJid && isPhoneJid(phoneJid) ? jidToPhone(phoneJid) : chatJid;
  if (key === chatJid) key = (await require('../services/bot').knownPhone(device.id, chatJid).catch(() => null)) || chatJid;
  await require('../services/bot').phoneReplied(device, key);
  await cancelQueuedBot(device, [chatJid, phoneJid].filter(Boolean));
}

// Pemilik sudah membalas lewat HP: balasan bot yang masih antre untuk kontak itu dibatalkan agar tidak menumpuk
async function cancelQueuedBot(device, jids) {
  if (!jids.length) return;
  for (const j of jids) require('./presence').markOwner(device.id, j);
  const rows = await q(`SELECT id FROM messages WHERE device_id=? AND direction='out' AND status='queued' AND source='bot' AND remote_jid IN (${jids.map(() => '?').join(',')})`, [device.id, ...jids]);
  for (const r of rows) {
    const res = await q("UPDATE messages SET status='failed', error_message='Dibatalkan: pemilik membalas dari HP' WHERE id=? AND status='queued'", [r.id]);
    if (res.affectedRows) rt.user(device.user_id, 'message:status', { id: r.id, status: 'failed', error: 'Dibatalkan: pemilik membalas dari HP' });
  }
}

// Reaksi dari lawan bicara (atau dari HP kita sendiri) pada pesan yang tersimpan
async function onReaction(deviceId, userId, m) {
  const r = m.message.reactionMessage;
  const target = r.key?.id && await one('SELECT id FROM messages WHERE device_id=? AND wa_message_id=? LIMIT 1', [deviceId, r.key.id]);
  if (!target) return;
  const reactor = m.key.fromMe ? 'me' : (m.key.participant || m.key.remoteJid);
  const emoji = String(r.text || '').slice(0, 16);
  if (emoji) {
    await q(`INSERT INTO message_reactions (id, message_id, reactor_jid, from_me, emoji) VALUES (?,?,?,?,?)
      ON DUPLICATE KEY UPDATE emoji=VALUES(emoji), created_at=NOW()`, [uuid(), target.id, reactor, m.key.fromMe ? 1 : 0, emoji]);
  } else {
    await q('DELETE FROM message_reactions WHERE message_id=? AND reactor_jid=?', [target.id, reactor]);
  }
  rt.user(userId, 'message:reaction', { id: target.id, device_id: deviceId, from: m.key.fromMe ? 'me' : jidToPhone(reactor), emoji });
  if (!m.key.fromMe) {
    require('../services/webhook').fire(deviceId, 'message.in', { type: 'reaction', message_id: target.id, from: jidToPhone(reactor), chat: m.key.remoteJid, emoji });
  }
}

// Lawan bicara menghapus pesannya untuk semua orang
async function onRevoke(deviceId, userId, m) {
  const id = m.message.protocolMessage.key.id;
  const row = await one('SELECT id FROM messages WHERE device_id=? AND wa_message_id=? LIMIT 1', [deviceId, id]);
  if (!row) return;
  await q('UPDATE messages SET deleted_at=NOW() WHERE id=?', [row.id]);
  rt.user(userId, 'message:deleted', { id: row.id, device_id: deviceId });
}

async function onUpsert(deviceId, sock, { messages, type }) {
  if (type !== 'notify' && type !== 'append') return;
  const device = await one('SELECT id, user_id, auto_read_incoming FROM devices WHERE id=?', [deviceId]);
  if (!device) return;

  for (const m of messages) {
    if (!m.message) continue;
    if (m.key.fromMe) { await onOwnMessage(device, m).catch((e) => console.warn('[bot] pesan keluar dari HP:', e.message)); continue; }
    if (type !== 'notify') continue;
    const chatJid = m.key.remoteJid;
    if (chatJid && m.message.reactionMessage) { await onReaction(deviceId, device.user_id, m).catch((e) => console.warn('[wa] reaksi:', e.message)); continue; }
    if (chatJid && m.message.protocolMessage?.type === 0 && m.message.protocolMessage.key?.id) { await onRevoke(deviceId, device.user_id, m).catch((e) => console.warn('[wa] hapus pesan:', e.message)); continue; }
    if (!chatJid || chatJid === 'status@broadcast' || chatJid.endsWith('@newsletter') || chatJid.endsWith('@broadcast')) continue;
    if (await one("SELECT id FROM messages WHERE device_id=? AND wa_message_id=? AND direction='in' LIMIT 1", [deviceId, m.key.id])) continue;

    const parsed = parse(m.message);
    if (!parsed) continue;
    await mapNumberedReply(deviceId, chatJid, parsed);

    const group = isGroup(chatJid);
    const senderJid = group ? (m.key.participant || null) : null;
    // Baileys v7: chat bisa berupa @lid; nomor HP asli ada di remoteJidAlt / participantAlt
    const phoneJid = group
      ? (m.key.participantAlt || m.key.participant)
      : (isPhoneJid(chatJid) ? chatJid : (m.key.remoteJidAlt || null));
    let remotePhone = group ? null : (phoneJid && isPhoneJid(phoneJid) ? jidToPhone(phoneJid) : null);
    if (!group && !remotePhone) remotePhone = await require('../services/bot').knownPhone(deviceId, chatJid).catch(() => null);
    const mediaUrl = parsed.media ? await saveMedia(sock, m, parsed) : null;

    const id = uuid();
    await q(`INSERT INTO messages (id, user_id, device_id, direction, remote_jid, remote_phone, sender_jid, sender_name, message_type, body,
        media_url, media_mime, media_filename, is_voice_note, latitude, longitude, location_name, reply_button_id, wa_message_id, status, source)
      VALUES (?,?,?,'in',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'received','incoming')`, [
      id, device.user_id, deviceId, chatJid, remotePhone, senderJid, (m.pushName || '').slice(0, 100) || null, parsed.type,
      parsed.body || null, mediaUrl, parsed.mime || null, parsed.filename || null, parsed.ptt ? 1 : 0,
      parsed.lat ?? null, parsed.lng ?? null, parsed.name || null, parsed.reply || null, m.key.id,
    ]);
    await q('INSERT INTO daily_usage (device_id, usage_date, messages_received) VALUES (?, CURDATE(), 1) ON DUPLICATE KEY UPDATE messages_received=messages_received+1', [deviceId]);

    const fromPhone = group ? jidToPhone(m.key.participantAlt || m.key.participant) : (remotePhone || jidToPhone(chatJid));
    rt.user(device.user_id, 'message:in', {
      id, from: fromPhone, name: m.pushName || null, type: parsed.type, body: parsed.body || '',
      device_id: deviceId, key: remotePhone || chatJid, is_group: group, media_url: mediaUrl, filename: parsed.filename || null,
      latitude: parsed.lat ?? null, longitude: parsed.lng ?? null, location_name: parsed.name || null, button_id: parsed.reply || null,
      created_at: new Date(Date.now() + require('../config').UTC_OFFSET_MS).toISOString().slice(0, 19).replace('T', ' '),
    });
    require('../services/webhook').fire(deviceId, 'message.in', {
      message_id: id, wa_message_id: m.key.id, from: fromPhone, chat: chatJid, is_group: group, name: m.pushName || null,
      type: parsed.type, body: parsed.body || null, media_url: mediaUrl, mimetype: parsed.mime || null, filename: parsed.filename || null,
      button_id: parsed.reply || null, latitude: parsed.lat ?? null, longitude: parsed.lng ?? null,
    });

    if (device.auto_read_incoming) {
      try {
        await sock.readMessages([m.key]);
        await q('UPDATE messages SET is_read_by_us=1 WHERE id=?', [id]);
      } catch { /* abaikan */ }
    }

    let handled = false;
    if (!group) handled = await require('../services/contacts').onIncoming(device, { key: remotePhone || chatJid, chatJid, name: m.pushName || null, parsed }).catch((e) => { console.error('[kontak]', e.message); return false; });
    try {
      if (!handled) handled = await require('../services/bot').handleIncoming(device, {
        chatJid, key: remotePhone || chatJid, name: m.pushName || null, group, parsed, mediaUrl,
      });
    } catch (e) { console.error('[bot]', e); }
    if (!handled) await runAutoReply(device, chatJid, group, parsed);
  }
}

async function runAutoReply(device, chatJid, group, parsed) {
  const rules = await q('SELECT * FROM auto_replies WHERE device_id=? AND is_active=1 ORDER BY created_at', [device.id]);
  if (!rules.length) return;
  const text = String(parsed.body || '').trim().toLowerCase();
  for (const r of rules) {
    if (r.only_private_chat && group) continue;
    let hit = false;
    if (r.trigger_type === 'button') hit = !!parsed.reply && parsed.reply === r.trigger_button_id;
    else if (r.keyword && text) {
      const k = r.keyword.trim().toLowerCase();
      hit = r.match_type === 'exact' ? text === k : r.match_type === 'starts_with' ? text.startsWith(k) : text.includes(k);
    }
    if (!hit) continue;
    const user = await one('SELECT * FROM users WHERE id=?', [device.user_id]);
    try {
      await require('../services/messages').createOutgoing(user, {
        device_id: device.id, to: chatJid, type: r.reply_media_url ? 'image' : 'text', text: r.reply_text, media_url: r.reply_media_url,
      }, { source: 'auto_reply', allowOffline: true });
    } catch (e) {
      console.warn('[auto-reply]', e.message);
    }
    return;
  }
}

async function applyStatus(deviceId, waId, status, participant) {
  const msg = await one("SELECT id, user_id, status, remote_jid, remote_phone FROM messages WHERE device_id=? AND wa_message_id=? AND direction='out' LIMIT 1", [deviceId, waId]);
  if (!msg) return;
  await q('INSERT IGNORE INTO message_status_events (id, message_id, status, participant_jid, event_at) VALUES (?,?,?,?,NOW())',
    [uuid(), msg.id, status, participant || '']);

  if (participant && isGroup(msg.remote_jid)) {
    rt.user(msg.user_id, 'message:receipt', { id: msg.id, status, participant: jidToPhone(participant) });
    return;
  }
  if ((RANK[status] ?? 0) <= (RANK[msg.status] ?? 99)) return; // status hanya boleh naik

  let extra = '';
  if (status === 'sent') extra = ', sent_at=COALESCE(sent_at, NOW())';
  if (status === 'delivered') extra = ', delivered_at=COALESCE(delivered_at, NOW())';
  if (status === 'read' || status === 'played') extra = ', delivered_at=COALESCE(delivered_at, NOW()), read_at=COALESCE(read_at, NOW())';
  await q(`UPDATE messages SET status=?${extra} WHERE id=?`, [status, msg.id]);

  rt.user(msg.user_id, 'message:status', { id: msg.id, status });
  require('../services/webhook').fire(deviceId, 'message.status', {
    message_id: msg.id, wa_message_id: waId, to: msg.remote_phone || jidToPhone(msg.remote_jid), status,
  });
}

// Chat pribadi: status dari messages.update
async function onUpdate(deviceId, updates) {
  for (const { key, update } of updates) {
    if (!key?.fromMe || update?.status == null) continue;
    const status = STATUS_BY_CODE[update.status];
    if (status) await applyStatus(deviceId, key.id, status, null);
  }
}

// Grup (dan sebagian chat pribadi): tanda terima per anggota
async function onReceipt(deviceId, updates) {
  for (const { key, receipt } of updates) {
    if (!key?.fromMe || !receipt) continue;
    const status = receipt.playedTimestamp ? 'played' : receipt.readTimestamp ? 'read' : receipt.receiptTimestamp ? 'delivered' : null;
    if (!status) continue;
    await applyStatus(deviceId, key.id, status, isGroup(key.remoteJid) ? receipt.userJid : null);
  }
}

module.exports = { onUpsert, onUpdate, onReceipt, parse };
