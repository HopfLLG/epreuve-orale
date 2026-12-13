import { rpc, base64ToBlob, fmtTime } from './api.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

// Raster DS2 Partie I (Landesraster auf 12 P umgerechnet, wie im Bewertungsbogen)
const CRITERIA = [
  { key: 'inhalt', label: 'Inhalt – Aufgabenerfüllung', max: 4, desc: [
    ['4', 'ausführlich und präzise: Bild vollständig und geordnet (mind. sechs Details), Wetter/Wirkung, begründete Meinung'],
    ['3', 'durchgängig sachgerecht: alle Bildbereiche, Einstieg und Meinung'],
    ['2', 'nachvollziehbar: wichtigste Bildelemente (ca. vier Details), Wirkung oder Meinung ansatzweise'],
    ['1', 'nur wenige Bildelemente erkannt; Bezug zum Bild eingeschränkt, manchmal unklar'],
    ['0,5', 'Aufgabe nicht verstanden; nur lückenhafte Beiträge'],
  ] },
  { key: 'strategie', label: 'Kommunikative Strategie / Präsentation', max: 2, desc: [
    ['2', 'gedanklich stringent; klar und flüssig; weitgehend freier, zusammenhängender Vortrag'],
    ['1,5', 'vorwiegend kohärent und strukturiert; in der Regel sicher und flüssig'],
    ['1', 'grundlegende Struktur erkennbar; z. T. verkürzend/weitschweifend; nicht durchgehend flüssig'],
    ['0,5', 'unstrukturiert; Zusammenhang kaum erkennbar; stockend'],
  ] },
  { key: 'aussprache', label: 'Aussprache / Intonation', max: 2, desc: [
    ['2', 'klare, korrekte Aussprache und Intonation'],
    ['1,5', 'im Allgemeinen klar und korrekt; vereinzelte Fehler'],
    ['1', 'überwiegend verständlich; mehrere Fehler, Verständnis kaum beeinträchtigt'],
    ['0,5', 'Aussprachefehler beeinträchtigen das Verständnis'],
  ] },
  { key: 'wortschatz', label: 'Wortschatz', max: 2, desc: [
    ['2', 'präzise, differenziert, variabel (Landschaft, Ortsangaben, Wetter, Wirkung)'],
    ['1,5', 'überwiegend treffend; z. T. idiomatisch'],
    ['1', 'einfach, aber angemessen; Umschreibungen'],
    ['0,5', 'sehr einfach, lückenhaft; häufige Wiederholungen'],
  ] },
  { key: 'grammatik', label: 'Grammatische Strukturen', max: 2, desc: [
    ['2', 'breites Repertoire (il y a / on voit, à droite du / de la, Adjektive; je voudrais + Inf., parce que); nahezu fehlerfrei'],
    ['1,5', 'gefestigtes Repertoire; weitgehend frei von Verstößen'],
    ['1', 'grundlegende Strukturen verfügbar; z. T. fehlerhaft'],
    ['0,5', 'auch grundlegende Strukturen nicht durchgängig verfügbar'],
  ] },
];

let tcode = sessionStorage.getItem('or_tcode') || '';
let data = { exams: [], submissions: [] };
let selId = null;
let examKey = sessionStorage.getItem('or_exam') || '';
const curExam = () => data.exams.find((e) => e.key === examKey) || data.exams[0];
const examSubs = () => data.submissions.filter((s) => s.exam === curExam()?.key);
const audioCache = new Map();

// ---------- Anmeldung ----------
$('f-login').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  tcode = $('in-tcode').value;
  await login();
});
async function login() {
  $('e-login').textContent = '';
  $('b-login').disabled = true;
  try {
    await load();
    sessionStorage.setItem('or_tcode', tcode);
    $('s-login').hidden = true; $('s-main').hidden = false;
  } catch (e) {
    sessionStorage.removeItem('or_tcode');
    $('e-login').textContent = e.code === 'code' ? 'Code nicht korrekt.' : 'Keine Verbindung: ' + e.message;
  } finally { $('b-login').disabled = false; }
}
$('b-logout').addEventListener('click', () => { sessionStorage.removeItem('or_tcode'); location.reload(); });
$('b-reload').addEventListener('click', () => load().catch((e) => toast(e.message)));
if (tcode) login();

