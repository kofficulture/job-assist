import { activeJobSiteModule } from './registry.js';
import { cleanCompanyName, cleanText } from './text.js';

function isExtensionValid() {
  return typeof chrome !== 'undefined' && !!chrome.runtime?.id;
}

function safeSendMessage(message) {
  if (!isExtensionValid()) return;
  try {
    chrome.runtime.sendMessage(message, () => {
      void chrome.runtime.lastError;
    });
  } catch {
    /* ignored */
  }
}

/**
 * @param {Object} options
 * @param {(names: string[]) => Promise<unknown>} options.fetchBadges
 */
export function startJobSiteHost(options) {
  if (globalThis.__JA_JOB_SITE_HOST__) return globalThis.__JA_JOB_SITE_HOST__;
  if (!isExtensionValid()) {
    console.warn('[Job Assist] Extension context not ready or page needs refresh.');
    return;
  }

  const module = activeJobSiteModule();
  if (!module) return;

  console.log(
    `%c[Job Assist]%c Job site: %c${module.name}`,
    'background: #0A66C2; color: #fff; font-weight: bold; padding: 2px 6px; border-radius: 3px;',
    'color: #334155; font-weight: bold;',
    'color: #0A66C2; font-weight: bold;'
  );

  let lastJobKey = null;
  let debounceTimer = null;
  let lastHref = location.href;

  /** @type {{ annotate: Function, reset: Function } | null} */
  let feed = null;

  if (module.feed && typeof globalThis.JAFeed?.create === 'function') {
    feed = globalThis.JAFeed.create({
      getPlan() {
        return 'pro';
      },
      companyFromCard: module.feed.companyFromCard,
      fetchBadges: options.fetchBadges
    });
  }

  function contextActive() {
    return module.isActiveContext ? module.isActiveContext() : module.matches();
  }

  function publish(job) {
    const jobKey = `${job.portal || module.id}::${job.jobId}::${job.companyName}`;
    if (jobKey === lastJobKey) return;
    lastJobKey = jobKey;

    console.log(
      `%c[Job Assist]%c Detected Company: %c${job.companyName}%c | Role: %c${job.jobTitle}%c | Loc: %c${job.location}%c | ID: %c${job.jobId}`,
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
    if (!isExtensionValid() || !contextActive()) return;

    const job = module.detectActiveJob();
    if (!job) return;
    publish(job);
  }

  function runCheck() {
    processDetection();
    if (contextActive() && feed) feed.annotate();
  }

  /** Debounced re-check after DOM churn (each call resets the timer). */
  function scheduleCheck(delay = 100) {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(runCheck, delay);
  }

  /** One-shot timers for first paint — must not cancel each other. */
  function scheduleCheckOnce(delay) {
    setTimeout(runCheck, delay);
  }

  const clickHelpers = {
    publish,
    cleanCompanyName,
    cleanText
  };

  if (contextActive() && feed) feed.annotate();

  scheduleCheckOnce(150);
  scheduleCheckOnce(600);
  scheduleCheckOnce(1500);

  if (module.clickCardSelector) {
    document.addEventListener(
      'click',
      (e) => {
        const card = e.target.closest(module.clickCardSelector);
        if (!card) return;
        if (module.onCardClick) {
          module.onCardClick(card, clickHelpers);
        }
        scheduleCheck(100);
        scheduleCheck(400);
        scheduleCheck(900);
      },
      true
    );
  }

  const ignoreMutation =
    module.ignoreMutation ||
    module.feed?.ignoreMutation ||
    (() => false);

  const observer = new MutationObserver((mutations) => {
    if (mutations.every(ignoreMutation)) return;
    scheduleCheck(200);
  });

  const observerTarget = module.observerRoot?.() || document.body;
  if (observerTarget) {
    observer.observe(observerTarget, { childList: true, subtree: true });
  }

  setInterval(() => {
    if (!isExtensionValid()) {
      observer.disconnect();
      return;
    }
    if (location.href !== lastHref) {
      lastHref = location.href;
      lastJobKey = null;
      scheduleCheckOnce(100);
      scheduleCheckOnce(500);
      scheduleCheck(200);
    }
  }, 400);

  function forceDetect() {
    if (!isExtensionValid()) return { ok: false, reason: 'invalid_context' };
    if (!contextActive()) return { ok: false, reason: 'not_jobs_page' };
    const job = module.detectActiveJob();
    if (!job) return { ok: false, reason: 'no_job' };
    lastJobKey = null;
    publish(job);
    return { ok: true, job };
  }

  const api = { forceDetect, runCheck, siteId: module.id };

  if (!globalThis.__JA_JOB_MSG_LISTENER__) {
    globalThis.__JA_JOB_MSG_LISTENER__ = true;
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.type === 'JA_PING') {
        sendResponse({ ok: true, site: module.id });
        return true;
      }
      if (message?.type === 'DETECT_JOB_NOW') {
        sendResponse(forceDetect());
        return true;
      }
      return false;
    });
  }

  globalThis.__JA_JOB_SITE_HOST__ = api;
  return api;
}