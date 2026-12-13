/** @typedef {import('./types.js').JobSiteModule} JobSiteModule */

/** @type {JobSiteModule[]} */
const modules = [];

/** Register a job-board detector (call from job-sites/index.js). */
export function registerJobSite(module) {
  if (!module?.id || typeof module.matches !== 'function') {
    throw new Error('Invalid job site module: id and matches() are required.');
  }
  modules.push(module);
}

/** First module that matches the current page URL. */
export function activeJobSiteModule() {
  for (const module of modules) {
    try {
      if (module.matches()) return module;
    } catch {
      /* ignore broken matcher */
    }
  }
  return null;
}

export function allJobSiteModules() {
  return modules.slice();
}