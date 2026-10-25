/**
 * Side panel for the active LinkedIn job.
 * Renders company name, review scores, layoffs in three blocks (status,
 * layoffs.fyi records, news), and the fetch date. Job ids stay out.
 */

const API_BASE = 'http://localhost:3000';

const LAYOFF_BADGE = {
  NONE_REPORTED: { label: 'No recent layoffs', tone: 'green' },
  RECENT_HEADLINES: { label: 'Recent layoff headlines', tone: 'amber' },
  CONFIRMED: { label: 'Layoffs reported', tone: 'red' }
};

const app = document.getElementById('app');

// Recently viewed companies live only in this browser profile. Nothing is sent
// to the backend: every successful lookup is snapshotted locally so the list
// renders instantly, costs no quota, and is unaffected by the shared cache.
const RECENT_KEY = 'jdRecent';
const RECENT_STORED = 20;
const RECENT_SHOWN = 5;
const RECENT_MAX_AGE_MS = 48 * 60 * 60 * 1000;

const LAYOFF_TAG = {
  CONFIRMED: { label: 'Layoffs reported', tone: 'red' },
  RECENT_HEADLINES: { label: 'Recent layoff news', tone: 'amber' }
};

let shownKey = null;
let phase = 'empty';
let requestSeq = 0;
let recent = [];
let signedIn = false;
let viewState = { phase: 'empty' };

