/**
 * @typedef {Object} DetectedJob
 * @property {string} companyName
 * @property {string} jobTitle
 * @property {string} location
 * @property {string} jobId
 * @property {string} portal
 */

/**
 * @typedef {Object} JobSiteFeedConfig
 * @property {string} cardSelector
 * @property {(card: Element) => string} companyFromCard
 * @property {(mutation: MutationRecord) => boolean} [ignoreMutation]
 */

/**
 * @typedef {Object} JobSiteModule
 * @property {string} id
 * @property {string} name
 * @property {() => boolean} matches
 * @property {() => boolean} [isActiveContext] — false skips detection (e.g. not on /jobs)
 * @property {() => DetectedJob | null} detectActiveJob
 * @property {(card: Element, helpers: { publish: Function, cleanCompanyName: Function, cleanText: Function }) => void} [onCardClick]
 * @property {string} [clickCardSelector]
 * @property {() => Element | null} [observerRoot]
 * @property {(mutation: MutationRecord) => boolean} [ignoreMutation]
 * @property {JobSiteFeedConfig} [feed]
 */

export {};