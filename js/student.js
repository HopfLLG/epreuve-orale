import { EXAM_KEY } from './config.js';
import { rpc, blobToBase64, fmtTime } from './api.js';

// Welche Prüfung? <body data-exam="…"> (z. B. epreuve-2.html), sonst der Standard aus config.js
const EXAM = document.body.dataset.exam || EXAM_KEY;

// Sprechzeit (Monolog, keine Nachfrage): 2–3 Minuten
const MIN_S = 120;   // darunter: Rückfrage „wirklich aufhören?“
const MAX_S = 180;   // automatischer Stopp

const $ = (id) => document.getElementById(id);
const show = (id) => {
  ['s-start', 's-exam', 's-send', 's-done'].forEach((s) => ($(s).hidden = s !== id));
  document.body.classList.toggle('compact', id === 's-exam');
};

const st = {
  name: '', code: '', exam: null,
  phase: 'start',            // start | prep | rec1 | send | done
  stream: null, actx: null, analyser: null,
  mime: '', recorder: null, chunks: [], recStart: 0,
  blobs: [null, null], durs: [0, 0], prepUsed: 0,
  timer: null, phaseStart: 0, heard: false,
};

// ---------- Start ----------
$('f-start').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const name = $('in-name').value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const code = $('in-code').value.trim().toLowerCase();
  $('e-start').textContent = '';
  if (!/^[A-Z2-9]{4}$/.test(name)) { $('e-start').textContent = 'Ton code personnel a 4 signes (ex. K7M4). Regarde ta fiche.'; return; }
  if (!window.MediaRecorder || !navigator.mediaDevices?.getUserMedia) {
    $('e-start').textContent = 'Ce navigateur ne peut pas enregistrer. Utilise Chrome, Edge, Firefox ou Safari (récent).';
    return;
  }
  // AudioContext noch innerhalb des Klicks anlegen (Safari)
  try { st.actx = new (window.AudioContext || window.webkitAudioContext)(); } catch { st.actx = null; }
  $('b-start').disabled = true;
  try {
    const res = await rpc('or_open', { p_exam: EXAM, p_code: code });
    st.exam = res.content; st.name = name; st.code = code;
  } catch (e) {
    $('b-start').disabled = false;
    $('e-start').textContent = e.code === 'code' ? 'Le code n’est pas correct.'
      : e.code === 'geschlossen' ? 'L’épreuve est fermée. Demande à ton professeur.'
      : 'Pas de connexion. Vérifie Internet et réessaie.';
    return;
  }
  try {
    st.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch {
    $('b-start').disabled = false;
    $('e-start').textContent = 'Pas d’accès au micro. Autorise le micro dans ton navigateur (icône à côté de l’adresse) et réessaie.';
    return;
  }
  setupMeter();
  renderExam();
  show('s-exam');
  startPrep();
});

function renderExam() {
  const c = st.exam;
  $('t-who').textContent = st.name;
  $('img').src = c.image;
  document.querySelector('.exam').classList.toggle('wide', !!c.image_wide);   // breites Bild mit Beschriftung
  $('img').alt = c.image_alt || '';
  // Titel und Urheber des Bildes (falls in der Aufgabe angegeben)
  $('t-credit').hidden = !c.image_title;
  $('t-imgtitle').textContent = c.image_title ? `« ${c.image_title} »` : '';
  $('t-imgby').textContent = c.image_credit ? ` · ${c.image_credit}` : '';
  $('t-situation').textContent = c.situation;
  $('t-task').textContent = (c.task || '').replace(/\(environ 2 minutes\)/, '(2 à 3 minutes)');
  const ol = $('t-check'); ol.replaceChildren();
  [...(c.checklist || []), 'Parle 2 à 3 minutes sans t’arrêter. Il n’y a pas de questions après.'].forEach((t) => { const li = document.createElement('li'); li.textContent = t; ol.append(li); });
  // Wortliste: einfach (words) oder nach Themen gruppiert (word_groups), je Wort [fr, de, Lautschrift?]
  const wordList = (items) => {
    const dl = document.createElement('dl'); dl.className = 'words';
    items.forEach(([fr, de, ipa]) => {
      const dt = document.createElement('dt'); dt.textContent = fr;
      if (ipa) { const s = document.createElement('span'); s.className = 'ipa'; s.textContent = `[${ipa}]`; dt.append(' ', s); }
      const dd = document.createElement('dd'); dd.textContent = de; dd.lang = 'de';
      dl.append(dt, dd);
    });
    return dl;
  };
  const tw = $('t-words'); tw.replaceChildren();
  if (c.words?.length) tw.append(wordList(c.words));
  (c.word_groups || []).forEach((g) => {
    const d = document.createElement('details'); d.className = 'rmgroup'; d.open = true;
    const s = document.createElement('summary'); s.textContent = g.title;
    d.append(s, wordList(g.items)); tw.append(d);
  });
  const rm = $('t-rm'); rm.replaceChildren();
  (c.redemittel || []).forEach((g, i) => {
    const d = document.createElement('details'); d.className = 'rmgroup'; d.open = true;
    const s = document.createElement('summary'); s.textContent = g.title;
    const ul = document.createElement('ul'); ul.className = 'rm';
    g.items.forEach((t) => { const li = document.createElement('li'); li.textContent = t; ul.append(li); });
    d.append(s, ul); rm.append(d);
  });
}