function isExtensionPage() {
  return typeof chrome !== 'undefined' && !!chrome.runtime && !!chrome.runtime.id;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function formatRating(value) {
  if (value == null || Number.isNaN(Number(value))) return null;
  return Number(value).toFixed(1);
}

function formatCount(value) {
  if (value == null || Number.isNaN(Number(value))) return null;
  return `${Number(value).toLocaleString('en-IN')} reviews`;
}

function formatUpdated(timestamp) {
  if (!timestamp) return null;
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function ratingValue(value) {
  if (value == null || Number.isNaN(Number(value))) return null;
  return Number(value);
}

function relativeTime(at) {
  const seconds = Math.max(0, Math.round((Date.now() - Number(at || 0)) / 1000));
  if (seconds < 60) return 'Just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function readRecent() {
  return new Promise((resolve) => {
    if (!isExtensionPage()) {
      resolve(recent);
      return;
    }
    chrome.storage.local.get(RECENT_KEY, (data) => {
      resolve(Array.isArray(data?.[RECENT_KEY]) ? data[RECENT_KEY] : []);
    });
  });
}

function writeRecent(list) {
  return new Promise((resolve) => {
    if (!isExtensionPage()) {
      resolve();
      return;
    }
    chrome.storage.local.set({ [RECENT_KEY]: list }, resolve);
  });
}

async function readSignedIn() {
  try {
    const session = await JDSession.read();
    return Boolean(session && session.accessToken);
  } catch {
    return false;
  }
}

async function recordRecent(companyName, reviews, layoffs) {
  const key = companyName.trim().toLowerCase();
  const now = Date.now();
  const kept = (await readRecent()).filter((item) => {
    if (!item || !item.name) return false;
    if (now - Number(item.at || 0) >= RECENT_MAX_AGE_MS) return false;
    return String(item.name).trim().toLowerCase() !== key;
  });
  recent = [
    {
      name: companyName,
      at: now,
      ambitionBox: ratingValue(reviews?.ambitionBox?.rating),
      glassdoor: ratingValue(reviews?.glassdoor?.rating),
      layoff: layoffs?.status || null
    },
    ...kept
  ].slice(0, RECENT_STORED);
  await writeRecent(recent);
}

function recentToday() {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const from = start.getTime();
  return recent
    .filter((item) => item && item.name && Number(item.at || 0) >= from)
    .sort((a, b) => Number(b.at) - Number(a.at));
}

function recentSource(tone, label, value) {
  const group = el('span', `recent-source ${tone}`);
  group.appendChild(el('span', 'recent-dot'));
  group.appendChild(document.createTextNode(value == null ? `${label} n/a` : `${label} ${Number(value).toFixed(1)}`));
  return group;
}

function recentRow(item) {
  const row = el('div', 'recent-row');

  const top = el('div', 'recent-top');
  const identity = el('div', 'recent-identity');
  const name = el('button', 'recent-name', item.name);
  name.type = 'button';
  name.addEventListener('click', () => loadCompany(item.name, true));
  identity.appendChild(name);
  const tag = LAYOFF_TAG[item.layoff];
  if (tag) identity.appendChild(el('span', `recent-tag ${tag.tone}`, tag.label));
  top.appendChild(identity);
  top.appendChild(el('span', 'recent-time', relativeTime(item.at)));
  row.appendChild(top);

  const meta = el('div', 'recent-meta');
  meta.appendChild(recentSource('ambitionbox', 'AmbitionBox', item.ambitionBox));
  meta.appendChild(recentSource('glassdoor', 'Glassdoor', item.glassdoor));
  row.appendChild(meta);

  return row;
}

function recentBlock(excludeName) {
  const ignore = String(excludeName || '').trim().toLowerCase();
  const items = recentToday()
    .filter((item) => String(item.name).trim().toLowerCase() !== ignore)
    .slice(0, RECENT_SHOWN);
  if (!items.length) return null;

  const section = el('section', 'recent');
  const head = el('div', 'recent-head');
  head.appendChild(el('h2', 'section-label', 'Recently viewed'));
  head.appendChild(el('span', 'scale', 'Today'));
  section.appendChild(head);

  const list = el('div', 'recent-list');
  for (const item of items) list.appendChild(recentRow(item));
  section.appendChild(list);

  return section;
}

function ratingRow(name, result, tone) {
  const row = el('article', 'rating-row');
  const rating = formatRating(result?.rating);
  const count = formatCount(result?.reviews);

  const top = el('div', 'rating-top');
  const identity = el('div', 'rating-identity');
  identity.appendChild(el('span', `rating-dot ${tone}`));

  const text = el('div', 'rating-text');
  const title = result?.url ? el('a', 'rating-name', name) : el('span', 'rating-name', name);
  if (result?.url) {
    title.href = result.url;
    title.target = '_blank';
    title.rel = 'noopener noreferrer';
  }
  text.appendChild(title);
  if (count) text.appendChild(el('div', 'rating-count', count));
  identity.appendChild(text);
  top.appendChild(identity);

  if (rating) {
    const score = el('div', 'score');
    score.appendChild(el('span', 'star', '★'));
    score.appendChild(document.createTextNode(rating));
    top.appendChild(score);
  } else {
    top.appendChild(el('div', 'score missing', 'No rating'));
  }
  row.appendChild(top);

  const track = el('div', 'rating-track');
  const bar = el('div', 'rating-bar');
  const pct = rating ? Math.max(0, Math.min(100, (Number(rating) / 5) * 100)) : 0;
  bar.style.width = `${pct}%`;
  track.appendChild(bar);
  row.appendChild(track);

  return row;
}

function sourceNote() {
  const note = el('p', 'attribution');
  note.appendChild(document.createTextNode('Source: '));
  const link = el('a', null, 'layoffs.fyi');
  link.href = 'https://layoffs.fyi/';
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  note.appendChild(link);
  return note;
}

function signInButton(label) {
  const button = el('button', 'cta', label || 'Sign in with Google');
  button.type = 'button';
  button.addEventListener('click', async () => {
    button.disabled = true;
    const waiting = el('p', 'status', 'Continue with Google in the browser tab. This panel updates when that finishes.');
    app.appendChild(waiting);
    const result = await JDSession.signIn();
    if (result && result.ok) {
      signedIn = true;
      if (phase === 'empty') render({ phase: 'empty' });
      return;
    }
    waiting.remove();
    button.disabled = false;
    app.appendChild(el('p', 'error', (result && result.error) || 'Sign-in did not finish.'));
  });
  return button;
}

function openAccountPage() {
  if (typeof chrome === 'undefined') return;
  if (chrome.runtime?.openOptionsPage) {
    chrome.runtime.openOptionsPage();
    return;
  }
  if (chrome.tabs?.create && chrome.runtime?.getURL) {
    chrome.tabs.create({ url: chrome.runtime.getURL('options.html') });
  }
}

function installAccountButton() {
  const button = document.getElementById('account');
  if (!button) return;
  button.addEventListener('click', openAccountPage);
}

function render(state) {
  viewState = state;
  app.replaceChildren();

  if (state.phase === 'empty') {
    const intro = el('div', 'empty-intro');
    intro.appendChild(el('h2', 'section-label', 'Get started'));
    if (signedIn) {
      intro.appendChild(el('p', 'empty-title', 'No job open yet'));
      intro.appendChild(el('p', 'empty-copy', 'Open a job on LinkedIn to see company reviews and layoff signals.'));
      app.appendChild(intro);
      const emptyRecent = recentBlock();
      if (emptyRecent) app.appendChild(emptyRecent);
    } else {
      intro.appendChild(el('p', 'empty-title', 'Sign in to get started'));
      intro.appendChild(
        el(
          'p',
          'empty-copy',
          'Create a free account to check company reviews and layoff signals while you browse LinkedIn jobs.'
        )
      );
      app.appendChild(intro);
      app.appendChild(signInButton());
      app.appendChild(el('p', 'signin-note', 'Free to start · 5 company checks a day'));
    }
    return;
  }

  const companyBlock = el('div', 'company-block');
  companyBlock.appendChild(el('h2', 'section-label', 'Company'));
  companyBlock.appendChild(el('h1', 'company', state.companyName));
  app.appendChild(companyBlock);

  if (state.phase === 'signedOut') {
    app.appendChild(el('p', 'status', 'Sign in to see reviews and layoff signals.'));
    app.appendChild(signInButton());
    return;
  }

  if (state.phase === 'loading') {
    app.appendChild(el('p', 'status', 'Checking reviews and layoffs…'));
    return;
  }

  if (state.phase === 'error') {
    app.appendChild(el('p', 'error', state.message));
    const retry = el('button', 'retry', state.upgrade ? 'Upgrade' : 'Try again');
    retry.type = 'button';
    retry.addEventListener('click', () => {
      if (state.upgrade) JDSession.openBilling();
      else loadCompany(state.companyName, true);
    });
    app.appendChild(retry);
    const errorRecent = recentBlock(state.companyName);
    if (errorRecent) app.appendChild(errorRecent);
    return;
  }

  const reviews = el('section', 'reviews');
  const reviewsHead = el('div', 'reviews-head');
  reviewsHead.appendChild(el('h2', 'section-label', 'Reviews'));
  reviewsHead.appendChild(el('span', 'scale', 'out of 5'));
  reviews.appendChild(reviewsHead);
  reviews.appendChild(ratingRow('AmbitionBox', state.reviews?.ambitionBox, 'ambitionbox'));
  reviews.appendChild(ratingRow('Glassdoor', state.reviews?.glassdoor, 'glassdoor'));
  app.appendChild(reviews);

  const layoffs = state.layoffs || {};
  const badge = LAYOFF_BADGE[layoffs.status] || { label: 'Layoff status unknown', tone: 'amber' };
  const layoffBlock = el('section', 'layoffs');
  layoffBlock.appendChild(el('h2', 'section-label', 'Layoffs'));

  const statusSection = el('div', 'layoff-block');
  statusSection.appendChild(el('h3', 'sub-label', 'Status'));
  statusSection.appendChild(el('p', `badge ${badge.tone}`, badge.label));
  layoffBlock.appendChild(statusSection);

  const recordsSection = el('div', 'layoff-block');
  recordsSection.appendChild(el('h3', 'sub-label', 'Layoffs.fyi'));
  const records = layoffRecords(layoffs.dataset);
  if (records.length) {
    const list = el('ul', 'records');
    for (const record of records) {
      const li = el('li');
      const label = recordLabel(record);
      if (record.source) {
        const link = el('a', null, label);
        link.href = record.source;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        li.appendChild(link);
      } else {
        li.textContent = label;
      }
      list.appendChild(li);
    }
    recordsSection.appendChild(list);
  } else {
    recordsSection.appendChild(el('p', 'empty-records', 'No records in the last 6 months.'));
  }
  recordsSection.appendChild(sourceNote());
  layoffBlock.appendChild(recordsSection);

  const headlines = (layoffs.news?.headlines || []).slice(0, 2);
  if (headlines.length) {
    const newsSection = el('div', 'layoff-block');
    newsSection.appendChild(el('h3', 'sub-label', 'News'));
    const list = el('ul', 'headlines');
    for (const item of headlines) {
      const li = el('li');
      if (item.url) {
        const link = el('a', null, item.title);
        link.href = item.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        li.appendChild(link);
      } else {
        li.textContent = item.title;
      }
      list.appendChild(li);
    }
    newsSection.appendChild(list);
    layoffBlock.appendChild(newsSection);
  }

  app.appendChild(layoffBlock);

  const updated = formatUpdated(state.timestamp);
  if (updated) app.appendChild(el('p', 'updated', `Updated ${updated}`));

  const readyRecent = recentBlock(state.companyName);
  if (readyRecent) app.appendChild(readyRecent);
}

function recordDate(iso) {
  const [year, month, day] = String(iso || '').split('-').map(Number);
  if (!year || !month || !day) return iso || '';
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC'
  });
}

