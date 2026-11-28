// Koneksi WebSocket bersama untuk overlay & control panel, dengan reconnect otomatis.
(function () {
  let clockOffset = 0; // selisih jam server - jam lokal

  function connect(handlers) {
    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
    const ws = new WebSocket(url);

    ws.onopen = () => handlers.open && handlers.open();
    ws.onmessage = (e) => {
      const { type, data } = JSON.parse(e.data);
      if (type === 'state') clockOffset = data.serverNow - Date.now();
      if (handlers[type]) handlers[type](data);
    };
    ws.onclose = () => {
      handlers.close && handlers.close();
      setTimeout(() => connect(handlers), 2000);
    };
  }

  function serverNow() {
    return Date.now() + clockOffset;
  }

  function remainingMs(s) {
    return s.running ? Math.max(0, s.endAt - serverNow()) : s.remainingMs;
  }

  // ['57', '29', '59'] — jam bisa lebih dari 2 digit untuk marathon panjang.
  function splitTime(ms) {
    const total = Math.ceil(ms / 1000);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const sec = total % 60;
    return [h, m, sec].map((v) => String(v).padStart(2, '0'));
  }

  function formatTime(ms) {
    return splitTime(ms).join(':');
  }

  // "+5:00", "+1:30:00", negatif: "-5:00"
  function formatAdded(seconds) {
    const sign = seconds < 0 ? '-' : '+';
    const abs = Math.abs(Math.round(seconds));
    const h = Math.floor(abs / 3600);
    const m = Math.floor((abs % 3600) / 60);
    const s = abs % 60;
    const pad = (v) => String(v).padStart(2, '0');
    return h ? `${sign}${h}:${pad(m)}:${pad(s)}` : `${sign}${m}:${pad(s)}`;
  }

  // Ganti font overlay. Nama font dimuat otomatis dari Google Fonts (fonts.google.com);
  // kalau tidak ada di sana, browser memakai font yang ter-install di PC dengan nama itu.
  function setFont(name) {
    name = String(name || '').replace(/['"<>;{}\\]/g, '').trim();
    if (!name) return;
    document.documentElement.style.setProperty('--font', `'${name}', sans-serif`);
    const family = encodeURIComponent(name).replace(/%20/g, '+');
    const add = (href, onerror) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = href;
      if (onerror) link.onerror = onerror;
      document.head.appendChild(link);
    };
    // Coba semua ketebalan dulu; font yang tidak punya semua ketebalan ditolak Google (400),
    // jadi ulangi tanpa daftar ketebalan.
    add(`https://fonts.googleapis.com/css2?family=${family}:wght@400;500;600;700;800;900&display=swap`,
      () => add(`https://fonts.googleapis.com/css2?family=${family}&display=swap`));
  }

  // Kustomisasi tampilan overlay lewat URL, contoh: overlay-timer.html?color=%23fff&accent=%23ff4d6d&size=96
  function applyQueryStyle() {
    const q = new URLSearchParams(location.search);
    const root = document.documentElement.style;
    if (q.get('color')) root.setProperty('--text', q.get('color'));
    if (q.get('accent')) root.setProperty('--accent', q.get('accent'));
    if (q.get('bg')) root.setProperty('--panel', q.get('bg'));
    if (q.get('font')) setFont(q.get('font'));
    if (q.get('size')) root.setProperty('--size', `${Number(q.get('size'))}px`);
    if (q.get('width')) root.setProperty('--width', `${Number(q.get('width'))}px`);
    return q;
  }

  // "Rp25.000"
  function formatRupiah(n) {
    return `Rp${Math.round(Number(n) || 0).toLocaleString('id-ID')}`;
  }

  window.Donothon = { connect, serverNow, remainingMs, splitTime, formatTime, formatAdded, formatRupiah, applyQueryStyle, setFont };
})();
