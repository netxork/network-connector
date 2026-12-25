/** Network account sign-in for the connector. The publishable key stays in the environment. */

export type NetworkSession = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
};

export type NetworkAuthFailure = {
  ok: false;
  error: string;
};

export type NetworkAuthSuccess = {
  ok: true;
  session: NetworkSession;
};

export type NetworkAuthResult = NetworkAuthSuccess | NetworkAuthFailure;

function originOf(supabaseUrl: string): URL | null {
  try {
    const base = new URL(supabaseUrl);
    const local = base.hostname === "localhost" || base.hostname === "127.0.0.1";
    if (base.protocol !== "https:" && !(local && base.protocol === "http:")) return null;
    return new URL(base.origin);
  } catch {
    return null;
  }
}

function readSession(body: unknown, now: number): NetworkSession | null {
  if (typeof body !== "object" || body === null) return null;
  const record = body as Record<string, unknown>;
  if (typeof record.access_token !== "string" || record.access_token.length < 1) return null;
  if (typeof record.refresh_token !== "string" || record.refresh_token.length < 1) return null;
  const expiresIn = typeof record.expires_in === "number" && Number.isFinite(record.expires_in)
    ? record.expires_in
    : 3600;
  return {
    accessToken: record.access_token,
    refreshToken: record.refresh_token,
    expiresAt: now + Math.max(60, expiresIn) * 1000,
  };
}

async function tokenRequest(
  supabaseUrl: string,
  publishableKey: string,
  grant: string,
  body: Record<string, string>,
  fetchImpl: typeof fetch,
  now: number,
): Promise<NetworkAuthResult> {
  const origin = originOf(supabaseUrl);
  if (!origin) return { ok: false, error: "History is not configured." };
  const url = new URL("/auth/v1/token", origin);
  url.searchParams.set("grant_type", grant);
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        apikey: publishableKey,
        Authorization: `Bearer ${publishableKey}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return { ok: false, error: "Could not sign in." };
  }
  let parsed: unknown = null;
  try {
    parsed = await response.json();
  } catch {
    return { ok: false, error: "Could not sign in." };
  }
  if (!response.ok) return { ok: false, error: "Could not sign in." };
  const session = readSession(parsed, now);
  if (!session) return { ok: false, error: "Could not sign in." };
  return { ok: true, session };
}

export async function signInWithPassword(input: {
  supabaseUrl: string | undefined;
  publishableKey: string | undefined;
  email: string;
  password: string;
  fetchImpl?: typeof fetch;
  now?: number;
}): Promise<NetworkAuthResult> {
  if (!input.supabaseUrl || !input.publishableKey) return { ok: false, error: "History is not configured." };
  const email = input.email.trim();
  if (email.length < 3 || email.length > 320 || input.password.length < 1 || input.password.length > 200) {
    return { ok: false, error: "Could not sign in." };
  }
  return tokenRequest(
    input.supabaseUrl,
    input.publishableKey,
    "password",
    { email, password: input.password },
    input.fetchImpl ?? fetch,
    input.now ?? Date.now(),
  );
}

export async function refreshNetworkSession(input: {
  supabaseUrl: string | undefined;
  publishableKey: string | undefined;
  refreshToken: string;
  fetchImpl?: typeof fetch;
  now?: number;
}): Promise<NetworkAuthResult> {
  if (!input.supabaseUrl || !input.publishableKey) return { ok: false, error: "History is not configured." };
  return tokenRequest(
    input.supabaseUrl,
    input.publishableKey,
    "refresh_token",
    { refresh_token: input.refreshToken },
    input.fetchImpl ?? fetch,
    input.now ?? Date.now(),
  );
}

/** A Network access token is a JWT. Connector OAuth tokens are opaque. */
export function looksLikeNetworkAccessToken(token: string): boolean {
  return /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token);
}
