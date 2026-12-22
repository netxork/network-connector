import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startConnector } from "../src/server.js";
import { HISTORY_SCHEMA } from "../src/schema.js";

const DAY = "2026-12-18";

function storedDocument() {
  return {
    schema: HISTORY_SCHEMA,
    schemaVersion: 1,
    bundleIdentifier: "com.network.localhost",
    agentID: "11111111-1111-4111-8111-111111111111",
    agentName: "Local",
    selection: "mostChatted",
    chatCount: 1,
    storage: "network",
    allowed: true,
    turns: [{ id: "22222222-2222-4222-8222-222222222222", role: "assistant", text: "hello", createdAt: null }],
  };
}

describe("connector", () => {
  let url = "";
  let close: () => Promise<void> = async () => {};
  let authorization: string | null = null;

  before(async () => {
    const running = await startConnector({
      supabaseUrl: "https://example.supabase.co",
      fetchImpl: async (_input, init) => {
        authorization = new Headers(init?.headers).get("Authorization");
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

  it("answers health without history or configuration", async () => {
    const response = await fetch(`${url}/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, name: "network" });
  });

  it("lists the history tool and reads one local day for the signed-in person", async () => {
    const client = new Client({ name: "test", version: "0.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
      requestInit: { headers: { Authorization: "Bearer person-token" } },
    });
    await client.connect(transport);
    try {
      const listed = await client.listTools();
      assert.deepEqual(listed.tools.map((tool) => tool.name), ["read_localhost_main_agent_history"]);

      const result = await client.callTool({
        name: "read_localhost_main_agent_history",
        arguments: { historyDate: DAY },
      });
      assert.equal(result.isError, undefined);
      assert.equal(authorization, "Bearer person-token");
      const structured = result.structuredContent as { schema?: string; historyDate?: string; turns?: { text: string }[] };
      assert.equal(structured.schema, HISTORY_SCHEMA);
      assert.equal(structured.historyDate, DAY);
      assert.equal(structured.turns?.[0]?.text, "hello");
      assert.equal((structured as { storage?: string }).storage, "network");
    } finally {
      await client.close();
    }
  });

  it("refuses a read that names another local agent", async () => {
    const client = new Client({ name: "test", version: "0.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
      requestInit: { headers: { Authorization: "Bearer person-token" } },
    });
    await client.connect(transport);
    try {
      const result = await client.callTool({
        name: "read_localhost_main_agent_history",
        arguments: {
          historyDate: DAY,
          agentID: "33333333-3333-4333-8333-333333333333",
        },
      });
      assert.equal(result.isError, true);
    } finally {
      await client.close();
    }
  });

  it("refuses a read when nobody is signed in", async () => {
    const client = new Client({ name: "test", version: "0.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`${url}/mcp`));
    await client.connect(transport);
    try {
      const result = await client.callTool({
        name: "read_localhost_main_agent_history",
        arguments: { historyDate: DAY },
      });
      assert.equal(result.isError, true);
      const text = result.content.find((item) => item.type === "text");
      assert.equal(text && "text" in text ? text.text : "", "Sign in to read history.");
    } finally {
      await client.close();
    }
  });
});
