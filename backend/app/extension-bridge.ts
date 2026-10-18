/** Talks to the installed extension from the localhost sign-in and billing pages. */

const EXTENSION_ID = /^[a-p]{32}$/;
const HANDOFF = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface ChromeRuntime {
  sendMessage: (extensionId: string, message: unknown, callback: (response: unknown) => void) => void;
  lastError?: { message?: string };
}

function runtime(): ChromeRuntime | null {
  const chromeRuntime = (globalThis as { chrome?: { runtime?: ChromeRuntime } }).chrome?.runtime;
  if (!chromeRuntime?.sendMessage) return null;
  return chromeRuntime;
}

function persist(name: string, value: string): void {
  sessionStorage.setItem(name, value);
  document.cookie = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=600; SameSite=Lax`;
}

function stored(name: string, pattern: RegExp): string {
  const fromSession = sessionStorage.getItem(name) || '';
  if (pattern.test(fromSession)) return fromSession;
  const match = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  const fromCookie = match ? decodeURIComponent(match[1]) : '';
  return pattern.test(fromCookie) ? fromCookie : '';
}

/** Keep the extension id and handoff code across the Google redirect. */
export function rememberSignInContext(): { extensionId: string; handoff: string } {
  const query = new URLSearchParams(window.location.search);
  const extensionFromQuery = query.get('extensionId') || '';
  const handoffFromQuery = query.get('handoff') || '';
  if (EXTENSION_ID.test(extensionFromQuery)) persist('jdExtensionId', extensionFromQuery);
  if (HANDOFF.test(handoffFromQuery)) persist('jdHandoff', handoffFromQuery);
  return {
    extensionId: stored('jdExtensionId', EXTENSION_ID),
    handoff: stored('jdHandoff', HANDOFF)
  };
}

export function messageExtension(message: Record<string, unknown>): Promise<unknown> {
  const { extensionId } = rememberSignInContext();
  const chromeRuntime = runtime();
  return new Promise((resolve) => {
    if (!extensionId || !chromeRuntime) {
      resolve(null);
      return;
    }
    chromeRuntime.sendMessage(extensionId, message, (response: unknown) => {
      if (chromeRuntime.lastError) resolve(null);
      else resolve(response ?? null);
    });
  });
}
