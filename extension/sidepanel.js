/**
 * Side panel for the active LinkedIn job.
 * Renders only the company name, review scores, layoff status, and the date
 * the diligence payload was fetched. Job ids and detection chrome stay out.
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

function ratingCard(name, result) {
  const card = el('article', 'rating');
  const rating = formatRating(result?.rating);
  const count = formatCount(result?.reviews);

  const title = result?.url ? el('a', 'rating-name', name) : el('span', 'rating-name', name);
  if (result?.url) {
    title.href = result.url;
    title.target = '_blank';
    title.rel = 'noopener noreferrer';
  }
  card.appendChild(title);

  if (rating) {
    const score = el('div', 'score');
    score.appendChild(el('span', 'star', '★'));
    score.appendChild(document.createTextNode(rating));
    card.appendChild(score);
    if (count) card.appendChild(el('div', 'count', count));
  } else {
    card.appendChild(el('div', 'score missing', 'No rating'));
  }

  return card;
}

function render(state) {
  app.replaceChildren();

  if (state.phase === 'empty') {
    app.appendChild(el('p', 'empty', 'Open a job on LinkedIn to see company reviews and layoff signals.'));
    return;
  }

  app.appendChild(el('h1', 'company', state.companyName));

  if (state.phase === 'signedOut') {
    app.appendChild(el('p', 'status', 'Sign in to see reviews and layoff signals.'));
    const signIn = el('button', 'retry', 'Sign in with Google');
    signIn.type = 'button';
    signIn.addEventListener('click', () => JDSession.signIn());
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

  const reviewsLabel = el('h2', 'section-label', 'Reviews');
  const ratings = el('div', 'ratings');
  ratings.appendChild(ratingCard('AmbitionBox', state.reviews?.ambitionBox));
  ratings.appendChild(ratingCard('Glassdoor', state.reviews?.glassdoor));
  app.appendChild(reviewsLabel);
  app.appendChild(ratings);

  const layoffs = state.layoffs || {};
  const badge = LAYOFF_BADGE[layoffs.status] || { label: 'Layoff status unknown', tone: 'amber' };
  const layoffBlock = el('section', 'layoffs');
  layoffBlock.appendChild(el('h2', 'section-label', 'Layoffs'));
  layoffBlock.appendChild(el('p', `badge ${badge.tone}`, badge.label));
  if (layoffs.summary) layoffBlock.appendChild(el('p', 'summary', layoffs.summary));

  const headlines = (layoffs.news?.headlines || []).slice(0, 2);
  if (headlines.length) {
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
    layoffBlock.appendChild(list);
  }

  if (layoffs.dataset?.attribution) {
    const note = el('p', 'attribution');
    note.appendChild(document.createTextNode('Data from '));
    const link = el('a', null, 'layoffs.fyi');
    link.href = 'https://layoffs.fyi/';
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    note.appendChild(link);
    layoffBlock.appendChild(note);
  }

  app.appendChild(layoffBlock);

  const updated = formatUpdated(state.timestamp);
  if (updated) app.appendChild(el('p', 'updated', `Updated ${updated}`));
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
      companyName: 'Nielsen',
      timestamp: Date.UTC(2026, 9, 11),
      reviews: {
        ambitionBox: { rating: 3.1, reviews: 1330, url: 'https://www.ambitionbox.com/overview/nielsen-overview' },
        glassdoor: { rating: 3, reviews: 8245, url: 'https://www.glassdoor.co.in/Reviews/Nielsen-Reviews-E3776.htm' }
      },
      layoffs: {
        status: 'NONE_REPORTED',
        summary: 'No layoffs reported at Nielsen in the last 6 months.',
        dataset: { attribution: 'Data from Layoffs.fyi' },
        news: { headlines: [] }
      }
    },
    Headlines: {
      phase: 'ready',
      companyName: 'Wipro',
      timestamp: Date.UTC(2026, 9, 11),
      reviews: {
        ambitionBox: { rating: 3.6, reviews: 41220, url: 'https://www.ambitionbox.com/' },
        glassdoor: { rating: null, reviews: null, url: null }
      },
      layoffs: {
        status: 'RECENT_HEADLINES',
        summary: '8 recent news headlines mention layoffs at Wipro, but no confirmed Layoffs.fyi record in the last 6 months.',
        dataset: { attribution: 'Data from Layoffs.fyi' },
        news: {
          headlines: [
            { title: 'Delhi Wipro employee shares shock of sudden layoff after 6 years', url: 'https://example.com/wipro' }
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
        dataset: { attribution: 'Data from Layoffs.fyi' },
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
