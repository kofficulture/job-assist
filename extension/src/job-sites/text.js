/** Shared string cleanup for job-site detectors. */

export function cleanText(text) {
  if (!text) return '';
  return text.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

/** Default employer name cleanup (LinkedIn-style punctuation and badges). */
export function cleanCompanyName(raw) {
  if (!raw) return '';
  let name = cleanText(raw);

  if (name.includes('·')) name = name.split('·')[0].trim();
  if (name.includes('•')) name = name.split('•')[0].trim();

  name = name.replace(/\d(\.\d)?\s*★.*$/, '').trim();
  name = name.replace(/\b(Actively Hiring|Promoted|Easy Apply|Viewed|Reposed|Applied)\b/gi, '').trim();
  name = name.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '').trim();

  return name;
}