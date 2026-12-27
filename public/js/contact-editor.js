/* Jendela ubah kontak: nama, label, data pelanggan, catatan, status langganan. Dipakai menu Kontak dan Chat. */
const ContactEditor = (() => {
  const esc = UI.esc;
  async function open(c, onSaved) {
    let labels = [];
    try { labels = (await UI.api('GET', '/ajax/labels')).labels; } catch (_) { /* tetap bisa mengetik label baru */ }
    const isNew = !c.id;
    const pick = new Set((c.labels || []).map((l) => l.name));
    const rows = Object.entries(c.fields || {});
    const fieldRow = (k, v) => `<div class="row ce-f" style="flex-wrap:nowrap;margin-bottom:6px"><input class="input" data-k maxlength="40" placeholder="nama_data" style="max-width:38%" value="${esc(k)}"><input class="input" data-v maxlength="1000" placeholder="Nilai" value="${esc(v)}"><button class="btn btn-light btn-icon btn-sm" data-del type="button" aria-label="Hapus"><i data-lucide="x"></i></button></div>`;
    const m = UI.modal({
      title: isNew ? 'Tambah kontak' : (c.name || c.key), wide: true,
      body: `${isNew ? '<div class="field"><label>Nomor WhatsApp</label><input class="input" id="cePhone" inputmode="tel" maxlength="20" placeholder="081234567890"></div>' : c.name ? `<div class="small muted" style="margin:-6px 0 12px">${c.is_phone ? '+' : ''}${esc(c.key)}</div>` : ''}
        <div class="field"><label>Nama</label><input class="input" id="ceName" maxlength="100" value="${esc(c.name || '')}"></div>
        <div class="field"><label>Label</label><div class="ce-labels" id="ceLabels"></div><div class="row" style="flex-wrap:nowrap;margin-top:8px"><input class="input" id="ceNew" maxlength="40" placeholder="Label baru"><button class="btn btn-light btn-sm" id="ceAdd" type="button">Tambah</button></div></div>
        <div class="field"><label>Data pelanggan</label><div id="ceFields">${rows.map(([k, v]) => fieldRow(k, v)).join('')}</div><button class="btn btn-light btn-sm" id="ceFAdd" type="button"><i data-lucide="plus"></i><span>Tambah data</span></button><div class="hint" style="margin-top:6px">Diisi otomatis oleh kotak Tanya di bot, dan bisa dipakai di pesan sebagai <code>{{nama_data}}</code>.</div></div>
        <div class="field"><label>Catatan tim</label><textarea class="input" id="ceNote" maxlength="1000" style="min-height:70px">${esc(c.note || '')}</textarea></div>
        <label class="check"><span class="switch"><input type="checkbox" id="ceOut" ${c.opted_out ? 'checked' : ''}><span></span></span>Berhenti berlangganan (tidak dikirimi broadcast)</label>`,
      actions: [{ label: 'Batal' }, { label: 'Simpan', cls: 'btn-dark', onClick: (close, btn) => UI.run(btn, async () => {
        const body = { name: $('#ceName').value, note: $('#ceNote').value, opted_out: $('#ceOut').checked, labels: [...pick], fields: [...m.el.querySelectorAll('.ce-f')].map((r) => ({ key: r.querySelector('[data-k]').value, value: r.querySelector('[data-v]').value })).filter((x) => x.key.trim()) };
        const r = isNew ? await UI.api('POST', '/ajax/contacts', { ...body, phone: $('#cePhone').value }) : await UI.api('PUT', '/ajax/contacts/' + c.id, body);
        close(); UI.toast('Kontak disimpan'); if (onSaved) onSaved(r.contact);
      }) }],
    });
    const $ = (s) => m.el.querySelector(s);
    const paint = () => { const all = [...new Set(labels.map((l) => l.name).concat([...pick]))]; $('#ceLabels').innerHTML = all.map((n) => `<button type="button" class="${pick.has(n) ? 'on' : ''}" data-l="${esc(n)}">${esc(n)}</button>`).join('') || '<span class="small muted">Belum ada label</span>'; };
    paint();
    $('#ceLabels').onclick = (ev) => { const b = ev.target.closest('[data-l]'); if (!b) return; if (pick.has(b.dataset.l)) pick.delete(b.dataset.l); else pick.add(b.dataset.l); paint(); };
    const add = () => { const v = $('#ceNew').value.trim(); if (v) { const old = labels.find((l) => l.name.toLowerCase() === v.toLowerCase()); pick.add(old ? old.name : v); $('#ceNew').value = ''; paint(); } };
    $('#ceAdd').onclick = add; $('#ceNew').onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); add(); } };
    $('#ceFAdd').onclick = () => { $('#ceFields').insertAdjacentHTML('beforeend', fieldRow('', '')); UI.icons(); };
    $('#ceFields').onclick = (ev) => { const b = ev.target.closest('[data-del]'); if (b) b.closest('.ce-f').remove(); };
  }
  return { open };
})();
