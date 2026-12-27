/* Komponen UI kecil: toast, modal, konfirmasi (tanpa alert/confirm bawaan browser), API helper */
const UI = (() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icons = () => window.lucide && window.lucide.createIcons();

  let toastWrap;
  function toast(message, type = 'ok', ms = 3500) {
    if (!toastWrap) { toastWrap = document.createElement('div'); toastWrap.className = 'toasts'; document.body.appendChild(toastWrap); }
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.innerHTML = `<i data-lucide="${type === 'err' ? 'alert-circle' : 'check-circle-2'}"></i><span>${esc(message)}</span>`;
    toastWrap.appendChild(el);
    icons();
    setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; setTimeout(() => el.remove(), 300); }, ms);
  }

  // modal({ title, body (html), actions: [{label, cls, onClick(close)}], wide, onClose })
  function modal({ title = '', body = '', actions = [], wide = false, onClose } = {}) {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
      <div class="modal-head"><h3>${esc(title)}</h3><button class="btn btn-light btn-icon" data-x aria-label="Tutup"><i data-lucide="x"></i></button></div>
      <div class="modal-body">${body}</div>
      ${actions.length ? '<div class="modal-foot"></div>' : ''}
    </div>`;
    const close = () => {
      if (!back.isConnected) return;
      back.remove();
      document.removeEventListener('keydown', onKey);
      if (onClose) onClose();
    };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
    back.querySelector('[data-x]').onclick = close;
    const foot = back.querySelector('.modal-foot');
    actions.forEach((a) => {
      const b = document.createElement('button');
      b.className = `btn ${a.cls || 'btn-light'}`;
      b.innerHTML = a.label;
      b.onclick = () => a.onClick ? a.onClick(close, b) : close();
      foot.appendChild(b);
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(back);
    icons();
    return { el: back.querySelector('.modal'), close };
  }

  function confirm({ title = 'Konfirmasi', text = 'Lanjutkan?', ok = 'Ya, lanjutkan', danger = false } = {}) {
    return new Promise((resolve) => {
      let done = false;
      const m = modal({
        title,
        body: `<p style="margin:0;color:var(--ink-2)">${esc(text)}</p>`,
        actions: [
          { label: 'Batal', cls: 'btn-light', onClick: (close) => { done = true; resolve(false); close(); } },
          { label: esc(ok), cls: danger ? 'btn-danger' : 'btn-dark', onClick: (close) => { done = true; resolve(true); close(); } },
        ],
        onClose: () => { if (!done) resolve(false); },
      });
      return m;
    });
  }

  async function api(method, url, body) {
    const opt = { method, headers: { 'X-Requested-With': 'fetch' }, credentials: 'same-origin' };
    if (body instanceof FormData) opt.body = body;
    else if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    const res = await fetch(url, opt);
    let data = {};
    try { data = await res.json(); } catch { /* bukan JSON */ }
    if (res.status === 401) { location.href = '/login'; throw new Error('Sesi berakhir'); }
    if (!res.ok || data.ok === false) { const er = new Error(data.error || `Terjadi kesalahan (${res.status})`); er.status = res.status; er.code = data.code; throw er; }
    return data;
  }

  // Jalankan aksi tombol dengan status loading + toast error otomatis
  async function run(btn, fn) {
    const html = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner" style="width:16px;height:16px;border-width:2px"></span>'; }
    try { return await fn(); }
    catch (e) { toast(e.message, 'err'); return undefined; }
    finally { if (btn && btn.isConnected) { btn.disabled = false; btn.innerHTML = html; icons(); } }
  }

  const TICK = {
    one: '<svg width="14" height="11" viewBox="0 0 16 11"><path d="M14 .8 5.5 9.4 1.8 5.8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    two: '<svg width="17" height="11" viewBox="0 0 18 11"><path d="M12.5.8 4.6 9.4 1.6 6.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><path d="M16.8.8 8.9 9.4 7.6 8.1" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
  };
  const STATUS = {
    queued: ['<i data-lucide="clock-3" style="width:14px;height:14px"></i>', 'Antre', ''],
    sending: ['<i data-lucide="loader" style="width:14px;height:14px"></i>', 'Mengirim', ''],
    sent: [TICK.one, 'Terkirim', ''],
    delivered: [TICK.two, 'Diterima', ''],
    read: [TICK.two, 'Dibaca', 'read'],
    played: [TICK.two, 'Diputar', 'read'],
    failed: ['<i data-lucide="alert-circle" style="width:14px;height:14px"></i>', 'Gagal', 'failed'],
    received: ['<i data-lucide="arrow-down-left" style="width:14px;height:14px"></i>', 'Masuk', ''],
  };
  function ticks(status) {
    const s = STATUS[status] || STATUS.queued;
    return `<span class="ticks ${s[2]}">${s[0]}${s[1]}</span>`;
  }

  // Zona waktu aplikasi (UTC_OFFSET di .env); semua waktu dari server memakai zona ini
  const TZ = window.APP_UTC_OFFSET || '+07:00';
  const TZ_MS = (TZ[0] === '-' ? -1 : 1) * (Number(TZ.slice(1, 3)) * 60 + Number(TZ.slice(4, 6))) * 60000;
  const localNow = (shift) => new Date(Date.now() + TZ_MS + (shift || 0)).toISOString().slice(0, 19).replace('T', ' ');

  const fmtTime = (s) => {
    if (!s) return '-';
    const d = new Date(String(s).replace(' ', 'T') + TZ);
    return d.toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  };

  function copy(text) {
    navigator.clipboard.writeText(text).then(() => toast('Disalin ke clipboard')).catch(() => toast('Gagal menyalin', 'err'));
  }

  let sock = null;
  function socket() {
    if (!sock && window.io) sock = window.io({ transports: ['websocket', 'polling'] });
    return sock;
  }

  // Bunyi pendek untuk pemberitahuan (tanpa berkas audio)
  function beep() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx(); const o = ctx.createOscillator(); const g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = 880; g.gain.value = 0.06;
      o.connect(g); g.connect(ctx.destination); o.start();
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35); o.stop(ctx.currentTime + 0.36);
      setTimeout(() => ctx.close && ctx.close(), 600);
    } catch (_) { /* browser menolak audio sebelum ada interaksi */ }
  }


  return { esc, toast, modal, confirm, api, run, ticks, fmtTime, copy, icons, socket, beep, TZ, TZ_MS, localNow };
})();

// Sidebar mobile
try { if (localStorage.getItem('sideHidden') === '1') document.body.classList.add('side-hidden'); } catch (_) {}
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-toggle-sidebar]');
  if (!t) return;
  if (window.innerWidth <= 900) { document.getElementById('sidebar')?.classList.toggle('open'); return; }
  const hidden = document.body.classList.toggle('side-hidden');
  try { localStorage.setItem('sideHidden', hidden ? '1' : '0'); } catch (_) {}
});

// Logout
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-logout]');
  if (!b) return;
  const ok = await UI.confirm({ title: 'Keluar', text: 'Keluar dari dashboard?', ok: 'Keluar' });
  if (!ok) return;
  const r = await UI.api('POST', '/auth/logout').catch(() => ({ redirect: '/login' }));
  location.href = r.redirect || '/login';
});

// Ikon mata pada kolom password
(function () {
  const EYE = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.9 17.9A10.8 10.8 0 0 1 12 19C5.6 19 2 12 2 12a18.5 18.5 0 0 1 5.1-5.9M9.9 5.1A9.7 9.7 0 0 1 12 5c6.4 0 10 7 10 7a18.6 18.6 0 0 1-2.2 3.2M1 1l22 22"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
  function wire() {
    document.querySelectorAll('input[type="password"]').forEach(function (inp) {
      if (inp.dataset.eye) return;
      inp.dataset.eye = '1';
      const wrap = document.createElement('div'); wrap.className = 'pw-wrap';
      inp.parentNode.insertBefore(wrap, inp); wrap.appendChild(inp);
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'pw-eye'; b.setAttribute('aria-label', 'Tampilkan password'); b.innerHTML = EYE;
      b.addEventListener('click', function () {
        const show = inp.type === 'password';
        inp.type = show ? 'text' : 'password';
        b.innerHTML = show ? EYE_OFF : EYE;
        b.setAttribute('aria-label', show ? 'Sembunyikan password' : 'Tampilkan password');
      });
      wrap.appendChild(b);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire); else wire();
})();
