// Kelola grup & community WhatsApp lewat koneksi Baileys milik device.
// Semua aksi berjalan langsung (bukan lewat antrean).
const { one } = require('../db');
const { httpError, toJid, jidToPhone, normalizePhone } = require('../utils/helpers');
const sm = require('../wa/SessionManager');

const GROUP_RE = /^\d{5,}(-\d+)?@g\.us$/;
const LIMITS = { subject: 100, description: 2048, participants: 256 };

async function sockFor(user, deviceId) {
  const d = await one('SELECT id FROM devices WHERE id=? AND user_id=?', [deviceId, user.id]);
  if (!d) throw httpError(404, 'device_id tidak ditemukan');
  if (!sm.isConnected(d.id)) throw httpError(409, 'Device belum terhubung');
  return sm.get(d.id);
}

function groupJid(v) {
  const s = String(v || '').trim();
  if (!GROUP_RE.test(s)) throw httpError(422, 'group_id tidak valid (contoh: 120363012345678901@g.us)');
  return s;
}

// Daftar nomor/JID -> JID pribadi unik
function personJids(list, { min = 0, max = LIMITS.participants } = {}) {
  const arr = Array.isArray(list) ? list : (typeof list === 'string' && list.trim() ? list.split(/[\s,;]+/) : []);
  const out = [];
  for (const raw of arr) {
    const j = toJid(raw);
    if (!j || j.endsWith('@g.us')) throw httpError(422, `Nomor tidak valid: ${String(raw).slice(0, 30)}`);
    if (!out.includes(j)) out.push(j);
  }
  if (out.length < min) throw httpError(422, `participants minimal ${min} nomor`);
  if (out.length > max) throw httpError(422, `participants maksimal ${max} nomor`);
  return out;
}

const text = (v, key, max, { required = false } = {}) => {
  const s = String(v ?? '').trim();
  if (required && !s) throw httpError(422, `${key} wajib diisi`);
  if (s.length > max) throw httpError(422, `${key} maksimal ${max} karakter`);
  return s;
};

// Peserta Baileys v7 bisa berupa @lid; nomor asli ada di phoneNumber bila diketahui
const partDto = (p) => {
  const pn = p.phoneNumber || (String(p.id).endsWith('@s.whatsapp.net') ? p.id : null);
  return { id: p.id, phone: pn ? jidToPhone(pn) : null, role: p.admin === 'superadmin' ? 'superadmin' : (p.admin === 'admin' ? 'admin' : 'member') };
};

const groupDto = (g, withParticipants = false) => ({
  id: g.id,
  subject: g.subject || '',
  description: g.desc || '',
  size: g.size ?? (g.participants ? g.participants.length : 0),
  owner: g.ownerPn ? jidToPhone(g.ownerPn) : (g.owner ? jidToPhone(g.owner) : null),
  created_at: g.creation ? new Date(g.creation * 1000).toISOString() : null,
  only_admins_send: !!g.announce,
  only_admins_edit: !!g.restrict,
  members_can_add: g.memberAddMode === undefined ? null : !!g.memberAddMode,
  join_approval: !!g.joinApprovalMode,
  disappearing_seconds: g.ephemeralDuration || 0,
  is_community: !!g.isCommunity,
  is_community_announcement: !!g.isCommunityAnnounce,
  community_id: g.linkedParent || null,
  ...(withParticipants ? { participants: (g.participants || []).map(partDto) } : {}),
});

const cache = new Map(); // deviceId -> { at, list }
const TTL = 20 * 1000;
const forget = (deviceId) => cache.delete(deviceId);

async function list(user, deviceId, { fresh = false } = {}) {
  const sock = await sockFor(user, deviceId);
  const hit = cache.get(deviceId);
  if (!fresh && hit && Date.now() - hit.at < TTL) return hit.list;
  const all = await sock.groupFetchAllParticipating();
  const rows = Object.values(all || {}).map((g) => groupDto(g)).sort((a, b) => a.subject.localeCompare(b.subject, 'id'));
  cache.set(deviceId, { at: Date.now(), list: rows });
  return rows;
}

async function get(user, deviceId, id) {
  const sock = await sockFor(user, deviceId);
  return groupDto(await sock.groupMetadata(groupJid(id)), true);
}

async function create(user, deviceId, body) {
  const sock = await sockFor(user, deviceId);
  const subject = text(body.subject, 'subject', LIMITS.subject, { required: true });
  const parts = personJids(body.participants, { min: 1 });
  const g = await sock.groupCreate(subject, parts);
  const desc = text(body.description, 'description', LIMITS.description);
  if (desc) await sock.groupUpdateDescription(g.id, desc).catch(() => {});
  forget(deviceId);
  return groupDto(await sock.groupMetadata(g.id).catch(() => g), true);
}

