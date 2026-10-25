/**
 * Inline badges for the LinkedIn job-card list.
 * Free: a locked pill in a fixed-height row.
 * Pro: ★ AmbitionBox | ★ Glassdoor | ⚠ Layoff, painted into that same row
 * so filling in the text does not move the card.
 */
(function (root) {
  'use strict';

  const SLOT_PX = 22;
  const FONT_HREF = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap';
  const FONT_STACK = "'Inter', -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, Helvetica, Arial, sans-serif";

  // The badge row is injected into the LinkedIn page, which does not ship Inter.
  // Load the Google font once so `.jd-feed-slot` renders in Inter.
  function installFont() {
    if (document.getElementById('jd-inter-font')) return;
    const head = document.head || document.documentElement;
    if (!head) return;
    for (const href of ['https://fonts.googleapis.com', 'https://fonts.gstatic.com']) {
      const preconnect = document.createElement('link');
      preconnect.rel = 'preconnect';
      preconnect.href = href;
      preconnect.crossOrigin = 'anonymous';
      head.appendChild(preconnect);
    }
    const font = document.createElement('link');
    font.id = 'jd-inter-font';
    font.rel = 'stylesheet';
    font.href = FONT_HREF;
    head.appendChild(font);
  }

  function installStyles() {
    installFont();
    if (document.getElementById('jd-feed-styles')) return;
    const style = document.createElement('style');
    style.id = 'jd-feed-styles';
    style.textContent = `
      .jd-feed-slot {
        all: initial;
        display: block !important;
        box-sizing: border-box !important;
        height: ${SLOT_PX}px !important;
        min-height: ${SLOT_PX}px !important;
        max-height: ${SLOT_PX}px !important;
        margin: 6px 0 0 !important;
        padding: 0 !important;
        overflow: hidden !important;
        white-space: nowrap !important;
        text-overflow: ellipsis !important;
        font-family: ${FONT_STACK} !important;
        font-size: 11px !important;
        font-weight: 600 !important;
        line-height: ${SLOT_PX}px !important;
        color: #44403c !important;
      }
      .jd-feed-slot.is-locked { color: #57534e !important; }
      .jd-feed-slot.is-locked::before {
        content: "";
        display: inline-block;
        width: 8px;
        height: 8px;
        margin: 0 6px 1px 0;
        border: 1.5px solid currentColor;
        border-radius: 2px;
        vertical-align: middle;
        box-sizing: border-box;
      }
      .jd-feed-slot.is-pro { color: #1c1917 !important; }
      .jd-feed-slot .jd-warn { color: #b54708 !important; }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function ensureSlot(card) {
    let slot = card.querySelector(':scope > .jd-feed-slot');
    if (!slot) {
      slot = document.createElement('div');
      slot.className = 'jd-feed-slot';
      card.appendChild(slot);
    }
    return slot;
  }

  function formatScore(value, label) {
    if (value == null || Number.isNaN(Number(value))) return '– ' + label;
    return '★ ' + Number(value).toFixed(1) + ' ' + label;
  }

  function formatBadge(row) {
    if (row.quota) return 'Daily limit';
    if (row.limited) return 'Limit reached';
    const hasLayoff = row.layoff === 'CONFIRMED' || row.layoff === 'RECENT_HEADLINES';
    if (row.ambitionBox == null && row.glassdoor == null && !hasLayoff) return 'No ratings';
    const parts = [formatScore(row.ambitionBox, 'Amb'), formatScore(row.glassdoor, 'GD')];
    if (hasLayoff) parts.push('⚠ Layoff');
    return parts.join(' | ');
  }

  function paintSlot(slot, mode, text) {
    slot.classList.toggle('is-locked', mode === 'free');
    slot.classList.toggle('is-pending', mode === 'pending');
    slot.classList.toggle('is-pro', mode === 'pro');
    slot.textContent = text;
  }

  function paintBadge(slot, row) {
    slot.classList.remove('is-locked', 'is-pending');
    slot.classList.add('is-pro');
    const hasLayoff = row.layoff === 'CONFIRMED' || row.layoff === 'RECENT_HEADLINES';
    if (row.quota || row.limited || (row.ambitionBox == null && row.glassdoor == null && !hasLayoff)) {
      slot.textContent = formatBadge(row);
      return;
    }
    slot.replaceChildren();
    const piece = (text, warn) => {
      const span = document.createElement('span');
      if (warn) span.className = 'jd-warn';
      span.textContent = text;
      slot.appendChild(span);
    };
    piece(formatScore(row.ambitionBox, 'Amb'), false);
    slot.appendChild(document.createTextNode(' | '));
    piece(formatScore(row.glassdoor, 'GD'), false);
    if (hasLayoff) {
      slot.appendChild(document.createTextNode(' | '));
      piece('⚠ Layoff', true);
    }
  }

  function create(options) {
    installStyles();
    const cache = new Map();
    const inflight = new Set();
    let retryTimer = null;
    let requestSeq = 0;

    function rootEl() {
      if (typeof options.root === 'function') return options.root() || document;
      return options.root || document;
    }

    function remember(row) {
      if (!row || !row.company || row.pending) return;
      cache.set(row.company.toLowerCase(), row);
    }

    function request(names) {
      const seq = ++requestSeq;
      names.forEach((name) => inflight.add(name.toLowerCase()));
      Promise.resolve()
        .then(() => options.fetchBadges(names))
        .then((data) => {
          if (seq !== requestSeq) return;
          const results = (data && data.results) || [];
          results.forEach(remember);
          names.forEach((name) => {
            const key = name.toLowerCase();
            inflight.delete(key);
            if (!cache.has(key) && data && (data.quota || data.limited)) {
              cache.set(key, { company: name, quota: !!data.quota, limited: !!data.limited, pending: false });
            }
          });
          annotate();
          if (!data?.quota && !data?.limited && results.some((row) => row.pending)) {
            clearTimeout(retryTimer);
            retryTimer = setTimeout(annotate, 700);
          }
        })
        .catch((error) => {
          if (seq !== requestSeq) return;
          names.forEach((name) => inflight.delete(name.toLowerCase()));
          if (error && error.code === 'auth') return;
          names.forEach((name) => {
            const key = name.toLowerCase();
            if (!cache.has(key)) cache.set(key, { company: name, limited: true, pending: false });
          });
          annotate();
        });
    }

    function annotate() {
      const needed = [];
      const seen = new Set();
      rootEl().querySelectorAll('.job-card-container').forEach((card) => {
        const name = options.companyFromCard(card);
        if (!name) return;
        const slot = ensureSlot(card);
        const key = name.toLowerCase();
        const plan = options.getPlan() === 'pro' ? 'pro' : 'free';

        if (plan === 'free') {
          if (slot.dataset.jdMode === 'free' && slot.dataset.jdCompany === name) return;
          slot.dataset.jdMode = 'free';
          slot.dataset.jdCompany = name;
          slot.dataset.jdState = 'ready';
          paintSlot(slot, 'free', 'Unlock Badges for 25 Jobs');
          return;
        }

        const known = cache.get(key);
        if (known) {
          const text = formatBadge(known);
          if (slot.dataset.jdMode === 'pro' && slot.dataset.jdCompany === name && slot.dataset.jdState === 'ready' && slot.textContent === text) {
            return;
          }
          slot.dataset.jdMode = 'pro';
          slot.dataset.jdCompany = name;
          slot.dataset.jdState = 'ready';
          paintBadge(slot, known);
          return;
        }

        if (!(slot.dataset.jdMode === 'pro' && slot.dataset.jdCompany === name && slot.dataset.jdState === 'pending')) {
          slot.dataset.jdMode = 'pro';
          slot.dataset.jdCompany = name;
          slot.dataset.jdState = 'pending';
          paintSlot(slot, 'pending', '\u00a0');
        }
        if (!inflight.has(key) && !seen.has(key)) {
          seen.add(key);
          needed.push(name);
        }
      });
      if (needed.length) request(needed);
    }

    function reset() {
      requestSeq += 1;
      clearTimeout(retryTimer);
      cache.clear();
      inflight.clear();
    }

    return { annotate, reset, formatBadge };
  }

  root.JDFeed = { create, formatBadge, SLOT_PX };
})(typeof globalThis !== 'undefined' ? globalThis : this);
