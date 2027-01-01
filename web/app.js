/* feedel front-end. Talks only to localhost; every YouTube image is proxied by the server. */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const KIND_LABEL = { yt: 'videos', tw: 'tweets', rss: 'posts', arxiv: 'papers', ig: 'reels', album: 'albums', playlist: 'playlists' };
const KIND_ONE = { yt: 'channel', tw: 'account', rss: 'feed', arxiv: 'query' };

let view = 'feed', kindFilter = 'all', tagFilter = null, paperWindow = 1, axResults = null, feedQuery = '', ytResults = null, musicResults = null;
try { const k = localStorage.getItem('feedkind'); if (['yt', 'tw', 'rss', 'arxiv'].includes(k)) kindFilter = k; } catch (e) { /* ignore */ }
const limits = { tw: 300 };  // kind → how many items of it the page is showing; "load older" raises it (a day of X is one row, so it comes whole)
let paperTypes = { new: true, cross: true, replace: false };  // what arXiv announced; replacements are off until asked for
const ANNOUNCE_RANK = { new: 0, cross: 1, replace: 2 };
let kwre = null;  // the keyword watches, as one regex, rebuilt at each render
let curId = null, curIndex = -1;  // the item the keyboard is on
const SNAP_KEYS = ['kind', 'id', 'cid', 'title', 'author', 'authors', 'ts', 'updated', 'dur', 'tags', 'desc', 'link', 'pdf', 'cats', 'primary', 'by', 'comment', 'announce_date', 'announce_type', 'replaced', 'thread', 'thread_ids', 'thread_started', 'photos', 'video', 'mp4', 'thumb', 'year', 'release', 'music', 'count'];

let libKind = 'all', libTag = null;
let data = null, subs = null;
let loadSig = '', refreshPoll = null, refreshPolls = 0;  // while the server is refreshing, the feed is re-read every 3 s
const seen = new Set(), saved = new Set();
let savedItems = {};

function toast(m, ms = 2500, undo) {
  const e = $('#msg'); e.textContent = m;
  if (undo) { const b = document.createElement('button'); b.textContent = 'Undo'; b.onclick = () => { e.classList.remove('on'); undo(); }; e.append(b); }
  e.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.remove('on'), ms);
}

async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const ct = r.headers.get('content-type') || '';
  const out = ct.includes('json') ? await r.json() : await r.text();
  if (!r.ok) {
    // a route this page knows but the server does not: the server is older than the page
    if ((r.status === 404 || (r.status === 400 && out === 'bad request')) && path.startsWith('/api/')) { const n = $('#stale'); if (n) n.hidden = false; throw new Error('this copy of feedel is older than the page — restart it (notice at the top)'); }
    throw new Error((out && out.error) || out || r.statusText);
  }
  return out;
}

function ago(ts) {
  const d = Date.now() / 1000 - ts;
  if (d < 3600) return Math.max(1, Math.round(d / 60)) + ' min';
  if (d < 86400) return Math.round(d / 3600) + ' h';
  return Math.round(d / 86400) + ' d';
}
function agoS(ts) { return `<span class="ago" data-ts="${+ts || 0}">${ago(ts)}</span>`; }  // an age that tick() keeps current
function dayLabel(ts) {
  const d = new Date(ts * 1000), now = new Date();
  const start = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(now) - start(d)) / 86400000);
  if (diff <= 0) return 'today';
  if (diff === 1) return 'yesterday';
  if (diff < 7) return d.toLocaleDateString(undefined, { weekday: 'long' });
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'long' }) + (d.getFullYear() !== now.getFullYear() ? ' ' + d.getFullYear() : '');
}
function dur(s) { if (s == null) return ''; const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return h ? `${h} h ${m} min` : m ? `${m} min` : `${Math.round(s)} s`; }
function dateStr(ts) { return new Date(ts * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); }
function isoDay(ts) { const d = new Date(ts * 1000); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function listDay(i) { return i.announce_date || isoDay(i.ts); }  // the arXiv listing a paper belongs to (its own day for papers from the API)
function listingLabel(day) { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }); }