const PART_ACTIONS = { add: 'add', remove: 'remove', promote: 'promote', demote: 'demote' };
async function participants(user, deviceId, id, action, numbers) {
  const sock = await sockFor(user, deviceId);
  const act = PART_ACTIONS[action];
  if (!act) throw httpError(422, 'action harus: add, remove, promote, atau demote');
  const jids = personJids(numbers, { min: 1, max: 50 });
  const res = await sock.groupParticipantsUpdate(groupJid(id), jids, act);
  forget(deviceId);
  return (res || []).map((r) => ({
    phone: r.jid ? jidToPhone(r.jid) : null,
    ok: String(r.status) === '200',
    status: String(r.status),
    reason: ({ 403: 'Tidak boleh ditambahkan langsung (privasi). Kirim link undangan', 408: 'Peserta baru saja keluar dari grup', 409: 'Sudah ada di grup', 401: 'Nomor memblokir akun Anda', 404: 'Bukan peserta grup' })[String(r.status)] || (String(r.status) === '200' ? null : 'Gagal'),
  }));
}

// Pengaturan grup: hanya field yang dikirim yang diubah
async function update(user, deviceId, id, body) {
  const sock = await sockFor(user, deviceId);
  const jid = groupJid(id);
  const done = [];
  if (body.subject !== undefined) { await sock.groupUpdateSubject(jid, text(body.subject, 'subject', LIMITS.subject, { required: true })); done.push('subject'); }
  if (body.description !== undefined) { await sock.groupUpdateDescription(jid, text(body.description, 'description', LIMITS.description) || undefined); done.push('description'); }
  const bool = (k) => (body[k] === undefined ? undefined : [true, 1, '1', 'true'].includes(body[k]));
  const only_send = bool('only_admins_send'); if (only_send !== undefined) { await sock.groupSettingUpdate(jid, only_send ? 'announcement' : 'not_announcement'); done.push('only_admins_send'); }
  const only_edit = bool('only_admins_edit'); if (only_edit !== undefined) { await sock.groupSettingUpdate(jid, only_edit ? 'locked' : 'unlocked'); done.push('only_admins_edit'); }
  const add = bool('members_can_add'); if (add !== undefined) { await sock.groupMemberAddMode(jid, add ? 'all_member_add' : 'admin_add'); done.push('members_can_add'); }
  const appr = bool('join_approval'); if (appr !== undefined) { await sock.groupJoinApprovalMode(jid, appr ? 'on' : 'off'); done.push('join_approval'); }
  if (body.disappearing_seconds !== undefined) {
    const sec = Number(body.disappearing_seconds);
    if (![0, 86400, 604800, 7776000].includes(sec)) throw httpError(422, 'disappearing_seconds harus 0, 86400 (24 jam), 604800 (7 hari), atau 7776000 (90 hari)');
    await sock.groupToggleEphemeral(jid, sec); done.push('disappearing_seconds');
  }
  if (!done.length) throw httpError(422, 'Tidak ada field yang diubah');
  forget(deviceId);
  return { id: jid, updated: done };
}

async function invite(user, deviceId, id, { revoke = false } = {}) {
  const sock = await sockFor(user, deviceId);
  const jid = groupJid(id);
  const code = revoke ? await sock.groupRevokeInvite(jid) : await sock.groupInviteCode(jid);
  if (!code) throw httpError(403, 'Hanya admin grup yang bisa mengambil link undangan');
  return { code, link: 'https://chat.whatsapp.com/' + code };
}

const codeOf = (v) => {
  const m = String(v || '').trim().match(/(?:chat\.whatsapp\.com\/)?([A-Za-z0-9]{16,32})\/?$/);
  if (!m) throw httpError(422, 'Link atau kode undangan tidak valid');
  return m[1];
};
async function join(user, deviceId, codeOrLink) {
  const sock = await sockFor(user, deviceId);
  const id = await sock.groupAcceptInvite(codeOf(codeOrLink));
  forget(deviceId);
  return { id: id || null };
}
async function inviteInfo(user, deviceId, codeOrLink) {
  const sock = await sockFor(user, deviceId);
  return groupDto(await sock.groupGetInviteInfo(codeOf(codeOrLink)));
}

async function leave(user, deviceId, id) {
  const sock = await sockFor(user, deviceId);
  await sock.groupLeave(groupJid(id));
  forget(deviceId);
  return { id: groupJid(id), left: true };
}

