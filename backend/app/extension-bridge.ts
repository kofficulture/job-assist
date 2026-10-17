/** Talks to the installed extension from the localhost sign-in and billing pages. */

interface ChromeRuntime {
  sendMessage: (extensionId: string, message: unknown, callback: (response: unknown) => void) => void;
  lastError?: { message?: string };
}

function runtime(): ChromeRuntime | null {
  const chromeRuntime = (globalThis as { chrome?: { runtime?: ChromeRuntime } }).chrome?.runtime;
  if (!chromeRuntime?.sendMessage) return null;
  return chromeRuntime;
}

export function rememberExtensionId(): string {
  const fromQuery = new URLSearchParams(window.location.search).get('extensionId');
  if (fromQuery) sessionStorage.setItem('jdExtensionId', fromQuery);
  return sessionStorage.getItem('jdExtensionId') || '';
}

export function messageExtension(message: Record<string, unknown>): Promise<unknown> {
  const id = rememberExtensionId();
  const chromeRuntime = runtime();
  return new Promise((resolve) => {
    if (!id || !chromeRuntime) {
      resolve(null);
      return;
    }
    chromeRuntime.sendMessage(id, message, (response: unknown) => {
      if (chromeRuntime.lastError) resolve(null);
      else resolve(response ?? null);
    });
  });
}
