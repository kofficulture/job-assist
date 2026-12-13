import { cleanCompanyName, cleanText } from './text.js';

const PORTAL = 'linkedin';

function extractJobId() {
  try {
    const url = new URL(window.location.href);
    const queryId = url.searchParams.get('currentJobId');
    if (queryId) return queryId;

    const pathMatch = url.pathname.match(/\/jobs\/view\/(\d+)/);
    if (pathMatch) return pathMatch[1];

    const activeCard = document.querySelector(
      '.jobs-search-results-list__list-item--active, [data-job-id].active, .job-card-container--active'
    );
    if (activeCard) {
      if (activeCard.dataset.jobId) return activeCard.dataset.jobId;
      if (activeCard.dataset.occludableJobId) return activeCard.dataset.occludableJobId;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function detectActiveJob() {
  let companyName = '';
  let jobTitle = '';
  let location = '';
  const jobId = extractJobId();

  let activeCard = null;
  if (jobId) {
    activeCard = document.querySelector(
      `[data-job-id="${jobId}"], [data-occludable-job-id="${jobId}"], li[data-occludable-job-id="${jobId}"]`
    );
  }

  if (!activeCard) {
    activeCard = document.querySelector(
      '.jobs-search-results-list__list-item--active, .jobs-search-results__list-item--active, .job-card-container--active, li.active[data-job-id]'
    );
  }

  if (activeCard) {
    const cardCompanyEl = activeCard.querySelector(
      '.job-card-container__primary-description, .artdeco-entity-lockup__subtitle, a[href*="/company/"], span.job-card-container__primary-description'
    );
    if (cardCompanyEl?.textContent?.trim()) {
      companyName = cleanCompanyName(cardCompanyEl.textContent);
    }

    const cardTitleEl = activeCard.querySelector(
      '.job-card-list__title, .artdeco-entity-lockup__title, strong, a[class*="job-title"]'
    );
    if (cardTitleEl?.textContent?.trim()) {
      jobTitle = cleanText(cardTitleEl.textContent);
    }

    const cardLocEl = activeCard.querySelector(
      '.job-card-container__metadata-wrapper, li[class*="metadata"], .artdeco-entity-lockup__caption'
    );
    if (cardLocEl?.textContent?.trim()) {
      location = cleanText(cardLocEl.textContent);
    }
  }

  const rightDetails = document.querySelector(
    '.jobs-search__job-details, .jobs-details__main-content, .scaffold-layout__detail, .job-view-layout, main'
  );

  if (rightDetails) {
    if (!companyName) {
      const rightCompanySelectors = [
        'a.job-details-jobs-unified-top-card__company-name',
        '.job-details-jobs-unified-top-card__company-name a',
        '.job-details-jobs-unified-top-card__company-name',
        '.jobs-unified-top-card__company-name a',
        '.jobs-unified-top-card__company-name',
        '.job-details-jobs-unified-top-card__primary-description-container a[href*="/company/"]',
        '.jobs-unified-top-card__primary-description a[href*="/company/"]',
        'a[href*="/company/"]',
        '[data-tracking-control-name*="company_name"]',
        '[data-tracking-control-name*="org-name"]'
      ];

      for (const sel of rightCompanySelectors) {
        const el = rightDetails.querySelector(sel);
        if (el?.textContent?.trim()) {
          const candidate = cleanCompanyName(el.textContent);
          if (candidate && candidate.length > 1 && !candidate.toLowerCase().includes('linkedin')) {
            companyName = candidate;
            break;
          }
        }
      }
    }

    if (!jobTitle) {
      const rightTitleSelectors = [
        'h1.job-details-jobs-unified-top-card__job-title',
        'h1.jobs-unified-top-card__job-title',
        '.job-details-jobs-unified-top-card h1',
        '.jobs-unified-top-card h1',
        'h1.t-24.t-bold',
        'h1'
      ];
      for (const sel of rightTitleSelectors) {
        const el = rightDetails.querySelector(sel);
        if (el?.textContent?.trim()) {
          jobTitle = cleanText(el.textContent);
          break;
        }
      }
    }

    if (!location) {
      const rightLocSelectors = [
        '.job-details-jobs-unified-top-card__primary-description-container span.tvm__text',
        '.jobs-unified-top-card__bullet',
        '.job-details-jobs-unified-top-card__bullet'
      ];
      for (const sel of rightLocSelectors) {
        const el = rightDetails.querySelector(sel);
        if (el?.textContent?.trim() && !el.textContent.includes('·')) {
          location = cleanText(el.textContent);
          break;
        }
      }
    }
  }

  if (!companyName) {
    try {
      const jsonLdScripts = document.querySelectorAll('script[type="application/ld+json"]');
      for (const script of jsonLdScripts) {
        const data = JSON.parse(script.textContent);
        if (data?.['@type'] === 'JobPosting') {
          if (data.hiringOrganization?.name) {
            companyName = cleanCompanyName(data.hiringOrganization.name);
          }
          if (!jobTitle && data.title) jobTitle = cleanText(data.title);
          if (!location && data.jobLocation?.address?.addressLocality) {
            location = cleanText(data.jobLocation.address.addressLocality);
          }
          if (companyName) break;
        }
      }
    } catch {
      /* ignore */
    }
  }

  if (!companyName) return null;

  return {
    companyName,
    jobTitle: jobTitle || 'Job Title',
    location: location || 'Location Not Specified',
    jobId: jobId || 'N/A',
    portal: PORTAL
  };
}

function isSlotNode(node) {
  return node instanceof Element && (node.classList.contains('ja-feed-slot') || !!node.closest('.ja-feed-slot'));
}

/** @type {import('./types.js').JobSiteModule} */
export const linkedInJobs = {
  id: PORTAL,
  name: 'LinkedIn Jobs',

  matches() {
    return /(^|\.)linkedin\.com$/i.test(window.location.hostname);
  },

  isActiveContext() {
    return window.location.pathname.includes('/jobs');
  },

  detectActiveJob,

  clickCardSelector:
    '.jobs-search-results__list-item, .job-card-container, [data-job-id], li[data-occludable-job-id]',

  onCardClick(card, { publish, cleanCompanyName: cleanName, cleanText: clean }) {
    const companyEl = card.querySelector(
      '.job-card-container__primary-description, .artdeco-entity-lockup__subtitle, a[href*="/company/"]'
    );
    if (!companyEl?.textContent?.trim()) return;

    const cName = cleanName(companyEl.textContent);
    if (!cName) return;

    const titleEl = card.querySelector('.job-card-list__title, strong, h3');
    publish({
      companyName: cName,
      jobTitle: titleEl ? clean(titleEl.textContent) : 'Role',
      location: 'Active Job',
      jobId: card.dataset.jobId || card.dataset.occludableJobId || 'Active',
      portal: PORTAL
    });
  },

  observerRoot() {
    return document.querySelector('.scaffold-layout__list-detail, .jobs-search-two-pane, main');
  },

  ignoreMutation(mutation) {
    if (mutation.target instanceof Element && mutation.target.closest('.ja-feed-slot')) return true;
    const nodes = [...mutation.addedNodes, ...mutation.removedNodes];
    return nodes.length > 0 && nodes.every(isSlotNode);
  },

  feed: {
    cardSelector: '.job-card-container',
    companyFromCard(card) {
      const el = card.querySelector(
        '.job-card-container__primary-description, .artdeco-entity-lockup__subtitle, a[href*="/company/"]'
      );
      return el ? cleanCompanyName(el.textContent) : '';
    },
    ignoreMutation(mutation) {
      return linkedInJobs.ignoreMutation(mutation);
    }
  }
};