async function load() {
  data = await rpc('or_list', { p_tcode: tcode });
  renderExamHead();
}

// Kopfzeile + Liste für die gewählte Prüfung
function renderExamHead() {
  const ex = curExam();
  const sel = $('sel-exam');
  sel.replaceChildren(...data.exams.map((e) => { const o = el('option', null, e.title); o.value = e.key; return o; }));
  if (ex) sel.value = ex.key;
  $('l-exam').hidden = data.exams.length < 2;
  $('t-exam').textContent = ex ? ex.title : '–';
  $('cb-open').checked = !!ex?.open;
  renderList();
  if (selId && examSubs().some((s) => s.id === selId)) renderDetail(); else { selId = null; showNone(); }
}
$('sel-exam').addEventListener('change', () => {
  examKey = $('sel-exam').value; sessionStorage.setItem('or_exam', examKey);
  renderExamHead();
});

$('cb-open').addEventListener('change', async () => {
  const ex = curExam(); if (!ex) return;
  try { await rpc('or_set_open', { p_tcode: tcode, p_exam: ex.key, p_open: $('cb-open').checked }); ex.open = $('cb-open').checked;
    toast(ex.open ? 'Abgabe geöffnet' : 'Abgabe geschlossen'); }
  catch (e) { $('cb-open').checked = !$('cb-open').checked; toast(e.message); }
});

// ---------- Liste ----------
const sumOf = (o) => (o ? CRITERIA.reduce((a, c) => a + (Number(o[c.key]) || 0), 0) : null);
const aiPoints = (ai) => (ai ? Object.fromEntries(CRITERIA.map((c) => [c.key, ai[c.key]?.p ?? null])) : null);
const fmtP = (n) => (n == null ? '–' : String(n).replace('.', ','));
// Notenskala wie DS2 (build_ds2.py): 1 ab 87,5 %, 2 ab 75 %, 3 ab 62,5 %, 4 ab 50 %, 5 ab 20 %
const SCALE = [[1, 87.5], [2, 75], [3, 62.5], [4, 50], [5, 20], [6, 0]];
const MAXP = 12;
const note = (pts) => (pts == null ? null : SCALE.find(([, pct]) => (pts / MAXP) * 100 >= pct - 1e-9)[0]);

