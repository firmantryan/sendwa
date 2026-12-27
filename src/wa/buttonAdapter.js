// Pesan bertombol & list (tombol asli WhatsApp).
// Baileys tidak menyertakan node biner biz/interactive/native_flow yang diminta WhatsApp,
// jadi node itu ditambahkan manual lewat relayMessage(additionalNodes).
// Fitur ini TIDAK RESMI. Ada dua metode (dipilih per device): A = bentuk 2026 (disarankan), B = bentuk lama (viewOnce).
// Bila pengiriman gagal, pesan ditandai "failed" dengan alasannya (tanpa fallback teks).
const { q, one } = require('../db');
const { B } = require('./baileys');
const { media: loadMedia } = require('../utils/media');

async function loadParts(messageId) {
  const buttons = await q('SELECT * FROM message_buttons WHERE message_id=? ORDER BY sort_order', [messageId]);
  const items = await q('SELECT * FROM message_list_items WHERE message_id=? ORDER BY sort_order', [messageId]);
  return { buttons, items };
}

function nativeFlowButtons(msg, buttons, items) {
  if (msg.message_type === 'list') {
    const sections = [];
    for (const it of items) {
      let s = sections.find((x) => x.title === it.section_title);
      if (!s) { s = { title: it.section_title, rows: [] }; sections.push(s); }
      s.rows.push({ title: it.title, description: it.description || '', id: it.row_key });
    }
    return [{ name: 'single_select', buttonParamsJson: JSON.stringify({ title: msg.list_button_text || 'Lihat pilihan', sections }) }];
  }
  return buttons.map((b) => {
    switch (b.button_type) {
      case 'url':
        return { name: 'cta_url', buttonParamsJson: JSON.stringify({ display_text: b.label, url: b.value, merchant_url: b.value }) };
      case 'copy':
        return { name: 'cta_copy', buttonParamsJson: JSON.stringify({ display_text: b.label, id: b.value, copy_code: b.value }) };
      case 'call':
        return { name: 'cta_call', buttonParamsJson: JSON.stringify({ display_text: b.label, phone_number: '+' + b.value }) };
      default:
        return { name: 'quick_reply', buttonParamsJson: JSON.stringify({ display_text: b.label, id: b.value }) };
    }
  });
}

// Node biner yang diwajibkan WhatsApp agar pesan interaktif tampil di HP penerima.
// Chat pribadi juga butuh node "bot"; grup tidak.
function bizNodes(msg, inner) {
  const nodes = [{ tag: 'biz', attrs: {}, content: [inner] }];
  if (!String(msg.remote_jid).endsWith('@g.us')) nodes.push({ tag: 'bot', attrs: { biz_bot: '1' } });
  return nodes;
}

async function headerWithMedia(sock, msg) {
  const { prepareWAMessageMedia } = B();
  const media = await prepareWAMessageMedia({ image: await loadMedia(msg.media_url) }, { upload: sock.waUploadToServer });
  return { title: '', subtitle: '', hasMediaAttachment: true, imageMessage: media.imageMessage };
}

// METODE A (disarankan, bentuk 2026): tanpa pembungkus viewOnce.
//  - tombol  : InteractiveMessage + NativeFlow (quick_reply, cta_url, cta_copy, cta_call)
//  - list    : ListMessage klasik (SINGLE_SELECT) + node <list type="product_list" v="2">
async function buildStandard(sock, msg, buttons, items) {
  const { proto } = B();
  if (msg.message_type === 'list') {
    const sections = [];
    for (const it of items) {
      let sec = sections.find((x) => x.title === it.section_title);
      if (!sec) { sec = { title: it.section_title, rows: [] }; sections.push(sec); }
      sec.rows.push({ title: it.title, description: it.description || '', rowId: it.row_key });
    }
    const content = proto.Message.fromObject({
      listMessage: {
        title: '',
        description: msg.body || '',
        footerText: msg.footer || '',
        buttonText: msg.list_button_text || 'Lihat pilihan',
        listType: proto.Message.ListMessage.ListType.SINGLE_SELECT,
        sections,
      },
    });
    return { content, nodes: bizNodes(msg, { tag: 'list', attrs: { v: '2', type: 'product_list' } }) };
  }

  const interactive = {
    body: { text: msg.body || '' },
    nativeFlowMessage: { buttons: nativeFlowButtons(msg, buttons, items), messageParamsJson: '', messageVersion: 1 },
  };
  if (msg.footer) interactive.footer = { text: msg.footer };
  if (msg.media_url) interactive.header = await headerWithMedia(sock, msg);
  const content = proto.Message.fromObject({
    messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
    interactiveMessage: interactive,
  });
  const nodes = bizNodes(msg, {
    tag: 'interactive',
    attrs: { type: 'native_flow', v: '1' },
    content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }],
  });
  return { content, nodes };
}

// METODE B (alternatif, bentuk lama): InteractiveMessage di dalam viewOnceMessage.
// Dipakai bila Metode A tidak tampil di HP penerima. Daftar pilihan juga lewat native flow single_select.
async function buildAlternative(sock, msg, buttons, items) {
  const { proto } = B();
  let header = { title: '', subtitle: '', hasMediaAttachment: false };
  if (msg.message_type === 'buttons' && msg.media_url) header = await headerWithMedia(sock, msg);
  const interactiveMessage = proto.Message.InteractiveMessage.fromObject({
    body: { text: msg.body || '' },
    footer: { text: msg.footer || '' },
    header,
    nativeFlowMessage: { buttons: nativeFlowButtons(msg, buttons, items), messageParamsJson: '' },
  });
  const content = proto.Message.fromObject({
    viewOnceMessage: { message: { messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 }, interactiveMessage } },
  });
  const nodes = bizNodes(msg, {
    tag: 'interactive',
    attrs: { type: 'native_flow', v: '1' },
    content: [{ tag: 'native_flow', attrs: { v: '9', name: msg.message_type === 'list' ? 'single_select' : 'mixed' } }],
  });
  return { content, nodes };
}

async function sendInteractive(sock, msg, buttons, items, method) {
  const { generateWAMessageFromContent } = B();
  const built = method === 'interactive_alt' ? await buildAlternative(sock, msg, buttons, items) : await buildStandard(sock, msg, buttons, items);
  const waMsg = generateWAMessageFromContent(msg.remote_jid, built.content, { userJid: sock.user.id, messageId: msg.wa_message_id });
  await sock.relayMessage(msg.remote_jid, waMsg.message, { messageId: waMsg.key.id, additionalNodes: built.nodes });
}

async function send(sock, msg) {
  const { buttons, items } = await loadParts(msg.id);
  const dev = await one('SELECT button_mode FROM devices WHERE id=?', [msg.device_id]);
  await sendInteractive(sock, msg, buttons, items, dev?.button_mode === 'interactive_alt' ? 'interactive_alt' : 'interactive');
  return { fallback: false };
}

module.exports = { send, buildStandard, buildAlternative };