/* keyword watches: their words are highlighted inside titles and abstracts, and papers that match come first within their day */
function kwRegex() {
  const k = (data && data.arxiv_keywords || []).map(x => x.trim()).filter(Boolean);
  return k.length ? new RegExp('(' + k.map(x => esc(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi') : null;
}
function hl(s) { const t = esc(s); return kwre ? t.replace(kwre, '<mark>$1</mark>') : t; }
let kwSeen = new WeakMap(), kwSource = '';  // paper → its matches, for the keywords of the moment
function kwHits(i) {
  if (!kwre || i.kind !== 'arxiv') return [];
  if (kwSource !== kwre.source) { kwSource = kwre.source; kwSeen = new WeakMap(); }
  let hits = kwSeen.get(i);
  if (!hits) kwSeen.set(i, hits = kwFind(i));
  return hits;
}
function kwFind(i) {
  const found = new Set(); let m; const t = esc((i.title || '') + ' ' + (i.desc || '')); kwre.lastIndex = 0;
  while ((m = kwre.exec(t))) found.add(m[1].toLowerCase());
  return [...found];
}

function calm(title) {
  if (!data?.settings?.calm_titles) return title;
  let t = title.replace(/!{2,}/g, '!').replace(/\?{2,}/g, '?').replace(/\s*(?:[!?]\s*){2,}$/, m => m.trim()[0]);
  const letters = t.replace(/[^A-Za-zÀ-ÿ]/g, '');
  const upper = letters.replace(/[^A-ZÀ-Ý]/g, '');
  if (letters.length >= 8 && upper.length / letters.length > 0.6) {
    t = t.toLowerCase().replace(/(^|[.!?]\s+|["“(]\s*)([a-zà-ÿ])/g, (m, p, c) => p + c.toUpperCase());
  } else {
    t = t.replace(/\b[A-ZÀ-Ý]{4,}\b/g, w => w[0] + w.slice(1).toLowerCase());
  }
  return t;
}

/* ------------------------------------------------------------ theme */

function applyTheme(t) {
  if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme;
  $('#theme').innerHTML = ic(t || 'auto');
  $('#theme').title = 'Theme: ' + (t || 'auto') + ' (click to change)'; $('#theme').setAttribute('aria-label', $('#theme').title);
}
function cycleTheme() {
  let t; try { t = localStorage.getItem('theme'); } catch (e) { t = null; }
  const next = !t ? 'light' : t === 'light' ? 'dark' : null;
  try { next ? localStorage.setItem('theme', next) : localStorage.removeItem('theme'); } catch (e) { /* ignore */ }
  applyTheme(next); if (view === 'settings') render();
}

/* ------------------------------------------------------------ feed */

// What the page holds of the feed, by kind, each with the server's tag for that version: a reload names the tags and
// is sent only the kinds that changed. The papers are most of the weight, so the first load leaves them for a second one.
const feedKinds = {};  // kind → {tag, items}
let papersLater = true;  // only the very first load leaves them out
async function load(onlyIfChanged = false) {
  let d;
  const later = papersLater && kindFilter !== 'arxiv';
  papersLater = false;
  try {
    d = await api('/api/items?limits=' + Object.entries(limits).map(([k, n]) => k + ':' + n).join(',')
      + '&have=' + Object.entries(feedKinds).map(([k, v]) => k + ':' + v.tag).join(',') + (later ? '&skip=arxiv' : ''));
  } catch (e) { toast('server not answering: ' + e.message); return; }
  for (const [k, v] of Object.entries(d.kinds)) if (v.items) feedKinds[k] = v;
  delete d.kinds;
  d.items = Object.values(feedKinds).flatMap(v => v.items);
  pollWhileRefreshing(d.refreshing);
  setMsgCount(d.messages_unread || 0);
  if (later) setTimeout(() => load(true), 0);
  // everything the page can show, except when it was read; the day is in it because "today" changes at midnight
  const sig = JSON.stringify([{ ...d, items: 0, last_refresh: !!d.last_refresh, refreshing: 0, update: 0 }, d.update, kindFilter, Object.values(feedKinds).map(v => v.tag).join(), new Date().toDateString()]);
  if (onlyIfChanged && data && sig === loadSig) { data = d; tick(); return; }  // nothing new: only the ages move on
  loadSig = sig; data = d;
  seen.clear(); data.seen.forEach(i => seen.add(i));
  saved.clear(); data.saved.forEach(i => saved.add(i));
  savedItems = {}; (data.saved_items || []).forEach(i => { savedItems[i.id] = i; });
  $('#authors').innerHTML = (data.arxiv_authors || []).map(a => `<option value="${esc(a)}">`).join('');
  $('#stale').hidden = !data.stale;
  showUpdate(d.update);
  migrateLocalSeen();
  render();
}

function whenLabel() { return data.refreshing ? 'Refreshing…' : data.last_refresh ? 'Updated ' + ago(data.last_refresh) + ' ago' : 'Loading…'; }
function tick() {
  $('#when').textContent = whenLabel();
  document.querySelectorAll('.ago').forEach(e => { const t = ago(+e.dataset.ts); if (e.textContent !== t) e.textContent = t; });
}

// the server merges each source into the feed as it answers, so while it says "refreshing" the page re-reads the
// feed every 3 s (re-rendering only when something changed) instead of waiting for the slowest source
function pollWhileRefreshing(refreshing) {
  clearTimeout(refreshPoll);
  if (!refreshing) { refreshPolls = 0; return; }
  if (refreshPolls++ > 200) return;  // ten minutes: fall back to the minute timer
  refreshPoll = setTimeout(() => load(true), 3000);
}

async function restartServer() {
  const st = $('#restart-status'); st.textContent = 'restarting…';
  try { await api('/api/restart', {}); } catch (e) { /* the old process is gone before it can answer cleanly */ }
  const t0 = Date.now();
  const poll = setInterval(async () => {
    try { const r = await fetch('/api/items', { cache: 'no-store' }); if (r.ok) { clearInterval(poll); location.reload(); } }
    catch (e) { if (Date.now() - t0 > 30000) { clearInterval(poll); st.textContent = 'it did not come back; start it by hand'; } }
  }, 1000);
}

function migrateLocalSeen() {
  try {
    const old = JSON.parse(localStorage.getItem('seen') || '[]');
    if (old.length && !localStorage.getItem('seen_migrated')) {
      api('/api/mark', { ids: old, field: 'seen', on: true }).then(() => { localStorage.setItem('seen_migrated', '1'); old.forEach(i => seen.add(i)); render(); });
    }
  } catch (e) { /* ignore */ }
}

function render() {
  captureDrafts();
  kwre = kwRegex();
  document.body.dataset.view = view;
  document.querySelectorAll('.side [data-v]').forEach(b => b.classList.toggle('on', b.dataset.v === view));
  document.querySelectorAll('.pane').forEach(p => { p.hidden = p.dataset.for !== view; });
  if (!data) return;
  if (view === 'feed') renderFeed();
  else if (view === 'talk') renderTalk();
  else if (view === 'friends') renderFriends();
  else if (view === 'settings') renderSettings();
  else if (view === 'messages') renderMessages();
  else if (view === 'library') renderLibrary();
  else renderSubs();
  restoreThreads();
  restoreInspire();
  restoreCur();
  fillInspire();
}

/* ------------------------------------------------------------ discussions (Zulip as the backend) */

// The talk tab: to the left the topics of the streams in settings, to the right the one you open, as a conversation.
// The open topic is an entry of `threads`, so answering, reacting and editing work as they do under an item.
let talkAll = null, talkAsk = 0, talkBusy = false;  // what /api/zulip/topics said, over every stream
let talkKind = 'all', talkOpen = null, talkRows = [], talkHits = null;  // talkOpen: a topic's key, '+new' or '+hits'
const zulipOn = () => !!(data && data.zulip && data.zulip.on);
const topicOf = key => talkAll && talkAll.topics.find(t => topicKey(t.stream, t.topic) === key);
function spanLabel(ts) { return Date.now() / 1000 - ts < 6 * 86400 ? cap(dayLabel(ts)) : keptWhen(ts); }

async function loadTalk() {
  if (!zulipOn()) return;
  const ask = ++talkAsk; talkBusy = true;
  try { const r = await api('/api/zulip/topics'); if (ask === talkAsk) talkAll = r; }
  catch (e) { if (ask === talkAsk) talkAll = { topics: (talkAll || {}).topics || [], streams: [], error: e.message }; }
  if (ask !== talkAsk) return;
  talkBusy = false;
  if (view !== 'talk') return;
  render();
  const t = threads.get(talkOpen), s = topicOf(talkOpen);
  if (t && t.msgs && s && s.last_ts + ':' + s.count !== t.sum) readTopic(talkOpen);  // somebody wrote in the one you are reading
}
function talkChanged() { if (view === 'talk') loadTalk(); else talkAll = null; }  // you wrote something: the list catches up
function topicTile(t) {
  return t.item ? `<span class="th${t.item.kind === 'album' || t.item.music ? ' sq' : ''}">${thumbOf(t.item)}</span>` : `<span class="th two">${t.people.slice(-2).map(face).join('')}</span>`;
}
const plainText = s => String(s || '').replace(/\$\$?([^$]+)\$\$?/g, '$1').replace(/\\[a-zA-Z]+ ?|[*{}]/g, '');
function drawTalkIndex() {
  const all = talkAll.topics, q = $('#talkq').value.trim(), low = q.toLowerCase(), fresh = $('#talknew').checked, streams = ((data.zulip || {}).streams || []).map(s => s.name);
  if (talkKind !== 'all' && !streams.includes(talkKind)) talkKind = 'all';
  $('#talkchips').innerHTML = ['all', ...streams].map(s => `<button data-talkf="${esc(s)}" class="${s === talkKind ? 'on' : ''}" aria-pressed="${s === talkKind}"><b>${s === 'all' ? all.length : all.filter(t => t.stream === s).length}</b><span>${s === 'all' ? 'All' : esc(cap(s))}</span></button>`).join('');
  const errs = [talkAll.error, ...((data.zulip || {}).streams || []).map(s => s.error && `${s.name}: ${s.error}`)].filter(Boolean);
  $('#talkerrs').innerHTML = errs.length ? `<details class="err"><summary>Zulip could not be read</summary>${esc(errs.join('\n'))}</details>` : '';
  const at = (data.zulip || {}).at; $('#talkwhen').innerHTML = at ? `Read ${agoS(at)} ago` : '';
  const l = all.filter(t => (talkKind === 'all' || t.stream === talkKind) && (!fresh || t.new || topicKey(t.stream, t.topic) === talkOpen) && (!q || [t.topic, t.last, ...t.people].some(x => (x || '').toLowerCase().includes(low))));
  talkRows = l.map(t => topicKey(t.stream, t.topic));
  let h = '', g = null;
  for (const t of l) {
    const d = spanLabel(t.last_ts); if (d !== g) h += `<h4><span>${esc(g = d)}</span></h4>`;
    h += `<button class="it${t.new ? '' : ' read'}" data-topickey="${esc(topicKey(t.stream, t.topic))}" data-kind="${t.item ? esc(t.item.kind) : 'talk'}">${topicTile(t)}<b>${esc(t.topic)}</b><small>${esc((t.last_who || '') + ': ' + plainText(t.last))}</small><span class="r">${t.new ? `<span class="nn" title="${plural(t.new, 'new message')}">${t.new}</span>` : agoS(t.last_ts)}</span></button>`;
  }
  if (q) h += `<div class="tail">${l.length ? '' : 'No topic is called that. '}<button class="link" data-a="talk-search">Search every message for “${esc(cutText(q, 30))}”</button></div>`;
  else if (!l.length) h = `<div class="empty">${fresh ? 'Nothing new.' : 'Nothing here yet. Start a topic, or share something from the feed.'}</div>`;
  paintIndex('#talkindex', h);
}
function renderTalk() {
  document.querySelector('.pane[data-for=talk]').classList.toggle('off', !zulipOn());
  if (!zulipOn()) {
    $('#talkchips').innerHTML = $('#talkerrs').innerHTML = $('#talkwhen').textContent = ''; talkRows = []; talkOpen = null;
    paintIndex('#talkindex', '<div class="empty">Talk shows your group’s conversations. Connect one in <button class="link" data-v="friends">Friends</button>.</div>'); drawReader(); return;
  }
  if (!talkAll) { paintIndex('#talkindex', '<div class="empty">Reading the conversations…</div>'); drawReader(); if (!talkBusy) loadTalk(); return; }
  drawTalkIndex();
  if (!talkOpen && talkRows.length) { talkOpen = talkRows[0]; readTopic(talkOpen, true); }  // shown because something has to be: nothing is marked as read for it
  markCurrent(); drawReader();
}
function openTopic(key) {
  captureDrafts(); cameFrom = null;
  if (talkOpen !== key) threads.delete(talkOpen);
  talkOpen = key; document.body.classList.add('reading'); if (talkAll) drawTalkIndex(); markCurrent(true);
  if (key[0] !== '+') { const t = threads.get(key); if (t && t.msgs && t.quiet) { t.quiet = false; markRead(t, t.msgs); } else readTopic(key); }
  drawReader();
}
async function readTopic(key, quiet) {
  const n = key.indexOf('\n'), s = topicOf(key);
  let t = threads.get(key); if (!t) threads.set(key, t = { stream: key.slice(6, n), topic: key.slice(n + 1), msgs: null, draft: '', quiet });
  try { t.msgs = await fetchThread(t); t.error = ''; t.sum = s ? s.last_ts + ':' + s.count : t.sum; } catch (e) { t.error = e.message; }
  if (view === 'talk' && talkOpen === key) drawReader();
}
function talkBox(t) {  // the messages of a topic: one after the other by the same person go together, and a line marks what is new
  let prev = null, line = t.msgs.findIndex(m => m.fresh); if (line === 0) line = -1;
  return t.msgs.map((m, k) => { m.same = !!prev && prev.who === m.who && m.ts - prev.ts < 600 && k !== line; prev = m; return (k === line ? '<p class="newline">New since you last looked</p>' : '') + msgHtml(m, t.edit); }).join('');
}
function talkView() {
  const head = (t, s) => `<h1>${t}</h1>${s ? `<p class="sub">${s}</p>` : ''}`;
  if (talkOpen === '+new') return { key: '+new', kind: 'talk', topic: true, head: head('New topic'), rows: [], after: '' };
  if (talkOpen === '+hits') {
    const r = talkHits; if (!r) return { key: '+hits', kind: 'talk', head: head('Asking Zulip…'), rows: [], after: '' };
    const n = r.topics.reduce((a, t) => a + t.messages.length, 0);
    return { key: '+hits ' + r.query, kind: 'talk', head: head(n ? plural(n, 'message') : 'Nothing', `${n ? 'With' : 'No message has'} “${esc(r.query)}”${talkKind === 'all' ? '' : ' in ' + esc(talkKind)}`), after: '',
      rows: r.topics.map(t => `<section class="hits"><h2><button data-topickey="${esc(topicKey(t.stream, t.topic))}">${t.topic_html || esc(t.topic)}</button><span>${esc(cap(t.stream))}</span></h2>${t.messages.map(m => `<div class="msg">${face(m.who)}<div><p class="who"><b>${esc(m.who)}</b>${agoS(m.ts)} ago</p><div class="zc">${m.content}</div></div></div>`).join('')}</section>`) };
  }
  const t = threads.get(talkOpen), s = topicOf(talkOpen); if (!t) return null;
  const item = s && s.item;
  return { key: talkOpen + (t.msgs ? '' : ' …'), kind: 'talk', after: '', end: !!t.msgs, head: `<p class="crumb">${esc(cap(t.stream))}</p>${head(esc(t.topic))}${item ? refCard(item) : ''}`,
    rows: [`<div class="topic" data-topic="${esc(t.topic)}" data-stream="${esc(t.stream)}">${!t.msgs ? `<div class="empty">${esc(t.error || 'Reading the conversation…')}</div>` : `<div class="thread talk">${talkBox(t)}</div>`}</div>`],
    dock: t.msgs && { key: talkOpen, hint: `Write to ${t.stream}, in “${cutText(t.topic, 40)}”` } };
}
async function searchTalk() {
  const q = $('#talkq').value.trim(); if (!q) return;
  talkHits = null; openTopic('+hits');
  const streams = talkKind === 'all' ? ((data.zulip || {}).streams || []).map(s => s.name) : [talkKind];
  try {
    const rs = await Promise.all(streams.map(stream => api('/api/zulip/search?' + new URLSearchParams({ stream, q }))));
    if (talkOpen !== '+hits') return;
    talkHits = { query: q, topics: rs.flatMap(r => r.topics).sort((a, b) => b.last_ts - a.last_ts) };
  } catch (e) { toast(e.message, 5000); talkOpen = talkRows[0] || null; if (talkOpen) readTopic(talkOpen, true); }
  if (view === 'talk') { markCurrent(); drawReader(); }
}
async function postTopic() {
  const topic = $('#nt_topic').value.trim(), content = $('#nt_body').value, st = $('#nt_status'), stream = $('#nt_stream').value;
  if (!topic) { $('#nt_topic').focus(); return; }
  if (!content.trim()) { $('#nt_body').focus(); return; }
  st.textContent = 'Posting…'; $('#nt_send').disabled = true;
  try {
    const r = await api('/api/zulip/post', { stream, topic, content });
    $('#nt_topic').value = $('#nt_body').value = st.textContent = '';
    toast(`Posted to ${r.stream}`);
    await loadTalk(); if (view === 'talk' && talkOpen === '+new') openTopic(topicKey(r.stream, r.topic));
  } catch (e) { st.textContent = e.message; }
  $('#nt_send').disabled = false;
}

/* something from the feed, inside a conversation or a note */
function refCard(i) {
  const sv = saved.has(i.id), by = i.kind === 'arxiv' ? (i.authors || []).slice(0, 3).map(untex).join(', ') + ((i.authors || []).length > 3 ? ' and others' : '') : writer(i), b = (a, label, icon, on) => `<button data-a="${a}"${on === undefined ? '' : ` aria-pressed="${on}"`} title="${label}" aria-label="${label}">${ic(icon || a)}</button>`;
  const first = i.kind === 'yt' ? b('play', 'Play') : i.kind === 'album' || i.kind === 'playlist' ? b('playlist', 'Play all', 'play') : i.video ? b('playurl', 'Play', 'play') : `<a href="${esc(i.kind === 'arxiv' ? i.pdf || i.link : i.link)}" target="_blank" rel="noopener" title="${i.kind === 'arxiv' ? 'PDF' : 'Open it in your browser'}" aria-label="${i.kind === 'arxiv' ? 'PDF' : 'Open it in your browser'}">${ic('ext')}</a>`;
  return `<article class="ref unfolded ${esc(i.kind)}" data-id="${esc(i.id)}" data-kind="${esc(i.kind)}"><span class="th${i.kind === 'album' || i.music ? ' sq' : ''}">${thumbOf(i)}</span><div><b><button data-a="visit" title="Read it in feedel">${esc(cutText(plainTitle(i), 120))}</button></b><small>${esc(by)}${i.dur != null ? ', ' + dur(i.dur) : ''}</small></div><div class="acts">${first}${b('save', 'Save', 'save', sv)}${b('copy', 'Copy link')}</div></article>`;
}
const findLink = url => { const yt = (url.match(/(?:[?&]v=|youtu\.be\/|shorts\/|live\/)([\w-]{11})/) || [])[1], bare = u => String(u || '').replace(/^https?:\/\/(www\.|m\.|mobile\.)?/, '').replace(/[?#].*$|\/$/g, ''), b = bare(url).replace(/^twitter\.com/, 'x.com').replace(/^(arxiv\.org)\/pdf/, '$1/abs').replace(/v\d+$/, '');
  return [...data.items, ...(data.inbox || []), ...((data.recs && data.recs.cards) || []).map(c => c.item).filter(Boolean), ...Object.values(savedItems)].find(i => i.kind === 'yt' ? i.id === yt : !yt && (i.link || i.url) && (bare(i.link).replace(/v\d+$/, '') === b || (i.url && bare(i.url) === b))); };
function linkCard(l) {  // a link somebody sent: the item itself when feedel holds it, or what is known of it
  const url = /^https?:\/\//i.test(l.url || '') ? l.url : '', i = url && findLink(url); if (!url) return '';
  if (i) return refCard(i);
  const yt = (url.match(/(?:[?&]v=|youtu\.be\/|shorts\/)([\w-]{11})/) || [])[1], kind = l.kind || (yt ? 'yt' : /instagram\.com/.test(url) ? 'ig' : /arxiv\.org/.test(url) ? 'arxiv' : /\/\/(www\.)?(x|twitter)\.com/.test(url) ? 'tw' : 'rss');
  const bare = url.replace(/^https?:\/\/(www\.)?/, ''), name = l.title || { ig: /\/p\//.test(url) ? 'A post on Instagram' : 'A reel on Instagram', tw: 'A post on X', yt: 'A video on YouTube', arxiv: 'A paper on arXiv' }[kind] || bare;
  return `<div class="ref" data-kind="${esc(kind)}"><span class="th">${yt && !data.settings.hide_thumbnails ? `<img loading="lazy" src="/thumb/${yt}" alt="">` : ic(kind)}</span><div><b><a href="${esc(url)}" target="_blank" rel="noopener">${esc(cutText(name, 110))}</a></b><small>${esc(l.author || (l.title ? bare.split('/')[0] : name === bare ? '' : cutText(bare, 48)))}</small></div><div class="acts"><button data-a="msg-inbox" data-url="${esc(url)}" title="Put it in your inbox, where it can be read or played">${ic('inbox')}<span>To inbox</span></button></div></div>`;
}
function visit(id) {  // from a conversation to the thing it is about, with the way back
  const c = { view, top: $('#scroll').scrollTop, reading: document.body.classList.contains('reading'), cur: null };
  captureDrafts(); const i = findItem(id); if (!i) return;
  view = 'feed'; location.hash = ''; ytResults = axResults = null; render();
  if (entries.some(e => e.items.some(x => x.id === id))) goTo(id); else { const e = { id, kind: i.kind, items: [i], day: itemDay(i) }; entries.push(e); openEntry(id); entries.pop(); }
  cameFrom = c; drawReader();
}

/* where you write, under a conversation: what you typed for each is kept while feedel is open */
const drafts = new Map(); let dockKey = '';
function growSay() { const t = $('#say'); t.style.height = 'auto'; t.style.height = Math.min(190, t.scrollHeight) + 'px'; t.style.overflowY = t.scrollHeight > 190 ? 'auto' : 'hidden'; }
function drawDock(V) {
  const d = V && V.dock; $('#dock').hidden = !d; if (!d) { dockKey = ''; return; }
  $('#dockform').hidden = !!d.closed; $('#dock').classList.toggle('closed', !!d.closed); $('#docknote').innerHTML = d.closed || d.note || 'Enter sends it, Shift+Enter starts a new line'; $('#docknote').classList.toggle('hint', !d.closed && !d.note);
  const t = $('#say'); t.placeholder = d.hint;
  if (d.key !== dockKey) { dockKey = d.key; t.value = drafts.get(d.key) || ''; growSay(); }
}
async function sendDock() {
  const key = dockKey, text = $('#say').value.trim(), b = $('#docksend'); if (!text || b.disabled) return;
  b.disabled = true; b.textContent = 'Sending…';
  try {
    if (view === 'talk') { const t = threads.get(key); await api('/api/zulip/reply', { topic: t.topic, stream: t.stream, content: text }); t.quiet = false; said(key); t.msgs = await fetchThread(t); t.sum = ''; drawReader(); loadTalk(); }
    else { const m = msgOf(key); await api('/api/messages/send', { text, reply_to: m.tab === 'claude' ? m.note.id : m.msgs[m.msgs.length - 1].id }); said(key); await loadMessages(); }
    const s = $('#scroll'); if (dockKey === key) s.scrollTop = s.scrollHeight;
  } catch (e) { toast(e.message, 7000); }
  b.disabled = false; b.textContent = 'Send';
}
function said(key) { drafts.delete(key); if (dockKey === key) { $('#say').value = ''; growSay(); } }

// when a thread you have open loses its "new", its row in talk and the line under the item say so too
function bumpNew(stream, topic, n) {
  const fix = o => { if (o && o.topic === topic && (o.stream || stream) === stream) o.new = Math.max(0, (o.new || 0) - n); };
  ((talkAll || {}).topics || []).forEach(fix);
  Object.values((data && data.discussions) || {}).forEach(fix);
  if (view === 'talk' && talkAll) { drawTalkIndex(); markCurrent(); }
  document.querySelectorAll('article[data-id]').forEach(art => {
    const d = data && data.discussions && data.discussions[art.dataset.id];
    const el = d && d.topic === topic && (d.stream || stream) === stream && art.querySelector(':scope > div > .disc');
    if (el) el.outerHTML = discLine({ id: art.dataset.id });
  });
}

// open threads survive re-renders (the feed refreshes itself every minute): host key → {topic, stream, msgs, draft}
const threads = new Map();
const topicKey = (stream, topic) => 'topic:' + stream + '\n' + topic;
const hostKey = host => host.dataset.id ? 'id:' + host.dataset.id : topicKey(host.dataset.stream || '', host.dataset.topic);
function findHost(key) {
  if (key.startsWith('id:')) return document.querySelector(`article[data-id="${CSS.escape(key.slice(3))}"]`);
  const i = key.indexOf('\n'), stream = key.slice(6, i), topic = key.slice(i + 1);
  return document.querySelector(`.topic[data-stream="${CSS.escape(stream)}"][data-topic="${CSS.escape(topic)}"]`);
}
function threadBox(host) { return host.querySelector(':scope > .thread, :scope > div > .thread'); }

// reactions: Zulip sends the emoji name and codepoint; a few common ones are offered when you click "+"
const EMOJI_PICK = [['+1', '1f44d'], ['heart', '2764'], ['tada', '1f389'], ['thinking', '1f914'], ['eyes', '1f440'], ['joy', '1f602']];
function emojiChar(r) {
  if (r.type && r.type !== 'unicode_emoji') return ':' + r.name + ':';
  const code = r.code || '';
  if (/^[0-9a-f]+(-[0-9a-f]+)*$/i.test(code)) { try { return String.fromCodePoint(...code.split('-').map(h => parseInt(h, 16))); } catch (e) { /* fall through */ } }
  const known = EMOJI_PICK.find(p => p[0] === r.name);
  return known ? String.fromCodePoint(parseInt(known[1], 16)) : ':' + r.name + ':';
}
function editBox(text) {
  return `<div class="edit"><textarea rows="3" data-edit>${esc(text)}</textarea><div class="row"><button class="solid" data-a="edit-save">Save</button><button class="link" data-a="edit-cancel">Cancel</button><span class="meta" data-edit-status></span></div></div>`;
}
function msgHtml(m, edit) {
  const reacts = (m.reactions || []).map(r => `<button data-a="react" data-emoji="${esc(r.name)}" data-code="${esc(r.code || '')}" data-type="${esc(r.type || '')}" class="${r.mine ? 'mine' : ''}" title=":${esc(r.name)}:${r.mine ? ' — you; click to take it back' : ''}">${emojiChar(r)} ${r.count}</button>`).join('');
  const editing = edit && edit.mid === m.id;
  return `<div class="msg${m.same ? ' same' : ''}" data-mid="${m.id}">${m.same ? '<span></span>' : face(m.who)}<div>${m.same ? '' : `<p class="who"><b>${esc(m.who)}</b>${agoS(m.ts)} ago</p>`}
    ${editing ? editBox(edit.text) : `<div class="zc">${m.content}</div>`}
    <div class="reacts">${reacts}${m.edited ? '<span class="edited">edited</span>' : ''}<button class="add" data-a="react-pick" title="React" aria-label="React">${ic('plus')}</button>${m.mine && !editing ? '<button class="add" data-a="edit">Edit</button>' : ''}</div></div></div>`;
}
function renderThread(box, t, draft = '') {
  if (box.classList.contains('talk')) { box.innerHTML = talkBox(t); return; }
  box.dataset.topic = t.topic; box.dataset.stream = t.stream;
  box.innerHTML = `<div class="row thhead"><span class="meta">#${esc(t.stream)} › ${esc(t.topic)}</span><span class="grow"></span><button class="link" data-a="thread-refresh">refresh</button><button class="link" data-a="thread-close">close</button></div>`
    + (t.msgs === null ? '<div class="meta">loading…</div>' : t.msgs.length ? t.msgs.map(m => msgHtml(m, t.edit)).join('') : '<div class="meta">no messages yet</div>')
    + `<textarea rows="2" placeholder="reply — markdown and $LaTeX$ work" data-reply>${esc(draft)}</textarea>
       <div class="row"><button class="solid" data-a="reply">post</button><a class="meta" href="${zulipTopicUrl(t.topic, t.stream)}" target="_blank" rel="noopener">open in Zulip ↗</a><span class="meta" data-reply-status></span></div>`;
}
function mountThread(host, t, draft) {
  let box = threadBox(host);
  if (!box) { box = document.createElement('div'); box.className = 'thread'; (host.querySelector(':scope > .acts, :scope > div > .acts') || host).after(box); }
  renderThread(box, t, draft);
  return box;
}
function discLabel(host, open) { const b = host.querySelector(':scope > .acts [data-a=disc], :scope > div > .disc [data-a=disc], :scope > div > .acts [data-a=disc]'); if (b) b.textContent = (open ? 'close' : 'open') + ' discussion'; }
async function fetchThread(t) {
  const msgs = await api('/api/zulip/topic?' + new URLSearchParams({ name: t.topic, stream: t.stream }));
  const fresh = new Set((t.msgs || []).filter(m => m.fresh).map(m => m.id));  // what was new when you opened it stays marked while it is open
  msgs.forEach(m => { m.fresh = fresh.has(m.id) || m.read === false; });
  markRead(t, msgs);
  return msgs;
}
function markRead(t, msgs) {
  // Zulip's own read flag, so its apps and feedel agree on what you have seen; the row's "n new" follows
  if (t.quiet) return;  // shown without being asked for: still unread
  const ids = msgs.filter(m => m.read === false).map(m => m.id);
  if (!ids.length) return;
  msgs.forEach(m => { if (ids.includes(m.id)) m.read = true; });
  api('/api/zulip/read', { ids }).then(() => bumpNew(t.stream, t.topic, ids.length)).catch(() => { /* asked again next time */ });
}
async function openThread(host, topic, stream) {
  const key = hostKey(host);
  if (threads.has(key)) { closeThread(host); return; }
  const t = { topic, stream: stream || (data.zulip && data.zulip.stream) || 'feedel', msgs: null, draft: '' };
  threads.set(key, t);
  const box = mountThread(host, t);
  discLabel(host, true);
  try { t.msgs = await fetchThread(t); if (threads.get(key) === t) { renderThread(box, t); box.querySelector('[data-reply]').focus(); } }
  catch (e) { threads.delete(key); box.innerHTML = `<span class="warn">${esc(e.message)}</span>`; discLabel(host, false); }
}
function closeThread(host) { threads.delete(hostKey(host)); threadBox(host)?.remove(); discLabel(host, false); }
async function refreshThread(host, keepDraft = true) {
  const key = hostKey(host), t = threads.get(key); if (!t) return;
  const box = threadBox(host), draft = keepDraft && box && !box.classList.contains('talk') ? box.querySelector('[data-reply]')?.value || '' : '';
  try { t.msgs = await fetchThread(t); mountThread(host, t, draft); }
  catch (e) { toast(e.message); }
}
function captureDrafts() {  // before a re-render wipes the DOM, keep what was typed in each open thread: the reply, and an edit in progress
  for (const [key, t] of threads) {
    const host = findHost(key), box = host && threadBox(host); if (!box) continue;
    t.draft = box.querySelector('[data-reply]')?.value || '';
    const ed = box.querySelector('.msg [data-edit]');
    if (ed) t.edit = { mid: +ed.closest('.msg').dataset.mid, text: ed.value }; else if (t.edit && !t.editOpening) t.edit = null;
  }
  captureOpen();
}
function restoreThreads() {
  for (const [key, t] of threads) { const host = findHost(key); if (host && !threadBox(host)) mountThread(host, t, t.draft || ''); }
  restoreOpen();
}
// What you unfolded inside an item survives a re-render too: the feed re-reads itself every minute and replaces the
// whole list, which used to fold a long post back, close "the thread goes on" and re-read an open X thread from
// scratch under your eyes. Texts, the rest of a thread and an abstract are remembered per item; the box of an X
// thread is kept as it is and put back, with whatever was unfolded in it.
const opened = new Map();  // article id → {more: [which texts], inthread, abs}
function ownTexts(a) { return [...a.querySelectorAll('.tweet, .desc, .ctxt')].filter(t => !t.closest('.twthread, .thread')); }
function captureOpen() {
  document.querySelectorAll('article[data-id]').forEach(a => {
    const lone = a.classList.contains('lone'), id = a.dataset.id, box = a.querySelector('.twthread'), tw = twOpen.get(id);
    if (box && tw) tw.box = box;
    const more = ownTexts(a).map((t, n) => t.classList.contains('open') ? n : -1).filter(n => n >= 0);
    const inthread = !!a.querySelector('.inthread.open'), abs = !lone && !!a.querySelector('.abs:not([hidden])');
    if (more.length || inthread || abs) opened.set(id, { more, inthread, abs }); else opened.delete(id);
  });
}
function restoreOpen() {
  const find = id => document.querySelector(`article[data-id="${CSS.escape(id)}"]`);
  for (const [id, st] of opened) {
    const a = find(id); if (!a) continue;
    const texts = ownTexts(a);
    for (const n of st.more) {
      const t = texts[n]; if (!t || t.classList.contains('open')) continue;
      t.classList.add('open');
      const b = t.nextElementSibling; if (b && b.matches('button.more')) b.textContent = 'less';
    }
    const it = a.querySelector('.inthread');
    if (st.inthread && it && !it.classList.contains('open')) { it.classList.add('open'); const b = it.querySelector(':scope > button'); if (b) b.textContent = '▾' + b.textContent.slice(1); }
    const abs = a.querySelector('.abs');
    if (st.abs && abs && abs.hidden) { abs.hidden = false; const b = a.querySelector('.acts [data-a=abs]'); if (b) b.textContent = 'hide abstract'; }
  }
  for (const [id, st] of twOpen) {
    const a = find(id); if (!a || a.querySelector('.twthread')) continue;
    const acts = a.querySelector(':scope > div > .acts, :scope > .acts');
    if (st.box && acts) acts.after(st.box); else openTwThread(a, st.cur, false, st.stack);
  }
}

async function sendReply(box) {
  const ta = box.querySelector('[data-reply]'), st = box.querySelector('[data-reply-status]'), host = box.closest('article, .topic'), t = threads.get(hostKey(host));
  if (!t || !ta.value.trim()) return;
  st.textContent = 'posting…';
  try {
    await api('/api/zulip/reply', { topic: t.topic, stream: t.stream, content: ta.value });
    ta.value = '';
    await refreshThread(host, false);  // the thread stays open and simply gains the message
    const b = threadBox(host); if (b) b.querySelector('[data-reply-status]').textContent = 'posted';
    talkChanged();  // the topic list catches up
  } catch (e) { st.textContent = e.message; }
}

async function react(btn, name, code, type) {
  const msgEl = btn.closest('.msg'), host = btn.closest('article, .topic'), t = threads.get(hostKey(host));
  const mid = +msgEl.dataset.mid, m = t && t.msgs && t.msgs.find(x => x.id === mid); if (!m) return;
  const cur = (m.reactions || []).find(r => r.name === name), on = !(cur && cur.mine);
  btn.disabled = true;
  try {
    const r = await api('/api/zulip/react', { id: mid, emoji: name, code: code || (cur && cur.code) || '', type: type || (cur && cur.type) || '', on });
    if (r.message) m.reactions = r.message.reactions;
    msgEl.outerHTML = msgHtml(m, t.edit);
  } catch (e) { toast(e.message); btn.disabled = false; }
}
async function startEdit(btn) {
  const msgEl = btn.closest('.msg'), mid = +msgEl.dataset.mid, host = btn.closest('article, .topic'), t = threads.get(hostKey(host));
  if (!t) return;
  btn.disabled = true; t.editOpening = true;
  try {
    const r = await api('/api/zulip/raw?id=' + mid);  // the markdown source, not the rendered HTML
    t.edit = { mid, text: r.content };
    const box = mountThread(host, t, threadBox(host)?.querySelector('[data-reply]')?.value || '');
    box.querySelector('[data-edit]')?.focus();
  } catch (e) { toast(e.message); btn.disabled = false; }
  t.editOpening = false;
}
async function saveEdit(btn) {
  const msgEl = btn.closest('.msg'), host = btn.closest('article, .topic'), t = threads.get(hostKey(host)), st = msgEl.querySelector('[data-edit-status]');
  if (!t) return;
  st.textContent = 'saving…';
  try { await api('/api/zulip/edit', { id: +msgEl.dataset.mid, content: msgEl.querySelector('[data-edit]').value, stream: t.stream }); t.edit = null; await refreshThread(host); talkChanged(); }
  catch (e) { st.textContent = e.message; }
}
function cancelEdit(btn) {
  const host = btn.closest('article, .topic'), t = threads.get(hostKey(host)), box = threadBox(host);
  if (t && box) { t.edit = null; mountThread(host, t, box.querySelector('[data-reply]')?.value || ''); }
}

/* What the feed shows. To the left, an index: each day is a few rows, a video or a post each, and the day's posts from
   X and its arXiv listing as one row apiece. To the right, what you open: #list holds it, always as <article>s, so
   everything that works on an item (marks, threads, discussions, INSPIRE…) works there. */
const ICON = {
  play: '<path d="M7 4.5v15l12-7.5z" fill="currentColor"/>', save: '<path d="M6.5 4h11v16L12 15.8 6.5 20z"/>', seen: '<path d="M5 12.5l4.5 4.5L19 7.5"/>', dl: '<path d="M4 14v5h16v-5M12 4v11M8 11l4 4 4-4"/>', share: '<path d="M4 12v7h16v-7M12 15V4M8 8l4-4 4 4"/>',
  copy: '<path d="M10 14a4 4 0 0 0 5.700 0l3-3A4 4 0 0 0 13 5.300l-1.200 1.200M14 10a4 4 0 0 0-5.700 0l-3 3A4 4 0 0 0 11 18.700l1.200-1.200"/>', ext: '<path d="M9 5h10v10M19 5L6 18"/>', claude: '<path d="M12 4v16M4 12h16M6.500 6.500l11 11M17.500 6.500l-11 11"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M16 16l4 4"/>', refresh: '<path d="M19 12a7 7 0 1 1-2.200-5.100M19 4v4h-4"/>', plus: '<path d="M12 5v14M5 12h14"/>', list: '<path d="M4 5h16v14H4zM10 5v14"/>', left: '<path d="M14.500 5.500L8 12l6.500 6.500"/>', right: '<path d="M9.500 5.500L16 12l-6.500 6.500"/>', lines: '<path d="M5 7h14M5 12h14M5 17h8"/>',
  feed: '<path d="M5 6h14M5 12h9M5 18h4"/>', talk: '<path d="M4 5h11v8H9l-3 3v-3H4zM18 9h2v8h-2v3l-3-3h-4"/>', library: '<path d="M6.500 4h11v16L12 15.800 6.500 20z"/>', following: '<circle cx="12" cy="12" r="7.500"/><circle cx="12" cy="12" r="2.500"/>', friends: '<circle cx="9" cy="9" r="3.500"/><path d="M3 19c.5-3.500 3-5 6-5s5.500 1.500 6 5M15.500 5.800a3.500 3.500 0 0 1 0 6.400M17.500 14.500c2 .6 3.200 2 3.500 4.500"/>', messages: '<path d="M4 6h16v12H4zM4 7l8 6 8-6"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 4v3M12 17v3M4 12h3M17 12h3M6.300 6.300l2.100 2.100M15.600 15.600l2.100 2.100M17.700 6.300l-2.100 2.100M8.400 15.600l-2.100 2.100"/>', auto: '<circle cx="12" cy="12" r="7.500"/><path d="M12 4.500a7.500 7.500 0 0 1 0 15z" fill="currentColor"/>', light: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2.500M12 18.500V21M3 12h2.500M18.500 12H21M5.600 5.600l1.800 1.800M16.600 16.600l1.800 1.800M18.400 5.600l-1.800 1.800M7.400 16.600l-1.800 1.800"/>', dark: '<path d="M19 14.500A7.500 7.500 0 0 1 9.500 5a7.500 7.500 0 1 0 9.500 9.500z"/>',
  tw: '<path d="M5 5h14v10H11l-4 4v-4H5z"/>', arxiv: '<path d="M5 19L12 5l7 14M8 13.500h8"/>', album: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2"/>', ig: '<rect x="7" y="4" width="10" height="16" rx="2.500"/><path d="M10.800 9.800v4.400l3.400-2.200z" fill="currentColor"/>',
  archive: '<path d="M4 5h16v4H4zM5.500 9v10h13V9M10 13h4"/>', inbox: '<path d="M4 13v6h16v-6h-5a3 3 0 0 1-6 0zM12 4v6M9 7.500l3 3 3-3"/>',
  pen: '<path d="M5 19l1-4L16 5l3 3L9 18z"/>', close: '<path d="M6 6l12 12M18 6L6 18"/>', mute: '<path d="M4 9.500h3.500L12 5.500v13l-4.500-4H4zM16 9.500l5 5M21 9.500l-5 5"/>',
  yt: '<rect x="3.500" y="6" width="17" height="12" rx="3"/><path d="M10.500 9.500v5l4-2.500z" fill="currentColor"/>', rss: '<path d="M6 4h12v16H6zM9 8h6M9 12h6M9 16h3"/>',
};
const ic = n => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[n] || ''}</svg>`;
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : '';
const plural = (n, w) => `${n} ${n === 1 ? w : w + 's'}`;
const cutText = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length <= n ? s : s.slice(0, n).replace(/[\s,;:.]+\S*$/, '') + '…'; };
const face = name => `<span class="av" style="--h:${[...String(name)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7)}" aria-hidden="true">${esc((String(name).replace(/^[@_.\s]+/, '')[0] || '?').toUpperCase())}</span>`;

// arXiv writes accents the TeX way (G\"odel, J\'ulio, Erd\H{o}s); formulas are left for KaTeX
const TEX_MARK = { "'": '\u0301', '`': '\u0300', '^': '\u0302', '"': '\u0308', '~': '\u0303', c: '\u0327', v: '\u030c', u: '\u0306', H: '\u030b', '=': '\u0304', '.': '\u0307', k: '\u0328', r: '\u030a' };
const TEX_LETTER = { o: 'ø', O: 'Ø', l: 'ł', L: 'Ł', ss: 'ß', aa: 'å', AA: 'Å', ae: 'æ', AE: 'Æ', i: 'ı' };
const untex = s => !String(s || '').includes('\\') ? String(s || '') : String(s).split(/(\$[^$]*\$)/).map((p, n) => n % 2 ? p : p
  .replace(/\{?\\(['`^"~=.])\s*\{?\\?([A-Za-z])\}?\}?/g, (_, m, c) => (c + TEX_MARK[m]).normalize('NFC'))
  .replace(/\{?\\([cvuHkr])(?:\{\\?([A-Za-z])\}|\s+([A-Za-z]))\}?/g, (_, m, a, b) => ((a || b) + TEX_MARK[m]).normalize('NFC'))
  .replace(/\{?\\(ss|aa|AA|ae|AE|o|O|l|L|i)(?![A-Za-z])(?:\{\}|\s)?\}?/g, (_, c) => TEX_LETTER[c])).join('');
function typeset(root) {  // formulas in the titles and abstracts of papers; without KaTeX (offline) the source stays
  if (!window.renderMathInElement) return;
  root.querySelectorAll('article.arxiv .t:not(.set), article.arxiv .abs:not(.set)').forEach(e => {
    e.classList.add('set'); if (!/[$\\]/.test(e.textContent)) return;
    try { renderMathInElement(e, { delimiters: [{ left: '$$', right: '$$', display: true }, { left: '$', right: '$', display: false }, { left: '\\(', right: '\\)', display: false }], throwOnError: false, errorColor: 'inherit', macros: { '\\CN': '\\mathcal{N}', '\\cN': '\\mathcal{N}', '\\N': '\\mathcal{N}' } }); } catch (err) { /* the source stays */ }
  });
}

let entries = [], openE = null, curEntry = null, filterKey = '', readSig = '', mineSig = '', readKey = '', behind = [];
const wide = new Set();  // sections of a sheet shown whole
const itemDay = i => i.kind === 'arxiv' ? listDay(i) : isoDay(i.ts);
const dayTs = day => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d, 12).getTime() / 1000; };
const okType = i => i.kind !== 'arxiv' || !i.announce_type || paperTypes[i.announce_type];
const unseen = l => l.filter(i => !seen.has(i.id)).length;
const recCards = () => (data.recs && data.recs.cards) || [];

function buildEntries() {
  const s = data.settings, q = feedQuery.toLowerCase(), kinds = ['yt', 'tw', 'rss', 'arxiv'];
  const hit = i => !q || [i.title, i.author, i.desc, ...(i.authors || []), ...(i.tags || [])].some(x => (x || '').toLowerCase().includes(q));
  const inKind = i => kindFilter === 'all' || i.kind === kindFilter;
  // the page holds the newest of each kind; with all of them on screen the days stop where the first one runs out
  const oldest = {}, held = {};
  data.items.forEach(i => { held[i.kind] = (held[i.kind] || 0) + 1; oldest[i.kind] = Math.min(oldest[i.kind] ?? Infinity, i.ts); });
  behind = kinds.filter(k => k !== 'arxiv' && (kindFilter === 'all' || k === kindFilter) && ((data.total || {})[k] || 0) > (held[k] || 0));
  const floor = kindFilter === 'all' && !q && !tagFilter && behind.length ? isoDay(Math.max(...behind.map(k => oldest[k] || 0))) : '';
  const items = data.items.filter(i => inKind(i) && okType(i) && (!tagFilter || (i.tags || []).includes(tagFilter)) && hit(i) && !(s.hide_seen && seen.has(i.id) && i.id !== curEntry));
  const byDay = new Map();
  for (const i of items) { const d = itemDay(i); if (d < floor) continue; if (!byDay.has(d)) byDay.set(d, { yt: [], rss: [], tw: [], arxiv: [] }); const l = byDay.get(d)[i.kind]; if (l) l.push(i); }
  const out = [];
  if (kindFilter === 'all' && !tagFilter) {
    const box = data.inbox.filter(hit), recs = recCards().filter(c => hit(c.item));
    if (box.length) out.push({ id: 'inbox', kind: 'inbox', sheet: true, items: box });
    if (recs.length) out.push({ id: 'recs', kind: 'recs', sheet: true, items: recs.map(c => c.item), cards: recs });
  }
  for (const day of [...byDay.keys()].sort().reverse()) {
    const d = byDay.get(day), one = i => ({ id: i.id, kind: i.kind, items: [i], day });
    out.push(...d.yt.map(one), ...d.rss.map(one));
    for (const k of ['tw', 'arxiv']) if (d[k].length) out.push({ id: k + ' ' + day, kind: k, sheet: true, items: d[k], day });
  }
  return out;
}

const writer = i => i.kind === 'rss' && i.by && /^[\w-]+(\.[\w-]+)+$/.test(i.author || '') ? i.by : i.author || '';  // a bare host name says less than who writes
function entryLabel(e) {
  return e.kind === 'inbox' ? 'Inbox' : e.kind === 'recs' ? 'From your friends' : e.kind === 'arxiv' ? plural(e.items.length, 'paper') : e.kind === 'tw' ? plural(e.items.length, 'post') + ' from X' : calm(e.items[0].title);
}
function friendsMark(items) {  // how much your friends said about it
  const n = items.reduce((a, i) => a + ((data.discussions || {})[i.id] || { count: 0 }).count + (((data.recs || {}).by_id || {})[i.id] || []).length, 0);
  return n ? `<i title="${plural(n, 'message')} from friends">${ic('talk')}${n}</i>` : '';
}
const sheetLeft = e => e.kind === 'inbox' || e.kind === 'recs' ? '' : unseen(e.items) ? unseen(e.items) + ' new' : 'seen';
function entryRow(e) {
  const i = e.items[0], names = [...new Set(e.items.map(x => x.author || ''))].filter(Boolean), kw = e.kind === 'arxiv' ? e.items.filter(x => kwHits(x).length).length : 0;
  const sub = e.kind === 'inbox' ? 'links you opened or were sent' : e.kind === 'recs' ? [...new Set(e.cards.flatMap(c => c.by.map(b => b.who)))].join(', ') : kw ? `${kw} with your keywords` : e.kind === 'arxiv' ? [...new Set(e.items.map(x => x.primary))].slice(0, 4).join(', ') : e.sheet ? names.slice(0, 4).join(', ') : writer(i);
  const th = e.sheet ? e.items.length : i.kind === 'yt' && !data.settings.hide_thumbnails ? `<img loading="lazy" src="/thumb/${esc(i.id)}" alt="">` : ic(i.kind);
  const right = e.sheet ? `<span class="left">${sheetLeft(e)}</span>` : i.kind === 'yt' && i.dur != null ? clock(i.dur) : agoS(i.ts);
  return `<button class="it${e.sheet ? sheetLeft(e) === 'seen' ? ' seen' : '' : (seen.has(i.id) ? ' seen' : '') + (saved.has(i.id) ? ' saved' : '')}" data-e="${esc(e.id)}" data-kind="${e.kind}"><span class="th${e.sheet ? ' num' : ''}">${th}</span><b>${esc(entryLabel(e))}</b><small>${esc(sub || '')}</small><span class="r">${friendsMark(e.items)}<span class="bm">${ic('save')}</span>${right}</span></button>`;
}
function drawKinds() {  // what is new today, not everything you ever left unseen
  const today = isoDay(Date.now() / 1000), fresh = k => data.items.filter(i => (k === 'all' || i.kind === k) && okType(i) && itemDay(i) === today && !seen.has(i.id)).length;
  $('#chips').innerHTML = ['all', 'yt', 'tw', 'rss', 'arxiv'].map(k => { const n = fresh(k); return `<button data-f="${k}" data-kind="${k}" class="${k === kindFilter ? 'on' : ''}" aria-pressed="${k === kindFilter}" title="${n} new today"><b>${n}</b>${k === 'all' ? 'All' : cap(KIND_LABEL[k])}</button>`; }).join('');
}
const ageless = h => h.replace(/(class="ago" data-ts="[^"]*">)[^<]*/g, '$1');
function drawIndex() {
  drawKinds();
  const c = {}; data.items.forEach(i => { if (kindFilter === 'all' || i.kind === kindFilter) (i.tags || []).forEach(t => { c[t] = (c[t] || 0) + 1; }); });
  if (tagFilter && !c[tagFilter]) c[tagFilter] = 0;
  const T = $('#tagsel'); T.innerHTML = '<option value="">All tags</option>' + Object.keys(c).sort((a, b) => c[b] - c[a] || a.localeCompare(b)).map(t => `<option value="${esc(t)}" ${t === tagFilter ? 'selected' : ''}>${esc(t)} (${c[t]})</option>`).join('');
  T.hidden = !Object.keys(c).length;
  $('#fresh').checked = !!data.settings.hide_seen;
  $('#errs').innerHTML = data.errors.length ? `<details class="err"><summary>${plural(data.errors.length, 'source')} could not be fetched</summary>${esc(data.errors.join('\n'))}</details>` : '';
  let h = '', day = null;
  for (const e of entries) {
    if (e.day && e.day !== day) { day = e.day; h += `<h4><span>${esc(cap(dayLabel(dayTs(day))))}</span><button data-allday="${day}">Mark all seen</button></h4>`; }
    h += entryRow(e);
  }
  const q = feedQuery, n = Object.values(data.counts).reduce((a, b) => a + b, 0);
  if (!entries.length) h = `<div class="empty">${q ? 'Nothing you follow matches.' : !n ? 'You are not following anything yet. Open <button class="link" data-v="following">Following</button> to search or import.' : !data.last_refresh ? 'Fetching your sources…' : kindFilter === 'arxiv' && !feedKinds.arxiv ? 'Reading the papers…' : data.settings.hide_seen ? 'All seen. That is all of it.' : 'Nothing here.'}</div>`;
  if (q && (kindFilter === 'all' || kindFilter === 'yt')) h += `<div class="tail">Not in what you follow? Ask YouTube for “${esc(q)}”: <button class="link" data-a="yt-search">videos</button> <button class="link" data-a="yt-search" data-what="playlists">playlists</button></div>`;
  else if (!q && behind.length) h += `<div class="tail"><button id="loadmore" class="link">Load older days</button></div>`;
  else if (!q && n && data.counts.yt && (kindFilter === 'all' || kindFilter === 'yt')) h += `<div class="tail"><button id="ytolder" class="link">Older videos from your channels</button></div>`;
  paintIndex('#index', h);
  markCurrent();
}
const indexSig = {};
function paintIndex(at, h) {  // drawn anew only when something in it changed, and where you had scrolled it
  const X = $(at), sig = ageless(h);
  if (sig !== indexSig[at]) { const y = X.scrollTop; X.innerHTML = h; X.scrollTop = y; indexSig[at] = sig; }
}
function markCurrent(scroll) {
  const [pane, attr, here] = view === 'talk' ? ['#talkindex', 'topickey', talkOpen] : view === 'messages' ? ['#msgindex', 'msg', msgOpen] : view === 'friends' ? ['#frindex', 'fr', frOpen] : view === 'settings' ? ['#setindex', 'page', setOpen + (setHit ? '#' + setHit : '')] : view === 'library' ? ['#libindex', 'kept', libOpen] : view === 'following' ? ['#subindex', 'src', subOpen] : ['#index', 'e', !ytResults && !axResults ? curEntry : null];
  document.querySelectorAll(pane + ' .it').forEach(x => { const on = x.dataset[attr] === here; x.classList.toggle('cur', on); if (on) { x.setAttribute('aria-current', 'true'); if (scroll) x.scrollIntoView({ block: 'nearest' }); } else x.removeAttribute('aria-current'); });
}

/* the reader */
const actBtn = (a, label, icon, on) => `<button data-a="${a}"${on === undefined ? '' : ` aria-pressed="${on}"`} title="${label}">${ic(icon || a)}<span>${label}</span></button>`;
function readActs() {
  if (view === 'library') return savedItems[libOpen] ? itemActs(savedItems[libOpen]) : '';
  if (view === 'following') return subActs();
  if (view === 'talk') { const t = threads.get(talkOpen); return backAct() + (!t ? '' : `<a class="plain" href="${zulipTopicUrl(t.topic, t.stream)}" target="_blank" rel="noopener" title="Open it in Zulip">${ic('ext')}<span>In Zulip</span></a>`); }
  if (view === 'messages') return msgActs();
  if (view === 'friends') return friendActs();
  if (view === 'settings') return backAct();
  if (ytResults || axResults) return `<button data-a="${ytResults ? 'yt-clear' : 'ax-clear'}">${ic('left')}<span>Back to your feed</span></button>`;
  const e = openE; if (!e) return ''; const back = backAct();
  if (e.sheet) return back + (e.day ? (unseen(shownItems()) ? actBtn('allseen', 'Mark all seen', 'seen') : '') + `<button id="compact" aria-pressed="${document.body.classList.contains('compact')}" title="Titles and a couple of lines; x opens the current one">${ic('lines')}<span>Compact</span></button>` : '');
  return back + itemActs(e.items[0]);
}
function itemActs(i) {  // what can be done with the one item the reader holds
  const sv = saved.has(i.id), sn = seen.has(i.id), list = i.kind === 'album' || i.kind === 'playlist', out = (href, label) => `<a href="${esc(href)}" target="_blank" rel="noopener" title="Open it in your browser">${ic('ext')}<span>${label}</span></a>`;
  const first = i.kind === 'yt' ? actBtn('play', 'Play') + actBtn('dl', 'Download') : list ? actBtn('playlist', 'Play all', 'play') : i.kind === 'arxiv' ? out(i.pdf || i.link, 'PDF') + out(i.link, 'On arXiv').replace('<a ', '<a data-k="abs" ') : (i.video ? actBtn('playurl', 'Play', 'play') + actBtn('dlurl', 'Download', 'dl') : '') + out(i.link, 'Open');
  return first + actBtn('save', sv ? 'Saved' : 'Save', 'save', sv) + (list || view === 'library' ? '' : actBtn('seen', sn ? 'Seen' : 'Mark seen', 'seen', sn)) + actBtn('share', 'Share') + actBtn('copy', 'Copy link') + (['rss', 'arxiv', 'tw'].includes(i.kind) ? actBtn('claude', 'Take to Claude') : '');
}
function readArticle(i) {  // one video or one post, on its own sheet; the empty .acts is where threads and forms open
  const tags = (i.tags || []).map(t => `<span class="tag">${esc(t)}</span>`).join(''), w = writer(i), who = i.kind === 'rss' && i.by && i.by !== w ? `<b>${esc(i.by)}</b>, ` : '';
  const by = `<p class="by">${who}${srcBtn({ ...i, author: w })}, ${agoS(i.ts)} ago${tags}</p>`, text = (i.desc || '').split(/\n+/).filter(Boolean).map(p => `<p>${linkify(p)}</p>`).join('');
  const poster = i.kind !== 'yt' ? '' : `<button class="poster${data.settings.hide_thumbnails ? ' bare' : ''}" data-a="play">${data.settings.hide_thumbnails ? '' : `<img src="/img?u=${encodeURIComponent(`https://i.ytimg.com/vi/${i.id}/maxresdefault.jpg`)}" data-small="/thumb/${esc(i.id)}" alt="">`}<span>${ic('play')}Play${i.dur != null ? ', ' + dur(i.dur) : ''}</span></button>`;
  return `<article class="one unfolded ${i.kind}" data-id="${esc(i.id)}"><div>${poster}<h1>${esc(calm(i.title))}</h1>${by}<div class="rd">${text}</div>${i.kind === 'rss' ? `<a class="rest" href="${esc(i.link)}" target="_blank" rel="noopener">Read it on the site ${ic('ext')}</a>` : ''}${discLine(i)}<div class="acts"></div></div></article>`;
}
function paperOrder(items) {  // within a listing: your keywords first, then as arXiv lists them
  return items.map((i, n) => ({ i, n, d: listDay(i), kw: kwHits(i).length ? 0 : 1, r: ANNOUNCE_RANK[i.announce_type] ?? 0 }))
    .sort((a, b) => a.d !== b.d ? (a.d > b.d ? -1 : 1) : (a.kw - b.kw || a.r - b.r || a.n - b.n)).map(x => x.i);
}
function shownItems() {  // the papers of a listing, or of the days up to it
  const e = openE; if (!e) return [];
  if (e.kind !== 'arxiv' || paperWindow === 1) return e.items;
  const from = paperWindow ? isoDay(dayTs(e.day) - (paperWindow - 1) * 86400) : '', q = feedQuery.toLowerCase();
  return data.items.filter(i => i.kind === 'arxiv' && okType(i) && (!tagFilter || (i.tags || []).includes(tagFilter)) && (!paperWindow || (listDay(i) >= from && listDay(i) <= e.day)) && (!q || [i.title, i.desc, ...(i.authors || [])].some(x => (x || '').toLowerCase().includes(q))) && !(data.settings.hide_seen && seen.has(i.id)));
}
const FEW = 10;  // what a long section shows at first
function paperRows(items) {
  const l = paperOrder(items), out = [], days = new Set(l.map(listDay)), groups = new Map();
  for (const i of l) {
    const kw = kwHits(i).length, t = i.announce_type || 'new', k = listDay(i) + '|' + (kw ? 'kw' : t);
    if (!groups.has(k)) groups.set(k, { title: (days.size > 1 ? cap(listingLabel(listDay(i))) + ': ' : '') + (kw ? 'with your keywords' : { new: 'new', cross: 'cross-lists', replace: 'replacements' }[t]), items: [] });
    groups.get(k).items.push(i);
  }
  for (const [k, g] of groups) {
    const all = wide.has(k) || feedQuery || k.endsWith('kw') || g.items.length <= FEW + 3;
    out.push(`<div class="day">${esc(cap(g.title))} <span>${g.items.length}</span></div>`, ...(all ? g.items : g.items.slice(0, FEW)).map(article));
    if (!all) out.push(`<button class="showall" data-wide="${esc(k)}">Show the other ${g.items.length - FEW}</button>`);
  }
  return out;
}
function recArticle(c) {
  const it = { ...c.item, cid: c.item.cid || 'rec' };
  const lines = c.by.map(b => `<div class="rec"><b>${esc(b.who)}</b>${c.for_all ? ' recommends this to everyone' : ' recommends this to you'}${b.note ? ': ' + esc(b.note) : ''} · ${agoS(b.ts)} ago · ${b.thanked ? '<span>thanked</span>' : `<button data-a="thanks" data-rec="${b.msg_id}">thanks</button>`}</div>`).join('');
  const disc = `<div class="disc"><button data-a="disc" data-topic="${esc(c.topic)}" data-stream="${esc(c.stream)}">${threads.has('id:' + it.id) ? 'close' : 'open'} discussion</button></div>`;
  return article(it).replace(/<div class="(rec|disc)">[\s\S]*?<\/div>(?=<\/div><\/article>)/g, '').replace('</div></article>', lines + disc + '</div></article>');
}
function readView() {  // {kind, head, rows, one, papers, after, key…}: what the reader holds now
  if (view === 'library') return libView();
  if (view === 'following') return subView();
  if (view === 'talk') return talkView();
  if (view === 'messages') return msgView();
  if (view === 'friends') return friendView();
  if (view === 'settings') return setView();
  const e = openE, head = (t, s) => `<h1>${t}</h1><p class="sub">${s}</p>`;
  if (axResults) return { key: 'ax', kind: 'arxiv', papers: true, head: head(plural(axResults.length, 'result'), 'From all of arXiv, not only what you follow'), rows: axResults.length ? axResults.map(article) : ['<div class="empty">arXiv found nothing for that.</div>'], after: '' };
  if (ytResults) return { key: 'yt', kind: 'yt', pile: true, head: head(esc(cap(ytResults.what)), `From YouTube, for “${esc(feedQuery)}”. <button class="link" data-a="yt-search" data-what="${ytResults.what === 'videos' ? 'playlists' : 'videos'}">Look for ${ytResults.what === 'videos' ? 'playlists' : 'videos'}</button>`), rows: ytResults.length ? ytResults.map(article) : ['<div class="empty">YouTube found nothing for that.</div>'], after: '' };
  if (!e) return null;
  const next = entries[entries.findIndex(x => x.id === e.id) + 1], i = e.items[0];
  const also = e.sheet ? [] : data.items.filter(x => x.id !== i.id && x.kind === i.kind && x.cid === i.cid).slice(0, 3);
  const after = (also.length ? `<section class="also"><h2>${writer(i) === i.author ? 'More from ' + esc(i.author) : 'More from this site'}</h2>${also.map(m => `<button data-goto="${esc(m.id)}"><b>${esc(cutText(calm(m.title), 90))}</b><span>${agoS(m.ts)}</span></button>`).join('')}</section>` : '')
    + (next ? `<button class="go" data-step="1"><small>Next</small><b>${esc(entryLabel(next))}</b>${ic('right')}</button>` : '');
  const V = { key: e.id, kind: e.kind, after, pile: e.sheet, one: !e.sheet };
  if (!e.sheet) { const lone = i.kind !== 'yt' && i.kind !== 'rss'; return { ...V, lone, head: '', rows: [lone ? loneArticle(i) : readArticle(i)] }; }
  if (e.kind === 'inbox') return { ...V, head: head('Inbox', 'Links you pasted, copied or were sent.'), rows: e.items.map(x => article(x).replace('</article>', inboxRow(x) + '</article>')) };
  if (e.kind === 'recs') return { ...V, head: head('From your friends', 'What they recommended, and why.'), rows: e.cards.map(recArticle) };
  if (e.kind === 'tw') return { ...V, head: head(entryLabel(e), esc(cap(listingLabel(e.day)))), rows: e.items.map(article) };
  const l = shownItems();
  return { ...V, papers: true, key: e.id + '|' + paperWindow, head: head(plural(l.length, 'paper'), paperWindow === 1 ? 'Listing of ' + esc(listingLabel(e.day)) : paperWindow ? `The ${paperWindow} days up to ${esc(listingLabel(e.day))}` : 'Everything feedel holds'), rows: paperRows(l) };
}
// A long sheet goes up in slices, the first hundred at once. When the feed changes under you, what you are reading
// stays where it is on the screen.
const SLICE = 100;
let drawing = 0;
function drawMine(V, same) {  // your note and tags: over a saved item, and inside the page of a source
  const M = $('#mine'), h = V && V.mine || ''; M.hidden = !h;
  if (h === mineSig || (same && M.contains(document.activeElement))) return;
  mineSig = h; M.innerHTML = h;
  if (view === 'following') { M.className = 'keep in'; $('#head').after(M); } else { M.className = 'keep' + (V && V.kind === 'yt' ? ' narrow' : ''); $('#sheet').before(M); }
}
function drawReader() {
  const V = readView(), R = $('#read'), S = $('#scroll'), L = $('#list');
  if (V) V.key = view + ' ' + V.key;
  $('#ract').innerHTML = readActs();
  document.querySelectorAll('.rtools [data-step]').forEach(b => { b.hidden = !!V && V.key.includes(' +'); });
  drawMine(V, !!V && V.key === readKey); drawDock(V);
  $('#newtopic').hidden = !(V && V.topic); $('#writeto').hidden = !(V && V.writing);
  $('#musicform').hidden = !(V && V.music); $('#adding').hidden = !(V && V.adding);
  if (!V) { readSig = readKey = ''; R.dataset.kind = ''; $('#papers').hidden = true; $('#head').innerHTML = $('#after').innerHTML = ''; $('#sheet').className = 'sheet nothing'; L.innerHTML = view === 'library' ? (keptItems().length ? '' : '<b>Nothing kept yet.</b><p>What you save stays here, with your note, after it has left the feed.</p>') : view === 'following' ? '<b>Pick someone.</b><p>Their latest, and why you follow them.</p>' : view !== 'feed' ? '' : data.last_refresh && !feedQuery && !tagFilter && Object.values(data.counts).some(Boolean) ? '<b>That’s all of it.</b><p>Nothing else shows up until you refresh.</p>' : ''; return; }
  $('#papers').hidden = !V.papers; $('#ax_clear').hidden = !axResults;
  document.querySelectorAll('#windows button').forEach(b => b.setAttribute('aria-pressed', !axResults && +b.dataset.w === paperWindow));
  document.querySelectorAll('#ptypes button').forEach(b => b.setAttribute('aria-pressed', !!paperTypes[b.dataset.pt]));
  if (axResults) openAxForm(true);
  const same = V.key === readKey, sig = ageless([V.head, ...V.rows, V.after].join('\n'));
  if (same && sig === readSig) return;
  if (same && [...L.querySelectorAll('.share textarea')].some(t => t.value.trim())) return;  // a note half written: the list can wait
  if (same && L.contains(document.activeElement) && document.activeElement.closest('.fields, .edit')) return;  // so can the one you are editing
  if (same && L.contains(document.activeElement) && document.activeElement.matches('textarea, input:not([type=checkbox])') && document.activeElement.closest('.set, .stp')) return;
  const on = same && L.contains(document.activeElement) && document.activeElement, back = on && (on.id ? '#' + on.id : ['set', 'pick', 'do'].filter(k => on.dataset[k]).map(k => `[data-${k}="${CSS.escape(on.dataset[k])}"]`)[0]);
  let hold = null;
  if (same && S.scrollTop > 0) { const top = S.getBoundingClientRect().top, a = [...L.querySelectorAll('article[data-id]')].find(x => x.getBoundingClientRect().bottom > top); if (a) hold = { id: a.dataset.id, y: a.getBoundingClientRect().top }; }
  const low = same && V.end && S.scrollTop + S.clientHeight >= S.scrollHeight - 40, was = S.scrollTop;  // at the end of a conversation: stay there as it grows
  readSig = sig; readKey = V.key; drawing++;
  R.dataset.kind = V.kind; $('#sheet').className = `sheet ${V.kind} ${V.one && !V.lone ? 'single' : 'pile'}${V.lone ? ' alone' : ''}${V.tiles ? ' tiles' : ''}`;
  $('#head').innerHTML = V.head; $('#after').innerHTML = V.after; $('#after').className = V.kind === 'yt' && V.one ? 'narrow' : '';
  const mineNow = drawing; let n = V.rows.length > 2 * SLICE && !hold ? SLICE : V.rows.length;
  L.innerHTML = V.rows.slice(0, n).join('');
  const done = () => { typeset(L); restoreThreads(); restoreInspire(); restoreCur(); fillInspire(); };
  done(); if (back) L.querySelector(back)?.focus({ preventScroll: true });
  if (V.end) { const line = !same && L.querySelector('.newline'); S.scrollTop = low ? S.scrollHeight : same ? was : line ? line.getBoundingClientRect().top - S.getBoundingClientRect().top + S.scrollTop - 90 : S.scrollHeight; }
  else if (!same) S.scrollTop = 0;
  else if (hold) { const a = L.querySelector(`article[data-id="${CSS.escape(hold.id)}"]`); if (a) S.scrollTop += a.getBoundingClientRect().top - hold.y; }
  const next = () => {
    if (mineNow !== drawing) return;  // drawn anew since
    L.insertAdjacentHTML('beforeend', V.rows.slice(n, n += SLICE).join(''));
    if (n < V.rows.length) setTimeout(next, 0); else done();
  };
  if (n < V.rows.length) setTimeout(next, 0);
}

function renderFeed() {
  $('#when').textContent = whenLabel();
  entries = buildEntries();
  const key = [kindFilter, tagFilter, feedQuery, JSON.stringify(paperTypes)].join('|'), found = entries.find(e => e.id === curEntry);
  if (found) openE = found;
  else if (!openE || key !== filterKey || openE.sheet) {  // nothing open, or it is not in this list: the first thing you have not seen
    openE = entries.find(e => e.day && unseen(e.items)) || entries.find(e => e.day) || entries[0] || null; curEntry = openE && openE.id;
  }  // otherwise it only slid out of what the page holds: you may still be reading it
  filterKey = key;
  drawIndex();
  drawReader();
}
function openEntry(id, { first, to, still } = {}) {
  const e = entries.find(x => x.id === id); if (!e) return;
  captureDrafts();
  ytResults = null; if (axResults) { axResults = null; openAxForm(false); }
  if (e.id !== curEntry) { wide.clear(); cameFrom = null; }
  openE = e; curEntry = e.id; curId = e.sheet ? null : e.id; curIndex = -1;
  markCurrent(true); drawReader();
  if (to || (first && e.sheet)) setCur(to ? shownArticles().find(a => a.dataset.id === to) || null : shownArticles()[0]);
  if (!still) document.body.classList.add('reading');
  if (e.kind === 'rss' && !still && !seen.has(e.id)) setMark(e.id, 'seen', true);  // opening a post is reading it; a video is seen when you play it
}
function stepEntry(d) {
  const n = entries.findIndex(e => e.id === curEntry), to = entries[Math.max(0, Math.min(entries.length - 1, n + d))];
  if (to && (to.id !== curEntry || ytResults || axResults)) openEntry(to.id, { first: d > 0 });
}
function step(d) {  // along whichever list is to the left
  if (view === 'feed') { stepEntry(d); return; }
  const [l, now, open] = { library: [libRows.map(i => i.id), libOpen, openKept], following: [subRows, subOpen, k => openSource(...splitKey(k), true)], talk: [talkRows, talkOpen, openTopic], messages: [msgRows, msgOpen, openMsg], friends: [frRows, frOpen, openFriend], settings: [setRows, setOpen + (setHit ? '#' + setHit : ''), openSet] }[view];
  if (!l.length || (now || '').startsWith('+')) return;
  const n = l.indexOf(now), to = l[n < 0 ? 0 : Math.max(0, Math.min(l.length - 1, n + d))];
  if (to !== now) open(to);
}
function goTo(id) { const e = entries.find(x => x.items.some(i => i.id === id)); if (e) openEntry(e.id, { to: e.sheet ? id : null }); else { const i = findItem(id); if (!i) return; entries.push({ id, kind: i.kind, items: [i], day: itemDay(i) }); openEntry(id); entries.pop(); } }
function openAxForm(on) { $('#axsearch').hidden = !on; $('#ax_open').setAttribute('aria-expanded', on); }
function toggleList() { document.body.classList.toggle('focus'); }
async function markMany(items, on = true) {
  const l = items.filter(i => seen.has(i.id) !== on), ids = [...new Set(l.flatMap(i => [i.id, ...(i.thread_ids || [])]))]; if (!ids.length) return;
  ids.forEach(x => on ? seen.add(x) : seen.delete(x)); render();
  try { await api('/api/mark', { ids, field: 'seen', on }); if (on) toast(`${l.length} marked seen`, 6000, () => markMany(l, false)); }
  catch (e) { toast('could not save: ' + e.message); }
}

async function searchYouTube(what = 'videos') {
  const L = $('#list'); L.innerHTML = '<div class="empty">Asking YouTube…</div>'; readSig = readKey = ''; document.body.classList.add('reading');
  try { const r = await api('/api/yt/search?' + new URLSearchParams({ q: feedQuery, what })); r.what = what; ytResults = r; render(); }
  catch (e) { ytResults = null; render(); toast(e.message, 5000); }
}

function inboxRow(i) {
  const f = i.follow;
  let follow = '';
  if (f && f.ref) {
    const already = f.kind !== 'arxiv' && (data.followed[f.kind] || []).includes(f.ref);
    follow = already ? `<span class="meta">following ${esc(f.name || f.ref)}</span>`
      : `<button data-a="inbox-follow">follow ${esc(f.name || f.ref)}${f.kind === 'rss' ? ' (feed)' : f.kind === 'arxiv' ? ' (author)' : ''}</button>`;
  }
  const more = f && f.ref && f.kind !== 'arxiv' ? `<button class="faint" data-src="${esc(f.kind)}|${esc(f.ref)}">more from ${esc(f.name || f.ref)}</button>` : '';
  return `<div class="acts inboxacts"><span class="meta">via ${esc(i.via || 'link')} · ${ago(i.added)} ago</span>${follow}${more}<button data-a="inbox-remove" class="faint">remove</button></div>`;
}

function srcBtn(i) {
  // the author's name opens the source page: for feed items via the source, for inbox items via the follow suggestion
  const k = i.kind, id = (i.cid && i.cid !== 'inbox') ? i.cid : (i.follow && i.follow.kind === k ? i.follow.ref : null);
  const name = i.author || (i.follow && i.follow.name) || '';
  return id && k !== 'arxiv' ? `<button class="src" data-src="${esc(k)}|${esc(id)}">${esc(name)}</button>` : esc(name);
}
function recLine(i) {
  if (view === 'friends') return '';  // said above it there
  const by = data.recs && data.recs.by_id && data.recs.by_id[i.id];
  if (!by || !by.length) return '';
  return by.map(b => `<div class="rec"><b>${esc(b.who)}</b> recommends this${b.note ? ': ' + esc(b.note) : ''} · ${agoS(b.ts)} ago · ${b.thanked ? '<span>thanked</span>' : `<button data-a="thanks" data-rec="${b.msg_id}">thanks</button>`}</div>`).join('');
}
function discLine(i) {
  const d = data.discussions && data.discussions[i.id];
  if (!d) return recLine(i);
  const open = threads.has('id:' + i.id);
  return recLine(i) + `<div class="disc">${esc(d.people.slice(0, 3).join(', '))}${d.people.length > 3 ? ' and others' : ''} talk about this in #${esc(d.stream || data.zulip.stream)} · ${d.count} message${d.count > 1 ? 's' : ''} · last ${agoS(d.last_ts)} ago · <button data-a="disc" data-topic="${esc(d.topic)}" data-stream="${esc(d.stream || '')}">${open ? 'close' : 'open'} discussion</button></div>`;
}
function zulipTopicUrl(topic, stream) {
  const z = data.zulip || {}, enc = s => encodeURIComponent(s).replace(/%/g, '.');
  return `${z.site}/#narrow/stream/${enc(stream || z.stream)}/topic/${enc(topic)}`;
}

let mine = new Set(), mineOf = null;  // the authors you follow, in lower case
function article(i) {
  const sn = seen.has(i.id), sv = saved.has(i.id), fold = itemFold.get(i.id);
  const tags = (i.tags || []).map(t => `<span class="tag">${esc(t)}</span>`).join('');
  // primary actions stay visible; the rest fade in when the item is hovered or focused, so the list reads as text
  const saveBtn = `<button data-a="save">${sv ? 'unsave' : 'save'}</button><button data-a="copy" class="sec">copy link</button><button data-a="share" class="sec">share</button>${['arxiv', 'tw', 'rss'].includes(i.kind) ? `<button data-a="claude" class="${i.kind === 'arxiv' ? '' : 'sec'}" title="a new conversation on claude.ai with this in the prompt">take to Claude</button>` : ''}`;
  const seenBtn = `<button data-a="seen" class="sec">${sn ? 'unmark' : 'mark seen'}</button>`;
  const foldBtn = `<button data-a="fold" class="foldbtn" title="fold / unfold this one (x)">${(fold === 'folded' || (fold !== 'unfolded' && document.body.classList.contains('compact'))) ? '▸' : '▾'}</button>`;
  const cls = `${i.kind}${sn ? ' seen' : ''}${fold ? ' ' + fold : ''}`;
  if (i.kind === 'yt') {
    const nothumb = data.settings.hide_thumbnails;
    return `<article class="${cls}${nothumb ? ' nothumb' : ''}" data-id="${esc(i.id)}">${nothumb ? '' : `<img loading="lazy" src="/thumb/${esc(i.id)}" alt="">`}
      <div><p class="t">${esc(calm(i.title))}</p>
      <div class="by">${srcBtn(i)} · ${i.dur != null ? dur(i.dur) + ' · ' : ''}${agoS(i.ts)} ago${i.short ? ' · short' : ''}${tags}</div>
      <div class="acts"><button data-a="play">▶ Play</button><button data-a="dl" class="sec">↓ Download</button>${saveBtn}${seenBtn}</div>${discLine(i)}</div></article>`;
  }
  if (i.kind === 'tw') {
    // a video in a post from someone you follow, or in a post you opened yourself, is pre-approved: show it
    const vid = !!i.video;
    const thumb = vid && i.thumb && !data.settings.hide_thumbnails ? `<img loading="lazy" src="/img?u=${encodeURIComponent(i.thumb)}" alt="">` : '';
    const playBtns = vid ? `<button data-a="playurl">▶ Play${i.dur ? ' · ' + dur(i.dur) : ''}</button><button data-a="dlurl" class="sec">↓ Download</button>` : '';
    const rt = (i.title || '').match(/^RT by (@\w+): ([\s\S]*)$/), rp = (i.title || '').match(/^R to (@\w+): ([\s\S]*)$/);
    const me = (i.author || '').replace(/^@/, '').toLowerCase();
    // the post being answered, or quoted, sits right above the post: a reply without its context is half a sentence
    const ctx = (c, label) => c ? `<div class="ctx"><span class="meta">${label} <button class="src" data-src="tw|${esc(c.user)}" title="their profile">${esc(c.name || '@' + c.user)}</button> @${esc(c.user)}${c.media ? ' · has media' : ''} · <a href="${esc(c.link)}" target="_blank" rel="noopener">${c.ts ? agoS(c.ts) + ' ago' : 'open ↗'}</a> · <button class="link" data-a="twgo" data-url="${esc(c.link)}">see it</button></span><div class="ctxt${(c.text || '').length > 300 ? ' long' : ''}">${linkify(c.text, c.links)}</div>${(c.text || '').length > 300 ? '<button class="more" data-a="more">more</button>' : ''}</div>` : '';
    const context = ctx(i.parent, i.parent && i.parent.user === me ? 'continuing their thread:' : 'replying to') + ctx(i.quote, 'quoting');
    const text = rt ? `<span class="rt">reposted ${esc(rt[1])}</span>${linkify(rt[2], i.links)}` : rp ? (i.parent ? linkify(rp[2], i.links) : `<span class="rt">replying to ${esc(rp[1])}</span>${linkify(rp[2], i.links)}`) : linkify(i.title, i.links);
    const threadBtn = `<button data-a="twthread" class="${i.convo || i.reply_to || rp ? '' : 'sec'}">${i.thread ? 'replies' : 'thread'}</button>`;
    const inthread = i.thread ? `<div class="inthread"><button class="link" data-a="inthread">▸ the thread goes on: ${i.thread.length} more post${i.thread.length === 1 ? '' : 's'}</button><div class="inposts">${i.thread.map((p, k) => twPost({ ...p, user: me, name: (i.author || '').replace(/^@/, ''), text: (p.title || '').replace(/^R to @\w+: /, ''), links: p.links }, 'after', `${k + 2}/`)).join('')}</div></div>` : '';
    const long = (i.title || '').length > 420;
    return `<article class="${cls}${thumb ? ' withthumb' : ''}" data-id="${esc(i.id)}">${thumb || face(i.author)}<div>
      <div class="by">${srcBtn(i)} · ${i.thread ? `a thread of ${i.thread.length + 1} posts · started ${agoS(i.thread_started)} ago · last ${agoS(i.ts)} ago` : agoS(i.ts) + ' ago'}${tags}</div>${context}
      <div class="tweet${long ? ' long' : ''}">${text}</div>${long ? '<button class="more" data-a="more">more</button>' : ''}${photos(i.photos)}${inthread}
      <div class="acts">${foldBtn}${playBtns}${threadBtn}${i.cid === 'inbox' ? `<a href="${esc(i.link)}" target="_blank" rel="noopener" class="faint">open ↗</a>` : ''}${saveBtn}${seenBtn}</div>${discLine(i)}</div></article>`;
  }
  if (i.kind === 'ig') {
    // a reel someone sent you: pre-approved, played in your player, never on Instagram
    const thumb = i.thumb && !data.settings.hide_thumbnails ? `<img loading="lazy" src="/img?u=${encodeURIComponent(i.thumb)}" alt="">` : '';
    const playBtns = i.video ? `<button data-a="playurl">▶ Play${i.dur ? ' · ' + dur(i.dur) : ''}</button><button data-a="dlurl" class="sec">↓ Download</button>` : '';
    const long = (i.title || '').length > 420;
    return `<article class="${cls}${thumb ? ' withthumb' : ''}" data-id="${esc(i.id)}">${thumb}<div>
      <div class="by"><b>${esc(i.name || i.author || '')}</b>${i.name && i.author ? ' · ' + esc(i.author) : ''} · instagram · ${agoS(i.ts)} ago${tags}</div>
      <div class="tweet${long ? ' long' : ''}">${esc(i.title)}</div>${long ? '<button class="more" data-a="more">more</button>' : ''}
      <div class="acts">${foldBtn}${playBtns}<a href="${esc(i.link)}" target="_blank" rel="noopener" class="faint">open ↗</a>${saveBtn}${seenBtn}</div>${discLine(i)}</div></article>`;
  }
  if (i.kind === 'album' || i.kind === 'playlist') {  // played whole in your player, and never "seen"
    const thumb = i.thumb && !data.settings.hide_thumbnails ? `<img loading="lazy" src="/img?u=${encodeURIComponent(i.thumb)}" alt="">` : '';
    const what = i.kind === 'album' ? [i.year, i.release] : [i.count && `${i.count} ${i.music ? 'songs' : 'videos'}`, i.music ? 'playlist on YouTube Music' : 'playlist'];
    return `<article class="${i.kind}${i.music || i.kind === 'album' ? ' square' : ''}${thumb ? ' withthumb' : ''}${fold ? ' ' + fold : ''}" data-id="${esc(i.id)}">${thumb}<div>
      <p class="t">${esc(i.music || i.kind === 'album' ? i.title : calm(i.title))}</p>
      <div class="by">${[i.author, ...what].filter(Boolean).map(esc).join(' · ')}</div>
      <div class="acts"><button data-a="playlist">▶ Play all</button><button data-a="contents">${contentsOpen.has(i.id) ? 'Close the list' : "What's in it"}</button>${saveBtn}</div>
      <div class="contents">${contentsOpen.get(i.id) || ''}</div>${discLine(i)}</div></article>`;
  }
  if (i.kind === 'rss') {
    return `<article class="${cls}" data-id="${esc(i.id)}"><div>
      <p class="t"><a href="${esc(i.link)}" target="_blank" rel="noopener">${esc(i.title)}</a></p>
      <div class="by">${srcBtn(i)}${i.by && i.by !== i.author ? ' · ' + esc(i.by) : ''} · ${agoS(i.ts)} ago${tags}</div>
      ${i.desc ? `<div class="desc">${esc(i.desc)}</div>${i.desc.length > 180 ? '<button class="more" data-a="more">more</button>' : ''}` : ''}
      <div class="acts">${foldBtn}<a href="${esc(i.link)}" target="_blank" rel="noopener">open ↗</a>${saveBtn}${seenBtn}</div>${discLine(i)}</div></article>`;
  }
  if (i.kind === 'follow') {
    return `<article class="rss" data-id="${esc(i.id)}"><div>
      <p class="t">${esc(i.title)}</p><div class="by">${esc(i.author || '')}${i.author ? ' · ' : ''}a source, not a single item</div></div></article>`;
  }
  if (i.kind === 'arxiv') {
    if (mineOf !== data.arxiv_authors) { mineOf = data.arxiv_authors; mine = new Set((mineOf || []).map(a => a.toLowerCase())); }
    const authors = (i.authors || []).map(a => `<button data-author="${esc(a)}" class="${mine.has(a.toLowerCase()) ? 'me' : ''}">${esc(untex(a))}</button>`).join(', ');
    const cats = `<span class="cats"><span class="p">${esc(i.primary)}</span>${(i.cats || []).filter(c => c !== i.primary).slice(0, 3).map(c => ' ' + esc(c)).join('')}</span>`;
    const atype = i.announce_type === 'cross' ? ' · <span class="atype">cross-list</span>' : i.announce_type === 'replace' ? ' · <span class="atype">replacement</span>' : '';
    const replaced = i.replaced ? ` · <span class="atype">replaced ${esc(listingLabel(i.replaced))}</span>` : i.updated && i.updated - i.ts > 86400 ? ' · updated ' + dateStr(i.updated) : '';
    const kw = kwHits(i);
    const insp = inspireCache[i.id];
    return `<article class="${cls}" data-id="${esc(i.id)}"><div>
      <p class="t">${view !== 'library' ? `<button data-a="abs">${hl(untex(i.title))}</button>` : `<a href="${esc(i.link)}" target="_blank" rel="noopener">${hl(untex(i.title))}</a>`}</p>
      <div class="authors">${authors}</div>
      <div class="by">${dateStr(i.ts)}${atype}${replaced}${cats}${tags}${i.comment ? ` · <span class="cats">${esc(i.comment)}</span>` : ''}<span class="insp" data-insp="${esc(i.id)}">${insp ? inspLine(insp) : ''}</span>${kw.length ? `<span class="kw">${esc(kw.join(', '))}</span>` : ''}</div>
      <div class="abs" hidden>${i.desc ? hl(untex(i.desc)) : '<span class="meta">no abstract was fetched for this one; abs ↗ has it</span>'}</div>
      <div class="menu" hidden></div>
      <div class="acts">${foldBtn}<button data-a="abs">abstract</button><a href="${esc(i.link)}" target="_blank" rel="noopener">abs ↗</a><a href="${esc(i.pdf)}" target="_blank" rel="noopener">pdf ↗</a>${saveBtn}${seenBtn}<button data-a="citedby" class="sec">cited by</button><button data-a="refs" class="sec">references</button></div>${discLine(i)}</div></article>`;
  }
  return '';
}

// what is in a playlist or an album: asked for once, and kept open across re-renders
const contentsOpen = new Map();  // article id → its HTML
async function toggleContents(art, b) {
  const id = art.dataset.id, box = art.querySelector('.contents');
  if (contentsOpen.has(id)) { contentsOpen.delete(id); box.innerHTML = ''; b.textContent = "What's in it"; return; }
  b.disabled = true; b.textContent = 'Asking YouTube…';
  let vs;
  try { vs = await api('/api/yt/playlist?url=' + encodeURIComponent(id)); }
  catch (e) { toast(e.message, 5000); b.disabled = false; b.textContent = "What's in it"; return; }
  const it = findItem(id) || {}, rest = (it.count || 0) - vs.length;
  contentsOpen.set(id, vs.map((v, n) => `<div class="track"><span class="n">${n + 1}</span><button data-a="track" data-vid="${esc(v.id)}" title="play this one">${esc(v.title)}</button><span class="meta">${[v.author !== it.author && v.author, v.dur != null && clock(v.dur)].filter(Boolean).map(esc).join(' · ')}</span></div>`).join('')
    + (vs.length >= 100 && rest > 0 ? `<div class="meta">and ${rest} more, which “play all” plays too</div>` : ''));
  const now = [...document.querySelectorAll('article')].find(a => a.dataset.id === id && a.querySelector('.contents'));  // the list may have been drawn anew meanwhile
  if (now) { now.querySelector('.contents').innerHTML = contentsOpen.get(id); const l = now.querySelector('[data-a=contents]'); l.disabled = false; l.textContent = 'Close the list'; }
}
function clock(s) { const p = n => String(n).padStart(2, '0'), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return (h ? h + ':' + p(m) : m) + ':' + p(Math.floor(s % 60)); }
function markShown(id) {  // in the feed a mark changes the item, its row and the counts, not the lists
  const sn = seen.has(id), sv = saved.has(id);
  document.querySelectorAll(`#list article[data-id="${CSS.escape(id)}"]`).forEach(a => {
    a.classList.toggle('seen', sn);
    const label = (what, text) => { const b = a.querySelector(`[data-a="${what}"]`); if (b && b.querySelector('svg')) b.setAttribute('aria-pressed', what === 'seen' ? sn : sv); else if (b) b.textContent = text; };
    label('seen', sn ? 'unmark' : 'mark seen'); label('save', sv ? 'unsave' : 'save');
  });
  for (const e of entries) if (e.items.some(i => i.id === id)) {
    const row = document.querySelector(`#index .it[data-e="${CSS.escape(e.id)}"]`); if (!row) continue;
    if (e.sheet) { const t = sheetLeft(e); row.querySelector('.left').textContent = t; row.classList.toggle('seen', t === 'seen'); } else { row.classList.toggle('seen', sn); row.classList.toggle('saved', sv); }
  }
  drawKinds();
  const had = document.activeElement && document.activeElement.closest('#ract') && document.activeElement.dataset.a;
  $('#ract').innerHTML = readActs(); if (had) $(`#ract [data-a="${had}"]`)?.focus();
}
async function setMark(id, field, on) {
  if (field === 'saved' && !on && view === 'library') { unkeep(id); return; }
  const item = findItem(id);
  const set = field === 'saved' ? saved : seen;
  on ? set.add(id) : set.delete(id);
  if (field === 'seen' && item && item.thread_ids) { item.thread_ids.forEach(t => on ? seen.add(t) : seen.delete(t)); api('/api/mark', { ids: item.thread_ids, field, on }).catch(() => {}); }
  if (field === 'saved') { if (on && item) savedItems[id] = { ...item, saved_at: Date.now() / 1000 }; else delete savedItems[id]; }
  if (!(view === 'feed' && field === 'seen' && data.settings.hide_seen)) { markShown(id); if (view === 'library') drawLibIndex(); } else render();
  const snap = item && snapshot(item);
  try { await api('/api/mark', { id, field, on, item: snap }); }
  catch (e) { toast('could not save: ' + e.message); }
}

/* ------------------------------------------------------------ share to Zulip */

function itemLink(i) { return i.kind === 'yt' ? 'https://www.youtube.com/watch?v=' + i.id : (i.link || i.id); }
function findItem(id) { return data.items.find(i => i.id === id) || (axResults || []).find(i => i.id === id) || (ytResults || []).find(i => i.id === id) || (musicResults || []).find(i => i.id === id) || (data.inbox || []).find(i => i.id === id) || ((data.recs && data.recs.cards) || []).map(c => c.item).find(i => i.id === id) || savedItems[id] || (((talkAll || {}).topics || []).find(t => t.item && t.item.id === id) || {}).item; }
function snapshot(item) { return Object.fromEntries(Object.entries(item).filter(([k]) => SNAP_KEYS.includes(k))); }

function openShare(art) {
  const old = art.querySelector('.share'); if (old) { old.remove(); return; }
  const it = findItem(art.dataset.id); if (!it) return;
  const z = data.settings.zulip || {};
  const box = document.createElement('div'); box.className = 'share';
  if (!z.site || !z.email || !z.api_key_set) {
    box.innerHTML = `<span class="meta">sharing goes to Zulip, and it is not set up yet — </span><button class="link" data-a="share-settings">open settings</button>`;
  } else {
    const target = (z.streams || {})[it.kind] || z.stream || 'feedel';
    const options = (z.shown_streams || z.all_streams || [target]).map(s => `<option value="${esc(s)}" ${s === target ? 'selected' : ''}>#${esc(s)}</option>`).join('');
    box.innerHTML = `<textarea rows="3" placeholder="why is this worth their time? (LaTeX works: $…$)" data-share="note"></textarea>
      <input data-share="topic" value="${esc((it.title || '').slice(0, 60))}" placeholder="topic">
      <div class="row"><button class="solid" data-a="share-send">post to</button><select data-share="stream">${options}</select>
        <button class="link" data-a="share-rec">recommend to someone instead</button><button class="link" data-a="share-cancel">cancel</button><span class="meta" data-share="status"></span></div>
      <div class="people" hidden><span class="meta">recommend to</span> <label><input type="checkbox" data-share="all" checked> everyone</label><span data-share="people" class="meta">loading friends…</span>
        <button class="solid" data-a="share-send-rec">recommend</button></div>`;
  }
  art.querySelector('.acts').after(box);
  box.querySelector('textarea')?.focus();
}
let people = null;
async function showPeople(box) {
  const row = box.querySelector('.people'); row.hidden = !row.hidden; if (row.hidden) return;
  if (!people) { try { people = await api('/api/zulip/people'); } catch (e) { box.querySelector('[data-share=people]').textContent = e.message; return; } }
  box.querySelector('[data-share=people]').innerHTML = people.map(p => `<label><input type="checkbox" data-share="to" value="${esc(p.name)}"> ${esc(p.name)}</label>`).join('') || 'nobody else here yet';
}
async function sendShare(art, recommend = false) {
  const box = art.querySelector('.share'), it = findItem(art.dataset.id);
  const note = box.querySelector('[data-share=note]').value, topic = box.querySelector('[data-share=topic]').value, st = box.querySelector('[data-share=status]');
  const stream = box.querySelector('[data-share=stream]')?.value || '';
  const to = recommend && !box.querySelector('[data-share=all]').checked ? [...box.querySelectorAll('[data-share=to]:checked')].map(c => c.value) : [];
  if (recommend && !box.querySelector('[data-share=all]').checked && !to.length) { st.textContent = 'pick someone, or everyone'; return; }
  st.textContent = 'posting…';
  try {
    const r = await api('/api/share', { item: snapshot(it), note, topic, stream, recommend, to });
    box.remove(); toast(recommend ? `recommended to ${to.length ? to.join(', ') : 'everyone'} in #${r.stream}` : `shared to #${r.stream} › ${r.topic}`, 4000); talkChanged();
  } catch (e) { st.textContent = e.message; }
}

/* ------------------------------------------------------------ threads of posts on X */

// the photos of a post, through the image proxy (never fetched from X by the browser); click opens the full size
function photos(list) {
  if (!list || !list.length || (data && data.settings && data.settings.hide_thumbnails)) return '';
  return `<div class="photos">${list.map(u => `<a href="/img?u=${encodeURIComponent(u)}" target="_blank" rel="noopener"><img loading="lazy" src="/img?u=${encodeURIComponent(u + (u.includes('?') ? '&' : '?') + 'name=small')}" alt=""></a>`).join('')}</div>`;
}
// a post's text with its links as links: the ones the source named (full address behind X's shortened display text),
// any bare address, and @mentions to the person's profile. Addresses feedel can show go to the inbox when clicked.
function linkify(text, links) {
  let h = esc(text || '');
  const used = new Set();
  for (const l of links || []) {
    const t = esc(l.text || ''), u = esc(l.url || '');
    if (!u || !t || t.startsWith('@') || used.has(t) || !h.includes(t)) continue;
    h = h.split(t).join(`<a class="tl" href="${u}" target="_blank" rel="noopener" title="${u}">${t}</a>`); used.add(t);
  }
  h = h.replace(/(^|[^"'>=\w])(https?:\/\/[^\s<]+)/g, (m, pre, u) => pre + `<a class="tl" href="${u}" target="_blank" rel="noopener" title="${u}">${u.replace(/^https?:\/\//, '').replace(/\/$/, '').slice(0, 60)}${u.length > 68 ? '…' : ''}</a>`);
  h = h.replace(/(^|[^\w/.])@(\w{1,15})\b/g, (m, pre, user) => pre + `<button class="src mention" data-src="tw|${user}" title="their profile">@${user}</button>`);
  return h;
}
function isShortener(url) { return /^https?:\/\/(www\.)?(t\.co|bit\.ly|buff\.ly|tinyurl\.com|lnkd\.in|ow\.ly|goo\.gl|trib\.al|dlvr\.it|ift\.tt|is\.gd|rb\.gy|cutt\.ly|shorturl\.at|tiny\.cc|bbc\.in|nyti\.ms|wapo\.st|econ\.st|reut\.rs)\//i.test(url); }
function feedelOpens(url) { return /^https?:\/\/(www\.|m\.|mobile\.)?(youtube\.com|youtu\.be|x\.com|twitter\.com|arxiv\.org|instagram\.com)\//i.test(url) || /substack\.com\//i.test(url); }
function twPost(t, cls = '', num = '', tag = '') {
  const vid = t.video ? `<button data-a="tw-play" data-url="${esc(t.mp4 || t.link)}">▶ Play${t.dur ? ' · ' + dur(t.dur) : ''}</button>` : (t.media && !(t.photos || []).length ? '<span class="meta">has media · </span>' : '');
  const go = cls === 'cur' ? '' : `<button data-a="twgo" data-url="${esc(t.link)}" class="sec">open</button>`;
  const long = (t.text || '').length > 420;
  return `<div class="twpost ${cls}"><div class="who">${num ? `<span class="n">${num}</span> ` : ''}<button class="src" data-src="tw|${esc(t.user)}" title="their profile"><b>${esc(t.name || '@' + t.user)}</b></button> <span class="meta">@${esc(t.user)} · <a href="${esc(t.link)}" target="_blank" rel="noopener">${agoS(t.ts)} ago</a>${tag ? ' · ' + tag : ''}</span></div>
    <div class="tweet${long ? ' long' : ''}">${linkify(t.text, t.links)}</div><button class="more${long ? ' always' : ''}" data-a="more">more</button>${photos(t.photos)}${vid || go ? `<div class="acts">${vid}${go}</div>` : ''}</div>`;
}
const twOpen = new Map();  // article id → {stack, cur, box}: open X thread boxes survive a re-render of the list
async function openTwThread(art, url, push, restore) {
  let box = art.querySelector('.twthread');
  if (box && !url) { box.remove(); twOpen.delete(art.dataset.id); return; }
  const it = findItem(art.dataset.id); if (!it) return;
  const target = url || it.link || it.id;
  if (!box) { box = document.createElement('div'); box.className = 'twthread'; box._stack = url ? [it.link || it.id] : []; art.querySelector(':scope > div > .acts, :scope > .acts').after(box); }  // opened from a context block: back returns to this post's own thread
  else if (push && box._cur) box._stack.push(box._cur);
  if (restore) box._stack = restore.slice();
  box._cur = target;
  twOpen.set(art.dataset.id, { stack: box._stack.slice(), cur: target, box });
  box.innerHTML = '<span class="meta">reading the thread…</span>';
  try {
    const t = await api('/api/tw/thread?url=' + encodeURIComponent(target));
    const me = t.tweet ? t.tweet.user : '';
    const parts = [];
    if (t.before.length) parts.push(`<div class="thsec">in reply to</div>` + t.before.map(p => twPost(p, 'before')).join(''));
    const posts = t.posts || [t.tweet].concat(t.after || []);
    const idx = t.index == null ? 0 : t.index;
    // the article above already shows its own post; a post reached through "see it" / "open" must be shown here
    if (posts.length > 1 || url) {
      parts.push(`<div class="thsec">${posts.length > 1 ? `the whole thread · ${posts.length} posts` : 'the post'}</div>` +
        posts.map((p, k) => twPost(p, k === idx ? 'cur' : 'after', posts.length > 1 ? `${k + 1}/` : '', k === idx && !url ? 'this post' : '')).join(''));
    }
    if (t.replies.length) {
      const others = t.replies.filter(r => r.user !== me);
      if (others.length) parts.push(`<details class="threp"><summary class="meta">${others.length} repl${others.length === 1 ? 'y' : 'ies'} from others</summary>${others.map(p => twPost(p, 'reply')).join('')}</details>`);
    }
    if (!parts.length) parts.push(`<div class="meta">${t.note || 'a single post: nothing before it, no continuation by the author and no replies'}</div>`);
    else if (t.note) parts.push(`<div class="meta">${esc(t.note)}</div>`);
    const back = box._stack.length ? `<button class="link" data-a="twthread-back">← back</button>` : '';
    const here = url ? `<span class="meta">thread of <b>@${esc(me)}</b></span>` : `<span class="meta">thread</span>`;
    box.innerHTML = `<div class="row thhead">${back}${here}<span class="grow"></span><button class="link" data-a="twthread-close">close</button></div>` + parts.join('');
  } catch (e) { box.innerHTML = `<div class="row thhead">${box._stack.length ? '<button class="link" data-a="twthread-back">← back</button>' : ''}<span class="grow"></span><button class="link" data-a="twthread-close">close</button></div><span class="warn">${esc(e.message)}</span>`; }
}

/* ------------------------------------------------------------ INSPIRE-HEP: citations and references of a paper */

// what INSPIRE knows about the papers on screen, by arXiv id, asked for in one request per render and kept for the session
const inspireCache = {}, inspirePending = new Set(), inspireOpen = new Map();  // id → {rel, html} for the boxes left open across re-renders
function inspLine(c) {
  if (!c || !c.found) return '';
  const parts = [];
  if (c.journal) parts.push(esc(c.journal) + (c.year ? ' (' + c.year + ')' : ''));
  if (c.cites) parts.push(c.cites === 1 ? '1 citation' : `${c.cites} citations`);
  return parts.length ? ' · ' + parts.join(' · ') : '';
}
async function fillInspire() {
  const els = [...document.querySelectorAll('section:not([hidden]) article [data-insp]')];
  els.forEach(e => { const c = inspireCache[e.dataset.insp]; if (c) e.innerHTML = inspLine(c); });
  const ids = [...new Set(els.map(e => e.dataset.insp))].filter(id => !(id in inspireCache) && !inspirePending.has(id)).slice(0, 150);
  if (!ids.length) return;
  ids.forEach(id => inspirePending.add(id));
  try {
    Object.assign(inspireCache, await api('/api/inspire', { ids }));
    document.querySelectorAll('[data-insp]').forEach(e => { const c = inspireCache[e.dataset.insp]; if (c) e.innerHTML = inspLine(c); });
  } catch (e) { /* INSPIRE unreachable: the by-lines simply stay as they are */ }
  finally { ids.forEach(id => inspirePending.delete(id)); }
}
function inspList(r) {
  const n = r.papers.length;
  const head = `<div class="row thhead"><span class="meta">${r.rel === 'citedby' ? 'cited by' : 'references'} · ${r.total} on INSPIRE${n < r.total ? `, the newest ${n} shown` : ''}</span><span class="grow"></span><button class="link" data-a="insp-close">close</button></div>`;
  if (!n) return head + `<div class="meta">${r.rel === 'citedby' ? 'nothing cites it yet' : 'INSPIRE has no reference list for it'}</div>`;
  return head + r.papers.map(p => `<div class="insp"><div class="t2"><a href="${esc(p.link)}" target="_blank" rel="noopener">${esc(p.title)}</a></div>
    <div class="meta">${esc(p.authors.slice(0, 3).join(', '))}${p.authors.length > 3 ? ' et al.' : ''}${p.year ? ' · ' + p.year : ''}${p.journal ? ' · ' + esc(p.journal) : ''}${p.cites ? ' · ' + p.cites + (p.cites === 1 ? ' citation' : ' citations') : ''}${p.id ? ` · <a href="https://arxiv.org/abs/${esc(p.id)}" target="_blank" rel="noopener">open on arXiv ↗</a>` : ''}</div></div>`).join('');
}
async function openInspire(art, rel) {
  const id = art.dataset.id, old = art.querySelector('.inspbox');
  if (old && old.dataset.rel === rel) { old.remove(); inspireOpen.delete(id); return; }
  if (old) old.remove();
  const box = document.createElement('div'); box.className = 'inspbox'; box.dataset.rel = rel; box.innerHTML = '<span class="meta">asking INSPIRE…</span>';
  art.querySelector('.acts').after(box);
  try { box.innerHTML = inspList(await api('/api/inspire/related?' + new URLSearchParams({ id, rel }))); inspireOpen.set(id, { rel, html: box.innerHTML }); }
  catch (e) { box.innerHTML = `<div class="row thhead"><span class="warn">${esc(e.message)}</span><span class="grow"></span><button class="link" data-a="insp-close">close</button></div>`; }
}
function restoreInspire() {
  for (const [id, o] of inspireOpen) {
    const art = shownArticles().find(a => a.dataset.id === id);
    if (art && !art.querySelector('.inspbox')) { const box = document.createElement('div'); box.className = 'inspbox'; box.dataset.rel = o.rel; box.innerHTML = o.html; art.querySelector('.acts').after(box); }
  }
}

/* ------------------------------------------------------------ keyboard: j/k move a highlight, the rest acts on it */

function shownArticles() { return [...document.querySelectorAll('#list article[data-id]')]; }
const itemFold = new Map();  // item id → 'folded' | 'unfolded': this item's own fold, over the global compact mode
try { Object.entries(JSON.parse(localStorage.getItem('itemfold') || '{}')).forEach(([k, v]) => itemFold.set(k, v)); } catch (e) { /* ignore */ }
function saveItemFold() { try { localStorage.setItem('itemfold', JSON.stringify(Object.fromEntries(itemFold))); } catch (e) { /* ignore */ } }
function isFolded(art) { return art.classList.contains('folded') || (document.body.classList.contains('compact') && !art.classList.contains('unfolded')); }
function toggleFold(art) {
  const id = art.dataset.id, folded = isFolded(art), compact = document.body.classList.contains('compact');
  const next = folded ? (compact ? 'unfolded' : null) : (compact ? null : 'folded');  // back to the default when it matches
  if (next) itemFold.set(id, next); else itemFold.delete(id);
  saveItemFold();
  art.classList.toggle('folded', next === 'folded'); art.classList.toggle('unfolded', next === 'unfolded');
  const b = art.querySelector('button.foldbtn'); if (b) b.textContent = isFolded(art) ? '▸' : '▾';
}
function setCompact(on) {
  const was = document.body.classList.contains('compact');
  document.body.classList.toggle('compact', on);
  if (was !== on && typeof data !== 'undefined' && data) render();
  try { localStorage.setItem('compact', on ? '1' : '0'); } catch (e) { /* ignore */ }
}
// x: fold the current item (text clamped, abstract hidden, thread boxes closed), or unfold it when it is folded
function foldCur(art) {
  const open = art.querySelector('.tweet.open, .desc.open, .abs:not([hidden]), .twthread, .thread');
  if (open) {
    art.querySelectorAll('.tweet.open, .desc.open').forEach(t => { t.classList.remove('open'); const m = art.querySelector('button.more'); if (m) m.textContent = 'more'; });
    const abs = art.querySelector('.abs'); if (abs && !abs.hidden) art.querySelector('[data-a=abs]')?.click();
    art.querySelectorAll('.twthread, .thread').forEach(t => { if (t.classList.contains('twthread')) twOpen.delete(art.dataset.id); t.remove(); });
  } else {
    art.querySelector('button.more')?.click();
    const abs = art.querySelector('.abs'); if (abs && abs.hidden) art.querySelector('[data-a=abs]')?.click();
  }
}
function oneOpen() { return view === 'friends' ? !!frOpen && frOpen[0] === 'r' : view === 'library' ? !!savedItems[libOpen] : view === 'feed' && !ytResults && !axResults && openE && !openE.sheet; }
function curArticle() { if (oneOpen()) return $('#list article'); return curId ? shownArticles().find(a => a.dataset.id === curId) || null : null; }
function setCur(art) {
  document.querySelectorAll('article.cur').forEach(a => a.classList.remove('cur'));
  curId = art ? art.dataset.id : null; curIndex = art ? shownArticles().indexOf(art) : -1;
  if (art) { art.classList.add('cur'); art.scrollIntoView({ block: 'nearest' }); }
}
const piles = () => view === 'feed' || view === 'library' || view === 'following';  // where the page to the right can hold several things to go through
function moveCur(d) {
  if (oneOpen() || !piles()) { step(d); return; }
  const arts = shownArticles(); if (!arts.length) { if (view === 'feed') stepEntry(d); return; }
  let n = arts.findIndex(a => a.dataset.id === curId);
  if (n < 0) n = curIndex >= 0 ? Math.min(curIndex, arts.length - 1) - (d > 0 ? 1 : 0) : (d > 0 ? -1 : arts.length);  // the item went away (marked seen and hidden): carry on from its place
  if (view === 'feed' && !ytResults && !axResults && (n + d < 0 || n + d >= arts.length)) { stepEntry(d); return; }  // out of this sheet
  setCur(arts[Math.max(0, Math.min(arts.length - 1, n + d))]);
}
function restoreCur() {  // after a re-render: the same item, or the one now at its place
  if (!curId) return;
  const art = curArticle();
  if (art && !oneOpen()) art.classList.add('cur');
}
function searchField() { return view === 'feed' ? $('#feedsearch') : view === 'library' ? $('#libsearch') : view === 'talk' ? $('#talkq') : view === 'messages' ? $('#msgq') : view === 'following' ? $('#subfilter') : view === 'friends' ? $('#frq') : $('#setq'); }
function toggleHelp(on) { const h = $('#help'); h.hidden = on === undefined ? !h.hidden : !on; }

/* ------------------------------------------------------------ arXiv search */

async function searchArxiv() {
  const q = $('#ax_q').value.trim(), author = $('#ax_author').value.trim(), from = $('#ax_from').value, to = $('#ax_to').value, sort = $('#ax_sort').value;
  if (!q && !author && !from && !to) return;
  $('#list').innerHTML = '<div class="empty">Asking arXiv…</div>'; readSig = readKey = '';
  try {
    axResults = await api('/api/arxiv/search?' + new URLSearchParams({ q, author, from, to, sort }));
    axResults.forEach(r => { r.tags = []; });
    render();
  } catch (e) { axResults = null; render(); toast(e.message, 5000); }
}

/* ------------------------------------------------------------ library: what you kept, and why you kept it */

let libOpen = null, libRows = [];  // what the reader holds: an item's id, or '+music'
const keptItems = () => Object.values(savedItems).filter(i => i.title).sort((a, b) => (b.saved_at || 0) - (a.saved_at || 0));
// one line of text: a formula keeps its letters and loses its markup
const noTex = s => untex(s).replace(/\$([^$]*)\$/g, (_, m) => m.replace(/\\(?:mathrm|mathcal|mathbb|mathbf|mathfrak|text|rm|bf|,|;|!)\b ?/g, '').replace(/[{}\\]/g, ''));
const plainTitle = i => i.kind === 'arxiv' ? noTex(i.title) : i.kind === 'yt' ? calm(i.title) : i.kind === 'tw' ? String(i.title || '').replace(/^R(T by|to) @\w+: /, '') : i.title;
function thumbOf(i) {
  const src = i.kind === 'yt' ? '/thumb/' + esc(i.id) : i.thumb ? '/img?u=' + encodeURIComponent(i.thumb) : '';
  return src && !data.settings.hide_thumbnails ? `<img loading="lazy" src="${src}" alt="">` : i.kind === 'tw' ? face(i.author) : ic(i.kind === 'playlist' ? 'album' : i.kind);
}
function keptWhen(ts) {
  const days = (Date.now() / 1000 - ts) / 86400;
  return days < 7 ? 'This week' : days < 31 ? 'This month' : cap(new Date(ts * 1000).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }));
}
function keptRow(i) {
  const t = i.tags_mine || [], by = i.kind === 'arxiv' ? (i.authors || []).slice(0, 3).map(untex).join(', ') : writer(i);
  return `<button class="it${i.note ? ' noted' : ''}" data-kept="${esc(i.id)}" data-kind="${esc(i.kind)}"><span class="th${i.kind === 'album' || i.music ? ' sq' : ''}">${thumbOf(i)}</span><b>${esc(plainTitle(i))}</b><small>${esc(i.note || by)}</small><span class="r">${t.length ? `<span class="tg">${esc(t[0])}${t.length > 1 ? ' +' + (t.length - 1) : ''}</span>` : ''}</span></button>`;
}
function drawLibIndex() {
  const all = keptItems(), counts = {}, tags = {}, q = $('#libsearch').value.trim().toLowerCase();
  all.forEach(i => { counts[i.kind] = (counts[i.kind] || 0) + 1; (i.tags_mine || []).forEach(t => { tags[t] = (tags[t] || 0) + 1; }); });
  if (libKind !== 'all' && !counts[libKind]) libKind = 'all';
  if (libTag && !tags[libTag]) libTag = null;
  $('#libchips').innerHTML = ['all', 'yt', 'tw', 'rss', 'arxiv', 'ig', 'playlist', 'album'].filter(k => k === 'all' || counts[k]).map(k => `<button data-libf="${k}" data-kind="${k}" class="${k === libKind ? 'on' : ''}" aria-pressed="${k === libKind}"><b>${k === 'all' ? all.length : counts[k]}</b>${k === 'all' ? 'All' : cap(KIND_LABEL[k])}</button>`).join('');
  const T = $('#libtagsel'); T.hidden = !Object.keys(tags).length;
  T.innerHTML = '<option value="">All my tags</option>' + Object.keys(tags).sort((a, b) => a.localeCompare(b)).map(t => `<option value="${esc(t)}" ${t === libTag ? 'selected' : ''}>${esc(t)} (${tags[t]})</option>`).join('');
  libRows = all.filter(i => (libKind === 'all' || i.kind === libKind) && (!libTag || (i.tags_mine || []).includes(libTag))
    && (!q || [i.title, i.author, i.desc, i.note, ...(i.authors || []), ...(i.tags_mine || [])].some(x => (x || '').toLowerCase().includes(q))));
  let h = '', g = null;
  for (const i of libRows) { const w = keptWhen(i.saved_at || 0); if (w !== g) h += `<h4><span>${esc(g = w)}</span></h4>`; h += keptRow(i); }
  paintIndex('#libindex', h || `<div class="empty">${all.length ? 'Nothing you kept matches.' : 'Nothing kept yet. Press Save, or <b>s</b>, on anything in the feed.'}</div>`);
}
function renderLibrary() {
  drawLibIndex();
  if (libOpen !== '+music' && !libRows.some(i => i.id === libOpen)) libOpen = libRows.length ? libRows[0].id : null;
  markCurrent(); drawReader();
}
function openKept(id) {
  captureDrafts(); libOpen = id; curId = id === '+music' ? null : id;
  document.body.classList.add('reading'); markCurrent(true); drawReader();
  const i = savedItems[id];
  if (i && (i.kind === 'album' || i.kind === 'playlist') && !contentsOpen.has(id)) setTimeout(() => {  // an album opens with its songs, unless you were only passing by
    const a = view === 'library' && libOpen === id && $('#list article'), b = a && a.querySelector('[data-a=contents]'); if (b && !b.disabled && !contentsOpen.has(id)) toggleContents(a, b);
  }, 350);
}
// Your words on something, over a saved item or a source: why it is there, and your tags.
function keepBlock(note, hint, tags, known, extra) {
  return `<label class="why">${ic('pen')}<input id="why" value="${esc(note || '')}" placeholder="${hint}" aria-label="${hint}" autocomplete="off" maxlength="2000"></label>
    <span class="tagset">${tags.map(t => `<button data-untag="${esc(t)}" title="Remove this tag" aria-label="Remove the tag ${esc(t)}">${esc(t)}${ic('close')}</button>`).join('')}<input id="tagin" list="knowntags" placeholder="Add a tag" aria-label="Add a tag" autocomplete="off"><datalist id="knowntags">${[...new Set(known)].filter(t => !tags.includes(t)).sort().map(t => `<option value="${esc(t)}">`).join('')}</datalist></span>${extra}`;
}
function libView() {
  const head = (t, s) => `<h1>${t}</h1><p class="sub">${s}</p>`;
  if (libOpen === '+music') {
    const r = musicResults;
    return { key: '+music', kind: 'music', music: true, tiles: true, after: '', head: head('Find music', 'Albums and playlists from YouTube Music. They play whole, in your player.'),
      rows: !r ? [] : r.length ? r.map(tile) : ['<div class="empty">YouTube Music found nothing for that.</div>'] };
  }
  const i = savedItems[libOpen]; if (!i) return null;
  const next = libRows[libRows.findIndex(x => x.id === i.id) + 1], single = i.kind === 'yt' || i.kind === 'rss';
  return { key: i.id, kind: i.kind, one: true, lone: !single, head: '', rows: [single ? readArticle(i) : loneArticle(i)], after: next ? goNext(plainTitle(next)) : '',
    mine: keepBlock(i.note, 'Why did you keep this?', i.tags_mine || [], keptItems().flatMap(x => x.tags_mine || []), `<small>Kept ${esc(dateStr(i.saved_at || 0))}</small>`) };
}
const goNext = title => `<button class="go" data-step="1"><small>Next</small><b>${esc(cutText(title, 140))}</b>${ic('right')}</button>`;
// a post from X, a paper, a reel or an album by itself: the same card as in a list, drawn large and never folded or dimmed
const loneArticle = i => article(i).replace(/^<article class="([^"]*)"/, (_, c) => `<article class="${c.split(' ').filter(x => !['seen', 'folded', 'unfolded'].includes(x)).join(' ')} lone unfolded"`).replace('class="abs" hidden', 'class="abs"');
// a video of a channel, an album or a playlist, in a grid
function tile(i) {
  const list = i.kind === 'album' || i.kind === 'playlist', sv = saved.has(i.id), sn = !list && seen.has(i.id), b = (a, label, icon, on) => `<button data-a="${a}"${on === undefined ? '' : ` aria-pressed="${on}"`} title="${label}" aria-label="${label}">${ic(icon || a)}</button>`;
  const src = i.kind === 'yt' ? '/thumb/' + esc(i.id) : i.thumb ? '/img?u=' + encodeURIComponent(i.thumb) : '', pic = src && !data.settings.hide_thumbnails, mark = i.kind === 'yt' ? i.dur != null && clock(i.dur) : i.count;
  return `<article class="tile unfolded ${i.kind}${i.kind === 'album' || i.music ? ' square' : ''}${pic ? '' : ' bare'}${sn ? ' seen' : ''}" data-id="${esc(i.id)}"><div>
    <button class="cover" data-a="${list ? 'playlist' : 'play'}" aria-label="Play ${esc(i.title)}">${pic ? `<img loading="lazy" src="${src}" alt="">` : ''}<span${mark ? '' : ' class="only"'}>${ic('play')}${mark || ''}</span></button>
    <p class="t">${esc(i.kind === 'yt' ? calm(i.title) : i.title)}</p><div class="by">${list ? [i.author, i.kind === 'album' ? i.year : ''].filter(Boolean).map(esc).join(', ') : agoS(i.ts) + ' ago'}</div>
    <div class="acts">${list ? `<button data-a="contents">${contentsOpen.has(i.id) ? 'Close the list' : "What's in it"}</button>` : ''}${b('save', 'Save', 'save', sv)}${list ? '' : b('seen', 'Mark seen', 'seen', sn) + b('dl', 'Download')}${b('share', 'Share')}${b('copy', 'Copy link')}</div>
    ${list ? `<div class="contents">${contentsOpen.get(i.id) || ''}</div>` : ''}${discLine(i)}</div></article>`;
}
async function searchMusic() {
  const q = $('#musicq').value.trim(); if (!q) return;
  $('#list').innerHTML = '<div class="empty">Asking YouTube Music…</div>'; readSig = '';
  try { const what = $('#musicwhat').value, r = await api('/api/ytm/search?' + new URLSearchParams({ q, what })); r.q = q; r.what = what; musicResults = r; }
  catch (e) { musicResults = null; toast(e.message, 5000); }
  if (view === 'library' && libOpen === '+music') drawReader();
}
const libTimers = {}, libPatch = {};
function queueLibUpdate(id, patch) {  // what you type is on the page at once, and on disk half a second later
  const it = savedItems[id]; if (!it) return;
  if ('note' in patch) it.note = patch.note; if ('tags' in patch) it.tags_mine = patch.tags;
  libPatch[id] = { ...libPatch[id], ...patch };
  clearTimeout(libTimers[id]);
  libTimers[id] = setTimeout(async () => {
    const p = libPatch[id]; delete libPatch[id];
    try { await api('/api/mark', { id, field: 'saved', on: true, patch: p }); } catch (e) { toast('could not save: ' + e.message); }
  }, 500);
}
function unkeep(id) {  // out of the library, with your note and tags; Undo brings all of it back
  const rec = savedItems[id], n = libRows.findIndex(i => i.id === id); if (!rec) return;
  clearTimeout(libTimers[id]); delete libPatch[id];
  saved.delete(id); delete savedItems[id];
  if (libOpen === id) libOpen = (libRows[n + 1] || libRows[n - 1] || {}).id || null;
  render();
  const put = (on, item) => api('/api/mark', { id, field: 'saved', on, item }).catch(e => toast('could not save: ' + e.message)), gone = put(false);
  toast('Out of your library', 7000, async () => { savedItems[id] = rec; saved.add(id); libOpen = id; render(); await gone; put(true, rec); });
}

/* ------------------------------------------------------------ settings */

// Every page is a list of fields, so they can all be searched, and each one says in the list how it stands. A field
// is kept when you leave it: there is no save button. Values come from the server (data.settings, and what Claude and
// Instagram say when asked); `put` knows where each one goes back.
let setOpen = 'feed', setHit = '', setRows = [], igSt = null, claudeSt = null, zSaid = '', setSaving = Promise.resolve();
const val = k => {
  const s = data.settings, z = s.zulip || {}, b = (claudeSt || {}).briefing || {};
  if (k === 'theme' || k === 'tone') { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  if (k === 'z_key') return z.api_key_set;
  if (k === 'github_token') return (s.update || {}).token_set;
  if (k === 'z_extra') return (z.extra_streams || []).join(', ');
  if (/^z_s_/.test(k)) return (z.streams_set || {})[k.slice(4)] || '';
  if (k[1] === '_' && k[0] === 'z') return z[k.slice(2)] || '';
  if (k.startsWith('br_')) return b[k.slice(3)];
  return s[k];
};
function put(k, v) {  // one value, where it belongs; resolves once the server has it
  const go = async () => {
    if (k.startsWith('br_')) { claudeSt = await api('/api/claude/briefing', { [k.slice(3)]: v }); return; }
    let patch = { [k]: v };
    if (k[0] === 'z' && k[1] === '_') {
      const n = k.slice(2), z = data.settings.zulip || {};
      patch = { zulip: n === 'key' ? { api_key: v } : n === 'extra' ? { extra_streams: v } : n.startsWith('s_') ? { streams: { ...z.streams_set, [n.slice(2)]: v } } : { [n]: v } };
    }
    data.settings = await api('/api/settings', patch);
    zSaid = ''; if (k === 'z_site' || k === 'z_email' || k === 'z_key') forgetGroup(); else if (k[0] === 'z') { talkAll = null; frCode = ''; }
    if (k === 'z_invite' || k === 'z_organizer') frCode = (await api('/api/zulip/setup_code')).code;
  };
  const p = setSaving.then(go);
  setSaving = p.catch(e => { toast('Could not keep it: ' + e.message, 6000); });
  return p.then(() => { if (!k.startsWith('br_')) load(true); else if (view === 'settings') render(); return true; }, () => { load(); if (k.startsWith('br_')) askClaude(); return false; });  // what did not go through is shown as it really is
}
const dayOf = t => t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'long' }) : '';
const igOut = ig => !!(ig.on && ig.expires && ig.expires * 1000 < Date.now());  // the token ran out while feedel was closed
const exeName = p => String(p || '').split(/[\\/]/).pop().replace(/\.exe$/i, '');

function setPages() {
  const s = data.settings, z = s.zulip || {}, ig = { ...s.instagram, ...igSt }, c = claudeSt || {}, br = c.briefing || {}, u = s.update || {}, words = s.block_words || [], run = c.last_run, skip = c.skipped && (!run || c.skipped.at > run.at) ? c.skipped : null;
  const T = (k, label, hint, o) => ({ t: 'on', k, label, hint, ...o }), X = (k, label, hint, ph, o) => ({ t: 'text', k, label, hint, ph, ...o }), N = (k, label, unit, hint) => ({ t: 'num', k, label, unit, hint }), A = (k, label, hint, ph) => ({ t: 'area', k, label, hint, ph }), C = (k, label, opts, hint, o) => ({ t: 'pick', k, label, opts, hint, ...o }), K = (k, label, hint) => ({ t: 'key', k, label, hint }), H = (label, html, o) => ({ t: 'html', label, html, ...o }), sec = label => ({ t: 'sec', label });
  const btn = (a, t) => `<button class="soft" data-do="${a}">${t}</button>`, cmd = t => `<div class="cmd"><code>${esc(t)}</code><button class="soft" data-copy="${esc(t)}">Copy</button></div>`, sharing = z.stream || 'feedel', zOn = inGroup();
  const add = 'claude mcp add --transport http feedel ' + (c.mcp_url || location.origin + '/mcp'), libs = s.window_libs_missing || [], igBad = igOut(ig) || ig.error;
  return [
    { g: 'Reading', id: 'feed', icon: 'feed', title: 'What the feed shows', now: [s.hide_shorts && 'no Shorts', s.calm_titles && 'calm titles', words.length && plural(words.length, 'hidden phrase')].filter(Boolean).join(', ') || 'everything', top: previewTitles, f: [
      T('calm_titles', 'Calm titles', 'No shouting, and one “!” at most.'), T('hide_thumbnails', 'Hide thumbnails'), T('hide_seen', 'Hide what I have already seen'), T('hide_shorts', 'Hide Shorts', 'One you open yourself still shows.'),
      N('min_minutes', 'Skip videos shorter than', 'min', 'Each channel can have its own, in Following.'), N('max_per_channel', 'At most, per source', 'items', '0 means no limit.'),
      H('Hide titles that contain', `<span class="tagset">${words.map(w => `<button data-unword="${esc(w)}" title="Remove it" aria-label="Remove ${esc(w)}">${esc(w)}${ic('close')}</button>`).join('')}<input id="wordin" placeholder="Add a phrase" aria-label="A phrase to hide" autocomplete="off"></span>`, { hint: 'A word, a phrase, or /a regex/.' }),
      T('tw_on_demand', 'Fetch X only when I refresh', 'The public mirrors ban an address that asks too often.')] },
    { g: 'Reading', id: 'look', icon: 'pen', title: 'Look', now: `${{ light: 'light', dark: 'dark' }[val('theme')] || 'as your system'}, ${val('tone') === 'soft' ? 'soft' : 'full'} colour`, f: [
      C('theme', 'Theme', [['', 'System'], ['light', 'Light'], ['dark', 'Dark']]), C('tone', 'Colour behind what you read', [['', 'Full'], ['soft', 'Soft']], 'The yellow of posts, the lilac of papers, the mint of Claude’s notes.')] },
    { g: 'Reading', id: 'links', icon: 'copy', title: 'Links and window', now: [s.watch_clipboard ? 'watching the clipboard' : 'not watching the clipboard', s.window && 'own window'].filter(Boolean).join(', '), f: [
      T('watch_clipboard', 'Watch the clipboard', 'Links you copy, from WhatsApp, mail or anywhere, land in your inbox.'), T('clipboard_any', 'Any page, not only what feedel shows', 'Without this: YouTube, X, arXiv, Instagram and newsletters.', { need: 'watch_clipboard' }),
      T('window', 'Open in its own window', libs.length ? 'It needs pip install pywebview pystray pillow.' : 'Closing it hides it in the tray.' + (s.in_window ? '' : ' From the next start.')),
      X('fallback_browser', 'Browser for everything else', 'Where links go that feedel cannot show.', s.fallback_browser_auto ? 'Automatic: ' + exeName(s.fallback_browser_auto) : 'None found'),
      H('Open links with feedel', `<p>On Windows, run this once. Then pick feedel as web browser under Settings, Apps, Default apps.</p>${cmd('feedel --register-handler')}`)] },
    { g: 'Connections', id: 'youtube', icon: 'yt', kind: 'yt', title: 'YouTube', now: s.yt_cookies ? 'session imported' : 'no session, and none needed so far', f: [
      H('Your browser’s session', `<p>${s.yt_cookies ? 'Playing and downloading use it.' : 'Only needed if YouTube refuses to play with “confirm you’re not a bot”.'}${s.cookie_browser ? ` It is read from ${esc(s.cookie_browser)}.` : ''}</p>${btn('ytcookies', s.yt_cookies ? 'Import again' : 'Import from my browser')}`),
      H('Subscriptions', '<p>Bringing your channels and keeping them in step is in Following.</p><button class="soft" data-gofollow>Go to Following</button>')] },
    { g: 'Connections', id: 'zulip', icon: 'talk', title: 'Zulip', now: zOn ? 'on ' + z.site.replace(/^https?:\/\//, '') : 'not connected', sub: 'Where the conversation with your friends lives. What you share is posted there, as you. Invitations and codes are in Friends.', f: [
      X('z_site', 'Site', '', 'yourgroup.zulipchat.com'), X('z_email', 'Your e-mail', '', 'you@example.com'), K('z_key', 'API key', 'In Zulip: settings, account and privacy, API key.'), H('', `${btn('ztest', 'Test the connection')}<span class="meta" id="ztest">${esc(zSaid)}</span>`),
      sec('Where things go'), X('z_stream', 'What you share', '', 'feedel'), X('z_recs_stream', 'Recommendations', '', 'recommendations'), X('z_s_yt', 'Videos', 'Empty: with the rest.', sharing), X('z_s_tw', 'Tweets', '', sharing), X('z_s_rss', 'Posts', '', sharing), X('z_s_arxiv', 'Papers', '', sharing), X('z_extra', 'Also show in Talk', 'Other streams, separated by commas.', 'general, reading-group')] },
    { g: 'Connections', id: 'instagram', icon: 'ig', title: 'Instagram', now: igOut(ig) ? 'the token ran out' : ig.on ? '@' + ig.username : 'not connected', bad: ig.on && igBad, f: [
      H('Direct messages', ig.on ? `${igOut(ig) ? `<p class="alert"><b>The token ran out on ${esc(dayOf(ig.expires * 1000))}.</b> feedel renews it while it is running; this time it could not. Generate another one in Meta’s dashboard and paste it below.</p>` : `<p>Connected as <b>@${esc(ig.username)}</b>${ig.expires ? ` until ${esc(dayOf(ig.expires * 1000))}. It renews itself while you use it` : ''}.</p>`}${ig.error && !igOut(ig) ? `<p class="alert"><b>The last check failed.</b> ${esc(cutText(ig.error, 400))}</p>` : ''}${ig.account_type === 'PERSONAL' ? '<p class="alert"><b>Your account is a personal one.</b> Meta hands messages only to professional accounts: switch it to Creator in Instagram, then generate the token again.</p>' : ig.empty && !igBad ? '<p class="alert"><b>Meta answers, but lists no conversation.</b> Publish the Meta app, and check that Instagram allows access to messages: steps 2 and 3 below.</p>' : ''}${btn('igoff', 'Disconnect')}` : '<p>Into Messages, through Meta’s official API. It needs a token, once; getting it takes about twenty minutes.</p>'),
      H(ig.on ? 'Replace the token' : 'Access token', '<form id="igform" class="row"><input id="igtoken" type="password" placeholder="Paste it here" aria-label="Access token" autocomplete="off"><button class="soft">Connect</button></form>', { hint: 'From Meta’s app dashboard.' }),
      H('', `<details><summary>How to get the token</summary><ol><li><b>Make your account professional.</b> In the Instagram app: Settings, Account type and tools, Switch to professional account, <i>Creator</i>. It is free and can be undone.</li><li><b>Let tools read your messages.</b> Settings, Messages and story replies, Message controls, Connected tools, <i>Allow access to messages</i>.</li><li><b>Create a Meta app</b> at <a href="https://developers.facebook.com/apps/" target="_blank" rel="noopener">developers.facebook.com/apps</a>, with “Manage messaging and content on Instagram” (or “Other”, then <i>Business</i>). Under App settings, Basic, give it a privacy policy address (<a href="https://github.com/nyazbek/feedel/blob/main/PRIVACY.md" target="_blank" rel="noopener">feedel’s own</a> will do), and press <i>Publish</i>. Nobody reviews it, but unpublished it lists only its testers’ conversations.</li><li><b>Add your account</b> under “API setup with Instagram login”, and accept the tester invitation at <a href="https://www.instagram.com/accounts/manage_access/" target="_blank" rel="noopener">instagram.com/accounts/manage_access</a>.</li><li><b>Generate the token</b> with <code>instagram_business_basic</code> and <code>instagram_business_manage_messages</code>, and paste it above. It lasts 60 days, and renews itself while feedel is in use.</li></ol><p>Meta hands over the last 20 messages of each conversation, and lets you answer within a day of their last one.</p></details>`),
      H('Reels', `<p>${ig.cookies ? 'Your browser’s session is imported, so reels keep opening.' : 'Instagram opens a few, then asks you to sign in. With your browser’s session they keep working.'} Sign in to instagram.com there, and close the browser completely before importing${ig.browser ? ` (it is read from ${esc(ig.browser)})` : ''}. feedel keeps only Instagram’s cookies.</p>${btn('igcookies', ig.cookies ? 'Import again' : 'Import from my browser')}`)] },
    { g: 'Claude', id: 'claude', icon: 'claude', kind: 'claude', title: 'Claude Code', now: !claudeSt ? 'asking…' : c.mcp_installed ? 'connected' : c.cli ? 'not connected' : 'not installed here', f: [
      H('Connection', `<p>${c.mcp_installed ? 'Claude Code can read your feed, your library and your friends’ discussions, and leave you notes in Messages.' : 'Connect it and Claude can read your feed, your library and your friends’ discussions, and leave you notes in Messages.'}</p>${claudeSt && !c.cli ? '<p class="alert"><b>Claude Code is not installed on this computer.</b> Connecting still writes it down for when it is.</p>' : ''}${c.mcp_other_url ? `<p class="alert"><b>It is registered with another address</b>, ${esc(c.mcp_other_url)}. Connect again to point it here.</p>` : ''}${btn('clon', c.mcp_installed ? 'Connect again' : 'Connect')}${c.mcp_installed ? '<button class="link" data-do="cloff">Disconnect</button>' : ''}`),
      H('By hand', cmd(add))] },
    { g: 'Claude', id: 'briefing', icon: 'messages', kind: 'claude', title: 'Daily briefing', now: !claudeSt ? 'asking…' : br.on ? `${br.days === 'weekdays' ? 'weekdays' : 'every day'} at ${br.time}` : 'off', bad: br.on && ((run && !run.ok) || skip), sub: 'A note with the few things worth your time, papers from your area, open discussions, and the tasks you left.', f: [
      T('br_on', 'Write me a briefing', 'feedel asks Claude Code for it, which must be logged in once with “claude login”.'), { t: 'time', k: 'br_time', label: 'At', need: 'br_on' }, C('br_days', 'On', [['daily', 'Every day'], ['weekdays', 'Weekdays']], '', { need: 'br_on' }),
      H('', `${run ? `<p${run.ok ? '' : ' class="alert"'}>${run.ok ? `The last one was written ${agoS(run.at)} ago.` : `<b>The last one failed</b>, ${agoS(run.at)} ago. ${esc(cutText(run.output || '', 300))}`}</p>` : ''}${skip ? `<p class="alert"><b>It was skipped</b>, ${agoS(skip.at)} ago. ${esc(skip.why)}</p>` : ''}${btn('brrun', 'Write one now')}<button class="link" data-do="brtask">${c.task_file ? 'Update it in Claude Code’s schedule' : 'Also add it to Claude Code’s schedule'}</button>`),
      sec('What Claude should know'), X('br_name', 'Your name', '', 'How Claude should call you'), X('br_language', 'Language', '', 'Spanish (rioplatense, vos)'), A('br_profile', 'What you work on', 'Papers and posts are picked only from here: topics in, topics out, authors to always include.', 'T-duality, double field theory… Out: cosmology. Always: Hohm, Zwiebach'), A('br_extra', 'Anything else', '', 'Optional'),
      H('', `<details id="brprompt"><summary>See what Claude is asked</summary><pre>Reading it…</pre></details>`)] },
    { g: 'feedel', id: 'updates', icon: 'refresh', title: 'Updates', now: u.available ? u.ready ? 'a new version is ready' : 'there is a new version' : u.error ? 'could not check' : u.checked ? 'up to date' : 'not checked yet', fresh: u.available, f: [
      H('This copy', `<p>Build <code>${esc((u.local || {}).short || 'unknown')}</code>${(u.local || {}).date ? ', from ' + esc(dayOf(u.local.date)) : ''}. ${u.available ? u.ready ? 'A newer one is downloaded; it goes in at the next start.' : 'There is a newer one.' : u.mode === 'none' ? 'This copy cannot update itself.' : u.checked && !u.error ? 'It is the latest.' : ''}</p>${u.error ? `<p class="alert">${esc(u.error)}</p>` : ''}${u.available && u.mode !== 'none' ? btn('updgo', u.ready ? 'Restart with it' : 'Get it and restart') : btn('updcheck', 'Check now')}`),
      T('auto_update', 'Fetch new versions by itself', 'They go in at the next start.'), K('github_token', 'GitHub token', 'Only if the repository is private (fine-grained, Contents: read).'), H('Close it', `<p>Stops feedel completely, not only the window.</p>${btn('quit', 'Quit feedel')}`)] },
  ];
}
function previewTitles() {  // two of your own videos, as these settings leave them
  const v = data.items.filter(i => i.kind === 'yt' && !i.short), was = data.settings.calm_titles; data.settings.calm_titles = true;
  const loud = v.find(i => calm(i.title) !== i.title); data.settings.calm_titles = was;
  return `<div class="pvs">${[loud, v.find(i => i !== loud)].filter(Boolean).map(i => `<div class="pv" data-kind="yt">${data.settings.hide_thumbnails ? '' : `<span class="th">${thumbOf(i)}</span>`}<div><b>${esc(calm(i.title))}</b><small>${esc(i.author)}</small></div></div>`).join('')}</div>`;
}
function drawSetIndex() {
  const q = $('#setq').value.trim().toLowerCase(), pages = setPages(); let h = '', g = null; setRows = [];
  const row = (key, p, title, sub, right) => { setRows.push(key); return `<button class="it who" data-page="${esc(key)}"${p.kind ? ` data-kind="${p.kind}"` : ''}><span class="av ax" aria-hidden="true">${ic(p.icon)}</span><b>${esc(title)}</b><small>${esc(sub)}</small><span class="r">${right || ''}</span></button>`; };
  const mark = p => p.bad ? '<span class="warn">needs a look</span>' : p.fresh ? '<span class="nn">new</span>' : '';
  for (const p of pages) {
    if (!q) { if (p.g !== g) h += `<h4><span>${g = p.g}</span></h4>`; h += row(p.id, p, p.title, cap(p.now), mark(p)); continue; }
    if (p.title.toLowerCase().includes(q)) h += row(p.id, p, p.title, cap(p.now), mark(p));
    for (const f of p.f) if (f.label && f.t !== 'sec' && [f.label, f.hint, (f.html || '').replace(/<[^>]+>/g, ' ')].some(t => (t || '').toLowerCase().includes(q))) h += row(p.id + '#' + f.label, p, f.label, p.title, f.t === 'on' ? val(f.k) ? 'on' : 'off' : '');
  }
  paintIndex('#setindex', h || '<div class="empty">No setting is called that.</div>');
}
function setField(f) {
  if (f.t === 'sec') return `<h2 class="linked">${f.label}</h2>`;
  const v = val(f.k || ''), off = f.need && !val(f.need), cls = `fl${f.label && f.label === setHit ? ' hit' : ''}${off ? ' off' : ''}`, d = off ? ' disabled' : '', name = f.label ? `<span><b>${f.label}</b>${f.hint ? `<small>${f.hint}</small>` : ''}</span>` : '';
  if (f.t === 'on') return `<label class="${cls}">${name}<input type="checkbox" role="switch" class="tog" data-set="${f.k}"${v || (v === undefined && f.k === 'auto_update') ? ' checked' : ''}${d}></label>`;
  if (f.t === 'num') return `<label class="${cls}">${name}<span class="u"><input type="number" min="0" data-set="${f.k}" value="${v ?? 0}">${f.unit}</span></label>`;
  if (f.t === 'time') return `<label class="${cls}">${name}<input type="time" data-set="${f.k}" value="${esc(v || '08:00')}"${d}></label>`;
  if (f.t === 'pick') return `<div class="${cls}" role="group" aria-label="${f.label}">${name}<span class="seg">${f.opts.map(([k, t]) => `<button data-pick="${f.k}:${k}" aria-pressed="${(v || f.opts[0][0]) === k}"${d}>${t}</button>`).join('')}</span></div>`;
  if (f.t === 'area') return `<label class="${cls} tall">${name}<textarea rows="${f.hint ? 4 : 2}" data-set="${f.k}" placeholder="${esc(f.ph || '')}">${esc(v || '')}</textarea></label>`;
  if (f.t === 'key') return `<label class="${cls}">${name}<input type="password" data-set="${f.k}" data-secret placeholder="${v ? 'Saved. Type to replace it' : 'Paste it here'}" autocomplete="off"></label>`;
  if (f.t === 'text') return `<label class="${cls}">${name}<input data-set="${f.k}" value="${esc(v || '')}" placeholder="${esc(f.ph || '')}" autocomplete="off"></label>`;
  return `<div class="${cls} tall">${name}<div class="ht">${f.html}</div></div>`;
}
function setView() {
  const p = setPages().find(x => x.id === setOpen); if (!p) return null;
  return { key: p.id + (setHit ? '#' + setHit : ''), kind: p.kind === 'claude' ? 'claude' : 'src', after: '', head: `<h1>${p.title}</h1>${p.sub ? `<p class="sub">${p.sub}</p>` : ''}`, rows: [(p.top ? p.top() : '') + `<div class="set">${p.f.map(setField).join('')}</div>`] };
}
// leaving a field keeps it, and that may redraw the page while you are still pressing the next button: wait for the click
let pressing = false, held = false;
document.addEventListener('pointerdown', () => { pressing = true; }, true);
['pointerup', 'pointercancel'].forEach(t => document.addEventListener(t, () => setTimeout(() => { pressing = false; if (held) { held = false; render(); } }, 0), true));
function renderSettings() { if (pressing) { held = true; return; } drawSetIndex(); markCurrent(); drawReader(); }
async function askClaude() { try { claudeSt = await api('/api/claude/status'); } catch (e) { toast(e.message); } if (view === 'settings') render(); }
async function askInstagram() { try { igSt = await api('/api/ig/status'); } catch (e) { /* what the settings say will do */ } if (view === 'settings') render(); }
function openSet(key, keep) {
  const n = key.indexOf('#'); setOpen = n < 0 ? key : key.slice(0, n); setHit = n < 0 ? '' : key.slice(n + 1);
  if (!keep) { document.body.classList.add('reading'); try { localStorage.setItem('settingspage', setOpen); } catch (e) { /* ignore */ } }
  markCurrent(true); drawReader(); $('#list .hit')?.scrollIntoView({ block: 'center' });
}
function toSettings(page) { leave('settings', () => openSet(page)); askClaude(); askInstagram(); }
function setLook(k, v) { const R = document.documentElement; try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch (e) { /* only for now, then */ } if (k === 'theme') applyTheme(v); else if (v) R.dataset.tone = v; else delete R.dataset.tone; }
function addWord(text) {
  const w = text.trim(), l = data.settings.block_words || []; if (!w) return; $('#wordin').value = '';
  if (!l.includes(w)) {
    let hit = t => t.toLowerCase().includes(w.toLowerCase()); if (/^\/.+\/$/.test(w)) { try { const r = new RegExp(w.slice(1, -1), 'i'); hit = t => r.test(t); } catch (e) { toast('That regex does not parse: ' + e.message, 5000); return; } }
    const n = data.items.filter(i => hit(i.title || '')).length; data.settings.block_words = [...l, w]; put('block_words', data.settings.block_words); toast(n ? `Hides ${plural(n, 'thing')} in your feed now` : 'Nothing in your feed has it now');
  }
  $('#wordin').blur(); render(); $('#wordin').focus({ preventScroll: true });
}
async function setChange(x) {  // a field you left
  const k = x.dataset.set; let v = x.type === 'checkbox' ? x.checked : x.type === 'number' ? Math.max(0, Math.round(+x.value) || 0) : x.value.trim();
  if (x.dataset.secret !== undefined && !v) return;
  const s = data.settings; if (k in s && !(k[0] === 'z' && k[1] === '_')) s[k] = v; else if (k.startsWith('br_') && claudeSt) claudeSt.briefing[k.slice(3)] = v;
  if (x.type === 'checkbox') render();
  const ok = await put(k, v); if (!ok) return;
  if (x.dataset.secret !== undefined) x.value = '';
  if (x.type !== 'checkbox') toast('Kept', 1500);
}
async function setDo(b) {
  const a = b.dataset.do, was = b.textContent, wait = t => { b.disabled = true; b.textContent = t; };
  await setSaving;  // what you typed just before pressing it
  try {
    if (a === 'ztest') { wait('Testing…'); const r = await api('/api/zulip/test', {}); zSaid = `Connected as ${r.name}. Sharing to ${r.share_streams.join(', ')}.`; talkAll = null; }
    if (a === 'ytcookies' || a === 'igcookies') { wait('Importing…'); const yt = a === 'ytcookies', r = await api(yt ? '/api/yt/cookies' : '/api/ig/cookies', {}); toast(r.session ? `Session imported from ${r.browser}` : `Read from ${r.browser}, but you do not seem to be signed in there`, 6000); await load(); }
    if (a === 'igoff') { if (!confirm('Disconnect Instagram? To connect it again you will need a token.')) return; await api('/api/ig/disconnect', {}); igSt = null; await load(); }
    if (a === 'clon') { wait('Connecting…'); const r = await api('/api/claude/mcp', { on: true }); toast(r.installed ? 'Claude Code is connected' : 'Could not confirm it: ' + (r.note || ''), 5000); }
    if (a === 'cloff') { wait('Disconnecting…'); await api('/api/claude/mcp', { on: false }); toast('Disconnected'); }
    if (a === 'brrun') { await api('/api/claude/briefing/run', {}); toast('Claude is writing it. It takes a minute or two and lands in Messages', 6000); setTimeout(askClaude, 90000); }
    if (a === 'brtask') { const r = await api('/api/claude/briefing/task', {}); toast('Written to ' + r.path + '. Set its time under Scheduled, in Claude Code', 9000); }
    if (a === 'updcheck') { wait('Checking…'); data.settings.update = await api('/api/update?check=1'); showUpdate(data.settings.update); toast(data.settings.update.error ? 'Could not check' : data.settings.update.available ? 'There is a newer one' : 'This is the latest'); }
    if (a === 'updgo') { wait('Working…'); await applyUpdate(); }
    if (a === 'quit') { if (confirm('Stop feedel? The page will stop updating until you start it again.')) { await api('/api/quit', {}); document.body.innerHTML = '<div class="sheet nothing"><b>feedel stopped.</b><p>Start it again to continue.</p></div>'; } return; }
  } catch (e) { toast(e.message, 9000); }
  if (b.isConnected) { b.disabled = false; b.textContent = was; }
  if (a === 'igoff' || a === 'igcookies') await askInstagram(); else if (/^(cl|br)/.test(a)) await askClaude(); else if (view === 'settings') render();
}
async function showPrompt(box) { if (!box.open) return; try { box.querySelector('pre').textContent = await api('/api/claude/briefing/prompt'); } catch (e) { box.querySelector('pre').textContent = e.message; } }
async function connectInstagram() {
  const t = $('#igtoken'), b = $('#igform button'), token = t.value.trim(); if (!token) { t.focus(); return; }
  b.disabled = true; b.textContent = 'Asking Meta…';
  try { const r = await api('/api/ig/connect', { token }); t.value = ''; document.activeElement.blur(); toast(`Connected as @${r.username}${r.new ? `, with ${plural(r.new, 'new message')}` : ''}`, 5000); msgData = null; await load(); await askInstagram(); } catch (e) { toast(e.message, 9000); }
  if (b.isConnected) { b.disabled = false; b.textContent = 'Connect'; }
}

/* ------------------------------------------------------------ following: who, why, and the latest of each */

const HINTS = {
  yt: 'A name searches YouTube channels. An @handle, a channel id or a link is followed right away.',
  tw: 'A handle or an x.com link. X has no search here.',
  rss: 'Any site or feed link: Substack, blogs, newsletters.',
  arxiv: 'A category (math.PR, cs.LG, math for all of it), an author (au:Name Surname), or keywords to watch.',
};
const SITE = { yt: 'YouTube', tw: 'X', rss: 'Blog', arxiv: 'arXiv' };
let subOpen = null, subKind = 'all', subRows = [], subShown = [], subWide = new Set();  // subOpen: 'kind|id', '+add' or '+edit'
let src = null, srcErr = '', srcTimer = null, cameFrom = null;  // the open source as the server told it; where you were when you clicked its name
const subKey = s => s.kind + '|' + s.id;
const handleOf = s => s.kind === 'tw' ? '@' + s.id : s.kind === 'rss' ? (s.site || '').replace(/^https?:\/\//, '').replace(/\/$/, '') : s.kind === 'arxiv' ? ({ category: 'category', author: 'author', search: 'keywords' }[s.qtype] || '') : s.handle || '';
const nameOf = s => s.name || handleOf(s) || s.id;
const faceOf = s => s.kind === 'yt' && s.avatar ? `<img class="av" src="${subs && subs.some(x => x.kind === 'yt' && x.id === s.id) ? '/avatar/yt/' + esc(s.id) : '/img?u=' + encodeURIComponent(s.avatar)}" alt="" loading="lazy" data-name="${esc(nameOf(s))}">` : s.kind === 'arxiv' ? `<span class="av ax" aria-hidden="true">${ic('arxiv')}</span>` : face(nameOf(s));
const outage = s => /^no Nitter instance answered/.test(s.error || '');  // X itself is out of reach: nothing is wrong with this account
const myTags = () => (subs || []).flatMap(s => s.tags || []);

async function loadSubs() {
  try { subs = await api('/api/subs'); } catch (e) { toast(e.message); return; }
  if (view === 'following') render();
  loadUnfollowed();
}
async function loadUnfollowed() {
  let list; try { list = await api('/api/unfollowed'); } catch (e) { return; }
  $('#unfpanel').hidden = !list.length;
  $('#unfcount').textContent = list.length || '';
  $('#unf').innerHTML = list.map(u => `<div class="person">${face(u.name || u.ref)}
    <div><div class="nm">${esc(u.name || u.ref)}</div><div class="d">${esc(SITE[u.kind] || u.kind)}, unfollowed ${ago(u.removed)} ago</div></div>
    <div class="pacts"><button class="link" data-a="unf-follow" data-kind="${esc(u.kind)}" data-ref="${esc(u.ref)}" data-name="${esc(u.name || '')}">Follow again</button><button class="link" data-a="unf-forget" data-kind="${esc(u.kind)}" data-ref="${esc(u.ref)}">Forget</button></div></div>`).join('');
}

/* the list */
function subGroups() {  // [[title, sources]]; a source with several tags is under each of them
  const q = $('#subfilter').value.trim().toLowerCase(), by = $('#subsort').value, week = Date.now() / 1000 - 7 * 86400;
  const l = subs.filter(s => (subKind === 'all' || s.kind === subKind) && (!q || [s.name, s.handle, s.id, s.site, s.note, ...(s.tags || [])].some(x => (x || '').toLowerCase().includes(q))));
  const nm = (a, b) => nameOf(a).localeCompare(nameOf(b), undefined, { sensitivity: 'base' }), last = (a, b) => (b.last || 0) - (a.last || 0) || nm(a, b);
  subShown = l;
  const bad = l.filter(s => s.error && !outage(s)).sort(nm), ok = l.filter(s => !bad.includes(s)), out = [['Not answering', bad]];
  if (by === 'tag') {
    const g = {}; for (const s of ok) for (const t of (s.tags && s.tags.length ? s.tags : [''])) (g[t] = g[t] || []).push(s);
    out.push(...Object.keys(g).sort((a, b) => !a - !b || a.localeCompare(b)).map(t => [t || 'No tag', g[t].sort(nm)]));
  } else if (by === 'recent') {
    const on = ok.filter(s => !s.muted);
    out.push(['This week', on.filter(s => s.last >= week).sort(last)], ['Earlier', on.filter(s => s.last && s.last < week).sort(last)], ['Nothing lately', on.filter(s => !s.last).sort(nm)], ['Muted', ok.filter(s => s.muted).sort(nm)]);
  } else out.push(by === 'quiet' ? ['Quiet ones first', ok.sort((a, b) => (a.last || 0) - (b.last || 0) || nm(a, b))] : by === 'added' ? ['Recently added', ok.sort((a, b) => (b.added || 0) - (a.added || 0))] : ['By name', ok.sort(nm)]);
  return out.filter(g => g[1].length);
}
function subRow(s) {
  const sub = [subKind === 'all' ? SITE[s.kind] : handleOf(s) === nameOf(s) ? '' : handleOf(s), ...(s.tags || [])].filter(Boolean).join(', ');
  return `<button class="it who${s.muted ? ' off' : ''}" data-src="${esc(subKey(s))}" data-kind="${s.kind}">${faceOf(s)}<b>${esc(nameOf(s))}</b><small>${esc(s.note || sub)}</small><span class="r">${s.error && !outage(s) ? '<span class="warn">not answering</span>' : s.muted ? 'muted' : s.last ? agoS(s.last) : ''}</span></button>`;
}
const SOME = 40;  // of each group, until you ask for the rest
function drawSubIndex() {
  const n = {}; subs.forEach(s => { n[s.kind] = (n[s.kind] || 0) + 1; });
  $('#subchips').innerHTML = ['all', 'yt', 'tw', 'rss', 'arxiv'].map(k => `<button data-subf="${k}" data-kind="${k}" class="${k === subKind ? 'on' : ''}" aria-pressed="${k === subKind}"><b>${k === 'all' ? subs.length : n[k] || 0}</b>${k === 'all' ? 'All' : k === 'rss' ? 'Blogs' : SITE[k]}</button>`).join('');
  const groups = subGroups(), out = subShown.filter(outage).length, typed = $('#subfilter').value.trim(); subRows = [];
  let h = out > 5 ? `<p class="note1"><b>X is not answering right now</b>, for ${out} of these accounts. It is the service feedel reads it through, not them; they come back by themselves.</p>` : '';
  for (const [t, l] of groups) {
    const some = subWide.has(t) || l.length <= SOME + 5 ? l : l.slice(0, SOME);
    h += `<h4><span>${esc(cap(t))}</span><span class="n">${l.length}</span></h4>` + some.map(subRow).join(''); subRows.push(...some.map(subKey));
    if (some.length < l.length) h += `<button class="rest1" data-subwide="${esc(t)}">Show the other ${l.length - some.length}</button>`;
  }
  subRows = [...new Set(subRows)];
  if (!groups.length) h = subs.length ? `<div class="empty">Nobody you follow matches.${typed ? ` <button class="link" data-look="${esc(typed)}">Look for “${esc(cutText(typed, 30))}” to follow</button>` : ''}</div>` : '<div class="empty">You are not following anything yet.</div>';
  paintIndex('#subindex', h);
  $('#subcount').textContent = subShown.length === subs.length ? plural(subs.length, 'source') : `${subShown.length} of ${subs.length}`;
  $('#editmany').hidden = !subs.length;
}
function renderSubs() {
  if (!subs) { paintIndex('#subindex', '<div class="empty">Reading who you follow…</div>'); drawReader(); return; }
  drawSubIndex();
  if (!subOpen) {  // the first one that has something to show, without fetching anything for it
    const first = subs.length ? subRows.find(k => (subs.find(s => subKey(s) === k) || {}).last) : '+add';
    if (first) { subOpen = first; if (first !== '+add') fetchSource(first); }
  }
  markCurrent(); drawReader();
}

/* one source */
const splitKey = key => { const n = key.indexOf('|'); return [key.slice(0, n), key.slice(n + 1)]; };
function openSource(kind, id, slow) {  // slow: you are passing through with the arrows, and may not stop here
  cameFrom = view === 'following' ? null : { view, top: $('#scroll').scrollTop, reading: document.body.classList.contains('reading'), cur: curId };
  captureDrafts();
  view = 'following'; subOpen = kind + '|' + id; src = null; srcErr = ''; curId = null; curIndex = -1;
  location.hash = 'source/' + kind + '/' + encodeURIComponent(id);
  document.body.classList.add('reading');
  render(); markCurrent(true); if (!subs) loadSubs();
  clearTimeout(srcTimer); const key = subOpen; srcTimer = setTimeout(() => { if (subOpen === key) fetchSource(key); }, slow ? 350 : 0);
}
async function fetchSource(key) {
  const [kind, id] = splitKey(key);
  try { const r = await api('/api/source?' + new URLSearchParams({ kind, id })); if (subOpen !== key) return; subOpen = subKey(r.sub); src = r; srcErr = ''; }
  catch (e) { if (subOpen !== key) return; src = null; srcErr = e.message; }
  if (view === 'following') render();
}
function openSubPage(page) {  // '+add' or '+edit'
  captureDrafts(); cameFrom = null; subOpen = page; src = null; curId = null; location.hash = 'following';
  document.body.classList.add('reading'); markCurrent(); drawReader();
  if (page === '+add') { loadSync(); $('#addq').focus(); }
}
function leave(to, then) {  // to another section, with the way back to where you were
  const c = { view, top: $('#scroll').scrollTop, reading: document.body.classList.contains('reading'), cur: curId };
  captureDrafts(); view = to; location.hash = to; curId = null; render(); if (then) then(); cameFrom = c; $('#ract').innerHTML = readActs();
}
function goBack() {
  const c = cameFrom; cameFrom = null; if (!c) { document.body.classList.remove('reading'); return; }
  captureDrafts(); view = c.view; curId = c.cur; location.hash = view === 'feed' ? '' : view; document.body.classList.toggle('reading', c.reading);
  render(); $('#scroll').scrollTop = c.top;
}
const openSub = () => (src && subKey(src.sub) === subOpen && src.sub) || (subs || []).find(s => subKey(s) === subOpen) || null;
const followed = s => !!(subs || []).find(x => x.kind === s.kind && x.id === s.id);
const sourceLink = s => s.kind === 'yt' ? 'https://www.youtube.com/channel/' + s.id : s.kind === 'tw' ? 'https://x.com/' + s.id : s.kind === 'rss' ? (/^https?:/.test(s.site || '') ? s.site : s.id) : s.qtype === 'category' ? 'https://arxiv.org/list/' + s.id + '/new' : '';
const backAct = () => cameFrom ? `<button class="plain" data-a="goback">${ic('left')}<span>${{ feed: 'Back to your feed', library: 'Back to your library', talk: 'Back to the conversation', messages: 'Back to your messages', friends: 'Back to your friends', settings: 'Back to settings' }[cameFrom.view] || 'Back'}</span></button>` : '';
function subActs() {
  const back = backAct(), s = openSub();
  if (!s || subOpen[0] === '+') return back;
  const link = sourceLink(s), ext = link ? `<a class="plain" href="${esc(link)}" target="_blank" rel="noopener" title="Open it in your browser">${ic('ext')}<span>${s.kind === 'rss' ? 'The site' : SITE[s.kind]}</span></a>` : '';
  if (!followed(s)) return back + (src ? `<button class="main" data-a="src-follow">${ic('plus')}<span>Follow</span></button>` : '') + ext;
  return back + `<button class="plain" data-a="src-mute" aria-pressed="${!!s.muted}" title="Keep following, but out of the feed">${ic('mute')}<span>${s.muted ? 'Unmute' : 'Mute'}</span></button><button class="plain" data-a="src-unfollow" title="Unfollow">${ic('close')}<span>Unfollow</span></button>` + ext;
}
function subView() {
  const head = (t, s) => `<h1>${t}</h1><p class="sub">${s}</p>`;
  if (subOpen === '+add') return { key: '+add', kind: 'src', adding: true, head: head('Follow something', 'A channel name, an @handle, a link, an arXiv category or an author.'), rows: [], after: '' };
  if (subOpen === '+edit') return { key: '+edit', kind: 'src', head: head('Edit as a list', `The ${plural(subShown.length, 'source')} in the list to the left: search or pick a kind there to narrow it. Changes are kept as you type.`), rows: [...subShown].sort((a, b) => nameOf(a).localeCompare(nameOf(b), undefined, { sensitivity: 'base' })).map(personRow), after: '' };
  const s = openSub(); if (!s) return subOpen ? { key: subOpen, kind: 'src', head: head(esc(splitKey(subOpen)[1]), SITE[splitKey(subOpen)[0]] || ''), rows: [`<div class="empty">${srcErr ? esc(srcErr) : 'Fetching it…'}</div>`], after: '' } : null;
  const on = followed(s), h = handleOf(s), loaded = src && subKey(src.sub) === subOpen, next = subs && subs.find(x => subKey(x) === subRows[subRows.indexOf(subOpen) + 1] && subRows.includes(subOpen));
  const rows = !loaded ? [`<div class="empty">${srcErr ? esc(srcErr) : 'Reading the latest…'}</div>`] : src.items.length ? src.items.map(s.kind === 'yt' ? tile : article) : [`<div class="empty">${s.muted ? 'Nothing is fetched while it is muted.' : 'Nothing yet.'}</div>`];
  return { key: subOpen, kind: 'src', tiles: s.kind === 'yt' && loaded && src.items.length > 0, rows,
    head: `<div class="hero">${faceOf(s)}<div><h1>${esc(nameOf(s))}</h1><p class="sub">${[h && h !== nameOf(s) ? esc(h) : '', SITE[s.kind], on ? s.added ? 'since ' + esc(new Date(s.added * 1000).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })) : '' : 'not followed'].filter(Boolean).join(', ')}</p></div></div>`
      + (s.error ? `<p class="alert">${outage(s) ? '<b>X is not answering right now.</b> What you see is from before; the next refresh tries again.' : `<b>It did not answer the last time.</b> ${esc(s.error)}`}</p>` : '') + (s.muted ? '<p class="alert"><b>Muted.</b> You still follow it, but nothing of it reaches your feed.</p>' : ''),
    mine: on ? keepBlock(s.note, 'Why do you follow this?', s.tags || [], myTags(), s.kind === 'yt' ? `<label class="mn">Skip videos under <input id="mm" type="number" min="0" value="${s.min_minutes ?? ''}" placeholder="0"> min</label>` : '') : '',
    after: (loaded && s.kind === 'yt' && src.items.length && src.more !== false ? '<button id="srcmore" class="older">Older videos of this channel</button>' : '') + (next ? goNext(nameOf(next)) : '') };
}
async function muteSub(kind, id) {
  const all = [(subs || []).find(x => x.kind === kind && x.id === id), src && src.sub.kind === kind && src.sub.id === id && src.sub].filter(Boolean); if (!all.length) return;
  const on = !all[0].muted; all.forEach(s => { s.muted = on; }); render();
  try { await api('/api/subs/update', { kind, id, patch: { muted: on } }); toast(on ? 'Muted: out of your feed' : 'Back in your feed'); }
  catch (e) { all.forEach(s => { s.muted = !on; }); render(); toast('could not save: ' + e.message); }
}
async function unfollowSub(kind, id) {
  const s = (subs || []).find(x => x.kind === kind && x.id === id) || (src && src.sub); if (!s) return;
  if (!confirm(`Unfollow ${nameOf(s)}?`)) return;
  try { await api('/api/subs/remove', { kind, id }); } catch (e) { toast(e.message); return; }
  subs = (subs || []).filter(x => !(x.kind === kind && x.id === id)); toast('Unfollowed ' + nameOf(s)); render(); loadUnfollowed();
}

// a source with its fields at hand, for editing many of them one under the other, and for the results of a search
function personRow(s) {
  const handle = handleOf(s);
  return `<div class="person${s.muted ? ' muted' : ''}" data-kind="${s.kind}" data-id="${esc(s.id)}">${faceOf(s)}
    <div><div class="nm"><button class="src" data-src="${esc(subKey(s))}">${esc(nameOf(s))}</button>${handle !== nameOf(s) ? `<span class="h">${esc(handle)}</span>` : ''}</div>
    <div class="fields">
      <input class="tags" data-k="tags" value="${esc((s.tags || []).join(', '))}" placeholder="tags" aria-label="Tags of ${esc(nameOf(s))}">
      <input class="note" data-k="note" value="${esc(s.note || '')}" placeholder="why you follow it" aria-label="Why you follow ${esc(nameOf(s))}">
      ${s.kind === 'yt' ? `<label>over <input class="mm" data-k="min_minutes" type="number" min="0" value="${s.min_minutes ?? ''}" placeholder="0"> min</label>` : ''}
    </div></div>
    <div class="pacts"><button class="link" data-a="mute">${s.muted ? 'Unmute' : 'Mute'}</button><button class="link" data-a="unfollow">Unfollow</button></div></div>`;
}
const saveTimers = {}, subPatch = {};
function queueSubUpdate(kind, id, patch) {
  const key = kind + '|' + id, now = { ...patch };
  if ('tags' in now && !Array.isArray(now.tags)) now.tags = String(now.tags).split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
  if ('min_minutes' in now) now.min_minutes = now.min_minutes === '' ? null : Math.max(0, Math.round(+now.min_minutes) || 0);
  [(subs || []).find(x => subKey(x) === key), src && subKey(src.sub) === key && src.sub].filter(Boolean).forEach(s => Object.assign(s, now));
  subPatch[key] = { ...subPatch[key], ...now };
  clearTimeout(saveTimers[key]);
  saveTimers[key] = setTimeout(async () => {
    const p = subPatch[key]; delete subPatch[key];
    try { await api('/api/subs/update', { kind, id, patch: p }); } catch (e) { toast('could not save: ' + e.message); }
  }, 500);
}

/* your note and tags, over whatever the reader holds */
const mineOn = () => view === 'library' ? savedItems[libOpen] : openSub();
const mineTags = o => (view === 'library' ? o.tags_mine : o.tags) || [];
function editMine(patch) {
  const o = mineOn(); if (!o) return;
  if (view === 'library') { queueLibUpdate(o.id, patch); drawLibIndex(); } else { queueSubUpdate(o.kind, o.id, patch); if (subs) drawSubIndex(); }
  markCurrent();
}
function setTags(tags, focus) { editMine({ tags: [...new Set(tags)].sort() }); mineSig = ''; drawMine(readView(), false); if (focus) $('#tagin').focus(); }
function addTags(text, focus) { const o = mineOn(), l = text.split(',').map(t => t.trim().toLowerCase()).filter(Boolean); if (o && l.length) setTags([...mineTags(o), ...l], focus); }

function guessKind(q) {
  // mirrors the server's parse_ref: what is unambiguous switches the dropdown so you see what will happen
  if (/^(https?:\/\/)?(www\.|m\.|mobile\.)?(x\.com|twitter\.com|xcancel\.com|nitter\.)/i.test(q)) return 'tw';
  if (/^(https?:\/\/)?(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i.test(q) || /^UC[\w-]{22}$/.test(q)) return 'yt';
  if (/^(https?:\/\/)?(www\.)?arxiv\.org\//i.test(q) || /^(au|author|cat):/i.test(q)) return 'arxiv';
  if (/^(math|cs|stat|physics|q-bio|q-fin|econ|eess|nlin|astro-ph|cond-mat|hep-th|hep-ph|hep-ex|hep-lat|gr-qc|quant-ph|nucl-th|nucl-ex|math-ph)(\.[A-Za-z-]{2,12})?$/.test(q)) return 'arxiv';
  if (/^https?:\/\//i.test(q) || (!q.startsWith('@') && /^([\w-]+\.)+[a-z]{2,24}(\/\S*)?$/i.test(q))) return 'rss';
  return null;
}

function looksDirect(q, kind) {
  if (kind !== 'yt') return true;
  return /^UC[\w-]{22}$/.test(q) || q.startsWith('@') || /^(https?:\/\/|www\.)/.test(q) || /^[\w.-]+\.(com|be)\//.test(q);
}

async function followRef(ref, kind, name) {
  const r = await api('/api/subs/add', { ref, kind, name });
  if (r.added.length) { const a = r.added[0]; toast(`Following ${a.name || a.handle || a.id}` + (a.matched ? ` (${a.matched})` : ''), 4000); }
  else toast('You already follow it');
  await loadSubs(); setTimeout(load, 5000);
  return r;
}

async function addOrSearch() {
  const q = $('#addq').value.trim(), kind = $('#addkind').value;
  if (!q) return;
  if (looksDirect(q, kind)) {
    $('#results').innerHTML = '<div class="meta">Adding it…</div>';
    try { const r = await followRef(q, kind); $('#results').innerHTML = ''; if (r.added.length) $('#addq').value = ''; }
    catch (e) { $('#results').innerHTML = `<div class="warn">${esc(e.message)}</div>`; }
    return;
  }
  $('#results').innerHTML = '<div class="meta">Asking YouTube…</div>';
  try {
    const rs = await api('/api/search?q=' + encodeURIComponent(q));
    if (!rs.length) { $('#results').innerHTML = '<div class="meta">No channels found.</div>'; return; }
    $('#results').innerHTML = rs.map(r => `<div class="person" data-kind="yt" data-id="${esc(r.id)}">
      ${r.avatar ? `<img class="av" src="/img?u=${encodeURIComponent(r.avatar)}" alt="" loading="lazy" data-name="${esc(r.name)}">` : face(r.name)}
      <div><div class="nm"><button class="src" data-src="yt|${esc(r.id)}" title="the channel's recent videos">${esc(r.name)}</button><span class="h">${[r.handle, r.subs].filter(Boolean).map(esc).join(', ')}</span></div><div class="d">${esc(r.desc)}</div></div>
      <div class="pacts">${r.following ? '<span class="meta">Following</span>' : `<button class="solid" data-a="follow" data-name="${esc(r.name)}">Follow</button>`}</div></div>`).join('');
  } catch (e) { $('#results').innerHTML = `<div class="warn">${esc(e.message)}</div>`; }
}

/* ------------------------------------------------------------ account sync */

let syncTimer = null;
/* ------------------------------------------------------------ friends: who is in the group, what they sent you, and getting more of them in */

// To the left the people and the group itself; to the right one of them: what they recommended and why, what you talk
// about together. What they said comes from the recommendations, the topics of talk and the direct messages.
let frAll = null, frGroup = null, frErr = '', frBusy = false, frOpen = null, frKind = 'all', frRows = [], frCode = '', frLetter = null;  // frOpen: 'p|name', 'r|item|name', or '+invite' '+group' '+join' '+new'
const frZ = () => (data && data.settings.zulip) || {};
const inGroup = () => { const z = frZ(); return !!(z.site && z.email && z.api_key_set); };
const siteUrl = s => (/^https?:/.test(s) ? s : 'https://' + s).replace(/\/$/, '');
const frSent = () => ((data.recs && data.recs.cards) || []).filter(c => c.item).flatMap(c => c.by.map(b => ({ ...b, item: c.item, all: c.for_all }))).sort((a, b) => b.ts - a.ts);
const sentKey = r => 'r|' + r.item.id + '|' + r.who;
const sentBy = key => frSent().find(r => sentKey(r) === key);
const talksWith = w => ((talkAll || {}).topics || []).filter(t => t.people.includes(w));
const chatWith = w => msgAll.find(x => x.tab === 'zulip' && x.who === w);
function frNames() { return [...new Set([...(frAll || []).map(p => p.name), ...frSent().map(r => r.who)])]; }

async function loadFriends() {
  if (!inGroup()) return;
  frBusy = true; const site = frZ().site;
  const ask = async (what, then) => { try { const r = await what; if (frZ().site === site) then(r); } catch (e) { frErr = e.message; } };
  frErr = '';
  await Promise.all([ask(api('/api/zulip/people'), r => { frAll = r; }), ask(api('/api/zulip/test', {}), r => { frGroup = r; }), talkAll ? 0 : loadTalk(), msgData ? 0 : loadMessages()]);
  frBusy = false; frAll = frAll || [];
  if (view === 'friends') render();
}
function drawFrIndex() {
  const on = inGroup(), q = $('#frq').value.trim().toLowerCase(), hit = (...t) => !q || t.some(x => (x || '').toLowerCase().includes(q));
  const sent = on ? frSent() : [], people = on ? frNames() : []; let h = '';
  $('#frchips').innerHTML = on ? [['all', 'People', people.length], ['recs', 'For you', sent.length]].map(([k, t, n]) => `<button data-frf="${k}" class="${k === frKind ? 'on' : ''}" aria-pressed="${k === frKind}"><b>${n}</b>${t}</button>`).join('') : '';
  $('#frinvite').hidden = !on; $('#frname').textContent = !on ? 'Reading on your own, for now' : (frGroup && frGroup.realm) || frZ().site.replace(/^https?:\/\//, '');
  $('#frerrs').innerHTML = on && frErr ? `<details class="err"><summary>Zulip did not answer</summary>${esc(frErr)}</details>` : '';
  frRows = [];
  if (on && frKind === 'recs') {
    let g = null;
    for (const r of sent.filter(r => hit(r.who, r.item.title, r.note))) {
      const d = spanLabel(r.ts); if (d !== g) h += `<h4><span>${esc(g = d)}</span></h4>`; frRows.push(sentKey(r));
      h += `<button class="it${r.thanked ? ' read' : ''}" data-fr="${esc(sentKey(r))}" data-kind="${esc(r.item.kind)}"><span class="th${r.item.kind === 'album' || r.item.music ? ' sq' : ''}">${thumbOf(r.item)}</span><b>${esc(plainTitle(r.item))}</b><small>${esc(r.who + (r.note ? ': ' + plainText(r.note) : ''))}</small><span class="r">${r.thanked ? 'thanked' : agoS(r.ts)}</span></button>`;
    }
    paintIndex('#frindex', h || `<div class="empty">${q ? 'Nothing they sent matches.' : 'When a friend recommends you something, it lands here with their note.'}</div>`); return;
  }
  const rows = people.map(w => {
    const r = sent.find(x => x.who === w), t = talksWith(w)[0], c = chatWith(w), last = Math.max(r ? r.ts : 0, t ? t.last_ts : 0, c ? lastTs(c) : 0), m = c && c.msgs[c.msgs.length - 1];
    return { w, last, n: sent.filter(x => x.who === w && !x.thanked).length, sub: !last ? 'Nothing yet' : r && last === r.ts ? 'Sent you ' + plainTitle(r.item) : t && last === t.last_ts ? 'In ' + t.topic : (m.channel === 'me' ? 'You: ' : '') + (msgText(m) || 'shared something') };
  }).filter(p => hit(p.w, ...sent.filter(r => r.who === p.w).flatMap(r => [r.item.title, r.note]))).sort((a, b) => b.last - a.last || a.w.localeCompare(b.w));
  if (rows.length) h += '<h4><span>People</span></h4>' + rows.map(p => { frRows.push('p|' + p.w); return `<button class="it who" data-fr="${esc('p|' + p.w)}">${face(p.w)}<b>${esc(p.w)}</b><small>${esc(cutText(p.sub, 90))}</small><span class="r">${p.last ? agoS(p.last) : ''}</span></button>`; }).join('');
  else if (on && !q) h += `<div class="empty">${!frAll ? 'Asking who is there…' : frErr ? '' : 'Nobody else is here yet. Invite someone.'}</div>`;
  const z = frZ(), group = (on ? [['+invite', 'plus', 'Invite someone', 'One message with all they need'], ['+group', 'talk', 'Your group', plural((z.shown_streams || []).length, 'stream') + (frErr ? '' : ', connected')], ['+join', 'friends', 'Join another group', 'With the code a friend sends you']]
    : [['+join', 'friends', 'Join with a code', z.site ? 'Your account is still missing' : 'A friend sends it to you'], ['+new', 'plus', 'Start a group', 'Free, takes a few minutes']]).filter(x => hit(x[2], x[3]));
  if (group.length) h += `<h4><span>${on ? 'The group' : 'Read with friends'}</span></h4>` + group.map(([k, i, t, s]) => `<button class="it who" data-fr="${k}"><span class="av ax" aria-hidden="true">${ic(i)}</span><b>${t}</b><small>${esc(s)}</small></button>`).join('');
  paintIndex('#frindex', h || '<div class="empty">Nobody matches.</div>');
}
function renderFriends() {
  if (pressing && frOpen && document.activeElement.closest('#list')) { held = true; return; }
  const on = inGroup();
  if (on && !frAll && !frBusy) loadFriends();
  drawFrIndex();
  const lost = frOpen && (on ? frOpen === '+new' || (frOpen[0] === 'r' && !sentBy(frOpen)) : !['+join', '+new'].includes(frOpen));
  if (!frOpen || lost) frOpen = on ? frRows[0] || (frAll ? '+invite' : null) : '+join';
  needCode(); markCurrent(); drawReader();
}
function openFriend(key) {
  captureDrafts(); frOpen = key; cameFrom = null; curId = null; document.body.classList.add('reading');
  needCode(); markCurrent(true); drawReader();
}
let frCoding = false;
async function needCode() {  // the code others paste to point at this group; asked for when the invitation is on screen
  if (frOpen !== '+invite' || frCode || frCoding || !inGroup()) return;
  frCoding = true; try { frCode = (await api('/api/zulip/setup_code')).code; } catch (e) { toast(e.message); } frCoding = false;
  if (view === 'friends' && frCode) drawReader();
}
const thankBtn = r => r.thanked ? '<span class="thanked">Thanked</span>' : `<button class="soft" data-a="thanks" data-rec="${r.msg_id}">Say thanks</button>`;
const stepN = (n, state) => `<span class="nb${state === 'done' ? ' ok' : ''}">${state === 'done' ? ic('seen') : n}</span>`;
function friendActs() {
  const back = backAct(), r = frOpen && frOpen[0] === 'r' && sentBy(frOpen);
  if (r) return back + itemActs(r.item);
  if (frOpen && frOpen[0] === 'p') { const p = (frAll || []).find(x => x.name === frOpen.slice(2)); return back + (p || chatWith(frOpen.slice(2)) ? `<button class="main" data-a="fr-write">${ic('messages')}<span>Write</span></button>` : ''); }
  if (frOpen === '+group') return back + `<button class="plain" data-a="fr-check">${ic('refresh')}<span>Check connection</span></button><button class="plain" data-settings="zulip">${ic('gear')}<span>Zulip settings</span></button>`;
  return back;
}
function friendView() {
  const k = frOpen, z = frZ(), head = (t, s) => `<h1>${t}</h1>${s ? `<p class="sub">${s}</p>` : ''}`, page = (key, t, s, body) => ({ key, kind: 'src', head: head(t, s), rows: [body], after: '' });
  if (!k) return null;
  if (k[0] === 'r') {
    const r = sentBy(k); if (!r) return null; const i = r.item, lone = i.kind !== 'yt' && i.kind !== 'rss', n = frRows.indexOf(k), next = n >= 0 && sentBy(frRows[n + 1] || '');
    return { key: k, kind: i.kind, one: true, lone, head: '', rows: [lone ? loneArticle(i) : readArticle(i)], after: next ? goNext(plainTitle(next.item)) : '',
      mine: `<div class="from1">${face(r.who)}<div><b><button data-fr="${esc('p|' + r.who)}">${esc(r.who)}</button></b><small>to ${r.all ? 'everyone' : 'you'}, ${agoS(r.ts)} ago</small>${r.note ? `<p>${esc(r.note)}</p>` : ''}</div>${thankBtn(r)}</div>` };
  }
  if (k[0] === 'p') {
    const w = k.slice(2), rs = frSent().filter(r => r.who === w), ts = talksWith(w), c = chatWith(w), m = c && c.msgs[c.msgs.length - 1], sec = (t, l) => l.length ? `<h2 class="linked">${t}</h2>${l.join('')}` : '';
    return { key: k, kind: 'src', after: '', head: `<div class="hero">${face(w)}<div><h1>${esc(w)}</h1><p class="sub">${[rs.length ? plural(rs.length, 'thing') + ' sent your way' : '', ts.length ? plural(ts.length, 'topic') + ' in common' : ''].filter(Boolean).join(', ') || 'You have not talked here yet'}</p></div></div>`,
      rows: [(m ? `<button class="lastm" data-a="fr-write"><small>${m.channel === 'me' ? 'You wrote' : 'Last message'}, ${agoS(m.ts)} ago</small><span>${esc(cutText(msgText(m), 150) || 'shared something')}</span>${ic('right')}</button>` : '')
        + sec('Sent your way', rs.map(r => `<div class="gift">${refCard(r.item)}<div class="say1">${r.note ? `<p>${esc(r.note)}</p>` : ''}${thankBtn(r)}</div></div>`))
        + sec('Talking about', ts.slice(0, 30).map(t => `<button class="tp" data-gotopic="${esc(topicKey(t.stream, t.topic))}"><b>${esc(t.topic)}</b><small>${esc(cap(t.stream))}, ${agoS(t.last_ts)} ago</small>${ic('right')}</button>`))
        + (rs.length || ts.length || m ? '' : '<p class="empty">Share something from the feed, or recommend it, and it starts here.</p>')] };
  }
  if (k === '+invite') {
    const name = (frGroup && frGroup.realm) || 'our group', org = z.organizer || z.email;
    const letter = `I read with some friends in ${name}. Come along!\n\n${z.invite ? `1. Open this and make your account:\n${z.invite}` : `1. Zulip will e-mail you an invitation to ${siteUrl(z.site)}. Make your account there.`}\n\n2. In feedel, go to Friends, choose "Join with a code" and paste this:\n${frCode || '…'}${org ? `\n\nIf you get stuck, write to ${org}` : ''}`;
    return page('+invite', 'Invite someone', 'They need two things: a way into the group, and a code that points their feedel at it. This message has both.', `<div class="set">
      <div class="letter"><textarea id="letter" rows="11" aria-label="The message">${esc(frLetter ?? letter)}</textarea><div class="row"><button class="solid" data-a="fr-copy">Copy the message</button><button class="link" data-a="fr-copycode">Copy only the code</button>${frLetter !== null ? '<button class="link" data-a="fr-letter">Write it again</button>' : ''}</div></div>
      <label class="fl"><span><b>Invitation link</b><small>${z.invite ? 'Anyone with it can enter the group.' : 'There is none yet. Paste a reusable one from Zulip, or have it made here.'}</small></span><input data-set="z_invite" value="${esc(z.invite || '')}" placeholder="Paste one from Zulip" autocomplete="off"></label>
      <div class="fl"><span><b>${z.invite ? 'Make a new link' : 'Make a link'}</b><small>Zulip allows it if you may invite people there.</small></span><button class="soft" data-a="fr-mklink">Make it</button></div>
      <label class="fl"><span><b>Who to ask</b><small>Your e-mail, in case they get stuck. It travels in the code.</small></span><input data-set="z_organizer" value="${esc(z.organizer || '')}" placeholder="${esc(z.email || 'you@example.com')}" autocomplete="off"></label>
      <form class="fl tall" id="frmail"><span><b>Or let Zulip e-mail them</b><small>It sends the way in. The code is still yours to send.</small></span><div class="row"><input id="fremails" placeholder="ana@example.com, juan@example.com" aria-label="E-mail addresses" autocomplete="off"><button class="soft">Send invitations</button></div></form></div>`);
  }
  if (k === '+group') {
    const g = frGroup, share = new Set([...(z.all_streams || []), z.recs_stream]);
    return page('+group', esc((g && g.realm) || z.site.replace(/^https?:\/\//, '')), `Your group lives on Zulip (<a href="${esc(siteUrl(z.site))}" target="_blank" rel="noopener">${esc(z.site.replace(/^https?:\/\//, ''))}</a>)${g ? `. You are <b>${esc(g.name)}</b> there` : ''}. You can keep talking from its apps when you are away from here.`,
      `${frErr ? `<p class="alert"><b>It did not answer.</b> ${esc(frErr)}</p>` : ''}<div class="faces">${frNames().map(w => `<button data-fr="${esc('p|' + w)}">${face(w)}${esc(w)}</button>`).join('')}</div>
       <h2 class="linked">Streams</h2>${(z.shown_streams || []).map(n => `<button class="tp" data-gostream="${esc(n)}"><b>${esc(cap(n))}</b><small>${n === z.recs_stream ? 'recommendations go here' : share.has(n) ? 'what you share goes here' : 'shown in Talk'}</small>${ic('right')}</button>`).join('')}
       <p class="row"><button class="soft" data-a="fr-subscribe">Join the streams I am missing</button></p>`);
  }
  if (k === '+join') {
    const on = inGroup(), coded = !!z.site && !on, form = c => `<form id="frcodeform" class="row"><input id="frcode" placeholder="It starts with qf1." aria-label="Setup code" autocomplete="off"><button class="solid">Use it</button></form>${c || ''}`;
    return page('+join', on ? 'Join another group' : 'Join with a code', on ? `You are in ${esc((frGroup && frGroup.realm) || z.site)}. feedel holds one group at a time, so this would take its place.` : 'A friend copies it from their feedel, under Friends, and sends it to you.', `<ol class="stp">
      <li class="${coded ? '' : 'now'}">${stepN(1, coded && 'done')}<div><b>Paste the code</b>${coded ? `<p>It points at ${esc(z.site.replace(/^https?:\/\//, ''))}.</p><details><summary>Use another code</summary>${form()}</details>` : form()}</div></li>
      <li class="${coded ? 'now' : ''}">${stepN(2)}<div><b>Make your account</b><p>On the group’s Zulip, if you have none there. It opens in your browser.</p>${!coded ? '' : z.invite ? `<a class="soft" href="${esc(z.invite)}" target="_blank" rel="noopener">Open the invitation ${ic('ext')}</a>` : z.organizer ? `<a class="soft" href="mailto:${esc(z.organizer)}?subject=${encodeURIComponent('feedel: can I join the group?')}">The code has no invitation: ask ${esc(z.organizer)}</a>` : `<a class="soft" href="${esc(siteUrl(z.site))}" target="_blank" rel="noopener">Open their Zulip ${ic('ext')}</a>`}</div></li>
      <li class="${coded ? 'now' : ''}">${stepN(3)}<div><b>Connect it</b><p>Copy your API key from your account there${coded ? `: <a href="${esc(siteUrl(z.site))}/#settings/account-and-privacy" target="_blank" rel="noopener">Account &amp; privacy</a>` : ''}.</p>${coded ? `<form id="frconnect" class="ask"><label>E-mail<input id="frmailin" value="${esc(z.email || '')}" placeholder="The one you used there" autocomplete="off"></label><label>API key<input id="frkey" type="password" autocomplete="off"></label><div class="row"><button class="solid">Connect</button><span class="meta" id="frst"></span></div></form>` : ''}</div></li></ol>`);
  }
  return page('+new', 'Start a group', 'feedel talks to your friends through Zulip: free for small groups, writes formulas, and has its own apps.', `<ol class="stp">
    <li class="now">${stepN(1)}<div><b>Create the organization</b><p>It takes a couple of minutes.</p><a class="soft" href="https://zulip.com/new/" target="_blank" rel="noopener">Open zulip.com/new ${ic('ext')}</a></div></li>
    <li class="now">${stepN(2)}<div><b>Connect it here</b><p>With its address, your e-mail and your API key. After that, this page hands out the invitations.</p><button class="soft" data-settings="zulip">Go to Zulip settings</button></div></li>
    <li class="now">${stepN(3)}<div><b>Get the streams</b><p><code>feedel</code> for what you share and <code>recommendations</code> for what you recommend. “Join the streams I am missing”, under Your group, creates them.</p></div></li></ol>`);
}
async function friendClick(b) {
  const a = b.dataset.a, busy = async (what, f) => { const was = b.textContent; b.disabled = true; b.textContent = what; try { await f(); } catch (e) { toast(e.message, 6000); } if (b.isConnected) { b.disabled = false; b.textContent = was; } };
  if (a === 'fr-write') { const w = frOpen.slice(2), c = chatWith(w), p = (frAll || []).find(x => x.name === w); leave('messages', () => { if (c) openMsg(c.id); else { msgTo = p ? p.email : ''; writeTo(); } }); }
  if (a === 'fr-copy' || a === 'fr-copycode') { const t = a === 'fr-copy' ? $('#letter').value : frCode; copyText(t, a === 'fr-copy' ? 'Copied. Send it however you like' : 'The code is copied'); }
  if (a === 'fr-letter') { frLetter = null; drawReader(); }
  if (a === 'fr-check') { b.disabled = true; await loadFriends(); b.disabled = false; toast(frErr || `Connected as ${frGroup.name}`, 4000); }
  if (a === 'fr-subscribe') busy('Joining…', async () => { const s = await api('/api/zulip/subscribe', {}); toast([s.subscribed.length ? 'Joined ' + s.subscribed.join(', ') : 'You were already in all of them', s.unauthorized.length ? 'not allowed into ' + s.unauthorized.join(', ') : ''].filter(Boolean).join('; '), 5000); });
  if (a === 'fr-mklink') busy('Asking Zulip…', async () => { const r = await api('/api/zulip/invite/link', {}); data.settings.zulip.invite = r.invite; frCode = (await api('/api/zulip/setup_code')).code; toast(r.missing_streams.length ? 'Made. These streams are not on the Zulip yet: ' + r.missing_streams.join(', ') : 'Zulip made a new link', 5000); render(); });
}
async function copyText(t, done) { try { await navigator.clipboard.writeText(t); toast(done); } catch (e) { toast('Could not reach the clipboard: select it and copy it', 5000); } }
function forgetGroup() { talkAll = frAll = frGroup = msgPeople = null; frCode = ''; frLetter = null; frErr = ''; }  // another group, or another account on it
async function useCode() {
  const code = $('#frcode').value.trim(); if (!code) { $('#frcode').focus(); return; }
  if (inGroup() && !confirm('This takes the place of the group you are in now. Go on?')) return;
  try { const d = await api('/api/zulip/apply_setup', { code }); toast(`It points at ${d.realm || d.site}`); forgetGroup(); document.activeElement.blur(); await load(); } catch (e) { toast(e.message, 6000); }
}
async function connectGroup() {
  const email = $('#frmailin').value.trim(), key = $('#frkey').value.trim(), st = $('#frst');
  if (!email || !key) { $(email ? '#frkey' : '#frmailin').focus(); return; }
  st.textContent = 'Connecting…';
  try {
    await api('/api/settings', { zulip: { email, api_key: key } });
    let t; try { t = await api('/api/zulip/test', {}); } catch (e) { await api('/api/settings', { zulip: { clear_key: true } }); throw e; }  // a key that does not work is not kept
    let missed = ''; try { await api('/api/zulip/subscribe', {}); } catch (e) { missed = e.message; }
    document.activeElement.blur(); forgetGroup(); frOpen = '+group'; await api('/api/zulip/refresh', {}).catch(() => 0); await load(); toast(missed ? 'You are in, but not in its streams: ' + missed : `You are in, as ${t.name}`, 5000);
  } catch (e) { if (st.isConnected) st.textContent = e.message; else toast(e.message, 6000); }
}
async function mailInvites() {
  const f = $('#fremails'), b = $('#frmail button'); if (!/@/.test(f.value)) { f.focus(); return; }
  b.disabled = true;
  try { const r = await api('/api/zulip/invite/email', { emails: f.value }); f.value = ''; toast(`Zulip invited ${r.sent.join(', ')}. Send them the code too`, 7000); } catch (e) { toast(e.message, 6000); }
  b.disabled = false;
}

async function loadSync() {
  let s;
  try { s = await api('/api/sync'); } catch (e) { return; }
  const when = x => x.at ? ', ' + ago(x.at) + ' ago' : '';
  const g = s.google;
  $('#gstatus').textContent = !g.configured ? 'Needs a client_secret.json next to feedel; the README says how to get it.'
    : !g.connected ? 'Not connected.'
    : g.ok === false ? 'It failed: ' + g.error
    : g.count != null ? `Connected: ${g.count} subscriptions, ${g.added} new${when(g)}.` : 'Connected. It syncs at the next refresh.';
  $('#gconnect').hidden = !g.configured || g.connected;
  $('#gdisconnect').hidden = !g.connected;
  $('#syncbrowser').value = s.browser.name || '';
  const b = s.browser;
  $('#bstatus').textContent = !b.name ? '' : b.ok === false ? 'It failed: ' + b.error : b.count != null ? `${b.count} found, ${b.added} new${when(b)}.` : 'It reads them at the next refresh.';
  const x = s.x;
  $('#xstatus').textContent = x.pending ? `${x.pending} accounts of your archive still to be looked up; every refresh tries again.`
    : x.resolved ? `${x.resolved} accounts of your archive found${when(x)}.` : "No live sync. Drop your archive's following.js below.";
  clearTimeout(syncTimer);
  if (view === 'following' && (g.connected || b.name || x.pending)) syncTimer = setTimeout(loadSync, 15000);
}

async function connectGoogle() {
  try {
    const { url } = await api('/api/sync/google/start', {});
    window.open(url, '_blank');
    $('#gstatus').textContent = 'Waiting for Google: finish in the tab that just opened.';
    const poll = setInterval(async () => { const s = await api('/api/sync'); if (s.google.connected) { clearInterval(poll); loadSync(); loadSubs(); setTimeout(load, 6000); } }, 3000);
    setTimeout(() => clearInterval(poll), 5 * 60000);
  } catch (e) { $('#gstatus').textContent = e.message; }
}

function showImport(r, label) {
  const o = $('#importout'); o.hidden = false;
  const lines = [`${label}: ${r.found ?? r.added.length} found, ${r.added.length} added, ${r.skipped} already followed` + (r.pending ? `, ${r.pending} X ids queued for background resolution` : '') + (r.failed.length ? `, ${r.failed.length} failed` : '')];
  if (r.added.length) lines.push('added: ' + r.added.slice(0, 40).map(a => a.matched ? a.matched : (a.name || a.handle || ('@' + a.id))).join('; ') + (r.added.length > 40 ? ' …' : ''));
  if (r.unfollowed?.length) lines.push(`left alone because you unfollowed them before (${r.unfollowed.length}): ` + r.unfollowed.slice(0, 30).join(', ') + (r.unfollowed.length > 30 ? ' …' : '') + ' — see “Unfollowed before”, below, to follow again');
  if (r.failed.length) lines.push('failed:\n  ' + r.failed.slice(0, 20).join('\n  '));
  if (r.bad?.length) lines.push('not understood: ' + r.bad.join(' | '));
  o.textContent = (o.textContent ? o.textContent + '\n\n' : '') + lines.join('\n');
  if (r.added.length) { toast(`added ${r.added.length}; fetching…`); loadSubs(); setTimeout(load, 6000); }
}

async function importText(text, filename) {
  const kind = $('#importkind').value;
  $('#importout').hidden = false; $('#importout').textContent += (filename ? filename : 'pasted list') + ': working…\n';
  try { showImport(await api('/api/import', { text, filename, kind }), filename || 'pasted list'); }
  catch (e) { $('#importout').textContent += `${filename || 'pasted list'}: ${e.message}\n`; }
}
async function importFiles(files) {
  for (const f of files) importText(await f.text(), f.name);
}

/* ------------------------------------------------------------ messages (notes from Claude, direct messages from friends) */

// To the left every note and every conversation, the latest first; to the right a note to read or an exchange to answer.
let msgData = null, msgAll = [], msgOld = false, msgKind = 'all', msgOpen = null, msgRows = [], msgFresh = new Set(), msgWhole = false;
let msgPeople = null, msgPoll = null, msgBusy = false, msgTo = '';
const MSG_TAB = { claude: 'Claude', zulip: 'Zulip', ig: 'Instagram' };
// where a message belongs: Claude's notes and your answers to them, Zulip direct messages, Instagram direct messages
function msgTabOf(m) {
  if (m.channel === 'ig' || (m.meta && m.meta.ig)) return 'ig';
  if (m.channel === 'me' && m.meta && (m.meta.to || []).every(p => p.name === 'Claude' && !p.email)) return 'claude';
  if (m.channel === 'zulip' || (m.channel === 'me' && (m.meta && m.meta.to || []).length)) return 'zulip';
  return 'claude';
}
// the conversation a direct message belongs to, and whom it is with. A reply sent from here before feedel noted the
// conversation's id is filed by the person's id, with the messages that carry both.
let igConvOf = {};
function convKey(m) {
  if (msgTabOf(m) === 'ig') { const ig = (m.meta && m.meta.ig) || {}; return 'ig:' + (ig.conversation || igConvOf[ig.igsid] || ig.igsid || ig.username || m.sender || '?'); }
  if (m.channel === 'zulip') return 'z:' + (m.sender_email || m.sender || '?');
  return 'z:' + ((m.meta && m.meta.to || []).map(p => p.email || p.name).filter(Boolean).sort().join(',') || '?');
}
function convWho(m) {
  if (msgTabOf(m) === 'ig') { const ig = (m.meta && m.meta.ig) || {}; return m.channel === 'ig' ? (m.sender || ig.username || 'an Instagram account') : (ig.username || (m.meta.to || []).map(p => p.name).join(', ') || 'someone'); }
  return m.channel === 'zulip' ? (m.sender || 'a friend') : ((m.meta && m.meta.to || []).map(p => p.name || p.email).filter(Boolean).join(', ') || 'a friend');
}
function msgText(m) { return ((m.meta && m.meta.html) ? (m.body || '').replace(/<[^>]+>/g, ' ') : (m.body || '')).replace(/&[a-z#0-9]+;/g, s => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': "'", '&#39;': "'" }[s] || s)).replace(/\s+/g, ' ').trim(); }
function conversations(msgs, tab) {
  const by = {};
  igConvOf = {};
  for (const m of msgs) { const ig = (m.meta && m.meta.ig) || {}; if (ig.conversation && ig.igsid) igConvOf[ig.igsid] = igConvOf[ig.igsid] || ig.conversation; }
  for (const m of msgs) { const k = convKey(m); (by[k] = by[k] || { key: k, tab, msgs: [], who: '' }).msgs.push(m); }
  const out = Object.values(by);
  for (const c of out) { c.msgs.sort((a, b) => a.ts - b.ts || a.id - b.id); const them = c.msgs.find(m => m.channel !== 'me'); c.who = convWho(them || c.msgs[0]); }
  return out.sort((a, b) => b.msgs[b.msgs.length - 1].ts - a.msgs[a.msgs.length - 1].ts);
}
// a small Markdown renderer for Claude's notes: headings, emphasis, code, links, lists, task lists, quotes, paragraphs
function md(src) {
  const lines = String(src || '').replace(/\r/g, '').split('\n');
  const out = []; let para = [], list = null, code = null, quote = [], n = 0;
  const inline = s => esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*\w])\*([^*]+)\*/g, '$1<i>$2</i>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
  const flushP = () => { if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = []; } };
  const flushL = () => { if (list) { out.push(`<${list.tag}>${list.items.join('')}</${list.tag}>`); list = null; } };
  const flushQ = () => { if (quote.length) { out.push(`<blockquote>${inline(quote.join(' '))}</blockquote>`); quote = []; } };
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (code !== null) { if (/^```/.test(line)) { out.push(`<pre>${esc(code.join('\n'))}</pre>`); code = null; } else code.push(raw); n++; continue; }
    if (/^```/.test(line)) { flushP(); flushL(); flushQ(); code = []; n++; continue; }
    let m;
    if ((m = line.match(/^(#{1,4})\s+(.*)$/))) { flushP(); flushL(); flushQ(); out.push(`<h${m[1].length + 2}>${inline(m[2])}</h${m[1].length + 2}>`); }
    else if ((m = line.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/))) {
      flushP(); flushQ(); if (!list || list.tag !== 'ul') { flushL(); list = { tag: 'ul', items: [] }; }
      const on = m[1] !== ' ';
      list.items.push(`<li class="task${on ? ' done' : ''}"><label><input type="checkbox" data-line="${n}"${on ? ' checked' : ''}> <span>${inline(m[2])}</span></label></li>`);
    }
    else if ((m = line.match(/^\s*[-*+]\s+(.*)$/))) { flushP(); flushQ(); if (!list || list.tag !== 'ul') { flushL(); list = { tag: 'ul', items: [] }; } list.items.push(`<li>${inline(m[1])}</li>`); }
    else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) { flushP(); flushQ(); if (!list || list.tag !== 'ol') { flushL(); list = { tag: 'ol', items: [] }; } list.items.push(`<li>${inline(m[1])}</li>`); }
    else if ((m = line.match(/^>\s?(.*)$/))) { flushP(); flushL(); quote.push(m[1]); }
    else if (!line.trim()) { flushP(); flushL(); flushQ(); }
    else { flushL(); flushQ(); para.push(line); }
    n++;
  }
  flushP(); flushL(); flushQ();
  if (code !== null) out.push(`<pre>${esc(code.join('\n'))}</pre>`);
  return out.join('');
}

const msgOf = id => msgAll.find(x => x.id === id);
const lastTs = x => x.tab === 'claude' ? x.note.ts : x.msgs[x.msgs.length - 1].ts;
const unreadIn = x => x.msgs.filter(m => !m.read && m.channel !== 'me');
const todoIn = m => (String(m.body || '').match(/^\s*[-*+]\s+\[ \]/gm) || []).length;
function buildMessages() {  // [{id, tab, note, msgs}] for a note with what was answered under it, [{id, tab, who, msgs}] for an exchange
  const all = msgData.messages, notes = all.filter(m => msgTabOf(m) === 'claude'), byId = new Map(notes.map(m => [m.id, m]));
  const root = m => { let r = m, n = 0; while (r.reply_to && byId.has(r.reply_to) && n++ < 50) r = byId.get(r.reply_to); return r; };
  const out = new Map();
  for (const m of [...notes].sort((a, b) => a.ts - b.ts || a.id - b.id)) { const r = root(m), k = 'note:' + r.id; if (!out.has(k)) out.set(k, { id: k, tab: 'claude', note: r, msgs: [] }); out.get(k).msgs.push(m); }
  msgAll = [...out.values(), ...['zulip', 'ig'].flatMap(tab => conversations(all.filter(m => msgTabOf(m) === tab), tab).map(c => ({ ...c, id: c.key })))].sort((a, b) => lastTs(b) - lastTs(a));
  for (const x of msgAll) x.gone = x.msgs.every(m => m.archived);
}
const noteTitle = m => m.title || (m.channel === 'me' ? 'Your note to Claude' : 'A note');
const noteText = m => String(m.body || '').replace(/^\s*[-*+]\s+\[[xX]\].*$/gm, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*#`>_]|\$/g, '').replace(/\s+/g, ' ').trim();
function msgRow(x) {
  const n = unreadIn(x).length, last = x.msgs[x.msgs.length - 1], when = agoS(lastTs(x));
  if (x.tab === 'claude') { const todo = todoIn(x.note); return `<button class="it${n ? '' : ' read'}" data-msg="${esc(x.id)}" data-kind="claude"><span class="th">${ic('claude')}</span><b>${esc(noteTitle(x.note))}</b><small>${todo ? plural(todo, 'thing') + ' to do' : esc(cutText(noteText(x.note), 90))}</small><span class="r">${n ? '<span class="nn">new</span>' : when}</span></button>`; }
  return `<button class="it who${n ? '' : ' read'}" data-msg="${esc(x.id)}" data-kind="${x.tab}">${face(x.who)}<b>${esc(x.who)}</b><small>${last.channel === 'me' ? 'You: ' : ''}${esc(cutText(msgText(last), 90) || 'shared something')}</small><span class="r">${n ? `<span class="nn">${n}</span>` : when}</span></button>`;
}
function drawMsgIndex() {
  const q = $('#msgq').value.trim().toLowerCase(), z = msgData.zulip, ig = msgData.instagram || {}, here = msgAll.filter(x => x.gone === msgOld);
  const has = k => k === 'all' || k === 'claude' || here.some(x => x.tab === k) || (k === 'zulip' ? z : ig.on), fresh = k => here.filter(x => (k === 'all' || x.tab === k) && unreadIn(x).length).length;
  $('#msgchips').innerHTML = ['all', 'claude', 'zulip', 'ig'].filter(has).map(k => `<button data-msgf="${k}" data-kind="${k}" class="${k === msgKind ? 'on' : ''}" aria-pressed="${k === msgKind}" title="${fresh(k)} unread"><b>${fresh(k)}</b>${k === 'all' ? 'All' : MSG_TAB[k]}</button>`).join('');
  $('#msgwrite').hidden = !z;
  const errs = [msgData.dm_error && 'Zulip: ' + msgData.dm_error, ig.on && ig.error && 'Instagram: ' + ig.error].filter(Boolean);
  $('#msgerrs').innerHTML = errs.length ? `<details class="err"><summary>${errs.length > 1 ? 'Zulip and Instagram' : errs[0].split(':')[0]} could not be checked</summary>${esc(errs.join('\n'))}</details>` : '';
  const at = Math.max(msgData.dm_at || 0, ig.at || 0); $('#msgwhen').innerHTML = msgData.fetching ? 'Checking…' : at ? `Checked ${agoS(at)} ago` : '';
  const l = here.filter(x => (msgKind === 'all' || x.tab === msgKind) && (!q || [x.who, ...x.msgs.flatMap(m => [m.title, msgText(m)])].some(t => (t || '').toLowerCase().includes(q))));
  msgRows = l.map(x => x.id);
  let h = '', g = null;
  for (const x of l) { const d = spanLabel(lastTs(x)); if (d !== g) h += `<h4><span>${esc(g = d)}</span></h4>`; h += msgRow(x); }
  const why = q ? 'No message matches.' : msgOld ? 'Nothing archived.' : msgKind === 'claude' ? 'No notes from Claude yet. Connect it in <button class="link" data-settings="claude">Settings</button> and its daily briefing lands here.' : msgKind === 'zulip' ? 'No direct messages on Zulip yet.' : msgKind === 'ig' ? 'No Instagram conversations yet.'
    : `Nothing here yet. Notes from Claude${z ? '' : ', your friends’ direct messages once you <button class="link" data-v="friends">connect a group</button>,'} and Instagram’s, from <button class="link" data-settings="instagram">Settings</button>, land here.`;
  paintIndex('#msgindex', h || `<div class="empty">${why}</div>`);
}
async function loadMessages() {
  msgBusy = true;
  try { msgData = await api('/api/messages?refresh=1' + (msgOld ? '&archived=1' : '')); }
  catch (e) { toast(e.message); return; } finally { msgBusy = false; }
  buildMessages(); setMsgCount(msgData.unread);
  clearTimeout(msgPoll);
  if (msgData.fetching) msgPoll = setTimeout(() => { if (view === 'messages') loadMessages(); }, 4000);  // the direct messages are being fetched behind this: look again in a moment
  if (view !== 'messages') return;
  render();
  const x = msgOf(msgOpen), came = x && !msgQuiet ? unreadIn(x).map(m => m.id) : [];  // something arrived in the one you are reading
  if (came.length) { came.forEach(i => msgFresh.add(i)); readMsgs(x); }
}
let msgQuiet = false;  // the open one was not opened by you: it stays unread
function renderMessages() {
  if (!msgData) { paintIndex('#msgindex', '<div class="empty">Reading your messages…</div>'); drawReader(); if (!msgBusy) loadMessages(); return; }
  drawMsgIndex();
  if (!msgOpen || (msgOpen !== '+write' && !msgOf(msgOpen))) { msgOpen = msgRows[0] || null; msgQuiet = true; msgWhole = false; const x = msgOf(msgOpen); msgFresh = new Set(x ? unreadIn(x).map(m => m.id) : []); }
  markCurrent(); drawReader();
}
async function readMsgs(x) {
  const ids = unreadIn(x).map(m => m.id); if (!ids.length) return;
  x.msgs.forEach(m => { m.read = true; }); drawMsgIndex(); markCurrent();
  try { const r = await api('/api/messages/update', { ids, read: true }); setMsgCount(r.unread); } catch (e) { /* asked again the next time it is opened */ }
}
function openMsg(id) {
  captureDrafts(); cameFrom = null; const x = msgOf(id), again = id === msgOpen; msgOpen = id; msgQuiet = false;
  if (!again) { msgWhole = false; msgFresh = new Set(x ? unreadIn(x).map(m => m.id) : []); }
  document.body.classList.add('reading'); markCurrent(true); drawReader();
  if (x) readMsgs(x);
}
async function writeTo() {
  openMsg('+write');
  if (!msgPeople) { try { msgPeople = await api('/api/zulip/people'); } catch (e) { toast(e.message); } }
  const P = msgPeople || [], to = P.some(p => p.email === msgTo) ? msgTo : (P[0] || {}).email;
  $('#wr_to').innerHTML = '<legend>To</legend>' + (P.length ? P.map(p => `<label class="pk"><input type="radio" name="to" value="${esc(p.email)}"${p.email === to ? ' checked' : ''}>${face(p.name)}${esc(p.name)}</label>`).join('') : '<span class="meta">Nobody else is in the group yet.</span>');
  $('#wr_text').focus();
}
async function sendNew() {
  const to = $('#wr_to input:checked'), text = $('#wr_text').value.trim(), st = $('#wr_status'); if (!to) return; if (!text) { $('#wr_text').focus(); return; }
  $('#wr_send').disabled = true; st.textContent = 'Sending…'; msgTo = to.value;
  try {
    const r = await api('/api/messages/send', { text, to: [to.value] }); $('#wr_text').value = st.textContent = ''; toast('Sent');
    await loadMessages(); const x = msgAll.find(c => c.msgs.some(m => m.id === r.id)); if (x && view === 'messages' && msgOpen === '+write') openMsg(x.id);
  } catch (e) { st.textContent = e.message; }
  $('#wr_send').disabled = false;
}
async function archiveMsg(x, on) {
  const ids = x.msgs.map(m => m.id), n = msgRows.indexOf(x.id);
  try { await api('/api/messages/update', { ids, archived: on }); } catch (e) { toast(e.message); return; }
  x.msgs.forEach(m => { m.archived = on ? 1 : 0; }); x.gone = on;
  if (msgOpen === x.id) { msgOpen = msgRows[n + 1] || msgRows[n - 1] || null; msgQuiet = true; msgFresh.clear(); msgWhole = false; }
  render();
  toast(on ? 'Archived' : 'Back in your messages', 7000, async () => { await archiveMsg(x, !on); msgOpen = x.id; loadMessages(); });
}
function msgActs() {
  const x = msgOf(msgOpen), back = backAct(); if (!x) return back;
  return back + `<button class="plain" data-a="msg-archive">${ic('archive')}<span>${x.gone ? 'Unarchive' : 'Archive'}</span></button>` + (x.msgs.some(m => m.channel !== 'me') ? `<button class="plain" data-a="msg-unread">${ic('messages')}<span>Mark unread</span></button>` : '');
}
const clockAt = ts => new Date(ts * 1000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
const ONLY = 80;  // of a long exchange, until you ask for the rest
function msgView() {
  if (msgOpen === '+write') return { key: '+write', kind: 'talk', writing: true, head: '<h1>Write to a friend</h1><p class="sub">It goes as a direct message on Zulip.</p>', rows: [], after: '' };
  const x = msgOf(msgOpen); if (!x) return null;
  const V = { key: x.id, after: '' };
  if (x.tab === 'claude') {
    const m = x.note, links = (m.links || []).map(linkCard).join(''), said = x.msgs.filter(r => r !== m);
    return { ...V, kind: 'claude', head: `<h1>${esc(noteTitle(m))}</h1><p class="sub">${m.channel === 'me' ? 'From you' : 'A note from Claude'}, ${esc(new Date(m.ts * 1000).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }))}</p>`,
      rows: [`<div class="rd note" data-note="${esc(x.id)}">${m.meta && m.meta.html ? m.body : md(m.body)}</div>${links ? `<h2 class="linked">In this note</h2>${links}` : ''}${said.map(r => `<div class="back${r.channel === 'me' ? '' : ' them'}"><b>${r.channel === 'me' ? 'You' : 'Claude'}</b><small>${agoS(r.ts)} ago</small><div>${md(r.body)}</div></div>`).join('')}`],
      dock: { key: x.id, hint: 'Answer Claude', note: 'Claude reads it the next time it looks at your messages.' } };
  }
  const l = msgWhole ? x.msgs : x.msgs.slice(-ONLY), line = l.findIndex(m => msgFresh.has(m.id)); let prev = 0;
  const bubbles = l.map((m, k) => { const gap = m.ts - prev > 3600; prev = m.ts; return (gap ? `<p class="gap">${esc(cap(dayLabel(m.ts)))}, ${clockAt(m.ts)}</p>` : '') + (k === line && k ? '<p class="newline">New</p>' : '') + bubble(m); }).join('');
  const them = [...x.msgs].reverse().find(m => m.channel !== 'me'), left = x.tab !== 'ig' ? Infinity : them ? 24 - (Date.now() / 1000 - them.ts) / 3600 : 0;  // Meta's rule: an app may answer for a day
  return { ...V, kind: 'chat', end: true, head: '', rows: [`<div class="with">${face(x.who)}<b>${esc(x.who)}</b><span>${MSG_TAB[x.tab]}</span></div>${l.length < x.msgs.length ? `<button class="older" data-a="msg-whole">${plural(x.msgs.length - l.length, 'earlier message')}</button>` : ''}<div class="chat">${bubbles}</div>`],
    dock: { key: x.id, hint: 'Message ' + x.who, note: left < 10 ? `Instagram lets you answer for another ${left < 1 ? Math.max(1, Math.round(left * 60)) + ' min' : Math.round(left) + ' h'}.` : '',
      closed: left > 0 ? '' : `Instagram only lets apps answer within a day of their last message. ${esc(x.who)} has to write again, or you can answer from Instagram.` } };
}
function bubble(m) {
  const bare = !/<(img|video)/i.test(m.body || '') && !msgText(m).replace(/https?:\/\/\S+/g, '').trim(), cards = (m.links || []).map(linkCard).join('');  // a message that is only a link is its card
  return `<div class="bb${m.channel === 'me' ? ' me' : ''}${bare && cards ? ' bare' : ''}" title="${esc(new Date(m.ts * 1000).toLocaleString())}">${bare && cards ? '' : `<div class="mbody${m.meta && m.meta.html ? ' html' : ''}">${m.meta && m.meta.html ? m.body : md(m.body)}</div>`}${cards}</div>`;
}
async function msgClick(b) {
  const a = b.dataset.a, x = msgOf(msgOpen);
  if (a === 'msg-inbox') { b.disabled = true; try { await api('/api/inbox', { url: b.dataset.url, via: 'message' }); toast('In your inbox'); } catch (e) { toast(e.message); b.disabled = false; } return; }
  if (!x) return;
  if (a === 'msg-whole') { const s = $('#scroll'), below = s.scrollHeight - s.scrollTop; msgWhole = true; drawReader(); s.scrollTop = s.scrollHeight - below; }
  if (a === 'msg-archive') archiveMsg(x, !x.gone);
  if (a === 'msg-unread') {
    const ids = [x.tab === 'claude' ? x.note : [...x.msgs].reverse().find(m => m.channel !== 'me')].filter(Boolean).map(m => m.id); if (!ids.length) return;
    try { const r = await api('/api/messages/update', { ids, read: false }); x.msgs.forEach(m => { if (ids.includes(m.id)) m.read = false; }); msgQuiet = true; setMsgCount(r.unread); drawMsgIndex(); markCurrent(); toast('Marked unread'); } catch (e) { toast(e.message); }
  }
}

// ticking a task in one of Claude's notes rewrites that line of the note
document.addEventListener('change', async e => {
  const cb = e.target;
  if (!(cb instanceof HTMLInputElement) || cb.type !== 'checkbox' || cb.dataset.line === undefined) return;
  const box = cb.closest('[data-note]'), x = box && msgOf(box.dataset.note); if (!x) return;
  const m = x.note, was = m.body, lines = was.replace(/\r/g, '').split('\n'), i = +cb.dataset.line, paint = () => { cb.closest('li').classList.toggle('done', cb.checked); drawMsgIndex(); markCurrent(); };
  lines[i] = cb.checked ? lines[i].replace(/\[ \]/, '[x]') : lines[i].replace(/\[[xX]\]/, '[ ]');
  m.body = lines.join('\n'); paint();
  try { await api('/api/messages/update', { id: m.id, body: m.body }); }
  catch (err) { m.body = was; cb.checked = !cb.checked; paint(); toast(err.message); }
});

function showUpdate(u) {
  const n = $('#update'); if (!n) return;
  if (!u || !u.available) { n.hidden = true; return; }
  const r = u.remote || {}, when = r.date ? ' · ' + new Date(r.date).toLocaleString() : '';
  $('#update-text').textContent = u.ready ? `a newer feedel is ready (${r.short}${when}): it goes in at the next start, or now.`
    : u.mode === 'git' ? `main moved on GitHub (${r.short}${when}): pull and restart to use it.`
    : u.mode === 'exe' ? `a newer feedel is on GitHub (${r.short}${when}).` : `a newer feedel is on GitHub (${r.short}${when}), but this copy cannot update itself.`;
  $('#update-go').textContent = u.ready ? 'restart with it' : u.mode === 'git' ? 'pull and restart' : u.mode === 'exe' ? 'download and restart' : 'ok';
  $('#update-go').hidden = u.mode === 'none';
  n.hidden = false;
}
async function applyUpdate() { const r = await api('/api/update/apply', {}); if (r.restarting) { toast('Restarting… the page reloads when it is back', 9000); setTimeout(() => location.reload(), 6000); } return r; }
function setMsgCount(n) { const e = $('#msgcnt'); if (e) e.textContent = n || ''; }

/* ------------------------------------------------------------ "take to claude": the item as the opening prompt of a new conversation */

function claudePrompt(i) {
  const L = [];
  const ctx = (c, what) => c ? [`${what} ${c.name || '@' + c.user} (@${c.user}): "${c.text}"`] : [];
  if (i.kind === 'arxiv') {
    L.push("I'd like to discuss this paper from my arXiv feed.", '', `Title: ${i.title}`, `Authors: ${(i.authors || []).join(', ')}`, `arXiv: ${i.link}`);
    if (i.primary) L.push(`Categories: ${[i.primary].concat((i.cats || []).filter(c => c !== i.primary)).join(', ')}`);
    if (i.desc) L.push('', 'Abstract:', i.desc);
    L.push('', "Read the paper if you can reach it rather than working from the abstract alone. Start with a short map: the main claim, the method, what is new relative to the obvious prior work, and the two or three things you'd want checked before trusting it. Then let's talk; I'll say what I want to dig into. Answer in the language I write in.");
  } else if (i.kind === 'tw') {
    const text = (i.title || '').replace(/^RT by @\w+: /, '').replace(/^R to @\w+: /, '');
    L.push(`A post on X by ${i.author} that I'd like to think through with you (${i.link}):`, '', `"${text}"`);
    L.push(...ctx(i.parent, i.parent && i.parent.user === (i.author || '').replace(/^@/, '').toLowerCase() ? 'Earlier post in the same thread by' : 'It replies to'));
    L.push(...ctx(i.quote, 'It quotes'));
    L.push('', "What is the claim, what is it reacting to, and what would I need to check before taking it at face value? Keep it short, then let's discuss. Answer in the language I write in.");
  } else {
    L.push(`A post I found through my feed that I'd like to discuss: "${i.title}"${i.by || i.author ? ` by ${i.by || i.author}` : ''}`, i.link);
    if (i.desc) L.push('', i.desc);
    L.push('', "Read it if you can reach it. Give me a short summary, its strongest point and its weakest one, then let's discuss. Answer in the language I write in.");
  }
  return L.filter(x => x !== undefined && x !== null).join('\n');
}
async function takeToClaude(id) {
  const it = findItem(id); if (!it) return;
  const prompt = claudePrompt(it);
  let copied = false;
  try { await navigator.clipboard.writeText(prompt); copied = true; } catch (e) { /* no clipboard in this window: the URL still carries the prompt */ }
  try { await api('/api/claude', { prompt }); toast(copied ? 'opening a conversation on claude.ai · the prompt is on your clipboard too, in case the box comes up empty' : 'opening a conversation on claude.ai', 5000); }
  catch (e) { toast(e.message, 5000); }
}

/* ------------------------------------------------------------ events */

document.addEventListener('click', async e => {
  const tl = e.target.closest('a.tl');
  if (tl && (feedelOpens(tl.href) || isShortener(tl.href))) {
    e.preventDefault();
    let target = tl.href;
    if (!feedelOpens(target)) {  // a shortener: ask the server where it leads before deciding
      try { const r = await api('/api/unshorten?url=' + encodeURIComponent(target)); target = r.url; if (!r.feedel) { window.open(target, '_blank', 'noopener'); return; } }
      catch (err) { window.open(target, '_blank', 'noopener'); return; }
    }
    try { await api('/api/inbox', { url: target, via: 'post' }); toast('in your inbox'); } catch (err) { toast(err.message + ' — opening it in the browser', 5000); window.open(target, '_blank', 'noopener'); }
    return;
  }
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.v) { closeOver(); captureDrafts(); view = b.dataset.v; cameFrom = null; document.body.classList.remove('reading'); $('main').scrollTop = 0; location.hash = view === 'feed' ? '' : view; render(); if (view === 'following') { loadSubs(); loadSync(); } else if (view === 'messages') loadMessages(); else if (view === 'settings') { setHit = ''; askClaude(); askInstagram(); } else { if (view === 'friends' && frAll) loadFriends(); if (view === 'talk' && talkAll) loadTalk(); load(); } return; }
  if (b.dataset.fr) { openFriend(b.dataset.fr); return; }
  if (b.dataset.frf) { frKind = b.dataset.frf; render(); $('#frindex').scrollTop = 0; return; }
  if (b.id === 'frinvite') { openFriend('+invite'); return; }
  if (b.dataset.gotopic) { leave('talk', () => openTopic(b.dataset.gotopic)); return; }
  if (b.dataset.gostream) { talkKind = b.dataset.gostream; talkOpen = null; leave('talk'); return; }
  if (b.dataset.a && b.dataset.a.startsWith('fr-')) { friendClick(b); return; }
  if (b.id === 'compact') { setCompact(!document.body.classList.contains('compact')); return; }
  if (b.dataset.settings) { toSettings(b.dataset.settings); return; }
  if (b.dataset.page) { openSet(b.dataset.page); return; }
  if (b.dataset.do) { setDo(b); return; }
  if (b.dataset.pick) { const n = b.dataset.pick.indexOf(':'), k = b.dataset.pick.slice(0, n), v = b.dataset.pick.slice(n + 1); if (k === 'theme' || k === 'tone') setLook(k, v); else { if (claudeSt) claudeSt.briefing[k.slice(3)] = v; put(k, v); } render(); return; }
  if (b.dataset.unword !== undefined) { $('#wordin').blur(); data.settings.block_words = data.settings.block_words.filter(w => w !== b.dataset.unword); put('block_words', data.settings.block_words); render(); return; }
  if (b.dataset.copy) { copyText(b.dataset.copy, 'Copied'); return; }
  if (b.dataset.gofollow !== undefined) { leave('following', () => openSubPage('+add')); loadSubs(); loadSync(); return; }
  if (b.dataset.a && b.dataset.a.startsWith('msg-')) { msgClick(b); return; }
  if (b.dataset.msg) { openMsg(b.dataset.msg); return; }
  if (b.dataset.msgf) { msgKind = b.dataset.msgf; render(); $('#msgindex').scrollTop = 0; return; }
  if (b.id === 'msgwrite') { writeTo(); return; }
  if (b.id === 'msgrf') { b.disabled = true; $('#msgwhen').textContent = 'Checking…'; try { const r = await api('/api/messages/refresh', {}); if (r.error) toast(r.error, 5000); } catch (err) { toast(err.message, 5000); } b.disabled = false; loadMessages(); return; }
  if (b.dataset.topickey) { openTopic(b.dataset.topickey); return; }
  if (b.dataset.talkf) { talkKind = b.dataset.talkf; render(); $('#talkindex').scrollTop = 0; return; }
  if (b.dataset.a === 'talk-search') { searchTalk(); return; }
  if (b.dataset.a === 'visit') { visit(b.closest('article').dataset.id); return; }
  if (b.dataset.src !== undefined) { openSource(...splitKey(b.dataset.src)); if (b.closest('.index')) $('#scroll').focus({ preventScroll: true }); return; }
  if (b.dataset.a === 'goback') { goBack(); return; }
  if (b.dataset.kept) { openKept(b.dataset.kept); $('#scroll').focus({ preventScroll: true }); return; }
  if (b.dataset.subf) { subKind = b.dataset.subf; subWide.clear(); render(); $('#subindex').scrollTop = 0; return; }
  if (b.dataset.subwide) { subWide.add(b.dataset.subwide); render(); return; }
  if (b.id === 'addbtn' || b.id === 'editmany') { openSubPage(b.id === 'addbtn' ? '+add' : '+edit'); return; }
  if (b.dataset.look) { openSubPage('+add'); $('#addq').value = b.dataset.look; const k = guessKind(b.dataset.look); if (k) $('#addkind').value = k; addOrSearch(); return; }
  if (b.dataset.untag !== undefined) { const o = mineOn(); if (o) setTags(mineTags(o).filter(t => t !== b.dataset.untag), true); return; }
  if (b.id === 'srcmore') {
    b.disabled = true; b.textContent = 'Asking YouTube…'; const mineSrc = src;
    try {
      const r = await api('/api/yt/older', { id: src.sub.id }); if (src !== mineSrc) return;
      const have = new Set(src.items.map(i => i.id));
      src.items = src.items.concat(r.items.filter(i => !have.has(i.id))).sort((x, y) => (y.ts || 0) - (x.ts || 0));
      src.count = src.items.length; src.more = r.more; render();
      if (!r.items.filter(i => !have.has(i.id)).length) toast(r.more ? 'nothing new on that page; try again for the next one' : 'that is the whole channel');
    } catch (e) { toast(e.message, 5000); b.disabled = false; b.textContent = 'Older videos of this channel'; }
    return;
  }
  if (b.dataset.f) { kindFilter = b.dataset.f; axResults = ytResults = null; try { localStorage.setItem('feedkind', kindFilter); } catch (e) { /* ignore */ } render(); $('#index').scrollTop = 0; return; }
  if (b.dataset.e) { openEntry(b.dataset.e); $('#scroll').focus({ preventScroll: true }); return; }
  if (b.dataset.step) { step(+b.dataset.step); return; }
  if (b.dataset.goto) { goTo(b.dataset.goto); return; }
  if (b.dataset.allday) { markMany(entries.filter(x => x.day === b.dataset.allday).flatMap(x => x.items)); return; }
  if (b.dataset.a === 'allseen') { markMany(shownItems()); return; }
  if (b.dataset.wide) { wide.add(b.dataset.wide); render(); return; }
  if (b.id === 'back') { goBack(); return; }
  if (b.id === 'fold') { toggleList(); return; }
  if (b.id === 'ax_open') { openAxForm($('#axsearch').hidden); if (!$('#axsearch').hidden) $('#ax_q').focus(); return; }
  if (b.dataset.a === 'yt-search') { searchYouTube(b.dataset.what); return; }
  if (b.dataset.a === 'yt-clear') { ytResults = null; render(); return; }
  if (b.dataset.a === 'disc') { openThread(b.closest('article, .topic'), b.dataset.topic, b.dataset.stream); return; }
  if (b.dataset.a === 'unf-follow') { const { kind, ref, name } = b.dataset; b.disabled = true; try { await followRef(ref, kind, name); await loadUnfollowed(); } catch (err) { toast(err.message); b.disabled = false; } return; }
  if (b.dataset.a === 'unf-forget') { await api('/api/unfollowed/forget', { kind: b.dataset.kind, ref: b.dataset.ref }); await loadUnfollowed(); return; }
  if (b.dataset.a === 'reply') { sendReply(b.closest('.thread')); return; }
  if (b.dataset.a === 'thread-close') { closeThread(b.closest('article, .topic')); return; }
  if (b.dataset.a === 'thread-refresh') {
    const host = b.closest('article, .topic'), t = threads.get(hostKey(host));
    b.textContent = 'refreshing…';
    try { await api('/api/zulip/refresh', { stream: t && t.stream }); } catch (err) { toast(err.message); }
    talkChanged(); await refreshThread(host); return;
  }
  if (b.dataset.a === 'react') { react(b, b.dataset.emoji, b.dataset.code, b.dataset.type); return; }
  if (b.dataset.a === 'react-pick') { b.outerHTML = `<span class="pick">${EMOJI_PICK.map(([n, c]) => `<button data-a="react" data-emoji="${n}" data-code="${c}" data-type="unicode_emoji" title=":${n}:">${String.fromCodePoint(parseInt(c, 16))}</button>`).join('')}</span>`; return; }
  if (b.dataset.a === 'edit') { startEdit(b); return; }
  if (b.dataset.a === 'edit-save') { saveEdit(b); return; }
  if (b.dataset.a === 'edit-cancel') { cancelEdit(b); return; }
  if (b.id === 'nt_open') { $('#nt_stream').innerHTML = ((data.zulip || {}).streams || []).map(x => `<option${x.name === talkKind ? ' selected' : ''}>${esc(x.name)}</option>`).join(''); openTopic('+new'); $('#nt_topic').focus(); return; }
  if (b.id === 'talkrf') {
    b.disabled = true; $('#talkwhen').textContent = 'Reading…';
    try { await api('/api/zulip/refresh', {}); } catch (err) { toast(err.message); }
    await load(); await loadTalk(); b.disabled = false; return;
  }
  if (b.dataset.a === 'src-follow') { const s = src.sub; b.disabled = true; try { await followRef(s.id, s.kind, s.name); if (subOpen === subKey(s)) fetchSource(subOpen); } catch (err) { toast(err.message); b.disabled = false; } return; }
  if (b.dataset.a === 'src-mute' || b.dataset.a === 'src-unfollow') { (b.dataset.a === 'src-mute' ? muteSub : unfollowSub)(...splitKey(subOpen)); return; }
  if (b.id === 'musicbtn') { openKept('+music'); $('#musicq').focus(); return; }
  if (b.dataset.libf) { libKind = b.dataset.libf; render(); $('#libindex').scrollTop = 0; return; }
  if (b.dataset.w !== undefined) { paperWindow = +b.dataset.w; axResults = null; wide.clear(); render(); return; }
  if (b.dataset.pt !== undefined) { paperTypes[b.dataset.pt] = !paperTypes[b.dataset.pt]; render(); return; }
  if (b.id === 'helpbtn') { const on = $('#help').hidden; closeOver(); toggleHelp(on); return; }
  if (b.id === 'ax_clear' || b.dataset.a === 'ax-clear') { axResults = null; openAxForm(false); render(); return; }
  if (b.id === 'theme') { cycleTheme(); return; }
  if (b.id === 'restart') { restartServer(); return; }
  if (b.id === 'linkbtn') { const f = $('#linkform'); f.hidden = !f.hidden; if (!f.hidden) $('#linkq').focus(); return; }
  if (b.id === 'rf') { const one = ['yt', 'tw', 'rss', 'arxiv'].includes(kindFilter); toast(one ? `Refreshing ${KIND_LABEL[kindFilter]}…` : 'Refreshing…'); await api('/api/refresh' + (one ? '?kind=' + kindFilter : ''), {}); setTimeout(() => load(true), 1500); return; }
  if (b.id === 'ytolder') { b.disabled = true; b.textContent = 'Asking YouTube for older videos…'; try { const r = await api('/api/yt/older_all', {}); toast(`${r.new} older video${r.new === 1 ? '' : 's'} from ${r.channels} channels${r.errors ? ` (${r.errors} failed)` : ''}`, 5000); limits.yt = (limits.yt || data.page || 120) + (data.page || 120); await load(); } catch (e) { toast(e.message, 5000); indexSig['#index'] = ''; render(); } return; }
  if (b.id === 'loadmore') { behind.forEach(k => { limits[k] = (limits[k] || data.page || 120) + (data.page || 120); }); b.disabled = true; b.textContent = 'Loading…'; await load(); return; }
  if (b.id === 'update-go') { b.disabled = true; $('#update-status').textContent = 'Working…'; try { await applyUpdate(); } catch (e) { $('#update-status').textContent = e.message; b.disabled = false; } return; }
  if (b.dataset.a === 'thanks') {
    b.disabled = true; const id = +b.dataset.rec;
    try { await api('/api/recs/thanks', { msg_id: id }); } catch (err) { b.disabled = false; toast(err.message); return; }
    [...data.recs.cards.flatMap(c => c.by), ...Object.values(data.recs.by_id).flat()].forEach(x => { if (x.msg_id === id) x.thanked = true; }); render(); return;
  }
  if (b.id === 'importbtn') { const t = $('#paste').value.trim(); if (t) { importText(t, ''); $('#paste').value = ''; } return; }
  if (b.id === 'gconnect') { connectGoogle(); return; }
  if (b.id === 'gdisconnect') { await api('/api/sync/google/disconnect', {}); loadSync(); return; }
  if (b.id === 'syncnow') { toast('syncing…'); await api('/api/sync/now', {}); setTimeout(() => { loadSync(); loadSubs(); }, 8000); return; }
  if (b.id === 'browserbtn') {
    const browser = $('#browser').value;
    $('#importout').hidden = false; $('#importout').textContent += `${browser}: reading YouTube cookies and your subscriptions page…\n`;
    try { showImport(await api('/api/import/browser', { browser }), browser); } catch (err) { $('#importout').textContent += `${browser}: ${err.message}\n`; }
    return;
  }
  const person = b.closest('.person');
  if (person) {
    const { kind, id } = person.dataset;
    if (b.dataset.a === 'follow') {
      b.disabled = true; b.textContent = 'adding…';
      try { await followRef(id, 'yt', b.dataset.name); b.replaceWith(Object.assign(document.createElement('span'), { className: 'meta', textContent: 'Following' })); }
      catch (err) { b.disabled = false; b.textContent = 'Follow'; toast(err.message); }
    }
    if (b.dataset.a === 'mute') muteSub(kind, id);
    if (b.dataset.a === 'unfollow') unfollowSub(kind, id);
    return;
  }
  const art = b.closest('article') || (b.closest('#ract') && $('#list article'));  // the reader's toolbar acts on the item it shows
  if (!art) return;
  const id = art.dataset.id;
  if (b.dataset.a === 'inbox-follow') {
    const it = findItem(id), f = it && it.follow; if (!f) return;
    b.disabled = true; b.textContent = 'adding…';
    try { await followRef(f.ref, f.kind, f.name); await load(); } catch (err) { b.disabled = false; b.textContent = 'follow'; toast(err.message); }
    return;
  }
  if (b.dataset.a === 'inbox-remove') { const it = findItem(id); await api('/api/inbox/remove', { url: it.url }); await load(); return; }
  if (b.dataset.a === 'twthread') { openTwThread(art); return; }
  if (b.dataset.a === 'twthread-close') { art.querySelector('.twthread')?.remove(); twOpen.delete(art.dataset.id); return; }
  if (b.dataset.a === 'twgo') { openTwThread(art, b.dataset.url, true); return; }
  if (b.dataset.a === 'twthread-back') { const box = art.querySelector('.twthread'); const prev = box && box._stack.pop(); if (prev) openTwThread(art, prev, false, box._stack); return; }
  if (b.dataset.a === 'tw-play') { try { toast(await api('/api/play_url', { url: b.dataset.url })); } catch (err) { toast(err.message); } return; }
  if (b.dataset.a === 'share') { openShare(art); return; }
  if (b.dataset.a === 'claude') { takeToClaude(id); return; }
  if (b.dataset.a === 'fold') { toggleFold(art); return; }
  if (b.dataset.a === 'inthread') { const box = b.closest('.inthread'); box.classList.toggle('open'); b.textContent = (box.classList.contains('open') ? '▾' : '▸') + b.textContent.slice(1); return; }
  if (b.dataset.a === 'share-send') { sendShare(art); return; }
  if (b.dataset.a === 'share-rec') { showPeople(art.querySelector('.share')); return; }
  if (b.dataset.a === 'share-send-rec') { sendShare(art, true); return; }
  if (b.dataset.a === 'share-cancel') { art.querySelector('.share')?.remove(); return; }
  if (b.dataset.a === 'share-settings') { toSettings('zulip'); return; }
  if (b.dataset.a === 'abs') { const a = art.querySelector('.abs'), l = art.querySelector('.acts [data-a=abs]'); a.hidden = !a.hidden; l.textContent = a.hidden ? 'abstract' : 'hide abstract'; if (view !== 'library') { setCur(art); if (!a.hidden && !seen.has(id) && !(view === 'feed' && data.settings.hide_seen)) setMark(id, 'seen', true); } return; }
  if (b.dataset.a === 'citedby' || b.dataset.a === 'refs') { openInspire(art, b.dataset.a === 'refs' ? 'references' : 'citedby'); return; }
  if (b.dataset.a === 'insp-close') { art.querySelector('.inspbox')?.remove(); inspireOpen.delete(id); return; }
  if (b.dataset.a === 'more') { const box = b.closest('.twpost, .ctx') || art; const t = box.querySelector('.tweet, .desc, .ctxt'); t.classList.toggle('open'); b.textContent = t.classList.contains('open') ? 'less' : 'more'; return; }
  if (b.dataset.a === 'copy') { const it = findItem(id), link = itemLink(it); try { await navigator.clipboard.writeText(link); toast('link copied'); } catch (err) { toast(link, 6000); } return; }
  if (b.dataset.author !== undefined) {
    const a = b.dataset.author, m = art.querySelector('.menu'), mine = (data.arxiv_authors || []).some(x => x.toLowerCase() === a.toLowerCase());
    m.hidden = !m.hidden && m.dataset.author === a; m.dataset.author = a;
    m.innerHTML = m.hidden ? '' : `<span>${esc(untex(a))}:</span> ${mine ? '<span>followed</span>' : `<button data-a="follow-author">follow</button>`}<button data-a="search-author">their papers</button>`;
    return;
  }
  if (b.dataset.a === 'follow-author') { const a = art.querySelector('.menu').dataset.author; try { await followRef('au:' + a, 'arxiv'); art.querySelector('.menu').hidden = true; } catch (err) { toast(err.message); } return; }
  if (b.dataset.a === 'search-author') { const a = art.querySelector('.menu').dataset.author; view = 'feed'; location.hash = ''; kindFilter = 'arxiv'; $('#ax_author').value = a; $('#ax_q').value = ''; $('#ax_from').value = $('#ax_to').value = ''; render(); $('#index').scrollTop = 0; searchArxiv(); return; }
  if (b.dataset.a === 'seen') return setMark(id, 'seen', !seen.has(id));
  if (b.dataset.a === 'save') return setMark(id, 'saved', !saved.has(id));
  if (b.dataset.a === 'contents') { toggleContents(art, b); return; }
  if (b.dataset.a === 'track') { try { toast(await api('/api/play?id=' + encodeURIComponent(b.dataset.vid), {})); } catch (err) { toast(err.message); } return; }
  if (b.dataset.a === 'playlist') { try { toast(await api('/api/play_url', { url: id })); } catch (err) { toast(err.message); } return; }
  if (b.dataset.a === 'playurl' || b.dataset.a === 'dlurl') {
    const it = findItem(id);
    if (b.dataset.a === 'dlurl') toast('asking for the file…', 30000);
    try { toast(await api(b.dataset.a === 'playurl' ? '/api/play_url' : '/api/dl_url', { url: (b.dataset.a === 'playurl' && it.mp4) || it.link })); if (b.dataset.a === 'playurl') { seen.add(id); render(); } }
    catch (err) { toast(err.message, 9000); }
    return;
  }
  if (b.dataset.a === 'play' || b.dataset.a === 'dl') {
    if (b.dataset.a === 'dl') toast('asking YouTube for the file…', 30000);
    try { toast(await api('/api/' + b.dataset.a + '?id=' + encodeURIComponent(id), {}), 4000); }
    catch (err) { toast(err.message, 9000); return; }
    if (b.dataset.a === 'play') { seen.add(id); render(); }
  }
});

document.addEventListener('input', e => {
  const inp = e.target;
  if (inp.id === 'subfilter') { if (subs) { subWide.clear(); drawSubIndex(); markCurrent(); if (subOpen === '+edit') drawReader(); } return; }
  if (inp.id === 'why') { editMine({ note: inp.value }); return; }
  if (inp.id === 'mm') { editMine({ min_minutes: inp.value }); return; }
  if (inp.id === 'feedsearch') { feedQuery = inp.value.trim(); ytResults = axResults = null; render(); return; }
  if (inp.id === 'frq') { drawFrIndex(); markCurrent(); return; }
  if (inp.id === 'setq') { drawSetIndex(); markCurrent(); return; }
  if (inp.id === 'letter') { frLetter = inp.value; return; }
  if (inp.id === 'addq') { const k = guessKind(inp.value.trim()); if (k && $('#addkind').value !== k) { $('#addkind').value = k; $('#addhint').textContent = HINTS[k]; } return; }
  if (inp.id === 'libsearch') return renderLibrary();
  if (inp.id === 'talkq') { if (talkAll) { drawTalkIndex(); markCurrent(); } return; }
  if (inp.id === 'msgq') { if (msgData) { drawMsgIndex(); markCurrent(); } return; }
  if (inp.id === 'say') { drafts.set(dockKey, inp.value); growSay(); return; }
  if (inp.dataset.k && inp.closest('.person')) {
    const { kind, id } = inp.closest('.person').dataset;
    queueSubUpdate(kind, id, { [inp.dataset.k]: inp.value });
  }
});
document.addEventListener('change', async e => {
  if (e.target.dataset.set) { setChange(e.target); return; }
  if (e.target.id === 'wordin') { addWord(e.target.value); return; }
  if (e.target.id === 'subsort') { subWide.clear(); e.target.blur(); render(); $('#subindex').scrollTop = 0; }
  if (e.target.id === 'talknew') { e.target.blur(); render(); }
  if (e.target.id === 'msgold') { msgOld = e.target.checked; e.target.blur(); msgOpen = null; loadMessages(); }
  if (e.target.id === 'libtagsel') { libTag = e.target.value || null; e.target.blur(); render(); $('#libindex').scrollTop = 0; }
  if (e.target.id === 'tagin' && e.target.value.trim()) addTags(e.target.value, false);
  if (e.target.id === 'tagsel') { tagFilter = e.target.value || null; axResults = ytResults = null; e.target.blur(); render(); $('#index').scrollTop = 0; }
  if (e.target.id === 'fresh') { const on = e.target.checked; e.target.blur(); data.settings.hide_seen = on; render(); try { data.settings = await api('/api/settings', { hide_seen: on }); } catch (err) { toast('could not save: ' + err.message); } }
  if (e.target.id === 'file') importFiles(e.target.files);
  if (e.target.id === 'addkind') $('#addhint').textContent = HINTS[e.target.value];
  if (e.target.id === 'syncbrowser') { await api('/api/sync/browser', { browser: e.target.value }); toast(e.target.value ? 'will re-read on every refresh' : 'browser sync off'); loadSync(); }
});
$('#addf').addEventListener('submit', e => { e.preventDefault(); addOrSearch(); });
$('#axsearch').addEventListener('submit', e => { e.preventDefault(); searchArxiv(); });
$('#musicform').addEventListener('submit', e => { e.preventDefault(); searchMusic(); });
$('#musicwhat').addEventListener('change', () => { if (musicResults) searchMusic(); });
document.addEventListener('submit', e => { const f = { frcodeform: useCode, frconnect: connectGroup, frmail: mailInvites, igform: connectInstagram }[e.target.id]; if (f) { e.preventDefault(); f(); } });
document.addEventListener('toggle', e => { if (e.target.id === 'brprompt') showPrompt(e.target); }, true);
$('#dockform').addEventListener('submit', e => { e.preventDefault(); sendDock(); });
$('#writeto').addEventListener('submit', e => { e.preventDefault(); sendNew(); });
$('#say').addEventListener('focus', () => { const t = view === 'talk' && threads.get(talkOpen); if (t && t.quiet && t.msgs) { t.quiet = false; markRead(t, t.msgs); } const x = view === 'messages' && msgQuiet && msgOf(msgOpen); if (x) { msgQuiet = false; readMsgs(x); } });
$('#newtopic').addEventListener('submit', e => { e.preventDefault(); postTopic(); });
$('#linkform').addEventListener('submit', async e => {
  e.preventDefault();
  const u = $('#linkq').value.trim(); if (!u) return;
  const btn = $('#linkform button'); btn.disabled = true; btn.textContent = 'Fetching…';
  try { await api('/api/inbox', { url: u, via: 'box' }); $('#linkq').value = ''; $('#linkform').hidden = true; await load(); kindFilter = 'all'; tagFilter = null; feedQuery = $('#feedsearch').value = ''; render(); openEntry('inbox'); }
  catch (err) { toast(err.message, 5000); }
  btn.disabled = false; btn.textContent = 'Open';
});
const drop = $('#drop');
drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); importFiles(e.dataTransfer.files); });
document.addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const inField = e.target.matches && e.target.matches('input, select, textarea, [contenteditable]');
  if (e.key === 'Escape') {
    if (closeOver()) { e.target.blur && e.target.blur(); return; }
    if (inField) { if (e.target === $('#feedsearch')) { $('#feedsearch').value = ''; feedQuery = ''; ytResults = null; render(); } if (e.target.matches('#libsearch, #subfilter, #talkq, #msgq, #frq, #setq') && e.target.value) { e.target.value = ''; render(); } e.target.blur(); }
    else { setCur(null); document.body.classList.remove('focus', 'reading'); }
    return;
  }
  if (inField) {
    if (e.key === 'Enter' && e.target.id === 'tagin') { e.preventDefault(); addTags(e.target.value, true); }
    else if (e.key === ',' && e.target.id === 'tagin') { e.preventDefault(); addTags(e.target.value, true); }
    else if (e.key === 'Enter' && e.target.id === 'wordin') { e.preventDefault(); addWord(e.target.value); }
    else if (e.key === 'Enter' && (e.target.id === 'why' || e.target.matches('input[data-set]:not([type=checkbox])'))) e.target.blur();
    else if (e.key === 'Enter' && e.target.id === 'say' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendDock(); }
    else if (e.key === 'Enter' && e.target.id === 'talkq') searchTalk();
    else if (e.key === 'Enter' && e.target === $('#feedsearch') && feedQuery && (kindFilter === 'all' || kindFilter === 'yt') && !entries.length) searchYouTube();
    return;
  }
  const k = e.key;
  if (k === '?') { toggleHelp(); e.preventDefault(); return; }
  if (k === '/') { const f = searchField(); f.focus(); f.select(); e.preventDefault(); return; }
  if (k === 'j' || k === 'k') { moveCur(k === 'j' ? 1 : -1); e.preventDefault(); return; }
  if ((k === 'Enter' || k === ' ') && e.target.closest && e.target.closest('button, a, summary')) return;  // the button with the focus answers
  if (k === 'ArrowRight' || k === 'ArrowLeft') { step(k === 'ArrowRight' ? 1 : -1); e.preventDefault(); return; }
  if (k === 'f') { toggleList(); return; }
  if (k === ' ') { const s = $('#scroll'); e.preventDefault(); if (s.scrollTop + s.clientHeight >= s.scrollHeight - 4 && piles()) step(1); else s.scrollBy({ top: s.clientHeight * .85, behavior: 'smooth' }); return; }
  if (view === 'talk' || view === 'messages') { if (k === 'r' && !$('#dockform').closest('[hidden]') && !$('#dockform').hidden) { $('#say').focus(); e.preventDefault(); } return; }
  const art = curArticle(); if (!art) return;
  const id = art.dataset.id, link = sel => { const l = art.querySelector(sel); if (l) window.open(l.href, '_blank', 'noopener'); };
  if ((k === 'o' || k === 'Enter') && oneOpen()) $('#ract button, #ract a')?.click();
  else if (k === 'o' || k === 'Enter') (art.querySelector('[data-a=abs]') || art.querySelector('.cover, .acts button, .acts a'))?.click();  // a paper's abstract; otherwise the item's first action
  else if (k === 's') setMark(id, 'saved', !saved.has(id));
  else if (k === 'm') setMark(id, 'seen', !seen.has(id));
  else if (k === 'a') link('.acts a[href*="/abs/"], .acts a[href]');
  else if (k === 'p') link('.acts a[href*="/pdf/"]');
  else if (k === 'c') art.querySelector('[data-a=citedby]')?.click();
  else if (k === 'r') art.querySelector('[data-a=refs]')?.click();
  else if (k === 'x') { if (!art.matches('.tile, .lone, .one')) toggleFold(art); }
  else return;
  e.preventDefault();
});

try { setCompact(localStorage.getItem('compact') === '1'); } catch (e) { /* ignore */ }
try { setOpen = localStorage.getItem('settingspage') || 'feed'; } catch (e) { /* ignore */ }
// the keys float over the page: a click beside them closes them
function closeOver() { const h = $('#help'), open = !h.hidden; h.hidden = true; return open; }
document.addEventListener('click', e => {
  if (e.target.closest('[data-close]')) { closeOver(); e.stopPropagation(); return; }
  if ($('#help').hidden || e.target.closest('.panel.over, .side, #msg') || !e.target.isConnected) return;
  e.stopPropagation(); e.preventDefault(); closeOver();
}, true);
document.querySelectorAll('[data-ic]').forEach(e => { e.innerHTML = ic(e.dataset.ic); });
window.addEventListener('load', () => typeset($('#list')));
// a picture that arrives late does not push the end of a conversation out of sight
let atEnd = false;
$('#scroll').addEventListener('scroll', e => { const s = e.target; atEnd = s.scrollTop + s.clientHeight >= s.scrollHeight - 40; }, { passive: true });
$('#list').addEventListener('load', e => { if (atEnd && (view === 'messages' || view === 'talk') && e.target.tagName === 'IMG') { const s = $('#scroll'); s.scrollTop = s.scrollHeight; } }, true);
document.addEventListener('error', e => { const i = e.target; if (i.dataset && i.dataset.small) { i.src = i.dataset.small; delete i.dataset.small; } else if (i.dataset && i.dataset.name && i.matches('img.av')) i.outerHTML = face(i.dataset.name); }, true);  // no large still of a video: its small one; no picture of a channel: its initial
let theme = null; try { theme = localStorage.getItem('theme'); } catch (e) { /* ignore */ }
applyTheme(theme);
$('#addhint').textContent = HINTS.yt;
if (location.hash === '#following') view = 'following';
if (location.hash === '#library') view = 'library';
if (location.hash === '#friends') view = 'friends';
if (location.hash === '#settings') { view = 'settings'; askClaude(); askInstagram(); }
if (location.hash === '#talk') view = 'talk';
if (location.hash === '#messages') view = 'messages';
if (location.hash === '#inbox') { kindFilter = 'all'; curEntry = 'inbox'; }
const srcHash = location.hash.match(/^#source\/(\w+)\/(.+)$/);
if (srcHash) setTimeout(() => openSource(srcHash[1], decodeURIComponent(srcHash[2])), 0);
load();
if (view === 'following') { loadSubs(); loadSync(); }
setInterval(() => { if (view === 'feed' && !axResults) load(true); else if (view === 'talk') { load(true); loadTalk(); } }, 60000);
