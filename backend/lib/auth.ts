/**
 * Supabase session checks for lookup and billing routes.
 * The publishable key identifies the project. The caller's access token identifies the user.
 */

export class AuthError extends Error {
  constructor() {
    super('Sign in required');
    this.name = 'AuthError';
  }
}

export interface AuthUser {
  id: string;
  email: string;
}

interface SupabaseAuthConfig {
  url: string;
  publishableKey: string;
}

export function supabaseAuthConfig(): SupabaseAuthConfig | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, '');
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !publishableKey) return null;
  return { url, publishableKey };
}

export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export async function requireUser(authorization: string | null): Promise<AuthUser> {
  const config = supabaseAuthConfig();
  const token = authorization?.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
  if (!config || !token) throw new AuthError();

  let response: Response;
  try {
    response = await fetch(`${config.url}/auth/v1/user`, {
      headers: {
        apikey: config.publishableKey,
        Authorization: `Bearer ${token}`
      },
      cache: 'no-store'
    });
  } catch {
    throw new AuthError();
  }

  if (!response.ok) throw new AuthError();

  const body = (await response.json()) as { id?: string; email?: string; is_anonymous?: boolean };
  // Anonymous Supabase users are real users with a UUID. They are not allowed
  // here: each one would get its own free daily quota. Reject them even if the
  // project-level anonymous sign-in toggle is ever turned on by mistake.
  if (!body.id || !isUuid(body.id) || body.is_anonymous === true) throw new AuthError();
  return { id: body.id, email: body.email || '' };
}

/** True when the Google provider is enabled on this Supabase project. */
export async function googleSignInEnabled(): Promise<boolean> {
  const config = supabaseAuthConfig();
  if (!config) return false;
  try {
    const response = await fetch(`${config.url}/auth/v1/settings`, {
      headers: {
        apikey: config.publishableKey,
        Authorization: `Bearer ${config.publishableKey}`
      },
      cache: 'no-store'
    });
    if (!response.ok) return false;
    const body = (await response.json()) as { external?: { google?: boolean } };
    return body.external?.google === true;
  } catch {
    return false;
  }
}