// ---------- Pegelanzeige / Mikrofontest ----------
function setupMeter() {
  if (!st.actx) return;
  try {
    const src = st.actx.createMediaStreamSource(st.stream);
    st.analyser = st.actx.createAnalyser();
    st.analyser.fftSize = 512;
    src.connect(st.analyser);
  } catch { st.analyser = null; return; }
  const buf = new Uint8Array(st.analyser.fftSize);
  const loop = () => {
    st.analyser.getByteTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
    const lvl = Math.min(1, Math.sqrt(sum / buf.length) * 4.5);
    $('r-meter').style.width = (lvl * 100).toFixed(0) + '%';
    if (lvl > 0.18 && !st.heard) {
      st.heard = true;
      $('r-mic').textContent = '✓ Ton micro fonctionne.';
      $('r-mic').classList.add('ok');
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

// ---------- Ablauf ----------
function setSteps(n) { ['st1', 'st2', 'st3'].forEach((id, i) => $(id).classList.toggle('on', i < n)); }
function setBtn({ stop = false, live = false, disabled = false, label = '' }) {
  const b = $('r-btn');
  b.classList.toggle('stop', stop); b.classList.toggle('live', live);
  b.disabled = disabled;
  b.setAttribute('aria-label', stop ? 'Arrêter l’enregistrement' : 'Commencer l’enregistrement');
  $('r-label').textContent = label;
}
function tick(fn) { clearInterval(st.timer); st.phaseStart = performance.now(); fn(); st.timer = setInterval(fn, 250); }
const elapsed = () => (performance.now() - st.phaseStart) / 1000;

function startPrep() {
  st.phase = 'prep'; setSteps(1);
  $('r-phase').textContent = 'Préparation';
  setBtn({ label: 'Prêt·e ? Clique pour commencer.' });
  const total = st.exam.prep_s || 120;
  tick(() => {
    const left = Math.max(0, total - elapsed());
    $('r-clock').textContent = fmtTime(Math.ceil(left));
    $('r-clock').classList.toggle('warn', left <= 15);
    if (left <= 0) {
      clearInterval(st.timer);
      $('r-label').textContent = 'C’est à toi ! Clique sur le bouton rouge.';
    }
  });
}

$('r-btn').addEventListener('click', () => {
  if (st.actx && st.actx.state === 'suspended') st.actx.resume().catch(() => {});
  if (st.phase === 'prep') { st.prepUsed = Math.round(elapsed()); startRec(1); }
  else if (st.phase === 'rec1') askStop1();
});

function pickMime() {
  const c = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/ogg;codecs=opus'];
  return c.find((m) => MediaRecorder.isTypeSupported?.(m)) || '';
}

function startRec(part) {
  st.chunks = [];
  const mime = pickMime();
  try {
    st.recorder = new MediaRecorder(st.stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined);
  } catch {
    st.recorder = new MediaRecorder(st.stream);
  }
  st.mime = st.recorder.mimeType || mime || 'audio/webm';
  st.recorder.ondataavailable = (e) => { if (e.data && e.data.size) st.chunks.push(e.data); };
  st.recorder.onstop = () => onStopped(part);
  st.recorder.start(1000);
  st.phase = 'rec1';
  setSteps(2);
  $('r-phase').textContent = 'Enregistrement · 2 à 3 minutes';
  setBtn({ stop: true, live: true, label: 'Décris l’image… (au moins 2 minutes)' });
  let okShown = false;
  tick(() => {
    const t = elapsed();
    $('r-clock').textContent = fmtTime(t) + ' / ' + fmtTime(MAX_S);
    $('r-clock').classList.toggle('warn', MAX_S - t <= 20);
    if (t >= MIN_S && !okShown) { okShown = true; $('r-label').textContent = '✓ 2 minutes. Continue ou clique pour terminer.'; }
    if (t >= MAX_S) stopRec();
  });
}

function askStop1() {
  const t = elapsed();
  if (t >= MIN_S) { stopRec(); return; }
  confirmDlg('Tu veux vraiment arrêter ?',
    `Tu as parlé seulement ${Math.round(t)} secondes. Il faut parler 2 à 3 minutes – l’image a encore beaucoup de détails !`,
    'Oui, arrêter', 'Non, je continue').then((yes) => { if (yes && st.phase === 'rec1') stopRec(); });
}

function stopRec() {
  if (!st.recorder || st.recorder.state === 'inactive') return;
  st.durs[0] = Math.round(elapsed());
  clearInterval(st.timer);
  setBtn({ disabled: true, label: '…' });
  st.recorder.stop();
}

function onStopped(part) {
  st.blobs[part - 1] = new Blob(st.chunks, { type: st.mime });
  setSteps(3);
  send();
}

// ---------- Mini-Leiste (wenn der Aufnahmebereich weggescrollt ist) ----------
function syncMini() {
  $('mb-phase').textContent = $('r-phase').textContent;
  $('mb-clock').textContent = $('r-clock').textContent;
  $('mb-clock').classList.toggle('warn', $('r-clock').classList.contains('warn'));
  const b = $('r-btn'), m = $('mb-btn');
  m.classList.toggle('stop', b.classList.contains('stop'));
  m.classList.toggle('live', b.classList.contains('live'));
  m.disabled = b.disabled;
  m.title = b.getAttribute('aria-label') || '';
}
const mo = new MutationObserver(syncMini);
['r-phase', 'r-clock', 'r-btn'].forEach((id) => mo.observe($(id), { childList: true, characterData: true, subtree: true, attributes: true }));
$('mb-btn').addEventListener('click', () => $('r-btn').click());
let recVisible = true;
const showMini = () => $('minibar').classList.toggle('show', !recVisible && ['prep', 'rec1'].includes(st.phase));
if ('IntersectionObserver' in window) {
  new IntersectionObserver(([e]) => { recVisible = e.isIntersecting; showMini(); }, { threshold: 0.35 })
    .observe(document.querySelector('.recorder'));
}
setInterval(showMini, 500);   // Phasenwechsel (z. B. Abgabe) mitnehmen

// ---------- Abgabe ----------
async function send() {
  st.phase = 'send';
  show('s-send');
  $('e-send').textContent = ''; $('b-retry').hidden = true;
  try { st.stream.getTracks().forEach((t) => t.stop()); } catch {}
  try {
    const [a1, a2] = await Promise.all([blobToBase64(st.blobs[0]), st.blobs[1] ? blobToBase64(st.blobs[1]) : '']);
    await rpc('or_submit', {
      p_exam: EXAM, p_code: st.code, p_student: st.name, p_mime: st.mime,
      p_audio1: a1, p_audio2: a2 || null,
      p_prep: st.prepUsed, p_dur1: st.durs[0], p_dur2: st.durs[1],
    }, { timeoutMs: 180000 });
    st.phase = 'done';
    show('s-done');
  } catch (e) {
    $('e-send').textContent = e.code === 'netz'
      ? 'Pas de connexion. Ton enregistrement est encore là : vérifie Internet et clique sur « Réessayer ».'
      : 'L’envoi n’a pas marché (' + e.message + '). Clique sur « Réessayer » ou appelle ton professeur.';
    $('b-retry').hidden = false;
  }
}
$('b-retry').addEventListener('click', send);

window.addEventListener('beforeunload', (e) => {
  if (['prep', 'rec1', 'send'].includes(st.phase)) { e.preventDefault(); e.returnValue = ''; }
});

// ---------- Dialog ----------
function confirmDlg(title, text, yes, no) {
  return new Promise((resolve) => {
    $('dlg-t').textContent = title; $('dlg-p').textContent = text;
    $('dlg-yes').textContent = yes; $('dlg-no').textContent = no;
    $('dlg').hidden = false; $('dlg-no').focus();
    const done = (v) => { $('dlg').hidden = true; $('dlg-yes').onclick = $('dlg-no').onclick = null; resolve(v); };
    $('dlg-yes').onclick = () => done(true);
    $('dlg-no').onclick = () => done(false);
  });
}
