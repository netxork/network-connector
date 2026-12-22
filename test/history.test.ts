import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { historyReadUrl, readLocalhostHistory } from "../src/history.js";
import { HISTORY_SCHEMA } from "../src/schema.js";

const DAY = "2026-12-18";
const AGENT = "11111111-1111-4111-8111-111111111111";
const TURN = "22222222-2222-4222-8222-222222222222";

function document() {
  return {
    schema: HISTORY_SCHEMA,
    schemaVersion: 1,
    bundleIdentifier: "com.network.localhost",
    agentID: AGENT,
    agentName: "Local",
    selection: "pinned",
    chatCount: 2,
    storage: "network",
    allowed: true,
    turns: [{ id: TURN, role: "user", text: "hello", createdAt: "2026-12-18T12:00:00.000Z" }],
    user_id: "should-not-pass",
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("readLocalhostHistory", () => {
  it("requires the signed-in person and does not call the function", async () => {
    let called = false;
    const result = await readLocalhostHistory({
      supabaseUrl: "https://example.supabase.co",
      accessToken: undefined,
      historyDate: DAY,
      fetchImpl: async () => {
        called = true;
        return jsonResponse(200, {});
      },
    });
    assert.equal(called, false);
    assert.deepEqual(result, { ok: false, code: "not_signed_in", error: "Sign in to read history." });
  });

  it("rejects a day that is not YYYY-MM-DD", async () => {
    let called = false;
    const result = await readLocalhostHistory({
      supabaseUrl: "https://example.supabase.co",
      accessToken: "person-token",
      historyDate: "18/12/2026",
      fetchImpl: async () => {
        called = true;
        return jsonResponse(200, {});
      },
    });
    assert.equal(called, false);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "invalid_day");
  });

  it("reads one day with the person's bearer token and no service key", async () => {
    let seen: { url: string; method: string; authorization: string | null; apikey: string | null; body: string | undefined } | undefined;
    const result = await readLocalhostHistory({
      supabaseUrl: "https://user:secret@example.supabase.co/extra?token=no",
      accessToken: "person-token",
      historyDate: DAY,
      fetchImpl: async (input, init) => {
        const headers = new Headers(init?.headers);
        seen = {
          url: String(input),
          method: init?.method ?? "GET",
          authorization: headers.get("Authorization"),
          apikey: headers.get("apikey"),
          body: init?.body === undefined ? undefined : String(init.body),
        };
        return jsonResponse(200, { ok: true, historyDate: DAY, document: document() });
      },
    });

    assert.equal(seen?.method, "GET");
    assert.equal(seen?.url, `https://example.supabase.co/functions/v1/localhost-history?historyDate=${DAY}`);
    assert.equal(seen?.authorization, "Bearer person-token");
    assert.equal(seen?.apikey, null);
    assert.equal(seen?.body, undefined);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.history.schema, HISTORY_SCHEMA);
      assert.equal(result.history.historyDate, DAY);
      assert.equal(result.history.agentName, "Local");
      assert.equal(result.history.turns[0]?.text, "hello");
      assert.equal("user_id" in result.history, false);
    }
  });

  it("refuses local or iCloud storage so other localhost agents stay out", async () => {
    for (const storage of ["local", "icloud"] as const) {
      const result = await readLocalhostHistory({
        supabaseUrl: "https://example.supabase.co",
        accessToken: "person-token",
        historyDate: DAY,
        fetchImpl: async () => jsonResponse(200, {
          ok: true,
          historyDate: DAY,
          document: { ...document(), storage },
        }),
      });
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.code, "invalid_history");
    }
  });

  it("refuses a document for a different schema or day", async () => {
    const wrongSchema = await readLocalhostHistory({
      supabaseUrl: "https://example.supabase.co",
      accessToken: "person-token",
      historyDate: DAY,
      fetchImpl: async () => jsonResponse(200, {
        ok: true,
        historyDate: DAY,
        document: { ...document(), schema: "other.history" },
      }),
    });
    assert.equal(wrongSchema.ok, false);

    const wrongDay = await readLocalhostHistory({
      supabaseUrl: "https://example.supabase.co",
      accessToken: "person-token",
      historyDate: DAY,
      fetchImpl: async () => jsonResponse(200, { ok: true, historyDate: "2026-12-17", document: document() }),
    });
    assert.equal(wrongDay.ok, false);
  });

  it("maps a missing day and a function that does not serve reads", async () => {
    const missing = await readLocalhostHistory({
      supabaseUrl: "https://example.supabase.co",
      accessToken: "person-token",
      historyDate: DAY,
      fetchImpl: async () => jsonResponse(404, { ok: false, code: "not_found", error: "raw stored history" }),
    });
    assert.deepEqual(missing, { ok: false, code: "not_found", error: "No history post for this day." });

    const unread = await readLocalhostHistory({
      supabaseUrl: "https://example.supabase.co",
      accessToken: "person-token",
      historyDate: DAY,
      fetchImpl: async () => jsonResponse(405, { ok: false, code: "method_not_allowed", error: "Method not allowed." }),
    });
    assert.deepEqual(unread, { ok: false, code: "method_not_allowed", error: "History read is not available." });
  });

  it("drops credentials from the project URL", () => {
    const url = historyReadUrl("https://user:secret@example.supabase.co/private", DAY);
    assert.ok(url instanceof URL);
    if (url instanceof URL) {
      assert.equal(url.username, "");
      assert.equal(url.password, "");
      assert.equal(url.pathname, "/functions/v1/localhost-history");
    }
  });
});