function recordLabel(record) {
  const count = record.laidOff
    ? `${Number(record.laidOff).toLocaleString('en-GB')} laid off`
    : record.percentage
      ? `${record.percentage}% of staff`
      : 'layoff recorded';
  return `${recordDate(record.date)} · ${count}`;
}

function layoffRecords(dataset) {
  const recentMatches = Array.isArray(dataset?.matches) ? dataset.matches : [];
  const older = Array.isArray(dataset?.olderMatches) ? dataset.olderMatches : [];
  const chosen = (recentMatches.length ? recentMatches : older).slice().sort((a, b) => String(b.date).localeCompare(String(a.date)));
  return chosen.slice(0, 3);
}

function errorMessage(status, code) {
  if (code === 'daily_quota') return 'You have checked 5 companies today. Upgrade to keep going.';
  if (status === 429) return 'Too many fresh lookups this hour. Companies already checked will still load.';
  if (status === 503) return 'Company lookups are paused. Try again shortly.';
  if (status === 502) return 'Review lookup failed. Try again in a moment.';
  return 'Could not load company diligence. Is the backend running?';
}

async function loadCompany(companyName, force) {
  const key = companyName.trim().toLowerCase();
  if (!force && key === shownKey && (phase === 'loading' || phase === 'ready')) return;
  shownKey = key;
  phase = 'loading';
  const seq = ++requestSeq;
  render({ phase: 'loading', companyName });

  // The diligence endpoint returns reviews and layoffs together, from a 14-day
  // cache when one exists. This panel shows the company, the two ratings, the
  // layoff status, and the fetch date — nothing else from the payload.
  try {
    const res = await JDSession.authorizedFetch(`${API_BASE}/api/company/diligence?name=${encodeURIComponent(companyName)}`);
    if (seq !== requestSeq) return;
    if (res.status === 401) {
      phase = 'signedOut';
      render({ phase: 'signedOut', companyName });
      return;
    }
    if (!res.ok) {
      let code = '';
      try {
        code = (await res.json()).code || '';
      } catch {
        code = '';
      }
      phase = 'error';
      render({
        phase: 'error',
        companyName,
        message: errorMessage(res.status, code),
        upgrade: code === 'daily_quota'
      });
      return;
    }
    const data = await res.json();
    if (seq !== requestSeq) return;
    await recordRecent(companyName, data.reviews, data.layoffs);
    if (seq !== requestSeq) return;
    phase = 'ready';
    render({
      phase: 'ready',
      companyName,
      reviews: data.reviews,
      layoffs: data.layoffs,
      timestamp: data.timestamp
    });
  } catch (error) {
    if (seq !== requestSeq) return;
    if (error && error.code === 'auth') {
      phase = 'signedOut';
      render({ phase: 'signedOut', companyName });
      return;
    }
    phase = 'error';
    render({ phase: 'error', companyName, message: errorMessage(0) });
  }
}

