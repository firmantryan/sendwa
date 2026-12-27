// Pengganti useMultiFileAuthState: kredensial & kunci sesi disimpan di MySQL,
// jadi sesi tetap tersambung setelah server restart tanpa scan ulang.
const { q, one } = require('../db');
const { B } = require('./baileys');

async function useMySQLAuthState(deviceId) {
  const { BufferJSON, initAuthCreds, proto } = B();

  const read = async (category, id) => {
    const r = await one('SELECT value FROM wa_auth_state WHERE device_id=? AND category=? AND key_id=?', [deviceId, category, id]);
    return r ? JSON.parse(r.value, BufferJSON.reviver) : null;
  };
  const write = (category, id, data) => q(
    'INSERT INTO wa_auth_state (device_id, category, key_id, value) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE value=VALUES(value)',
    [deviceId, category, id, JSON.stringify(data, BufferJSON.replacer)],
  );
  const remove = (category, id) => q('DELETE FROM wa_auth_state WHERE device_id=? AND category=? AND key_id=?', [deviceId, category, id]);

  const state = {
    creds: (await read('creds', 'creds')) || initAuthCreds(),
    keys: {
      async get(type, ids) {
        const data = {};
        if (!ids || !ids.length) return data;
        const rows = await q('SELECT key_id, value FROM wa_auth_state WHERE device_id=? AND category=? AND key_id IN (?)', [deviceId, type, ids]);
        for (const r of rows) {
          let v = JSON.parse(r.value, BufferJSON.reviver);
          if (type === 'app-state-sync-key' && v) v = proto.Message.AppStateSyncKeyData.fromObject(v);
          data[r.key_id] = v;
        }
        return data;
      },
      async set(data) {
        const tasks = [];
        for (const category of Object.keys(data)) {
          for (const id of Object.keys(data[category])) {
            const v = data[category][id];
            tasks.push(v ? write(category, id, v) : remove(category, id));
          }
        }
        await Promise.all(tasks);
      },
    },
  };

  return {
    state,
    saveCreds: () => write('creds', 'creds', state.creds),
    clear: () => q('DELETE FROM wa_auth_state WHERE device_id=?', [deviceId]),
  };
}

// Apakah device ini sudah pernah ditautkan (punya kredensial akun)?
async function isLinked(deviceId) {
  const r = await one("SELECT value FROM wa_auth_state WHERE device_id=? AND category='creds' AND key_id='creds'", [deviceId]);
  if (!r) return false;
  try { return !!JSON.parse(r.value).me; } catch { return false; }
}

module.exports = { useMySQLAuthState, isLinked };
