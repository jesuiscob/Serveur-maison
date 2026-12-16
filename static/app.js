(() => {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const ROLE = document.body.dataset.role, ADMIN = ROLE === 'admin', ROOT_LABEL = document.body.dataset.root || '~/Partage';
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ------------------------------------------------------------ utilitaires
  function fmtInt(n) { return (n == null ? 0 : n).toLocaleString('fr-FR'); }
  function bytes(b, d = 1) {
    if (b == null) return '–';
    const u = ['o', 'Ko', 'Mo', 'Go', 'To']; let i = 0;
    while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
    return (i ? b.toFixed(d) : Math.round(b)) + ' ' + u[i];
  }
  function duration(s) {
    const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
    return (d ? d + ' j ' : '') + (d || h ? h + ' h ' : '') + m + ' min';
  }
  function date(ts) {
    return new Date(ts * 1000).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' });
  }
  async function api(url, opts = {}) {
    opts.headers = Object.assign({ 'X-Panel': '1' }, opts.headers || {});
    if (opts.json !== undefined) {
      opts.method = opts.method || 'POST';
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.json);
      delete opts.json;
    }
    const r = await fetch(url, opts);
    if (r.status === 401) { location.href = '/login'; throw new Error('Session expirée'); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'Erreur ' + r.status);
    return data;
  }

  // ------------------------------------------------------------ notifications & modale
  function toast(msg, err = false) {
    const t = document.createElement('div');
    t.className = 'toast' + (err ? ' err' : '');
    t.textContent = (err ? '✗ ' : '✓ ') + msg;
    $('#toasts').appendChild(t);
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 400); }, 3200);
  }
  const modal = $('#modal'), box = $('#modal-box');
  function openModal(html) {
    box.innerHTML = html;
    modal.classList.add('open');
    return new Promise(resolve => {
      const close = v => { modal.classList.remove('open'); resolve(v); };
      modal.onclick = e => { if (e.target === modal) close(null); };
      box.onclick = e => {
        const b = e.target.closest('[data-r]');
        if (!b) return;
        const input = $('input', box);
        close(b.dataset.r === 'ok' ? (input ? input.value : true) : null);
      };
      const input = $('input[type=text]', box);
      if (input) {
        setTimeout(() => { input.focus(); input.select(); }, 60);
        input.onkeydown = e => { if (e.key === 'Enter') close(input.value); if (e.key === 'Escape') close(null); };
      }
    });
  }
  const confirmBox = (title, text, okLabel = 'Confirmer', danger = false) => openModal(
    `<h4>${esc(title)}</h4><p>${esc(text)}</p><div class="row"><button class="btn" data-r="no">Annuler</button>` +
    `<button class="btn ${danger ? 'danger' : 'primary'}" data-r="ok">${esc(okLabel)}</button></div>`);
  const promptBox = (title, value = '', okLabel = 'Valider') => openModal(
    `<h4>${esc(title)}</h4><input type="text" value="${esc(value)}" autocomplete="off" spellcheck="false">` +
    `<div class="row"><button class="btn" data-r="no">Annuler</button><button class="btn primary" data-r="ok">${esc(okLabel)}</button></div>`);

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.focus(); ta.select();
    try { document.execCommand('copy'); } finally { ta.remove(); }
    return Promise.resolve();
  }
  async function showLink(url) {
    const p = openModal(`<h4>Lien de partage</h4><p>Toute personne qui peut joindre ton serveur peut télécharger ce fichier avec ce lien.</p>` +
      `<input type="text" value="${esc(url)}" readonly><div class="row"><button class="btn" data-r="no">Fermer</button>` +
      `<button class="btn primary" id="copy-link">Copier</button></div>`);
    $('#copy-link').onclick = async () => {
      const inp = $('input', box); inp.select();
      try { await copyText(url); toast('Lien copié'); } catch { toast('Sélectionne le lien et copie-le', true); }
    };
    return p;
  }

  // ------------------------------------------------------------ navigation + invite animée
  const VIEWS = {
    dash: { path: '~/tableau-de-bord', cmd: 'htop' },
    files: { path: ROOT_LABEL, cmd: 'ls -la' },
    services: { path: '~/services', cmd: 'systemctl status' },
    lab: { path: '~/labo', cmd: 'docker ps' },
    term: { path: '~', cmd: 'zsh' },
    security: { path: '~/sécurité', cmd: 'fail2ban-client status' },
    system: { path: '~/système', cmd: 'sudo apt full-upgrade' },
  };
  let current = 'dash', typing = null;
  function typeCmd(text) {
    clearInterval(typing);
    const el = $('#prompt-cmd'); el.textContent = ''; let i = 0;
    typing = setInterval(() => { el.textContent = text.slice(0, ++i) + ' '; if (i >= text.length) clearInterval(typing); }, 38);
  }
  function go(view) {
    if (!VIEWS[view]) view = 'dash';
    if (!ADMIN) view = 'files';
    current = view;
    $$('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + view));
    $$('[data-view]').forEach(b => b.classList.toggle('active', b.dataset.view === view));
    $('#prompt-path').textContent = VIEWS[view].path;
    typeCmd(VIEWS[view].cmd);
    if (history.replaceState) history.replaceState(null, '', '#' + view);
    if (view === 'dash') { refreshStats(); loadHistory(); }
    if (view === 'files') { loadFiles(cwd); if (ADMIN) loadShares(); }
    if (view === 'services') loadServices();
    if (view === 'system') { pollUpdate(); loadBackups(); loadPanelVersion(); }
    if (view === 'lab') loadLab();
    if (view === 'term') openTermView();
    if (view === 'security') loadSecurity();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  $$('[data-view]').forEach(b => b.addEventListener('click', () => go(b.dataset.view)));

  // ------------------------------------------------------------ tableau de bord
  const CIRC = 2 * Math.PI * 32;
  const shown = {};
  function tweenNum(el, key, to, decimals = 0) {
    const from = shown[key] ?? 0; shown[key] = to;
    const t0 = performance.now(), dur = 700;
    const step = now => {
      const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      el.firstChild.nodeValue = (from + (to - from) * e).toFixed(decimals);
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  function setGauge(id, pct, value, sub, decimals = 0, warn = 70, bad = 90) {
    const card = $('#' + id);
    const ring = $('.val', card);
    ring.style.strokeDashoffset = CIRC * (1 - Math.max(0, Math.min(100, pct)) / 100);
    card.classList.toggle('is-warn', pct >= warn && pct < bad);
    card.classList.toggle('is-bad', pct >= bad);
    if (value == null) { $('.num', card).firstChild.nodeValue = '–'; }
    else tweenNum($('.num', card), id, value, decimals);
    if (sub != null) $('.sub', card).textContent = sub;
  }

  const history_ = [];
  const spark = $('#spark');
  function accent() { return getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#38bdf8'; }
  function drawSpark() {
    const dpr = window.devicePixelRatio || 1, w = spark.clientWidth, h = spark.clientHeight;
    if (!w) return;
    spark.width = w * dpr; spark.height = h * dpr;
    const c = spark.getContext('2d'); c.scale(dpr, dpr); c.clearRect(0, 0, w, h);
    c.strokeStyle = 'rgba(255,255,255,.06)'; c.lineWidth = 1;
    for (let y = 0; y <= 4; y++) { const yy = Math.round(4 + (h - 8) * y / 4) + .5; c.beginPath(); c.moveTo(0, yy); c.lineTo(w, yy); c.stroke(); }
    if (history_.length < 2) return;
    const n = 60, pts = history_.map((v, i) => [w - (history_.length - 1 - i) * (w / (n - 1)), 4 + (h - 8) * (1 - v / 100)]);
    const col = accent();
    c.beginPath(); c.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1], [x1, y1] = pts[i], mx = (x0 + x1) / 2;
      c.bezierCurveTo(mx, y0, mx, y1, x1, y1);
    }
    c.strokeStyle = col; c.lineWidth = 2; c.shadowColor = col; c.shadowBlur = 10; c.stroke(); c.shadowBlur = 0;
    c.lineTo(pts[pts.length - 1][0], h); c.lineTo(pts[0][0], h); c.closePath();
    const g = c.createLinearGradient(0, 0, 0, h); g.addColorStop(0, col + '55'); g.addColorStop(1, col + '00');
    c.fillStyle = g; c.fill();
    const [lx, ly] = pts[pts.length - 1];
    c.beginPath(); c.arc(lx - 1, ly, 3.5, 0, Math.PI * 2); c.fillStyle = col; c.fill();
  }
  window.addEventListener('resize', drawSpark);

  // ---- historique (graphiques multi-jours)
  let histRange = '24h', histData = null, histTimer = null;
  const PURPLE = '#a78bfa';
  function drawTimeChart(canvas, points, series, opts) {
    const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w) return;
    canvas.width = w * dpr; canvas.height = h * dpr;
    const c = canvas.getContext('2d'); c.scale(dpr, dpr); c.clearRect(0, 0, w, h);
    const padB = 18, padR = opts.unit === '%' ? 30 : 46, top = 6, plotH = h - padB - top, plotW = w - padR;
    const max = opts.max != null ? opts.max : Math.max(1, ...points.flatMap(p => series.map(s => p[s.key] || 0))) * 1.15;
    // grille + étiquettes Y
    c.strokeStyle = 'rgba(255,255,255,.06)'; c.fillStyle = '#5b6478'; c.font = '10px ' + getComputedStyle(document.body).fontFamily; c.lineWidth = 1;
    for (let i = 0; i <= 2; i++) {
      const y = top + plotH * i / 2, val = max * (1 - i / 2);
      c.beginPath(); c.moveTo(0, y + .5); c.lineTo(plotW, y + .5); c.stroke();
      c.textAlign = 'left'; c.fillText(opts.fmt ? opts.fmt(val) : Math.round(val) + opts.unit, plotW + 5, y + 3);
    }
    if (points.length < 2) return;
    const t0 = points[0].t, t1 = points[points.length - 1].t, span = t1 - t0 || 1;
    const X = t => (t - t0) / span * plotW, Y = v => top + plotH * (1 - Math.min(v, max) / max);
    // étiquettes X (temps)
    c.textAlign = 'center';
    [0, .5, 1].forEach(f => {
      const t = t0 + span * f, d = new Date(t * 1000);
      const lbl = histRange === '24h' ? d.getHours() + 'h' : (d.getDate() + '/' + (d.getMonth() + 1));
      c.fillText(lbl, Math.min(Math.max(X(t), 10), plotW - 10), h - 5);
    });
    series.forEach(s => {
      c.beginPath();
      points.forEach((p, i) => { const v = p[s.key] || 0; i ? c.lineTo(X(p.t), Y(v)) : c.moveTo(X(p.t), Y(v)); });
      c.strokeStyle = s.color; c.lineWidth = 2; c.shadowColor = s.color; c.shadowBlur = 7; c.stroke(); c.shadowBlur = 0;
      c.lineTo(X(t1), top + plotH); c.lineTo(X(t0), top + plotH); c.closePath();
      const g = c.createLinearGradient(0, top, 0, top + plotH); g.addColorStop(0, s.color + '40'); g.addColorStop(1, s.color + '00');
      c.fillStyle = g; c.fill();
    });
  }
  function renderHistory() {
    if (!histData) return;
    const empty = histData.points.length < 2;
    $('#hist-empty').hidden = !empty;
    const acc = accent();
    drawTimeChart($('#hist-sys'), histData.points, [{ key: 'cpu', color: acc }, { key: 'ram', color: PURPLE }], { max: 100, unit: '%' });
    drawTimeChart($('#hist-net'), histData.points, [{ key: 'net_in', color: acc }, { key: 'net_out', color: PURPLE }], { unit: '', fmt: v => bytes(v, 0) + '/s' });
  }
  async function loadHistory() {
    clearTimeout(histTimer);
    try { histData = await api('/api/history?range=' + histRange); renderHistory(); }
    catch (e) { /* silencieux */ }
    if (current === 'dash') histTimer = setTimeout(loadHistory, 60000);
  }
  $$('#hist-range button').forEach(b => b.onclick = () => {
    $$('#hist-range button').forEach(x => x.classList.toggle('active', x === b));
    histRange = b.dataset.range; loadHistory();
  });
  window.addEventListener('resize', renderHistory);

  let lastNet = null, statsBusy = false;
  async function refreshStats() {
    if (statsBusy || current !== 'dash' || document.hidden) return;
    statsBusy = true;
    try {
      const s = await api('/api/stats');
      setGauge('g-cpu', s.cpu, s.cpu, `${s.cores.length} cœurs`, 0);
      setGauge('g-ram', s.ram.percent, s.ram.percent, `${bytes(s.ram.used)} / ${bytes(s.ram.total)}`, 0, 75, 92);
      setGauge('g-disk', s.disk.percent, s.disk.percent, `${bytes(s.disk.used)} / ${bytes(s.disk.total)}`, 0, 80, 93);
      if (s.temp != null) setGauge('g-temp', s.temp, s.temp, 'capteur CPU', 0, 70, 85);
      else setGauge('g-temp', 0, null, 'pas de capteur');
      history_.push(s.cpu); if (history_.length > 60) history_.shift();
      $('#cpu-now').textContent = s.cpu.toFixed(0) + ' %';
      drawSpark();
      if (lastNet) {
        const dt = s.net.t - lastNet.t;
        if (dt > 0) {
          $('#net-down').textContent = bytes((s.net.recv - lastNet.recv) / dt) + '/s';
          $('#net-up').textContent = bytes((s.net.sent - lastNet.sent) / dt) + '/s';
        }
      }
      lastNet = s.net;
      $('#ips').innerHTML = s.ips.map(i => `<dt>${esc(i.iface.startsWith('tailscale') ? 'tailscale' : i.iface)}</dt><dd>${esc(i.ip)}</dd>`).join('');
      $('#i-host').textContent = s.host;
      $('#i-kernel').textContent = s.kernel;
      $('#i-uptime').textContent = duration(s.uptime);
      $('#i-load').textContent = s.load.join(' · ');
      $('#procs').innerHTML = s.procs.map(p =>
        `<tr><td>${esc(p.name)}<div class="bar"><i style="width:${Math.min(100, p.cpu)}%"></i></div></td><td class="r">${p.cpu.toFixed(1)}%</td><td class="r">${p.mem.toFixed(1)}%</td></tr>`).join('');
      $('#reboot-banner').classList.toggle('show', s.reboot_required);
    } catch (e) { /* hors ligne : on réessaie au prochain tour */ }
    finally { statsBusy = false; }
  }
  setInterval(refreshStats, 2000);

  // ------------------------------------------------------------ fichiers
  let cwd = '';
  const ICONS = {
    img: /\.(png|jpe?g|gif|webp|bmp|svg|heic)$/i, film: /\.(mp4|mkv|avi|mov|webm)$/i,
    music: /\.(mp3|flac|wav|ogg|m4a|aac)$/i, zip: /\.(zip|rar|7z|tar|gz|xz|bz2|iso)$/i,
    code: /\.(py|js|ts|html|css|json|sh|c|cpp|java|rs|go|md|yml|yaml|txt|conf)$/i,
  };
  const iconFor = it => it.dir ? 'folder' : (Object.keys(ICONS).find(k => ICONS[k].test(it.name)) || 'file');
  const inlineable = name => /\.(png|jpe?g|gif|webp|svg|pdf|mp4|webm|mp3|txt)$/i.test(name);

  function renderCrumbs(path) {
    const parts = path ? path.split('/') : [];
    let acc = '';
    const html = [`<button data-p="">${esc(ROOT_LABEL)}</button>`];
    parts.forEach(p => { acc += (acc ? '/' : '') + p; html.push(`<span>/</span><button data-p="${esc(acc)}">${esc(p)}</button>`); });
    $('#crumbs').innerHTML = html.join('');
    $$('#crumbs button').forEach(b => b.onclick = () => loadFiles(b.dataset.p));
  }

  async function loadFiles(path = '') {
    try {
      const d = await api('/api/files?path=' + encodeURIComponent(path));
      cwd = d.path;
      VIEWS.files.path = ROOT_LABEL + (cwd ? '/' + cwd : '');
      if (current === 'files') $('#prompt-path').textContent = VIEWS.files.path;
      renderCrumbs(cwd);
      $('#free').textContent = `${bytes(d.free)} libres sur ${bytes(d.total)}`;
      const list = $('#files');
      if (!d.items.length) {
        list.innerHTML = `<li class="empty"><b>Dossier vide</b>Glisse des fichiers ici ou appuie sur « Envoyer ».</li>`;
        return;
      }
      list.innerHTML = d.items.map((it, i) => `
        <li class="file ${it.dir ? 'dir' : ''}" data-i="${i}" style="animation-delay:${Math.min(i, 15) * 18}ms">
          <div class="ico"><svg><use href="#i-${iconFor(it)}"/></svg></div>
          <div class="name" data-a="open">${esc(it.name)}${it.share ? '<span class="tag">partagé</span>' : ''}</div>
          <div class="meta">${it.dir ? '' : bytes(it.size) + ' · '}${date(it.mtime)}</div>
          <div class="tools">
            ${it.dir ? '' : `<button class="icon-btn" title="Télécharger" data-a="dl"><svg><use href="#i-down"/></svg></button>`}
            ${ADMIN && !it.dir ? `<button class="icon-btn" title="Partager" data-a="share"><svg><use href="#i-link"/></svg></button>` : ''}
            ${ADMIN ? `<button class="icon-btn" title="Renommer" data-a="rename"><svg><use href="#i-edit"/></svg></button>
            <button class="icon-btn" title="Supprimer" data-a="del"><svg><use href="#i-trash"/></svg></button>` : ''}
          </div>
        </li>`).join('');
      list.onclick = e => {
        const btn = e.target.closest('[data-a]'), row = e.target.closest('.file');
        if (!btn || !row) return;
        fileAction(btn.dataset.a, d.items[+row.dataset.i]);
      };
    } catch (e) { toast(e.message, true); }
  }

  async function fileAction(action, it) {
    const q = encodeURIComponent(it.path);
    try {
      if (action === 'open') {
        if (it.dir) return loadFiles(it.path);
        if (inlineable(it.name)) window.open('/api/files/download?inline=1&path=' + q, '_blank');
        else location.href = '/api/files/download?path=' + q;
      } else if (action === 'dl') {
        location.href = '/api/files/download?path=' + q;
      } else if (action === 'share') {
        const r = await api('/api/files/share', { json: { path: it.path } });
        loadFiles(cwd); loadShares();
        showLink(location.origin + '/s/' + r.token);
      } else if (action === 'rename') {
        const name = await promptBox('Renommer', it.name, 'Renommer');
        if (!name || name === it.name) return;
        await api('/api/files/rename', { json: { path: it.path, name } });
        toast('Renommé'); loadFiles(cwd); if (ADMIN) loadShares();
      } else if (action === 'del') {
        const ok = await confirmBox('Supprimer ?', `« ${it.name} »${it.dir ? ' et tout son contenu' : ''} sera supprimé définitivement.`, 'Supprimer', true);
        if (!ok) return;
        await api('/api/files/delete', { json: { path: it.path } });
        toast('Supprimé'); loadFiles(cwd); if (ADMIN) loadShares();
      }
    } catch (e) { toast(e.message, true); }
  }

  $('#btn-mkdir').onclick = async () => {
    const name = await promptBox('Nouveau dossier', '', 'Créer');
    if (!name) return;
    try { await api('/api/files/mkdir', { json: { path: cwd, name } }); toast('Dossier créé'); loadFiles(cwd); }
    catch (e) { toast(e.message, true); }
  };
  $('#btn-upload').onclick = () => $('#file-input').click();
  $('#file-input').onchange = e => { uploadFiles([...e.target.files]); e.target.value = ''; };

  function uploadFiles(files) {
    if (!files.length) return;
    const target = cwd;
    const item = document.createElement('div');
    item.className = 'up-item';
    const label = files.length === 1 ? files[0].name : files.length + ' fichiers';
    const total = files.reduce((a, f) => a + f.size, 0);
    item.innerHTML = `<div>↑ ${esc(label)} · <span>0 %</span></div><div class="bar"><i style="width:0"></i></div>`;
    $('#uploads').appendChild(item);
    const fd = new FormData();
    fd.append('path', target);
    files.forEach(f => fd.append('files', f, f.name));
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/files/upload');
    xhr.setRequestHeader('X-Panel', '1');
    xhr.upload.onprogress = e => {
      if (!e.lengthComputable) return;
      const p = Math.round(e.loaded / e.total * 100);
      $('span', item).textContent = `${p} % · ${bytes(e.loaded)} / ${bytes(total)}`;
      $('i', item).style.width = p + '%';
    };
    xhr.onload = () => {
      if (xhr.status === 401) return (location.href = '/login');
      if (xhr.status >= 200 && xhr.status < 300) toast(label + ' envoyé');
      else { let m = "Échec de l'envoi"; try { m = JSON.parse(xhr.responseText).error || m; } catch { } toast(m, true); }
      item.remove();
      if (cwd === target) loadFiles(cwd);
    };
    xhr.onerror = () => { toast("Échec de l'envoi (connexion coupée)", true); item.remove(); };
    xhr.send(fd);
  }

  const drop = $('#drop'), filesView = $('#view-files');
  let dragDepth = 0;
  filesView.addEventListener('dragenter', e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); dragDepth++; drop.classList.add('over'); } });
  filesView.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
  filesView.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; drop.classList.remove('over'); } });
  filesView.addEventListener('drop', e => {
    e.preventDefault(); dragDepth = 0; drop.classList.remove('over');
    uploadFiles([...e.dataTransfer.files]);
  });

  async function loadShares() {
    try {
      const d = await api('/api/shares');
      const el = $('#shares');
      if (!d.shares.length) { el.innerHTML = `<div class="hint" style="margin:0">Aucun fichier partagé pour l'instant. Appuie sur l'icône lien d'un fichier pour le partager.</div>`; return; }
      el.innerHTML = d.shares.map((s, i) => `
        <div class="share-row">
          <div style="min-width:0"><div class="n">${esc(s.name)}</div>
            <div class="m">${s.exists ? bytes(s.size) : 'fichier introuvable'} · ${s.downloads} téléchargement${s.downloads > 1 ? 's' : ''}</div></div>
          <div style="display:flex;gap:2px">
            <button class="icon-btn" title="Copier le lien" data-c="${i}"><svg><use href="#i-link"/></svg></button>
            <button class="icon-btn" title="Arrêter le partage" data-u="${i}"><svg><use href="#i-trash"/></svg></button>
          </div>
        </div>`).join('');
      el.onclick = async e => {
        const c = e.target.closest('[data-c]'), u = e.target.closest('[data-u]');
        if (c) showLink(location.origin + '/s/' + d.shares[+c.dataset.c].token);
        if (u) {
          const s = d.shares[+u.dataset.u];
          const ok = await confirmBox('Arrêter le partage ?', `Le lien vers « ${s.name} » ne fonctionnera plus. Le fichier est conservé.`, 'Arrêter');
          if (!ok) return;
          try { await api('/api/files/unshare', { json: { token: s.token } }); toast('Partage arrêté'); loadShares(); loadFiles(cwd); }
          catch (err) { toast(err.message, true); }
        }
      };
    } catch (e) { toast(e.message, true); }
  }

  // ------------------------------------------------------------ services
  async function loadServices() {
    try {
      const d = await api('/api/services');
      $('#services').innerHTML = d.services.map(s => `
        <div class="card span-4"><div class="svc">
          <div><div class="t"><span class="dot ${s.state === 'active' ? 'on' : 'off'}"></span>${esc(s.label)}</div>
          <div class="s">${esc(s.name)}.service · ${esc(s.state === 'active' ? 'en marche' : s.state)}</div></div>
          <button class="btn" data-s="${esc(s.name)}"><svg><use href="#i-refresh"/></svg>Relancer</button>
        </div></div>`).join('');
      $$('#services [data-s]').forEach(b => b.onclick = async () => {
        const name = b.dataset.s;
        if (name === 'ssh' || name === 'tailscaled') {
          const ok = await confirmBox('Relancer ' + name + ' ?', 'Ta connexion à distance peut être coupée quelques secondes.', 'Relancer');
          if (!ok) return;
        }
        b.disabled = true;
        try { await api(`/api/services/${name}/restart`, { method: 'POST' }); toast(name + ' relancé'); }
        catch (e) { toast(e.message, true); }
        setTimeout(loadServices, 1200);
      });
    } catch (e) { toast(e.message, true); }
  }

  // ------------------------------------------------------------ labo
  const STATE_LABEL = { running: 'en marche', starting: 'démarrage…', stopped: 'arrêtée', error: 'erreur' };
  let labTimer = null;
  const hm = s => { const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return (h ? h + ' h ' : '') + m + ' min'; };
  async function loadLab() {
    clearTimeout(labTimer);
    try {
      const d = await api('/api/lab');
      const el = $('#labs');
      if (!d.docker) {
        el.innerHTML = `<div class="card span-12"><h3>Docker n'est pas installé</h3>
          <p class="hint" style="margin:0">Sur le serveur, relance <b>cd ~/Serveur-maison &amp;&amp; sudo bash install.sh</b>
          et réponds <b>o</b> à « Installer le labo pentest ? ».</p></div>`;
        return;
      }
      el.innerHTML = d.labs.map(l => {
        const urls = [d.lan && ['chez toi', `http://${d.lan}:${l.port}`], d.ts && ['via Tailscale', `http://${d.ts}:${l.port}`]].filter(Boolean);
        const on = l.state === 'running', busy = l.state === 'starting';
        return `<div class="card span-6 lab">
          <h4>${esc(l.name)} <span class="badge ${l.state}">${STATE_LABEL[l.state] || esc(l.state)}</span></h4>
          <div class="desc">${esc(l.desc)}</div>
          <div class="chips">${l.topics.map(t => `<span class="chip">${esc(t)}</span>`).join('')}</div>
          ${on ? `<div class="links">${urls.map(([lbl, u]) => `<a href="${u}" target="_blank" rel="noopener">${esc(u)} <span>${lbl} ↗</span></a>`).join('')}</div>` : ''}
          ${busy ? `<p class="hint" style="margin:0 0 14px">Premier lancement : téléchargement de la machine, ça peut prendre quelques minutes…</p>` : ''}
          ${l.state === 'error' ? `<p class="hint" style="margin:0 0 14px;color:var(--bad)">Le démarrage a échoué. Détails dans /var/log/panel-lab.log sur le serveur.</p>` : ''}
          <ul class="tips">${l.tips.map(t => `<li>${esc(t)}</li>`).join('')}</ul>
          <div class="foot">
            <span class="timer">${on && l.left != null ? '⏱ arrêt auto dans ' + hm(l.left) : 'port ' + l.port}</span>
            ${on ? `<button class="btn danger" data-lab="${l.id}" data-act="stop"><svg><use href="#i-stop"/></svg>Arrêter</button>`
                 : `<button class="btn primary" data-lab="${l.id}" data-act="start" ${busy ? 'disabled' : ''}><svg><use href="#i-play"/></svg>${busy ? 'Démarrage…' : 'Démarrer'}</button>`}
          </div>
        </div>`;
      }).join('');
      $$('#labs [data-lab]').forEach(b => b.onclick = async () => {
        b.disabled = true;
        try {
          await api(`/api/lab/${b.dataset.lab}/${b.dataset.act}`, { method: 'POST' });
          toast(b.dataset.act === 'start' ? 'Démarrage lancé' : 'Machine arrêtée');
        } catch (e) { toast(e.message, true); }
        setTimeout(loadLab, 800);
      });
      if (current === 'lab') labTimer = setTimeout(loadLab, d.labs.some(l => l.state === 'starting') ? 2500 : 20000);
    } catch (e) { toast(e.message, true); }
  }

  // ------------------------------------------------------------ terminal
  const TERMS = {};          // id -> { xt, fit, el, pos, alive, queue }
  let activeTid = null, ctrlOn = false, termState = null;
  const mobile = () => window.matchMedia('(max-width: 760px)').matches;
  function termTheme() {
    const a = accent();
    return {
      background: '#030406', foreground: '#d9dfea', cursor: a, cursorAccent: '#030406',
      selectionBackground: a + '55', black: '#1b1f27', red: '#f87171', green: '#4ade80', yellow: '#fbbf24',
      blue: '#367bf0', magenta: '#c084fc', cyan: '#38bdf8', white: '#d9dfea', brightBlack: '#5b6478',
      brightRed: '#fca5a5', brightGreen: '#86efac', brightYellow: '#fde68a', brightBlue: '#60a5fa',
      brightMagenta: '#d8b4fe', brightCyan: '#7dd3fc', brightWhite: '#ffffff',
    };
  }
  function showTermPane(which) {
    $('#term-blocked').hidden = which !== 'blocked';
    $('#term-lock').hidden = which !== 'lock';
    $('#term-wrap').hidden = which !== 'wrap';
    if (which === 'lock') setTimeout(() => $('#term-pw').focus(), 80);
  }
  async function openTermView() {
    try { termState = await api('/api/term/status'); } catch (e) { return toast(e.message, true); }
    if (!termState.allowed) {
      const urls = [termState.lan && `http://${termState.lan}:${location.port || 8080}`, termState.ts && `http://${termState.ts}:${location.port || 8080}`].filter(Boolean);
      $('#term-urls').innerHTML = urls.map(u => `<a href="${u}">${esc(u)}</a>`).join('');
      return showTermPane('blocked');
    }
    if (!termState.unlocked) return showTermPane('lock');
    showTermPane('wrap');
    try { await document.fonts.load('14px "JetBrains Mono"'); } catch { }
    for (const id of termState.sessions) if (!TERMS[id]) attachTerm(id);
    if (!Object.keys(TERMS).length) await newTerm();
    else selectTerm(activeTid && TERMS[activeTid] ? activeTid : Object.keys(TERMS)[0]);
  }
  $('#term-lock').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      await api('/api/term/unlock', { json: { password: $('#term-pw').value } });
      $('#term-pw').value = '';
      toast('Terminal déverrouillé pour 2 h');
      openTermView();
    } catch (err) { toast(err.message, true); }
  });
  $('#term-lockbtn').onclick = async () => {
    try { await api('/api/term/lock', { method: 'POST' }); } catch { }
    Object.values(TERMS).forEach(t => t.paused = true);
    showTermPane('lock');
  };
  async function newTerm() {
    try { const r = await api('/api/term/new', { method: 'POST' }); attachTerm(r.id); selectTerm(r.id); }
    catch (e) { toast(e.message, true); }
  }
  $('#term-new').onclick = newTerm;

  function attachTerm(id) {
    const el = document.createElement('div');
    el.style.height = '100%'; el.hidden = true;
    $('#xterm').appendChild(el);
    const xt = new Terminal({
      fontFamily: '"JetBrains Mono", ui-monospace, Menlo, Consolas, monospace', fontSize: mobile() ? 12 : 14,
      lineHeight: 1.15, cursorBlink: true, cursorStyle: 'bar', theme: termTheme(), scrollback: 5000,
      allowProposedApi: false, macOptionIsMeta: true,
    });
    const fit = new FitAddon.FitAddon();
    xt.loadAddon(fit);
    xt.open(el);
    const t = TERMS[id] = { xt, fit, el, pos: 0, alive: true, paused: false, chain: Promise.resolve() };
    xt.onData(d => {
      if (ctrlOn && d.length === 1) {
        const c = d.toUpperCase().charCodeAt(0);
        if (c >= 64 && c <= 95) d = String.fromCharCode(c - 64);
        setCtrl(false);
      }
      sendTerm(id, d);
    });
    xt.onResize(({ cols, rows }) => api(`/api/term/${id}/resize`, { json: { cols, rows } }).catch(() => { }));
    renderTermTabs();
    pumpTerm(id);
  }
  function sendTerm(id, data) {
    const t = TERMS[id];
    if (!t || !t.alive) return;
    t.chain = t.chain.then(() => api(`/api/term/${id}/write`, { json: { data } })).catch(e => {
      if (/verrouill/i.test(e.message)) showTermPane('lock');
    });
  }
  async function pumpTerm(id) {
    const t = TERMS[id];
    while (TERMS[id] === t && t.alive && !t.paused) {
      try {
        const r = await fetch(`/api/term/${id}/read?pos=${t.pos}`, { headers: { 'X-Panel': '1' }, cache: 'no-store' });
        if (r.status === 401) return (location.href = '/login');
        if (r.status === 403) { const j = await r.json().catch(() => ({})); if (j.locked) { t.paused = true; if (current === 'term') showTermPane('lock'); } return; }
        if (r.status === 404) { t.alive = false; break; }
        const d = await r.json();
        if (d.data) t.xt.write(d.data);
        t.pos = d.pos;
        if (!d.alive) { t.alive = false; break; }
      } catch { await new Promise(res => setTimeout(res, 2000)); }
    }
    if (TERMS[id] === t && !t.alive) {
      t.xt.write('\r\n\x1b[2m[session terminée — ouvre une nouvelle session avec « + Session »]\x1b[0m\r\n');
      renderTermTabs();
    }
  }
  function selectTerm(id) {
    activeTid = id;
    Object.entries(TERMS).forEach(([k, t]) => { t.el.hidden = k !== id; });
    renderTermTabs();
    const t = TERMS[id];
    if (!t) return;
    if (t.paused) { t.paused = false; pumpTerm(id); }
    requestAnimationFrame(() => { try { t.fit.fit(); } catch { } t.xt.focus(); });
  }
  async function closeTerm(id) {
    const t = TERMS[id];
    if (!t) return;
    if (t.alive) { try { await api(`/api/term/${id}/close`, { method: 'POST' }); } catch { } }
    t.xt.dispose(); t.el.remove(); delete TERMS[id];
    const rest = Object.keys(TERMS);
    if (rest.length) selectTerm(rest[rest.length - 1]); else { activeTid = null; renderTermTabs(); newTerm(); }
  }
  function renderTermTabs() {
    $('#term-tabs').innerHTML = Object.entries(TERMS).map(([id, t], i) =>
      `<span class="term-tab ${id === activeTid ? 'active' : ''}" data-t="${id}">${t.alive ? '●' : '○'} zsh ${i + 1}<button class="x" data-x="${id}" title="Fermer">×</button></span>`).join('');
    $$('#term-tabs [data-t]').forEach(el => el.onclick = e => { if (!e.target.closest('[data-x]')) selectTerm(el.dataset.t); });
    $$('#term-tabs [data-x]').forEach(b => b.onclick = () => closeTerm(b.dataset.x));
  }
  function setCtrl(on) { ctrlOn = on; $('#term-keys [data-k=ctrl]').classList.toggle('on', on); }
  const KEYS = { esc: '\x1b', tab: '\t', up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D', '^c': '\x03' };
  $$('#term-keys button').forEach(b => {
    b.addEventListener('mousedown', e => e.preventDefault());   // garde le clavier ouvert
    b.onclick = () => {
      const k = b.dataset.k;
      if (k === 'ctrl') return setCtrl(!ctrlOn);
      if (activeTid) sendTerm(activeTid, KEYS[k] || k);
      if (TERMS[activeTid]) TERMS[activeTid].xt.focus();
    };
  });
  window.addEventListener('resize', () => { if (current === 'term' && TERMS[activeTid]) try { TERMS[activeTid].fit.fit(); } catch { } });

  // ------------------------------------------------------------ sécurité
  let secTimer = null;
  function setStat(id, cls, num, sub) {
    const c = $('#' + id); c.className = 'card span-3 stat ' + (cls || '');
    $('.stat-num', c).textContent = num;
    if (sub != null) $('.stat-sub', c).textContent = sub;
  }
  async function loadSecurity() {
    clearTimeout(secTimer);
    try {
      const d = await api('/api/security');
      const bannedNow = d.jails.reduce((a, j) => a + j.banned, 0);
      const fails = d.logins.filter(l => l.result === 'fail').length;
      setStat('s-bans', bannedNow ? 'warn' : 'good', bannedNow, 'en ce moment');
      setStat('s-fails', fails > 5 ? 'bad' : fails ? 'warn' : 'good', fails, 'sur les connexions récentes');
      const f2b = d.fail2ban === 'actif';
      setStat('s-fw', f2b ? 'good' : 'bad', f2b ? 'Actif' : 'Inactif', 'fail2ban · ' + d.firewall);
      $('#s-fw .stat-num').classList.add('sm');
      const pi = d.pihole;
      if (pi.configured && pi.ok) setStat('s-pi', 'good', pi.percent + ' %', `${fmtInt(pi.blocked)} requêtes bloquées`);
      else setStat('s-pi', '', '—', pi.configured ? 'injoignable' : 'non installé');

      // IP bannies
      const bans = $('#bans');
      if (!d.bans.length) bans.innerHTML = `<p class="muted">Aucune adresse bannie. ${f2b ? 'Fail2ban surveille les tentatives SSH.' : 'Fail2ban n\'est pas actif.'}</p>`;
      else bans.innerHTML = d.bans.map((b, i) => `
        <div class="sec-row"><div><div class="ip">${esc(b.ip)}</div><div class="sub">bannie par ${esc(b.jail)}</div></div>
        <button class="btn" data-unban="${i}"><svg><use href="#i-check"/></svg>Débannir</button></div>`).join('');
      bans.onclick = async e => {
        const btn = e.target.closest('[data-unban]'); if (!btn) return;
        const b = d.bans[+btn.dataset.unban]; btn.disabled = true;
        try { await api('/api/security/unban', { json: { jail: b.jail, ip: b.ip } }); toast('Débannie : ' + b.ip); loadSecurity(); }
        catch (err) { toast(err.message, true); }
      };

      // Pi-hole
      const pe = $('#pihole'), ctl = $('#pi-ctl');
      if (!pi.configured) { pe.innerHTML = `<p class="muted">Pi-hole n'est pas installé. Relance <b>sudo bash install.sh</b> et réponds oui à Pi-hole.</p>`; ctl.innerHTML = ''; }
      else if (!pi.ok) { pe.innerHTML = `<p class="muted">Pi-hole est installé mais ne répond pas (${esc(pi.error || '')}).</p>`;
        ctl.innerHTML = `<button class="btn" id="pi-start"><svg><use href="#i-play"/></svg>Démarrer</button>`;
        $('#pi-start').onclick = () => piAction('start'); }
      else {
        pe.innerHTML = `
          <div class="pi-grid">
            <div><div class="big">${fmtInt(pi.total)}</div><div class="lbl">requêtes aujourd'hui</div></div>
            <div><div class="big">${fmtInt(pi.blocked)}</div><div class="lbl">bloquées (${pi.percent} %)</div></div>
            <div><div class="big">${fmtInt(pi.domains_blocked)}</div><div class="lbl">domaines sur liste noire</div></div>
            <div><div class="big">${fmtInt(pi.clients)}</div><div class="lbl">appareils actifs</div></div>
          </div>
          ${pi.top_blocked.length ? `<ul class="pi-top">${pi.top_blocked.map(t => `<li><span class="d">${esc(t.domain)}</span><span>${fmtInt(t.count)}</span></li>`).join('')}</ul>` : ''}`;
        ctl.innerHTML = `<a class="btn" href="http://${location.hostname}:8053/admin" target="_blank" rel="noopener" style="text-transform:none">Ouvrir ↗</a>`;
      }

      // Connexions SSH
      $('#logins').innerHTML = d.logins.length ? d.logins.map(l => `
        <tr><td><span class="pill ${l.result === 'ok' ? 'ok' : 'fail'}"><svg><use href="#i-${l.result === 'ok' ? 'check' : 'x'}"/></svg>${l.result === 'ok' ? 'réussie' : 'échec'}</span></td>
        <td>${esc(l.user)}</td><td>${esc(l.ip)}</td><td class="when">${esc(l.when)}</td></tr>`).join('')
        : `<tr><td class="when" style="text-align:left">Aucune connexion récente dans le journal.</td></tr>`;

      // Ports
      $('#ports').innerHTML = `<div class="ports">${d.ports.map(p => `
        <div class="port-chip"><b>${esc(p.port)}</b><span>${esc(p.proto)} · ${esc(p.prog)}</span></div>`).join('') || '<p class="muted">—</p>'}</div>`;

      if (current === 'security') secTimer = setTimeout(loadSecurity, 10000);
    } catch (e) { toast(e.message, true); }
  }
  async function piAction(action) {
    try { await api('/api/security/pihole/' + action, { method: 'POST' }); toast('Pi-hole : ' + (action === 'start' ? 'démarrage' : 'arrêt')); setTimeout(loadSecurity, 1500); }
    catch (e) { toast(e.message, true); }
  }

  // ------------------------------------------------------------ système
  let updTimer = null;
  async function pollUpdate(start = false) {
    clearTimeout(updTimer);
    try {
      const d = await api('/api/update', start ? { method: 'POST' } : {});
      const term = $('#term');
      const atBottom = term.scrollTop + term.clientHeight >= term.scrollHeight - 30;
      if (d.log.length) term.innerHTML = d.log.map(l => esc(l)).join('\n') +
        (d.running ? '\n<span class="p">▌</span>' : d.done != null ? `\n<span class="p">$</span> terminé (code ${d.done})` : '');
      if (atBottom || start) term.scrollTop = term.scrollHeight;
      const btn = $('#btn-update');
      btn.disabled = d.running;
      btn.lastChild.nodeValue = d.running ? 'En cours…' : 'Mettre à jour';
      if (d.running && current === 'system') updTimer = setTimeout(pollUpdate, 1500);
      if (!d.running && start === false && d.done === 0 && term.dataset.wasRunning === '1') toast('Mise à jour terminée');
      term.dataset.wasRunning = d.running ? '1' : '0';
    } catch (e) { toast(e.message, true); }
  }
  $('#btn-update').onclick = async () => {
    const ok = await confirmBox('Mettre à jour le système ?', 'Le serveur télécharge et installe les mises à jour. Ça peut prendre plusieurs minutes. Tu peux fermer l\'app pendant ce temps.', 'Lancer');
    if (ok) pollUpdate(true);
  };
  async function power(action) {
    const isOff = action === 'poweroff';
    const ok = await confirmBox(isOff ? 'Éteindre le serveur ?' : 'Redémarrer le serveur ?',
      isOff ? 'Tu ne pourras plus le joindre à distance. Il faudra appuyer sur son bouton pour le rallumer.'
            : 'Le panneau sera indisponible environ une à deux minutes.',
      isOff ? 'Éteindre' : 'Redémarrer', isOff);
    if (!ok) return;
    try {
      await api('/api/power/' + action, { method: 'POST' });
      toast(isOff ? 'Extinction en cours…' : 'Redémarrage en cours…');
      if (!isOff) waitForReturn();
    } catch (e) { toast(e.message, true); }
  }
  function waitForReturn() {
    let tries = 0;
    const t = setInterval(async () => {
      tries++;
      try { const r = await fetch('/login', { cache: 'no-store' }); if (r.ok && tries > 5) { clearInterval(t); location.reload(); } } catch { }
      if (tries > 120) clearInterval(t);
    }, 3000);
  }
  async function loadBackups() {
    try {
      const d = await api('/api/backup');
      const el = $('#backups');
      if (!d.backups.length) { el.innerHTML = `<p class="muted">Aucune sauvegarde pour l'instant. La première se fera cette nuit, ou clique sur « Sauvegarder maintenant ».</p>`; return; }
      el.innerHTML = d.backups.map(b => `
        <div class="sec-row"><div><div class="ip">${esc(b.name.replace('sauvegarde-', '').replace('.tar.gz', '').replace(/(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})/, '$3/$2/$1 à $4h$5'))}</div>
        <div class="sub">${bytes(b.size)}</div></div>
        <a class="btn" href="/api/backup/download?name=${encodeURIComponent(b.name)}"><svg><use href="#i-down"/></svg>Télécharger</a></div>`).join('');
    } catch (e) { toast(e.message, true); }
  }
  $('#btn-backup').onclick = async () => {
    const b = $('#btn-backup'); b.disabled = true; b.lastChild.nodeValue = 'Sauvegarde…';
    try { await api('/api/backup/run', { method: 'POST' }); toast('Sauvegarde lancée'); setTimeout(loadBackups, 2500); }
    catch (e) { toast(e.message, true); }
    setTimeout(() => { b.disabled = false; b.lastChild.nodeValue = 'Sauvegarder maintenant'; }, 2500);
  };
  async function loadPanelVersion() {
    const el = $('#panel-version'), ctl = $('#ver-ctl');
    try {
      const d = await api('/api/panel/version');
      if (!d.available) { el.innerHTML = `<p class="muted">Mise à jour automatique indisponible (dépôt Git introuvable sur le serveur).</p>`; ctl.innerHTML = ''; return; }
      const up = d.behind > 0;
      el.innerHTML = `
        <dl class="kv" style="margin-bottom:12px">
          <dt>version installée</dt><dd>${esc(d.current || '?')}</dd>
          <dt>dernière modif</dt><dd>${esc(d.subject || '—')}</dd>
          <dt>état</dt><dd style="color:${up ? 'var(--warn)' : 'var(--ok)'}">${up ? d.behind + ' mise(s) à jour disponible(s)' : 'à jour ✓'}</dd>
        </dl>
        <a class="btn" href="${esc(d.url)}" target="_blank" rel="noopener" style="text-transform:none">Voir sur GitHub ↗</a>`;
      ctl.innerHTML = `<button class="btn ${up ? 'primary' : ''}" id="btn-selfupdate"><svg><use href="#i-refresh"/></svg>${up ? 'Mettre à jour' : 'Vérifier / réappliquer'}</button>`;
      $('#btn-selfupdate').onclick = doSelfUpdate;
    } catch (e) { el.innerHTML = `<p class="muted">${esc(e.message)}</p>`; }
  }
  async function doSelfUpdate() {
    const b = $('#btn-selfupdate'); b.disabled = true; b.lastChild.nodeValue = 'Mise à jour…';
    try {
      const r = await api('/api/panel/update', { method: 'POST' });
      if (r.restarting) { toast('Mise à jour appliquée, redémarrage du panneau…'); waitForReturn(); }
      else { toast(r.message || 'Déjà à jour'); loadPanelVersion(); b.disabled = false; b.lastChild.nodeValue = 'Vérifier / réappliquer'; }
    } catch (e) { toast(e.message, true); b.disabled = false; b.lastChild.nodeValue = 'Réessayer'; }
  }
  $('#btn-reboot').onclick = () => power('reboot');
  $('#btn-off').onclick = () => power('poweroff');

  const COLORS = ['#38bdf8', '#367bf0', '#4ade80', '#a78bfa', '#f472b6', '#fb923c', '#facc15', '#f87171'];
  function renderSwatches() {
    const cur = accent().toLowerCase();
    $('#swatches').innerHTML = COLORS.map(c => `<button class="swatch ${c === cur ? 'sel' : ''}" style="background:${c}" data-c="${c}" title="${c}"></button>`).join('');
    $$('#swatches .swatch').forEach(b => b.onclick = () => {
      document.documentElement.style.setProperty('--accent', b.dataset.c);
      try { localStorage.setItem('accent', b.dataset.c); } catch { }
      renderSwatches(); drawSpark();
      Object.values(TERMS).forEach(t => { t.xt.options.theme = termTheme(); });
    });
  }
  if (ADMIN) renderSwatches();

  document.addEventListener('visibilitychange', () => { if (!document.hidden && ADMIN) { refreshStats(); if (current === 'system') pollUpdate(); } });
  go(ADMIN ? (location.hash || '#dash').slice(1) : 'files');
})();
