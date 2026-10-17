/**
 * Job Diligence Copilot - Content Script
 * Detects the active LinkedIn job and reports the company to the side panel.
 * Annotates each job card in the list with a fixed-height badge row.
 */

(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // Check if extension context is valid (avoids "Extension context invalidated")
  // ---------------------------------------------------------------------------
  function isExtensionValid() {
    return typeof chrome !== 'undefined' && !!chrome.runtime && !!chrome.runtime.id;
  }

  if (!isExtensionValid()) {
    console.warn('[Job Diligence] Extension context not ready or page needs refresh.');
    return;
  }

  console.log(
    '%c[Job Diligence Copilot]%c Initializing LinkedIn Job Detector...',
    'background: #0A66C2; color: #fff; font-weight: bold; padding: 2px 6px; border-radius: 3px;',
    'color: #0A66C2; font-weight: bold;'
  );

  let lastJobKey = null;
  let plan = 'free';
  const API_BASE = 'http://localhost:3000';

  const feed = JDFeed.create({
    getPlan() {
      return plan;
    },
    companyFromCard(card) {
      const el = card.querySelector(
        '.job-card-container__primary-description, .artdeco-entity-lockup__subtitle, a[href*="/company/"]'
      );
      return el ? cleanCompanyName(el.textContent) : '';
    },
    // One POST for the companies on screen. Cached companies come back at once;
    // a few uncached ones are fetched per call and the rest are asked for again.
    fetchBadges(names) {
      return JDSession.authorizedFetch(API_BASE + '/api/company/badges', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ names })
      }).then(async (res) => {
        if (res.status === 401) {
          await JDSession.clear();
          const error = new Error('Sign in required');
          error.code = 'auth';
          throw error;
        }
        if (!res.ok) throw new Error('Badge request failed (' + res.status + ')');
        return res.json();
      });
    }
  });

  // ---------------------------------------------------------------------------
  // Safe messaging to background worker
  // ---------------------------------------------------------------------------
  function safeSendMessage(message) {
    if (!isExtensionValid()) return;
    try {
      chrome.runtime.sendMessage(message, () => {
        // Suppress chrome.runtime.lastError if background worker didn't respond
        if (chrome.runtime.lastError) {
          // Silent ignore
        }
      });
    } catch (e) {
      // Ignored
    }
  }

  // ---------------------------------------------------------------------------
  // Sanitize extracted strings
  // ---------------------------------------------------------------------------
  function cleanText(text) {
    if (!text) return '';
    return text.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  }

  function cleanCompanyName(raw) {
    if (!raw) return '';
    let name = cleanText(raw);

    // Remove any trailing bullet point or location string (e.g., "Nielsen · Bengaluru")
    if (name.includes('·')) name = name.split('·')[0].trim();
    if (name.includes('•')) name = name.split('•')[0].trim();

    // Strip star rating if appended (e.g., "Nielsen 3.8 ★")
    name = name.replace(/\d(\.\d)?\s*★.*$/, '').trim();

    // Remove common action badges if caught in selection
    name = name.replace(/\b(Actively Hiring|Promoted|Easy Apply|Viewed|Reposed|Applied)\b/gi, '').trim();

    // Remove leading/trailing non-alphanumeric noise
    name = name.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '').trim();

    return name;
  }

  // ---------------------------------------------------------------------------
  // Extract Current Job ID
  // ---------------------------------------------------------------------------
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
    } catch (e) {}
    return null;
  }

  // ---------------------------------------------------------------------------
  // Multi-Strategy Detection Engine
  // ---------------------------------------------------------------------------
  function detectJob() {
    let companyName = '';
    let jobTitle = '';
    let location = '';
    const jobId = extractJobId();

    // -------------------------------------------------------------------------
    // Strategy 1: Active Job Card in the Left List (Fastest & most consistent)
    // -------------------------------------------------------------------------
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
      // Company in card
      const cardCompanyEl = activeCard.querySelector(
        '.job-card-container__primary-description, .artdeco-entity-lockup__subtitle, a[href*="/company/"], span.job-card-container__primary-description'
      );
      if (cardCompanyEl && cardCompanyEl.textContent.trim()) {
        companyName = cleanCompanyName(cardCompanyEl.textContent);
      }

      // Title in card
      const cardTitleEl = activeCard.querySelector(
        '.job-card-list__title, .artdeco-entity-lockup__title, strong, a[class*="job-title"]'
      );
      if (cardTitleEl && cardTitleEl.textContent.trim()) {
        jobTitle = cleanText(cardTitleEl.textContent);
      }

      // Location in card
      const cardLocEl = activeCard.querySelector(
        '.job-card-container__metadata-wrapper, li[class*="metadata"], .artdeco-entity-lockup__caption'
      );
      if (cardLocEl && cardLocEl.textContent.trim()) {
        location = cleanText(cardLocEl.textContent);
      }
    }

    // -------------------------------------------------------------------------
    // Strategy 2: Right-hand Job Details Container (Top Card)
    // -------------------------------------------------------------------------
    const rightDetails = document.querySelector(
      '.jobs-search__job-details, .jobs-details__main-content, .scaffold-layout__detail, .job-view-layout, main'
    );

    if (rightDetails) {
      // If company wasn't found in card, inspect the right pane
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
          if (el && el.textContent.trim()) {
            const candidate = cleanCompanyName(el.textContent);
            if (candidate && candidate.length > 1 && !candidate.toLowerCase().includes('linkedin')) {
              companyName = candidate;
              break;
            }
          }
        }
      }

      // Title in right pane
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
          if (el && el.textContent.trim()) {
            jobTitle = cleanText(el.textContent);
            break;
          }
        }
      }

      // Location in right pane
      if (!location) {
        const rightLocSelectors = [
          '.job-details-jobs-unified-top-card__primary-description-container span.tvm__text',
          '.jobs-unified-top-card__bullet',
          '.job-details-jobs-unified-top-card__bullet'
        ];
        for (const sel of rightLocSelectors) {
          const el = rightDetails.querySelector(sel);
          if (el && el.textContent.trim() && !el.textContent.includes('·')) {
            location = cleanText(el.textContent);
            break;
          }
        }
      }
    }

    // -------------------------------------------------------------------------
    // Strategy 3: JSON-LD Schema on Page (fallback for standalone job pages)
    // -------------------------------------------------------------------------
    if (!companyName) {
      try {
        const jsonLdScripts = document.querySelectorAll('script[type="application/ld+json"]');
        for (const script of jsonLdScripts) {
          const data = JSON.parse(script.textContent);
          if (data && data['@type'] === 'JobPosting') {
            if (data.hiringOrganization && data.hiringOrganization.name) {
              companyName = cleanCompanyName(data.hiringOrganization.name);
            }
            if (!jobTitle && data.title) jobTitle = cleanText(data.title);
            if (!location && data.jobLocation?.address?.addressLocality) {
              location = cleanText(data.jobLocation.address.addressLocality);
            }
            if (companyName) break;
          }
        }
      } catch (e) {}
    }

    if (!companyName) return null;

    return {
      companyName,
      jobTitle: jobTitle || 'Job Title',
      location: location || 'Location Not Specified',
      jobId: jobId || 'N/A'
    };
  }

  // ---------------------------------------------------------------------------
  // Processing Detected Job
  // ---------------------------------------------------------------------------
  function publish(job) {
    const jobKey = `${job.jobId}::${job.companyName}`;
    if (jobKey === lastJobKey) return;
    lastJobKey = jobKey;

    console.log(
      `%c[Job Diligence]%c Detected Company: %c${job.companyName}%c | Role: %c${job.jobTitle}%c | Loc: %c${job.location}%c | ID: %c${job.jobId}`,
      'background: #0A66C2; color: #fff; font-weight: bold; padding: 2px 6px; border-radius: 3px;',
      'color: #334155; font-weight: bold;',
      'color: #059669; font-weight: bold; font-size: 13px;',
      'color: #334155;',
      'color: #2563EB; font-weight: 500;',
      'color: #334155;',
      'color: #64748b;',
      'color: #334155;',
      'color: #7c3aed;'
    );

    safeSendMessage({
      type: 'COMPANY_DETECTED',
      payload: job
    });
  }

  function processDetection() {
    if (!isExtensionValid()) return;
    if (!window.location.pathname.includes('/jobs')) return;

    const job = detectJob();
    if (!job) return;
    publish(job);
  }

  // ---------------------------------------------------------------------------
  // Trigger Listeners: Throttled MutationObserver & Click Delegation
  // ---------------------------------------------------------------------------

  let debounceTimer = null;
  function scheduleCheck(delay = 100) {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      processDetection();
      if (window.location.pathname.includes('/jobs')) feed.annotate();
    }, delay);
  }

  function isSlotNode(node) {
    return node instanceof Element && (node.classList.contains('jd-feed-slot') || !!node.closest('.jd-feed-slot'));
  }

  function ourMutation(mutation) {
    if (mutation.target instanceof Element && mutation.target.closest('.jd-feed-slot')) return true;
    const nodes = [...mutation.addedNodes, ...mutation.removedNodes];
    return nodes.length > 0 && nodes.every(isSlotNode);
  }

  function planOf(account) {
    if (!account || account.plan !== 'pro') return 'free';
    if (account.periodEnd && account.periodEnd <= Date.now()) return 'free';
    return 'pro';
  }

  chrome.storage.local.get('jdAccount', (data) => {
    plan = planOf(data.jdAccount);
    if (window.location.pathname.includes('/jobs')) feed.annotate();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.jdAccount) return;
    const next = planOf(changes.jdAccount.newValue);
    if (next === plan) return;
    plan = next;
    feed.reset();
    if (window.location.pathname.includes('/jobs')) feed.annotate();
  });

  // 1. Initial check
  scheduleCheck(150);
  scheduleCheck(600);
  scheduleCheck(1500);

  // 2. Click delegation on job cards
  document.addEventListener(
    'click',
    (e) => {
      const card = e.target.closest(
        '.jobs-search-results__list-item, .job-card-container, [data-job-id], li[data-occludable-job-id]'
      );
      if (card) {
        // Immediate extract attempt from clicked card element
        const companyEl = card.querySelector(
          '.job-card-container__primary-description, .artdeco-entity-lockup__subtitle, a[href*="/company/"]'
        );
        if (companyEl && companyEl.textContent.trim()) {
          const cName = cleanCompanyName(companyEl.textContent);
          if (cName) {
            const titleEl = card.querySelector('.job-card-list__title, strong, h3');
            publish({
              companyName: cName,
              jobTitle: titleEl ? cleanText(titleEl.textContent) : 'Role',
              location: 'Active Job',
              jobId: card.dataset.jobId || card.dataset.occludableJobId || 'Active'
            });
          }
        }
        scheduleCheck(100);
        scheduleCheck(400);
        scheduleCheck(900);
      }
    },
    true
  );

  // 3. MutationObserver limited to jobs containers
  const observer = new MutationObserver((mutations) => {
    if (mutations.every(ourMutation)) return;
    scheduleCheck(200);
  });

  function startObserver() {
    const target =
      document.querySelector('.scaffold-layout__list-detail, .jobs-search-two-pane, main') || document.body;
    if (target) {
      observer.observe(target, { childList: true, subtree: true });
    }
  }

  startObserver();

  // 4. URL changes (SPA Navigation)
  let lastHref = location.href;
  setInterval(() => {
    if (!isExtensionValid()) {
      observer.disconnect();
      return;
    }
    if (location.href !== lastHref) {
      lastHref = location.href;
      scheduleCheck(100);
      scheduleCheck(500);
    }
  }, 400);
})();
