(() => {
  'use strict';

  const $ = (sel, el = document) => el.querySelector(sel);
  const store = {
    get(key, fallback) {
      try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
    },
  };

  const SAVED_ID = 'saved';
  const STALE_MS = 5 * 60 * 1000;

  let sections = [];
  let active = store.get('active', 'top');
  let readIds = store.get('read', []);
  let readSet = new Set(readIds);
  let saved = store.get('saved', []);
  let loadedAt = 0;
  let requestSeq = 0;

  const feedEl = $('#feed');
  const tabsEl = $('#tabs');
  const footEl = $('#foot');
  const refreshBtn = $('#refresh');

  const BOOKMARK = '<svg viewBox="0 0 24 24" width="22" height="22" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M6 4h12v17l-6-4.5L6 21z"/></svg>';

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  // Data files are rebuilt on a schedule; "no-cache" always checks for a newer copy.
  async function getData(name) {
    const res = await fetch('data/' + name + '.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error('Request failed');
    return res.json();
  }

  function timeAgo(ts) {
    const s = Math.max(0, Math.floor(Date.now() / 1000) - ts);
    if (s < 90) return 'now';
    if (s < 3600) return Math.round(s / 60) + 'm';
    if (s < 86400) return Math.round(s / 3600) + 'h';
    return Math.round(s / 86400) + 'd';
  }

  function markRead(id) {
    if (readSet.has(id)) return;
    readSet.add(id);
    readIds.push(id);
    if (readIds.length > 3000) readIds = readIds.slice(-3000);
    store.set('read', readIds);
  }

  function isSaved(id) { return saved.some((s) => s.id === id); }

  function toggleSave(item, button) {
    if (isSaved(item.id)) {
      saved = saved.filter((s) => s.id !== item.id);
    } else {
      saved.unshift(item);
    }
    store.set('saved', saved);
    button.setAttribute('aria-pressed', String(isSaved(item.id)));
    if (active === SAVED_ID) renderSaved();
  }

  /* ---------- rendering ---------- */

  function linkTo(item, cls) {
    const a = el('a', cls, item.title);
    a.href = item.link;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.addEventListener('click', () => {
      markRead(item.id);
      const root = a.closest('.story, .feature');
      if (root) root.classList.add('is-read');
    });
    return a;
  }

  function metaRow(item) {
    const meta = el('div', 'meta');
    const src = el('span', 'src', item.source || 'News');
    const dot = el('span', 'dot');
    const when = el('time', '', timeAgo(item.ts));
    when.dateTime = new Date(item.ts * 1000).toISOString();
    when.title = new Date(item.ts * 1000).toLocaleString();
    const save = el('button', 'save');
    save.type = 'button';
    save.innerHTML = BOOKMARK;
    save.setAttribute('aria-label', 'Save story');
    save.setAttribute('aria-pressed', String(isSaved(item.id)));
    save.addEventListener('click', () => toggleSave(item, save));
    meta.append(src, dot, when, save);
    return meta;
  }

  function photo(item, cls) {
    const img = el('img', cls);
    img.src = item.image;
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => img.remove());
    return img;
  }

  function featureCard(item) {
    const card = el('article', 'feature' + (readSet.has(item.id) ? ' is-read' : ''));
    card.append(photo(item, 'photo'));
    const body = el('div', 'body');
    const h = el('h2');
    h.append(linkTo(item));
    body.append(h);
    if (item.summary) body.append(el('p', 'summary', item.summary));
    body.append(metaRow(item));
    card.append(body);
    return card;
  }

  function storyRow(item) {
    const row = el('article', 'story' + (readSet.has(item.id) ? ' is-read' : ''));
    const text = el('div', 'text');
    const h = el('h2', 'hl');
    const dot = el('span', 'unread');
    h.append(dot, linkTo(item));
    text.append(h, metaRow(item));
    row.append(text);
    if (item.image) {
      const wrap = el('a', 'thumb-link');
      wrap.href = item.link;
      wrap.target = '_blank';
      wrap.rel = 'noopener noreferrer';
      wrap.tabIndex = -1;
      wrap.setAttribute('aria-hidden', 'true');
      wrap.addEventListener('click', () => { markRead(item.id); row.classList.add('is-read'); });
      wrap.append(photo(item, 'thumb'));
      row.append(wrap);
    }
    return row;
  }

  function renderItems(items, plain) {
    feedEl.replaceChildren();
    let list = items;
    if (!plain && items.length && items[0].image && active !== SAVED_ID) {
      feedEl.append(featureCard(items[0]));
      list = items.slice(1);
    }
    const frag = document.createDocumentFragment();
    list.forEach((item) => frag.append(storyRow(item)));
    feedEl.append(frag);
  }

  function renderMessage(title, text) {
    feedEl.replaceChildren();
    const card = el('div', 'card');
    card.append(el('h2', '', title), el('p', '', text));
    feedEl.append(card);
  }

  function renderSkeleton() {
    feedEl.replaceChildren();
    for (let i = 0; i < 5; i++) feedEl.append(el('div', 'skeleton'));
  }

  function renderSaved() {
    footEl.textContent = '';
    if (!saved.length) {
      renderMessage('Nothing saved yet', 'Tap the bookmark on any story to keep it here.');
      return;
    }
    renderItems(saved);
  }

  function renderTabs() {
    tabsEl.replaceChildren();
    [...sections, { id: SAVED_ID, title: 'Saved' }].forEach((s) => {
      const b = el('button', 'tab', s.title);
      b.type = 'button';
      b.dataset.id = s.id;
      b.setAttribute('aria-current', String(s.id === active));
      b.addEventListener('click', () => select(s.id));
      tabsEl.append(b);
    });
    const cur = tabsEl.querySelector('[aria-current="true"]');
    if (cur) cur.scrollIntoView({ inline: 'center', block: 'nearest' });
  }

  /* ---------- search ---------- */

  const searchForm = $('#search-form');
  const searchInput = $('#q');
  const searchToggle = $('#search-toggle');
  let searchTimer = 0;

  function openSearch(open) {
    searchForm.hidden = !open;
    searchToggle.setAttribute('aria-expanded', String(open));
    if (open) {
      searchInput.focus();
    } else {
      searchInput.value = '';
      clearTimeout(searchTimer);
      if (active !== SAVED_ID) load(active); else renderSaved();
    }
  }

  async function searchAll(q) {
    const words = (q.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).slice(0, 6);
    if (!words.length) return [];
    const loaded = await Promise.allSettled(sections.map((s) => getData('section-' + s.id)));
    const ok = loaded.filter((r) => r.status === 'fulfilled');
    if (!ok.length) throw new Error('Check your internet connection, then try again.');
    const seen = new Set();
    const hits = [];
    ok.forEach((r) => r.value.items.forEach((it) => {
      if (seen.has(it.id)) return;
      const hay = (it.title + ' ' + it.summary + ' ' + it.source).toLowerCase();
      if (words.every((w) => hay.includes(w))) { seen.add(it.id); hits.push(it); }
    }));
    return hits.sort((a, b) => b.ts - a.ts).slice(0, 60);
  }

  async function runSearch() {
    const q = searchInput.value.trim();
    if (!q) { if (active !== SAVED_ID) load(active); else renderSaved(); return; }
    const seq = ++requestSeq;
    try {
      const items = await searchAll(q);
      if (seq !== requestSeq) return;
      if (!items.length) {
        renderMessage('No matches', 'Search covers the stories currently loaded in every section.');
        footEl.textContent = '';
        return;
      }
      renderItems(items, true);
      footEl.textContent = items.length + ' result' + (items.length === 1 ? '' : 's');
    } catch (err) {
      if (seq === requestSeq) renderMessage('Search failed', err.message);
    }
  }

  function setupSearch() {
    searchToggle.addEventListener('click', () => openSearch(searchForm.hidden));
    searchForm.addEventListener('submit', (e) => { e.preventDefault(); searchInput.blur(); runSearch(); });
    searchInput.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(runSearch, 250);
    });
  }

  function select(id) {
    if (!searchForm.hidden) { searchForm.hidden = true; searchInput.value = ''; searchToggle.setAttribute('aria-expanded', 'false'); }
    active = id;
    store.set('active', id);
    renderTabs();
    window.scrollTo(0, 0);
    load(id);
  }

  function setFooter(data) {
    const parts = [];
    if (data.updated) parts.push('Updated ' + new Date(data.updated * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
    if (data.errors && data.errors.length) parts.push(data.errors.length + ' source' + (data.errors.length > 1 ? 's' : '') + ' unavailable');
    footEl.textContent = parts.join(' · ');
  }

  /* ---------- loading ---------- */

  async function load(id, opts = {}) {
    if (id === SAVED_ID) { renderSaved(); return; }
    const seq = ++requestSeq;
    if (opts.force) refreshBtn.classList.add('spin');
    else renderSkeleton();
    try {
      const data = await getData('section-' + id);
      if (seq !== requestSeq) return;
      loadedAt = Date.now();
      if (!data.items || !data.items.length) {
        renderMessage('No stories right now', 'The sources for this tab did not load. They are tried again about every 30 minutes.');
        setFooter(data);
        return;
      }
      renderItems(data.items);
      setFooter(data);
    } catch (err) {
      if (seq !== requestSeq) return;
      renderMessage('Cannot load headlines', 'Check your internet connection, then tap refresh.');
    } finally {
      if (seq === requestSeq) refreshBtn.classList.remove('spin');
    }
  }

  /* ---------- settings ---------- */

  function setupSettings() {
    const dlg = $('#settings');
    const msg = $('#settings-msg');
    $('#gear').addEventListener('click', () => {
      msg.textContent = '';
      dlg.showModal();
    });
    $('#settings-close').addEventListener('click', () => dlg.close());
    $('#clear-read').addEventListener('click', () => {
      readIds = []; readSet = new Set(); store.set('read', []);
      msg.textContent = 'Read history cleared.';
      if (active !== SAVED_ID) load(active);
    });
  }

  /* ---------- start ---------- */

  async function init() {
    $('#dateline').textContent = new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
    setupSettings();
    setupSearch();
    refreshBtn.addEventListener('click', () => { if (active !== SAVED_ID) load(active, { force: true }); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && searchForm.hidden && Date.now() - loadedAt > STALE_MS) {
        $('#dateline').textContent = new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
        load(active);
      }
    });
    try {
      const info = await getData('sections');
      sections = info.sections;
    } catch (err) {
      renderMessage('Cannot load headlines', 'Check your internet connection, then reload.');
      return;
    }
    if (active !== SAVED_ID && !sections.some((s) => s.id === active)) active = sections.length ? sections[0].id : SAVED_ID;
    renderTabs();
    load(active);
  }

  init();
})();
