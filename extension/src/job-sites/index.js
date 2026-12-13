/**
 * Register built-in job site detectors here.
 * Community modules: add `./sites/your-portal.js` and registerJobSite(yourModule).
 */

import { registerJobSite } from './registry.js';
import { linkedInJobs } from './linkedin.js';

registerJobSite(linkedInJobs);