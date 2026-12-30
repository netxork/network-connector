import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { looksLikeNetworkAccessToken } from "./networkAuth.js";
import { ConnectorOAuth } from "./oauth.js";
import { accessTokenFromHeader, createNetworkServer } from "./tools.js";

const MCP_BODY_LIMIT = 64 * 1024;
const FORM_BODY_LIMIT = 16 * 1024;

export type ConnectorServerOptions = {
  port?: number;
  host?: string;
  supabaseUrl?: string;
  publishableKey?: string;
  publicUrl?: string;
  fetchImpl?: typeof fetch;
};

async function readRaw(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > limit) {
      throw new Error("payload_too_large");
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const raw = await readRaw(req, MCP_BODY_LIMIT);
  if (raw.length === 0) return undefined;
  return JSON.parse(raw.toString("utf8"));
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  const raw = await readRaw(req, FORM_BODY_LIMIT);
  const type = String(req.headers["content-type"] ?? "");
  if (type.includes("application/json")) {
    const parsed = JSON.parse(raw.toString("utf8") || "{}") as Record<string, unknown>;
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") params.set(key, value);
    }
    return params;
  }
  return new URLSearchParams(raw.toString("utf8"));
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(payload),
    ...headers,
  });
  res.end(payload);
}

function sendHtml(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(html),
  });
  res.end(html);
}

function requestPublicUrl(req: IncomingMessage, options: ConnectorServerOptions): string {
  if (options.publicUrl) return options.publicUrl;
  const host = req.headers.host ?? "127.0.0.1";
  const proto = req.headers["x-forwarded-proto"] === "https" ? "https" : "http";
  return `${proto}://${host}`;
}

async function resolveAccessToken(
  header: string | string[] | undefined,
  oauth: ConnectorOAuth,
): Promise<{ token?: string; unauthorized: boolean }> {
  const presented = accessTokenFromHeader(header);
  if (!presented) return { unauthorized: true };
  if (looksLikeNetworkAccessToken(presented)) return { token: presented, unauthorized: false };
  const session = await oauth.accessTokenSession(presented);
  if (!session) return { unauthorized: true };
  return { token: session.accessToken, unauthorized: false };
}

async function handleMcp(
  req: IncomingMessage,
  res: ServerResponse,
  options: ConnectorServerOptions,
  oauth: ConnectorOAuth,
): Promise<void> {
  const resolved = await resolveAccessToken(req.headers.authorization, oauth);
  if (resolved.unauthorized) {
    sendJson(res, 401, { error: "Sign in to read history." }, { "WWW-Authenticate": oauth.wwwAuthenticate() });
    return;
  }

  let parsedBody: unknown;
  if (req.method === "POST") {
    try {
      parsedBody = await readBody(req);
    } catch (error) {
      const tooLarge = error instanceof Error && error.message === "payload_too_large";
      sendJson(res, tooLarge ? 413 : 400, { error: tooLarge ? "Request is too large." : "Request must be JSON." });
      return;
    }
  }

  const server: McpServer = createNetworkServer({
    supabaseUrl: options.supabaseUrl,
    accessToken: resolved.token,
    fetchImpl: options.fetchImpl,
  });
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, parsedBody);
}

export function startConnector(options: ConnectorServerOptions = {}): Promise<{ url: string; close: () => Promise<void> }> {
  const host = options.host ?? "127.0.0.1";
  const oauthByOrigin = new Map<string, ConnectorOAuth>();
  const oauthFor = (req: IncomingMessage): ConnectorOAuth => {
    const publicUrl = requestPublicUrl(req, options);
    const existing = oauthByOrigin.get(publicUrl);
    if (existing) return existing;
    const created = new ConnectorOAuth({
      publicUrl,
      supabaseUrl: options.supabaseUrl,
      publishableKey: options.publishableKey,
      fetchImpl: options.fetchImpl,
    });
    oauthByOrigin.set(publicUrl, created);
    return created;
  };

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://connector.local");
    const path = url.pathname;
    const oauth = oauthFor(req);

    if (req.method === "GET" && path === "/health") {
      sendJson(res, 200, { ok: true, name: "network" });
      return;
    }
    if (req.method === "GET" && (path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp")) {
      sendJson(res, 200, oauth.resourceMetadata());
      return;
    }
    if (req.method === "GET" && (path === "/.well-known/oauth-authorization-server" || path === "/.well-known/openid-configuration")) {
      sendJson(res, 200, oauth.authorizationServerMetadata());
      return;
    }
    if (req.method === "POST" && path === "/register") {
      void readBody(req).then((body) => {
        const registered = oauth.register(body);
        sendJson(res, registered.status, registered.body);
      }).catch(() => sendJson(res, 400, { error: "invalid_client_metadata" }));
      return;
    }
    if (req.method === "GET" && path === "/authorize") {
      const page = oauth.authorizePage(url.searchParams);
      sendHtml(res, page.status, page.html);
      return;
    }
    if (req.method === "POST" && path === "/authorize") {
      void readForm(req).then(async (form) => {
        const result = await oauth.completeAuthorize(form);
        if (result.redirect) {
          res.writeHead(302, { Location: result.redirect, "Cache-Control": "no-store" });
          res.end();
          return;
        }
        sendHtml(res, result.status, result.html ?? "Could not sign in.");
      }).catch(() => sendHtml(res, 400, "Could not sign in."));
      return;
    }
    if (req.method === "POST" && path === "/token") {
      void readForm(req).then(async (form) => {
        const result = await oauth.exchange(form);
        sendJson(res, result.status, result.body);
      }).catch(() => sendJson(res, 400, { error: "invalid_request" }));
      return;
    }
    if (path === "/mcp") {
      void handleMcp(req, res, options, oauth).catch(() => {
        if (!res.headersSent) sendJson(res, 500, { error: "Could not handle the request." });
        else res.end();
      });
      return;
    }
    sendJson(res, 404, { error: "Not found." });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, host, () => {
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : options.port;
      resolve({
        url: `http://${host}:${port}`,
        close: () => new Promise((done, fail) => server.close((error) => (error ? fail(error) : done()))),
      });
    });
  });
}
