import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { accessTokenFromHeader, createNetworkServer } from "./tools.js";

const MCP_BODY_LIMIT = 64 * 1024;

export type ConnectorServerOptions = {
  port?: number;
  host?: string;
  supabaseUrl?: string;
  fetchImpl?: typeof fetch;
};

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MCP_BODY_LIMIT) {
      const error = new Error("payload_too_large");
      throw error;
    }
    chunks.push(buffer);
  }
  if (chunks.length === 0) return undefined;
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function handleMcp(
  req: IncomingMessage,
  res: ServerResponse,
  options: ConnectorServerOptions,
): Promise<void> {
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
    accessToken: accessTokenFromHeader(req.headers.authorization),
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
  const server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    if (req.method === "GET" && path === "/health") {
      sendJson(res, 200, { ok: true, name: "network" });
      return;
    }
    if (path === "/mcp") {
      void handleMcp(req, res, options).catch(() => {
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
