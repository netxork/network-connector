import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startConnector } from "../src/server.js";
import { HISTORY_SCHEMA } from "../src/schema.js";

const DAY = "2026-12-18";
const VERIFIER = "a".repeat(64);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const NETWORK_ACCESS = "net.access.token";
const NETWORK_REFRESH = "network-refresh";

function storedDocument() {
  return {
    schema: HISTORY_SCHEMA,
    schemaVersion: 1,
    bundleIdentifier: "com.network.localhost",
    agentID: "11111111-1111-4111-8111-111111111111",
    agentName: "Local",
    selection: "pinned",
    chatCount: 1,
    storage: "network",
    allowed: true,
    turns: [{ id: "22222222-2222-4222-8222-222222222222", role: "assistant", text: "hello", createdAt: null }],
  };
}

describe("oauth", () => {
  let url = "";
  let close: () => Promise<void> = async () => {};
  let historyAuthorization: string | null = null;

  before(async () => {
    const running = await startConnector({
      supabaseUrl: "https://example.supabase.co",
      publishableKey: "publishable-test-key",
      fetchImpl: async (input, init) => {
        const target = String(input);
        if (target.includes("/auth/v1/token")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as { email?: string; password?: string };
          if (target.includes("grant_type=password") && (body.email !== "person@example.com" || body.password !== "secret")) {
            return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
          }
          return new Response(JSON.stringify({
            access_token: NETWORK_ACCESS,
            refresh_token: NETWORK_REFRESH,
            expires_in: 3600,
          }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        historyAuthorization = new Headers(init?.headers).get("Authorization");
        return new Response(JSON.stringify({ ok: true, historyDate: DAY, document: storedDocument() }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    });
    url = running.url;
    close = running.close;
  });

  after(async () => {
    await close();
  });

  it("advertises OAuth metadata Grok Bot can discover", async () => {
    const resource = await fetch(`${url}/.well-known/oauth-protected-resource`);
    assert.equal(resource.status, 200);
    const resourceBody = await resource.json() as { authorization_servers?: string[]; resource?: string };
    assert.equal(resourceBody.resource, `${url}/mcp`);
    assert.deepEqual(resourceBody.authorization_servers, [url]);

    const server = await fetch(`${url}/.well-known/oauth-authorization-server`);
    const serverBody = await server.json() as {
      registration_endpoint?: string;
      code_challenge_methods_supported?: string[];
      client_id_metadata_document_supported?: boolean;
    };
    assert.equal(serverBody.registration_endpoint, `${url}/register`);
    assert.deepEqual(serverBody.code_challenge_methods_supported, ["S256"]);
    assert.equal(serverBody.client_id_metadata_document_supported, true);
  });

  it("lets a person sign in and then read the stored day", async () => {
    const registered = await fetch(`${url}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["https://grok.example/callback"] }),
    });
    assert.equal(registered.status, 201);
    const client = await registered.json() as { client_id: string };

    const authorize = await fetch(`${url}/authorize?${new URLSearchParams({
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: "https://grok.example/callback",
      state: "xyz",
      code_challenge: CHALLENGE,
      code_challenge_method: "S256",
    })}`);
    assert.equal(authorize.status, 200);
    assert.match(await authorize.text(), /Sign in to Network/);

    const signedIn = await fetch(`${url}/authorize`, {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        response_type: "code",
        client_id: client.client_id,
        redirect_uri: "https://grok.example/callback",
        state: "xyz",
        code_challenge: CHALLENGE,
        code_challenge_method: "S256",
        email: "person@example.com",
        password: "secret",
      }),
    });
    assert.equal(signedIn.status, 302);
    const location = new URL(signedIn.headers.get("location") ?? "");
    assert.equal(location.origin + location.pathname, "https://grok.example/callback");
    assert.equal(location.searchParams.get("state"), "xyz");
    const code = location.searchParams.get("code") ?? "";
    assert.ok(code.length > 10);

    const tokenResponse = await fetch(`${url}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: "https://grok.example/callback",
        client_id: client.client_id,
        code_verifier: VERIFIER,
      }),
    });
    assert.equal(tokenResponse.status, 200);
    const tokens = await tokenResponse.json() as { access_token?: string; refresh_token?: string };
    assert.ok(tokens.access_token);
    assert.ok(tokens.refresh_token);

    const mcp = new Client({ name: "test", version: "0.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${tokens.access_token}` } },
    });
    await mcp.connect(transport);
    try {
      const result = await mcp.callTool({
        name: "read_localhost_main_agent_history",
        arguments: { historyDate: DAY },
      });
      assert.equal(result.isError, undefined);
      assert.equal(historyAuthorization, `Bearer ${NETWORK_ACCESS}`);
    } finally {
      await mcp.close();
    }
  });
});