async function requests(user, deviceId, id, action, numbers) {
  const sock = await sockFor(user, deviceId);
  const jid = groupJid(id);
  if (!action) {
    const rows = await sock.groupRequestParticipantsList(jid);
    return (rows || []).map((r) => ({ id: r.jid, phone: r.phone_number ? jidToPhone(r.phone_number) : (String(r.jid).endsWith('@s.whatsapp.net') ? jidToPhone(r.jid) : null), requested_at: r.request_time ? new Date(Number(r.request_time) * 1000).toISOString() : null }));
  }
  if (!['approve', 'reject'].includes(action)) throw httpError(422, 'action harus approve atau reject');
  const arr = (Array.isArray(numbers) ? numbers : []).map((n) => (String(n).includes('@') ? String(n) : toJid(n))).filter(Boolean);
  if (!arr.length) throw httpError(422, 'participants wajib diisi');
  const res = await sock.groupRequestParticipantsUpdate(jid, arr, action);
  return (res || []).map((r) => ({ phone: r.jid ? jidToPhone(r.jid) : null, ok: !r.error || String(r.status) === '200', status: String(r.status || '200') }));
}

// ---------------- community ----------------
const comDto = (c) => ({ ...groupDto(c), is_community: true });

async function communities(user, deviceId) {
  const sock = await sockFor(user, deviceId);
  const all = await sock.communityFetchAllParticipating();
  return Object.values(all || {}).map(comDto).sort((a, b) => a.subject.localeCompare(b.subject, 'id'));
}
async function communityGet(user, deviceId, id) {
  const sock = await sockFor(user, deviceId);
  const jid = groupJid(id);
  const [meta, linked] = await Promise.all([sock.communityMetadata(jid), sock.communityFetchLinkedGroups(jid).catch(() => null)]);
  const groups = (linked?.linkedGroups || []).map((g) => ({ id: g.id, subject: g.subject || '', size: g.size ?? null, created_at: g.creation ? new Date(g.creation * 1000).toISOString() : null }));
  return { ...groupDto(meta, true), linked_groups: groups };
}
async function communityCreate(user, deviceId, body) {
  const sock = await sockFor(user, deviceId);
  const g = await sock.communityCreate(text(body.subject, 'subject', LIMITS.subject, { required: true }), text(body.description, 'description', LIMITS.description));
  forget(deviceId);
  return g ? comDto(g) : { ok: true };
}
async function communityCreateGroup(user, deviceId, id, body) {
  const sock = await sockFor(user, deviceId);
  const g = await sock.communityCreateGroup(text(body.subject, 'subject', LIMITS.subject, { required: true }), personJids(body.participants), groupJid(id));
  forget(deviceId);
  return g ? groupDto(g) : { ok: true };
}
async function communityLink(user, deviceId, id, groupId, unlink = false) {
  const sock = await sockFor(user, deviceId);
  if (unlink) await sock.communityUnlinkGroup(groupJid(groupId), groupJid(id));
  else await sock.communityLinkGroup(groupJid(groupId), groupJid(id));
  forget(deviceId);
  return { community_id: groupJid(id), group_id: groupJid(groupId), linked: !unlink };
}
async function communityParticipants(user, deviceId, id, action, numbers) {
  const sock = await sockFor(user, deviceId);
  if (!PART_ACTIONS[action]) throw httpError(422, 'action harus: add, remove, promote, atau demote');
  const res = await sock.communityParticipantsUpdate(groupJid(id), personJids(numbers, { min: 1, max: 50 }), action);
  return (res || []).map((r) => ({ phone: r.jid ? jidToPhone(r.jid) : null, ok: String(r.status) === '200', status: String(r.status) }));
}
async function communityUpdate(user, deviceId, id, body) {
  const sock = await sockFor(user, deviceId);
  const jid = groupJid(id);
  const done = [];
  if (body.subject !== undefined) { await sock.communityUpdateSubject(jid, text(body.subject, 'subject', LIMITS.subject, { required: true })); done.push('subject'); }
  if (body.description !== undefined) { await sock.communityUpdateDescription(jid, text(body.description, 'description', LIMITS.description) || undefined); done.push('description'); }
  if (!done.length) throw httpError(422, 'Tidak ada field yang diubah');
  forget(deviceId);
  return { id: jid, updated: done };
}
async function communityJoin(user, deviceId, codeOrLink) {
  const sock = await sockFor(user, deviceId);
  const id = await sock.communityAcceptInvite(codeOf(codeOrLink));
  forget(deviceId);
  return { id: id || null };
}
async function communityLeave(user, deviceId, id) {
  const sock = await sockFor(user, deviceId);
  await sock.communityLeave(groupJid(id));
  forget(deviceId);
  return { id: groupJid(id), left: true };
}

module.exports = {
  list, get, create, participants, update, invite, join, inviteInfo, leave, requests,
  communities, communityGet, communityUpdate, communityCreate, communityCreateGroup, communityLink, communityParticipants, communityUpdate, communityJoin, communityLeave,
  normalizePhone,
};
