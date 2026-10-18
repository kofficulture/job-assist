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

let shownKey = null;
let phase = 'empty';
let requestSeq = 0;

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

function render(state) {
  app.replaceChildren();

  if (state.phase === 'empty') {
    app.appendChild(el('p', 'empty', 'Open a job on LinkedIn to see company reviews and layoff signals.'));
    return;
  }

  const companyBlock = el('div', 'company-block');
  companyBlock.appendChild(el('h2', 'section-label', 'Company'));
  companyBlock.appendChild(el('h1', 'company', state.companyName));
  app.appendChild(companyBlock);

  if (state.phase === 'signedOut') {
    app.appendChild(el('p', 'status', 'Sign in to see reviews and layoff signals.'));
    const signIn = el('button', 'retry', 'Sign in with Google');
    signIn.type = 'button';
    signIn.addEventListener('click', async () => {
      signIn.disabled = true;
      const waiting = el('p', 'status', 'Continue with Google in the browser tab. This panel updates when that finishes.');
      app.appendChild(waiting);
      const result = await JDSession.signIn();
      if (result && result.ok) return;
      waiting.remove();
      signIn.disabled = false;
      app.appendChild(el('p', 'error', (result && result.error) || 'Sign-in did not finish.'));
    });
    app.appendChild(signIn);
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
  const recent = Array.isArray(dataset?.matches) ? dataset.matches : [];
  const older = Array.isArray(dataset?.olderMatches) ? dataset.olderMatches : [];
  const chosen = (recent.length ? recent : older).slice().sort((a, b) => String(b.date).localeCompare(String(a.date)));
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
    if (changes.jdSession && phase === 'signedOut' && shownKey) {
      chrome.storage.local.get('activeJob', (data) => {
        if (data.activeJob?.companyName) loadCompany(data.activeJob.companyName, true);
      });
    }
  });
}

function installPreview() {
  const bar = el('div', 'preview');
  bar.appendChild(el('p', null, 'Preview'));
  const samples = {
    Empty: null,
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
        render({ phase: 'empty' });
        return;
      }
      phase = state.phase;
      shownKey = state.companyName.toLowerCase();
      render(state);
    });
    bar.appendChild(button);
  }
  document.body.appendChild(bar);
  render({ phase: 'empty' });
}

if (isExtensionPage()) {
  render({ phase: 'empty' });
  watchExtension();
} else {
  installPreview();
}
