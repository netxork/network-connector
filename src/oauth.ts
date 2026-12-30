import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { refreshNetworkSession, signInWithPassword, type NetworkSession } from "./networkAuth.js";

const CODE_TTL_MS = 5 * 60 * 1000;
const ACCESS_TTL_MS = 60 * 60 * 1000;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SCOPE = "localhost.history.read";

export type OAuthClient = {
  clientId: string;
  redirectUris: string[];
  tokenEndpointAuthMethod: "none";
};

type AuthCode = {
  clientId: string;
  redirectUri: string;
  challenge: string;
  session: NetworkSession;
  expiresAt: number;
};

type IssuedToken = {
  clientId: string;
  session: NetworkSession;
  expiresAt: number;
  refreshToken: string;
};

export type ConnectorOAuthOptions = {
  publicUrl: string;
  supabaseUrl?: string;
  publishableKey?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
};

function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

function sha256Base64Url(value: string): string {
  return createHash("sha256").update(value).digest("base64url");
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".local")) return true;
  if (/^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)) return true;
  if (host === "0.0.0.0" || host.startsWith("169.254.")) return true;
  return false;
}

export function allowedRedirectUri(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol === "https:") return true;
  if (url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost")) return true;
  return /^[a-z][a-z0-9+.-]*:$/i.test(url.protocol) && url.protocol !== "javascript:" && url.protocol !== "data:";
}

function htmlEscape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function publicOrigin(publicUrl: string): string {
  return new URL(publicUrl).origin;
}

export class ConnectorOAuth {
  readonly publicUrl: string;
  readonly supabaseUrl: string | undefined;
  readonly publishableKey: string | undefined;
  readonly fetchImpl: typeof fetch;
  readonly now: () => number;
  private readonly clients = new Map<string, OAuthClient>();
  private readonly codes = new Map<string, AuthCode>();
  private readonly access = new Map<string, IssuedToken>();
  private readonly refresh = new Map<string, IssuedToken>();

  constructor(options: ConnectorOAuthOptions) {
    this.publicUrl = publicOrigin(options.publicUrl);
    this.supabaseUrl = options.supabaseUrl;
    this.publishableKey = options.publishableKey;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
  }

  get configured(): boolean {
    return Boolean(this.supabaseUrl && this.publishableKey);
  }

  resourceMetadata(): Record<string, unknown> {
    return {
      resource: `${this.publicUrl}/mcp`,
      authorization_servers: [this.publicUrl],
      scopes_supported: [SCOPE],
      bearer_methods_supported: ["header"],
    };
  }