function status(s) {
  if (s.final) return ['fertig', 'bewertet'];
  if (s.ai) return ['ki', 'Vorschlag'];
  return ['neu', 'neu'];
}
function renderList() {
  const tb = $('t-list'); tb.replaceChildren();
  const subs = examSubs();
  $('t-empty').hidden = subs.length > 0;
  const nAi = subs.filter((s) => s.ai && !s.final).length, nNew = subs.filter((s) => !s.ai && !s.final).length;
  $('t-summary').textContent = `${subs.length} Abgaben · ${nNew} ohne Vorschlag · ${nAi} mit Vorschlag, noch nicht bestätigt · `
    + `${subs.filter((s) => s.final).length} bewertet.`
    + (nNew ? ' Neue Abgaben bewerten lassen: in Claude Code „bewerte die Abgaben“ schreiben.' : '');
  subs.forEach((s) => {
    const tr = el('tr'); if (s.id === selId) tr.className = 'sel';
    const d = new Date(s.created_at);
    const [cls, txt] = status(s);
    const pts = s.final ? sumOf(s.final) : s.ai ? sumOf(aiPoints(s.ai)) : null;
    tr.append(el('td', null, s.student),
      el('td', null, d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' }) + ' ' + d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })),
      el('td', 'num', fmtTime(s.dur1_s || 0) + (s.dur2_s ? ' + ' + fmtTime(s.dur2_s) : '')));
    const tdS = el('td'); tdS.append(el('span', 'badge ' + cls, txt)); tr.append(tdS);
    tr.append(el('td', 'num', pts == null ? '–' : fmtP(pts) + (s.final ? '' : ' ?')));
    tr.append(el('td', 'num', pts == null ? '–' : '≈ ' + note(pts)));
    tr.addEventListener('click', () => { selId = s.id; renderList(); renderDetail(); });
    tb.append(tr);
  });
}

// ---------- Detail ----------
function showNone() { $('d-none').hidden = false; $('d-body').hidden = true; }
function renderDetail() {
  const s = data.submissions.find((x) => x.id === selId);
  if (!s) return showNone();
  $('d-none').hidden = true; $('d-body').hidden = false;
  $('d-name').textContent = s.student;
  const d = new Date(s.created_at);
  $('d-meta').textContent = `Abgegeben ${d.toLocaleString('de-DE')} · Vorbereitung ${fmtTime(s.prep_s || 0)} · Sprechzeit ${fmtTime(s.dur1_s || 0)}` + (s.size2 ? ` · Teil 2 ${fmtTime(s.dur2_s || 0)}` : '');
  $('d-part2').hidden = !s.size2;

  audioBlock($('d-audio1'), s, 1);
  audioBlock($('d-audio2'), s, 2);
  const noTr = 'Noch nicht verschriftet. In Claude Code „bewerte die Abgaben“ schreiben.';
  $('d-tr1').textContent = s.transcript1 || noTr;
  $('d-tr2').textContent = s.transcript2 || (s.size2 ? noTr : 'Keine Aufnahme.');

  renderAiExtra(s.ai);

  const base = s.final || aiPoints(s.ai) || {};
  const box = $('d-crit'); box.replaceChildren();
  CRITERIA.forEach((c) => {
    const wrap = el('div', 'crit');
    const head = el('div', 'head');
    head.append(el('b', null, c.label));
    const pts = el('label', 'pts'); pts.style.margin = 0;
    const inp = el('input'); inp.type = 'number'; inp.min = 0; inp.max = c.max; inp.step = 0.5; inp.id = 'p-' + c.key;
    if (base[c.key] != null) inp.value = base[c.key];
    inp.addEventListener('input', updTotal);
    pts.append(inp, document.createTextNode('/ ' + c.max));
    head.append(pts); wrap.append(head);
    const a = s.ai?.[c.key];
    if (a) {
      const p = el('div', 'ai');
      p.append(el('b', null, 'Vorschlag ' + fmtP(a.p) + ' P' + (a.unsicher ? ' (unsicher)' : '') + ': '), document.createTextNode(a.begruendung || ''));
      wrap.append(p);
    }
    const det = el('details', 'desc'); det.append(el('summary', null, 'Deskriptoren'));
    const tbl = el('table'); c.desc.forEach(([p, t]) => { const tr = el('tr'); tr.append(el('td', null, p + ' P'), el('td', null, t)); tbl.append(tr); });
    det.append(tbl); wrap.append(det);
    box.append(wrap);
  });
  $('d-note').value = s.final?.notiz || '';
  updTotal();
}

function renderAiExtra(ai) {
  const box = $('d-ai-extra'); box.replaceChildren();
  if (!ai) return;
  const card = el('div'); card.className = 'mt';
  const list = (title, arr) => {
    if (!arr || !arr.length) return;
    card.append(el('h3', 'mt', title));
    const ul = el('ul', 'tight'); arr.forEach((t) => ul.append(el('li', null, t))); card.append(ul);
  };
  list('Genannte Bilddetails', ai.details_genannt);
  list('Fehlende Bilddetails', ai.details_fehlend);
  list('Stärken', ai.staerken);
  list('Tipps', ai.tipps);
  if (ai.fehler?.length) {
    card.append(el('h3', 'mt', 'Sprachliche Fehler'));
    const t = el('table', 'list errs');
    ai.fehler.forEach((f) => { const tr = el('tr'); tr.append(el('td', null, f.original), el('td', null, '→ ' + f.korrektur), el('td', 'muted', f.art || '')); t.append(tr); });
    card.append(t);
  }
  if (ai.kommentar) { card.append(el('h3', 'mt', 'Kommentar für die Rückmeldung')); card.append(el('p', null, ai.kommentar)); }
  if (ai.hinweis) card.append(el('p', 'note', ai.hinweis));
  box.append(card);
}

function updTotal() {
  let sum = 0, all = true;
  CRITERIA.forEach((c) => { const v = $('p-' + c.key)?.value; if (v === '' || v == null) all = false; else sum += Number(v); });
  $('d-total').textContent = all ? fmtP(sum) : '–';
  $('d-note-grade').textContent = all ? '· ≈ Note ' + note(sum) : '';
}

function audioBlock(box, s, part) {
  box.replaceChildren();
  const size = part === 1 ? s.size1 : s.size2;
  if (!size) return;
  const key = s.id + ':' + part;
  if (audioCache.has(key)) { const a = el('audio'); a.controls = true; a.src = audioCache.get(key); box.append(a); return; }
  const b = el('button', 'btn small', `▶ Aufnahme laden (${Math.round(size / 1024)} KB)`);
  b.addEventListener('click', async () => {
    b.disabled = true; b.textContent = 'Lädt …';
    try {
      const r = await rpc('or_audio', { p_tcode: tcode, p_id: s.id, p_part: part }, { timeoutMs: 120000 });
      audioCache.set(key, URL.createObjectURL(base64ToBlob(r.b64, r.mime.split(';')[0])));
      audioBlock(box, s, part);
      box.querySelector('audio')?.play().catch(() => {});
    } catch (e) { b.disabled = false; b.textContent = 'Fehler – erneut versuchen'; toast(e.message); }
  });
  box.append(b);
}

$('b-save').addEventListener('click', async () => {
  const s = data.submissions.find((x) => x.id === selId); if (!s) return;
  const fin = { notiz: $('d-note').value.trim() };
  for (const c of CRITERIA) {
    const v = $('p-' + c.key).value;
    if (v === '') { toast('Bitte alle Kriterien bepunkten.'); return; }
    const n = Number(v);
    if (!(n >= 0 && n <= c.max) || (n * 2) % 1) { toast(`${c.label}: 0 bis ${c.max} in halben Punkten.`); return; }
    fin[c.key] = n;
  }
  $('b-save').disabled = true;
  try { await rpc('or_set_final', { p_tcode: tcode, p_id: s.id, p_final: fin }); s.final = fin; renderList(); toast('Gespeichert'); }
  catch (e) { toast(e.message); }
  finally { $('b-save').disabled = false; }
});

$('b-del').addEventListener('click', async () => {
  const s = data.submissions.find((x) => x.id === selId); if (!s) return;
  if (!(await confirmDlg('Abgabe löschen?', `Die Aufnahme von ${s.student} wird endgültig gelöscht.`, 'Löschen', 'Abbrechen'))) return;
  try { await rpc('or_delete', { p_tcode: tcode, p_id: s.id }); selId = null; await load(); toast('Gelöscht'); }
  catch (e) { toast(e.message); }
});

// Tabelle für DS2_9e_Auswertung.xlsx: Name · 1 Oral Inhalt · 1 Oral Sprache
$('b-copy').addEventListener('click', async () => {
  const rows = [['Code', '1 Oral Inhalt', '1 Oral Sprache', 'Summe', 'Note (ca.)', 'Status']];
  examSubs().forEach((s) => {
    const p = s.final || aiPoints(s.ai);
    if (!p) { rows.push([s.student, '', '', '', 'neu']); return; }
    const spr = ['strategie', 'aussprache', 'wortschatz', 'grammatik'].reduce((a, k) => a + (Number(p[k]) || 0), 0);
    rows.push([s.student, fmtP(p.inhalt), fmtP(spr), fmtP(sumOf(p)), note(sumOf(p)), s.final ? 'bewertet' : 'nur Vorschlag']);
  });
  const tsv = rows.map((r) => r.join('\t')).join('\n');
  try { await navigator.clipboard.writeText(tsv); toast('Kopiert – in Excel einfügen'); }
  catch { toast('Kopieren nicht möglich'); }
});

// ---------- Hilfen ----------
function toast(msg) {
  const t = el('div', 'toast', msg); t.setAttribute('role', 'status');
  document.body.append(t); setTimeout(() => t.remove(), 2600);
}
function confirmDlg(title, text, yes, no) {
  return new Promise((resolve) => {
    $('dlg-t').textContent = title; $('dlg-p').textContent = text;
    $('dlg-yes').textContent = yes; $('dlg-no').textContent = no;
    $('dlg').hidden = false; $('dlg-no').focus();
    const done = (v) => { $('dlg').hidden = true; resolve(v); };
    $('dlg-yes').onclick = () => done(true);
    $('dlg-no').onclick = () => done(false);
  });
}