function onActiveJob(job) {
  if (!job?.companyName) return;
  loadCompany(job.companyName, false);
}

function watchExtension() {
  JDSession.syncAccount();
  chrome.storage.local.get('activeJob', (data) => onActiveJob(data.activeJob));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.activeJob) onActiveJob(changes.activeJob.newValue);
    if (changes.jdRecent && (phase === 'ready' || phase === 'empty' || phase === 'error')) {
      recent = Array.isArray(changes.jdRecent.newValue) ? changes.jdRecent.newValue : [];
      render(viewState);
    }
    if (changes.jdSession) {
      signedIn = Boolean(changes.jdSession.newValue && changes.jdSession.newValue.accessToken);
      if (phase === 'empty') {
        render({ phase: 'empty' });
        return;
      }
      if (phase === 'signedOut' && shownKey) {
        chrome.storage.local.get('activeJob', (data) => {
          if (data.activeJob?.companyName) loadCompany(data.activeJob.companyName, true);
        });
      }
    }
  });
}

function installPreview() {
  signedIn = true;
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const withinToday = (offset) => Math.max(startOfToday.getTime(), Date.now() - offset);
  recent = [
    { name: 'Atlassian', at: withinToday(60000), ambitionBox: 3.7, glassdoor: 4.0, layoff: 'RECENT_HEADLINES' },
    { name: 'Infosys', at: withinToday(2 * 3600000), ambitionBox: 3.7, glassdoor: 4.0, layoff: 'NONE_REPORTED' },
    { name: 'Zomato', at: withinToday(3 * 3600000), ambitionBox: 3.5, glassdoor: 3.5, layoff: 'CONFIRMED' },
    { name: 'Nielsen', at: withinToday(5 * 3600000), ambitionBox: 3.9, glassdoor: 3.8, layoff: 'NONE_REPORTED' },
    { name: 'Flipkart', at: withinToday(6 * 3600000), ambitionBox: 3.9, glassdoor: 4.0, layoff: 'NONE_REPORTED' }
  ];

  const bar = el('div', 'preview');
  bar.appendChild(el('p', null, 'Preview'));
  const samples = {
    Empty: null,
    'Empty (signed out)': { phase: 'empty', signedOut: true },
    Loading: { phase: 'loading', companyName: 'Nielsen' },
    Clear: {
      phase: 'ready',
      companyName: 'Infosys',
      timestamp: Date.UTC(2026, 9, 18),
      reviews: {
        ambitionBox: { rating: 3.7, reviews: 112, url: 'https://www.ambitionbox.com/' },
        glassdoor: { rating: 4.0, reviews: 237, url: 'https://www.glassdoor.co.in/' }
      },
      layoffs: {
        status: 'NONE_REPORTED',
        summary: 'No layoffs reported at Infosys in the last 6 months.',
        dataset: { attribution: 'Data from Layoffs.fyi', matches: [], olderMatches: [] },
        news: {
          headlines: [
            {
              title: 'Infosys co-founder Nandan Nilekani says applied AI is India\'s biggest opportunity, warns layoffs are inevit...',
              url: 'https://example.com/infosys'
            }
          ]
        }
      }
    },
    Headlines: {
      phase: 'ready',
      companyName: 'Atlassian',
      timestamp: Date.UTC(2026, 9, 18),
      reviews: {
        ambitionBox: { rating: 3.7, reviews: 112, url: 'https://www.ambitionbox.com/' },
        glassdoor: { rating: 4.0, reviews: 237, url: 'https://www.glassdoor.co.in/' }
      },
      layoffs: {
        status: 'RECENT_HEADLINES',
        summary: '4 recent news headlines mention layoffs at Atlassian (latest: 17 Oct 2026). No Layoffs.fyi record in the last 6 months. Last Layoffs.fyi record: 1,600 employees on 11 Mar 2026.',
        dataset: {
          attribution: 'Data from Layoffs.fyi',
          matches: [],
          olderMatches: [
            { date: '2026-03-11', laidOff: 1600, source: 'https://layoffs.fyi/' },
            { date: '2025-09-10', laidOff: 200, source: 'https://layoffs.fyi/' },
            { date: '2025-07-30', laidOff: 150, source: 'https://layoffs.fyi/' }
          ]
        },
        news: {
          headlines: [
            {
              title: 'Atlassian Layoffs: 1,600 Jobs Cut as Software Firm Behind \'Jira\' and \'Confluence\' Shifts Focus to AI',
              url: 'https://example.com/atlassian-1'
            },
            { title: 'Atlassian worker laid off, shares 40-min clip', url: 'https://example.com/atlassian-2' }
          ]
        }
      }
    },
    Confirmed: {
      phase: 'ready',
      companyName: 'Zomato',
      timestamp: Date.UTC(2026, 7, 31),
      reviews: {
        ambitionBox: { rating: 3.5, reviews: 3376, url: 'https://www.ambitionbox.com/' },
        glassdoor: { rating: 3.5, reviews: 3725, url: 'https://www.glassdoor.co.in/' }
      },
      layoffs: {
        status: 'CONFIRMED',
        summary: 'Zomato laid off 250 employees in the last 6 months (latest: 31 Aug 2026), per Layoffs.fyi.',
        dataset: {
          attribution: 'Data from Layoffs.fyi',
          matches: [{ date: '2026-08-31', laidOff: 250, source: 'https://layoffs.fyi/' }],
          olderMatches: []
        },
        news: { headlines: [] }
      }
    },
    'Signed out': { phase: 'signedOut', companyName: 'Nielsen' },
    Quota: {
      phase: 'error',
      companyName: 'Nielsen',
      message: 'You have checked 5 companies today. Upgrade to keep going.',
      upgrade: true
    },
    Error: { phase: 'error', companyName: 'Nielsen', message: 'Could not load company diligence. Is the backend running?' }
  };

  for (const [label, state] of Object.entries(samples)) {
    const button = el('button', null, label);
    button.type = 'button';
    button.addEventListener('click', () => {
      if (!state) {
        phase = 'empty';
        shownKey = null;
        signedIn = true;
        render({ phase: 'empty' });
        return;
      }
      signedIn = !state.signedOut;
      phase = state.phase;
      shownKey = state.companyName ? state.companyName.toLowerCase() : null;
      render(state);
    });
    bar.appendChild(button);
  }
  document.body.appendChild(bar);
  render({ phase: 'empty' });
}

installAccountButton();

if (isExtensionPage()) {
  watchExtension();
  Promise.all([readRecent(), readSignedIn()]).then(([list, isSignedIn]) => {
    recent = list;
    signedIn = isSignedIn;
    render(viewState);
  });
} else {
  installPreview();
}
