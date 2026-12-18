import {
  HISTORY_BODY_LIMIT,
  HISTORY_FUNCTION,
  HISTORY_SCHEMA,
  type HistoryDay,
  isCalendarDay,
  readHistoryDocument,
} from "./schema.js";

export type HistoryFailure = {
  ok: false;
  code: string;
  error: string;
};

export type HistorySuccess = {
  ok: true;
  history: HistoryDay;
};

export type HistoryResult = HistorySuccess | HistoryFailure;

export type ReadHistoryInput = {
  supabaseUrl: string | undefined;
  accessToken: string | undefined;
  historyDate: string;
  fetchImpl?: typeof fetch;
};

function fail(code: string, error: string): HistoryFailure {
  return { ok: false, code, error };
}

/** Origin only. Credentials, paths, and query strings on the project URL are dropped. */
export function historyReadUrl(supabaseUrl: string, historyDate: string): URL | HistoryFailure {
  let base: URL;
  try {
    base = new URL(supabaseUrl);
  } catch {
    return fail("not_configured", "History is not configured.");
  }
  const local = base.hostname === "localhost" || base.hostname === "127.0.0.1";
  if (base.protocol !== "https:" && !(local && base.protocol === "http:")) {
    return fail("not_configured", "History is not configured.");
  }

  const url = new URL(`/functions/v1/${HISTORY_FUNCTION}`, base.origin);
  url.searchParams.set("historyDate", historyDate);
  return url;
}

function failureFromBody(status: number, body: unknown): HistoryFailure {
  const record = typeof body === "object" && body !== null ? body as Record<string, unknown> : {};
  const code = typeof record.code === "string" && record.code.length > 0 && record.code.length < 80
    ? record.code
    : status === 401
      ? "unauthorized"
      : status === 404
        ? "not_found"
        : status === 405
          ? "method_not_allowed"
          : status === 413
            ? "payload_too_large"
            : status >= 500
              ? "server_error"
              : "client_error";
  const known: Record<string, string> = {
    unauthorized: "Sign in to read history.",
    not_found: "No history post for this day.",
    method_not_allowed: "History read is not available.",
    payload_too_large: "History post is too large.",
    server_error: "Could not read history.",
  };
  return fail(code, known[code] ?? "Could not read history.");
}

function readSuccess(historyDate: string, body: unknown): HistoryResult {
  if (typeof body !== "object" || body === null) return fail("invalid_history", "Could not read history.");
  const record = body as Record<string, unknown>;
  if (record.ok !== true) return failureFromBody(200, body);
  if (record.historyDate !== historyDate) return fail("invalid_history", "Could not read history.");
  const document = readHistoryDocument(record.document);
  if (!document || document.schema !== HISTORY_SCHEMA) return fail("invalid_history", "Could not read history.");
  return { ok: true, history: { ...document, historyDate } };
}

/**
 * Read one signed-in person's localhost main-agent history for a local day.
 * The bearer token is the person's access token. This never sends a service key.
 */
export async function readLocalhostHistory(input: ReadHistoryInput): Promise<HistoryResult> {
  if (!input.accessToken) return fail("not_signed_in", "Sign in to read history.");
  if (!isCalendarDay(input.historyDate)) {
    return fail("invalid_day", "historyDate must be the person's local day, YYYY-MM-DD.");
  }
  if (!input.supabaseUrl) return fail("not_configured", "History is not configured.");

  const url = historyReadUrl(input.supabaseUrl, input.historyDate);
  if ("ok" in url) return url;

  const fetchImpl = input.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${input.accessToken}`,
      },
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return fail("server_error", "Could not read history.");
  }

  const contentLength = Number(response.headers.get("Content-Length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > HISTORY_BODY_LIMIT) {
    return fail("payload_too_large", "History post is too large.");
  }

  let raw = "";
  try {
    raw = await response.text();
  } catch {
    return fail("server_error", "Could not read history.");
  }
  if (raw.length > HISTORY_BODY_LIMIT) return fail("payload_too_large", "History post is too large.");

  let body: unknown = null;
  if (raw.length > 0) {
    try {
      body = JSON.parse(raw);
    } catch {
      return fail("server_error", "Could not read history.");
    }
  }

  if (!response.ok) return failureFromBody(response.status, body);
  return readSuccess(input.historyDate, body);
}
