// Mengubah baris tabel messages menjadi payload Baileys lalu mengirimnya.
const path = require('path');
const { media } = require('../utils/media');
const { linkPreview } = require('../utils/linkPreview');
const buttonAdapter = require('./buttonAdapter');
const { q } = require('../db');

const MIME = {
  pdf: 'application/pdf', zip: 'application/zip', txt: 'text/plain', csv: 'text/csv',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
const guessMime = (name) => MIME[path.extname(name || '').slice(1).toLowerCase()] || 'application/octet-stream';

async function send(sock, msg) {
  if (!sock) throw new Error('Device tidak terhubung');
  if (msg.message_type === 'buttons' || msg.message_type === 'list') return buttonAdapter.send(sock, msg);

  const caption = msg.body || undefined;
  let content;
  switch (msg.message_type) {
    case 'text':
      // selalu diisi (null = tanpa pratinjau) supaya Baileys tidak mengambil URL sendiri tanpa perlindungan SSRF
      content = { text: msg.body, linkPreview: msg.link_preview ? await linkPreview(msg.body) : null };
      break;
    case 'image':
      content = { image: await media(msg.media_url), caption };
      break;
    case 'video':
      content = { video: await media(msg.media_url), caption };
      break;
    case 'document':
      content = {
        document: await media(msg.media_url),
        fileName: msg.media_filename || 'dokumen',
        mimetype: msg.media_mime || guessMime(msg.media_filename),
        caption,
      };
      break;
    case 'audio':
      content = {
        audio: await media(msg.media_url),
        ptt: !!msg.is_voice_note,
        mimetype: msg.is_voice_note ? 'audio/ogg; codecs=opus' : (msg.media_mime || 'audio/mpeg'),
      };
      break;
    case 'location':
      content = {
        location: {
          degreesLatitude: Number(msg.latitude),
          degreesLongitude: Number(msg.longitude),
          name: msg.location_name || undefined,
        },
      };
      break;
    case 'poll': {
      const opts = await q('SELECT label FROM message_poll_options WHERE message_id=? ORDER BY sort_order', [msg.id]);
      if (opts.length < 2) throw new Error('Pilihan poll tidak ditemukan');
      content = { poll: { name: msg.body, values: opts.map((o) => o.label), selectableCount: msg.poll_multi ? opts.length : 1 } };
      break;
    }
    default:
      throw new Error('Tipe pesan tidak didukung: ' + msg.message_type);
  }

  await sock.sendMessage(msg.remote_jid, content, { messageId: msg.wa_message_id });
  return { fallback: false };
}

module.exports = { send };