  authorizationServerMetadata(): Record<string, unknown> {
    return {
      issuer: this.publicUrl,
      authorization_endpoint: `${this.publicUrl}/authorize`,
      token_endpoint: `${this.publicUrl}/token`,
      registration_endpoint: `${this.publicUrl}/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: [SCOPE],
      client_id_metadata_document_supported: true,
    };
  }

  wwwAuthenticate(): string {
    return `Bearer realm="network", resource_metadata="${this.publicUrl}/.well-known/oauth-protected-resource", scope="${SCOPE}"`;
  }

  register(body: unknown): { status: number; body: unknown } {
    if (typeof body !== "object" || body === null) {
      return { status: 400, body: { error: "invalid_client_metadata" } };
    }
    const record = body as Record<string, unknown>;
    const redirectUris = Array.isArray(record.redirect_uris)
      ? record.redirect_uris.filter((item): item is string => typeof item === "string")
      : [];
    if (redirectUris.length < 1 || redirectUris.some((uri) => !allowedRedirectUri(uri))) {
      return { status: 400, body: { error: "invalid_redirect_uri" } };
    }
    const client: OAuthClient = {
      clientId: randomToken(),
      redirectUris,
      tokenEndpointAuthMethod: "none",
    };
    this.clients.set(client.clientId, client);
    return {
      status: 201,
      body: {
        client_id: client.clientId,
        redirect_uris: client.redirectUris,
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      },
    };
  }

  async resolveClient(clientId: string): Promise<OAuthClient | null> {
    const stored = this.clients.get(clientId);
    if (stored) return stored;
    if (!clientId.startsWith("https://")) return null;
    let url: URL;
    try {
      url = new URL(clientId);
    } catch {
      return null;
    }
    if (url.protocol !== "https:" || isPrivateHost(url.hostname) || url.username || url.password) return null;
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "GET",
        redirect: "error",
        cache: "no-store",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      return null;
    }
    if (!response.ok) return null;
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return null;
    }
    if (typeof body !== "object" || body === null) return null;
    const record = body as Record<string, unknown>;
    if (record.client_id !== clientId) return null;
    const redirectUris = Array.isArray(record.redirect_uris)
      ? record.redirect_uris.filter((item): item is string => typeof item === "string")
      : [];
    if (redirectUris.length < 1 || redirectUris.some((uri) => !allowedRedirectUri(uri))) return null;
    const client: OAuthClient = { clientId, redirectUris, tokenEndpointAuthMethod: "none" };
    this.clients.set(clientId, client);
    return client;
  }

  authorizePage(query: URLSearchParams, error?: string): { status: number; html: string } {
    const clientId = query.get("client_id") ?? "";
    const redirectUri = query.get("redirect_uri") ?? "";
    const state = query.get("state") ?? "";
    const challenge = query.get("code_challenge") ?? "";
    const method = query.get("code_challenge_method") ?? "";
    const responseType = query.get("response_type") ?? "";
    if (responseType !== "code" || method !== "S256" || challenge.length < 43 || !clientId || !redirectUri) {
      return { status: 400, html: signInPage({ error: "This sign-in request is not valid.", hidden: {} }) };
    }
    return {
      status: 200,
      html: signInPage({
        error,
        hidden: {
          client_id: clientId,
          redirect_uri: redirectUri,
          state,
          code_challenge: challenge,
          code_challenge_method: method,
          response_type: responseType,
          scope: query.get("scope") ?? SCOPE,
        },
      }),
    };
  }

  async completeAuthorize(form: URLSearchParams): Promise<
    { status: number; redirect?: string; html?: string }
  > {
    const clientId = form.get("client_id") ?? "";
    const redirectUri = form.get("redirect_uri") ?? "";
    const state = form.get("state") ?? "";
    const challenge = form.get("code_challenge") ?? "";
    const client = await this.resolveClient(clientId);
    if (!client || !client.redirectUris.includes(redirectUri) || !allowedRedirectUri(redirectUri)) {
      return { status: 400, html: signInPage({ error: "This sign-in request is not valid.", hidden: {} }) };
    }
    const signedIn = await signInWithPassword({
      supabaseUrl: this.supabaseUrl,
      publishableKey: this.publishableKey,
      email: form.get("email") ?? "",
      password: form.get("password") ?? "",
      fetchImpl: this.fetchImpl,
      now: this.now(),
    });
    if (!signedIn.ok) {
      return {
        status: 401,
        html: this.authorizePage(form, "Could not sign in with that Network account.").html,
      };
    }
    const code = randomToken();
    this.codes.set(code, {
      clientId,
      redirectUri,
      challenge,
      session: signedIn.session,
      expiresAt: this.now() + CODE_TTL_MS,
    });
    const redirect = new URL(redirectUri);
    redirect.searchParams.set("code", code);
    if (state) redirect.searchParams.set("state", state);
    return { status: 302, redirect: redirect.toString() };
  }

  async exchange(form: URLSearchParams): Promise<{ status: number; body: unknown }> {
    const grant = form.get("grant_type") ?? "";
    if (grant === "authorization_code") return this.exchangeCode(form);
    if (grant === "refresh_token") return this.exchangeRefresh(form);
    return { status: 400, body: { error: "unsupported_grant_type" } };
  }

  async accessTokenSession(token: string): Promise<NetworkSession | null> {
    const issued = this.access.get(token);
    if (!issued || issued.expiresAt <= this.now()) {
      this.access.delete(token);
      return null;
    }
    if (issued.session.expiresAt - 30_000 > this.now()) return issued.session;
    const refreshed = await refreshNetworkSession({
      supabaseUrl: this.supabaseUrl,
      publishableKey: this.publishableKey,
      refreshToken: issued.session.refreshToken,
      fetchImpl: this.fetchImpl,
      now: this.now(),
    });
    if (!refreshed.ok) return issued.session;
    issued.session = refreshed.session;
    return issued.session;
  }

  private async exchangeCode(form: URLSearchParams): Promise<{ status: number; body: unknown }> {
    const code = form.get("code") ?? "";
    const verifier = form.get("code_verifier") ?? "";
    const clientId = form.get("client_id") ?? "";
    const redirectUri = form.get("redirect_uri") ?? "";
    const stored = this.codes.get(code);
    this.codes.delete(code);
    if (!stored || stored.expiresAt <= this.now()) return { status: 400, body: { error: "invalid_grant" } };
    if (stored.clientId !== clientId || stored.redirectUri !== redirectUri) {
      return { status: 400, body: { error: "invalid_grant" } };
    }
    if (verifier.length < 43 || !safeEqual(sha256Base64Url(verifier), stored.challenge)) {
      return { status: 400, body: { error: "invalid_grant" } };
    }
    return { status: 200, body: this.issue(clientId, stored.session) };
  }

  private async exchangeRefresh(form: URLSearchParams): Promise<{ status: number; body: unknown }> {
    const refreshToken = form.get("refresh_token") ?? "";
    const clientId = form.get("client_id") ?? "";
    const stored = this.refresh.get(refreshToken);
    this.refresh.delete(refreshToken);
    if (!stored || stored.expiresAt <= this.now() || stored.clientId !== clientId) {
      return { status: 400, body: { error: "invalid_grant" } };
    }
    this.access.forEach((value, key) => {
      if (value.refreshToken === refreshToken) this.access.delete(key);
    });
    const refreshed = await refreshNetworkSession({
      supabaseUrl: this.supabaseUrl,
      publishableKey: this.publishableKey,
      refreshToken: stored.session.refreshToken,
      fetchImpl: this.fetchImpl,
      now: this.now(),
    });
    const session = refreshed.ok ? refreshed.session : stored.session;
    return { status: 200, body: this.issue(clientId, session) };
  }

  private issue(clientId: string, session: NetworkSession): Record<string, unknown> {
    const accessToken = randomToken();
    const refreshToken = randomToken();
    const issued: IssuedToken = {
      clientId,
      session,
      expiresAt: this.now() + ACCESS_TTL_MS,
      refreshToken,
    };
    this.access.set(accessToken, issued);
    this.refresh.set(refreshToken, { ...issued, expiresAt: this.now() + REFRESH_TTL_MS });
    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: Math.floor(ACCESS_TTL_MS / 1000),
      refresh_token: refreshToken,
      scope: SCOPE,
    };
  }
}

function signInPage(input: { error?: string; hidden: Record<string, string> }): string {
  const fields = Object.entries(input.hidden)
    .map(([name, value]) => `<input type="hidden" name="${htmlEscape(name)}" value="${htmlEscape(value)}">`)
    .join("");
  const error = input.error ? `<p class="error">${htmlEscape(input.error)}</p>` : "";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sign in to Network</title>
  <style>
    body { font-family: sans-serif; max-width: 24rem; margin: 3rem auto; padding: 0 1rem; }
    label { display: block; margin: 0.75rem 0 0.25rem; }
    input[type=email], input[type=password] { width: 100%; padding: 0.5rem; }
    button { margin-top: 1rem; padding: 0.5rem 1rem; }
    .error { color: #a40000; }
  </style>
</head>
<body>
  <h1>Sign in to Network</h1>
  <p>Grok Bot uses this sign-in to read the stored localhost main-agent day for this account.</p>
  ${error}
  <form method="post" action="/authorize">
    ${fields}
    <label for="email">Email</label>
    <input id="email" name="email" type="email" autocomplete="username" required>
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required>
    <button type="submit">Sign in</button>
  </form>
</body>
</html>`;
}
