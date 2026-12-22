// Public shape of localhost.main-agent.history. This file holds the schema, not a stored post.

export const HISTORY_SCHEMA = "localhost.main-agent.history";
export const HISTORY_SCHEMA_VERSION = 1;
export const HISTORY_BUNDLE_ID = "com.network.localhost";
export const HISTORY_FUNCTION = "localhost-history";
export const HISTORY_BODY_LIMIT = 1_000_000;
export const HISTORY_TURN_LIMIT = 4_000;
export const HISTORY_TEXT_LIMIT = 8_000;
export const HISTORY_NAME_LIMIT = 120;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export type HistoryTurn = {
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt: string | null;
};

export type HistoryDocument = {
  schema: typeof HISTORY_SCHEMA;
  schemaVersion: typeof HISTORY_SCHEMA_VERSION;
  bundleIdentifier: typeof HISTORY_BUNDLE_ID;
  agentID: string;
  agentName: string;
  selection: "pinned" | "mostChatted";
  chatCount: number;
  storage: "network";
  allowed: true;
  turns: HistoryTurn[];
};

export type HistoryDay = HistoryDocument & {
  historyDate: string;
};

export function isCalendarDay(value: string): boolean {
  const match = DAY_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, date));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === date;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readTurn(value: unknown): HistoryTurn | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "string" || !UUID_PATTERN.test(value.id)) return null;
  if (value.role !== "user" && value.role !== "assistant") return null;
  if (typeof value.text !== "string" || value.text.length > HISTORY_TEXT_LIMIT) return null;
  let createdAt: string | null = null;
  if (value.createdAt !== undefined && value.createdAt !== null) {
    if (typeof value.createdAt !== "string") return null;
    const parsed = new Date(value.createdAt);
    if (Number.isNaN(parsed.getTime())) return null;
    createdAt = parsed.toISOString();
  }
  return { id: value.id.toLowerCase(), role: value.role, text: value.text, createdAt };
}

/** Keep only the schema fields. A user id on the stored row never comes through. */
export function readHistoryDocument(value: unknown): HistoryDocument | null {
  if (!isRecord(value)) return null;
  if (value.schema !== HISTORY_SCHEMA || value.schemaVersion !== HISTORY_SCHEMA_VERSION) return null;
  if (value.bundleIdentifier !== HISTORY_BUNDLE_ID) return null;
  if (typeof value.agentID !== "string" || !UUID_PATTERN.test(value.agentID)) return null;
  if (typeof value.agentName !== "string") return null;
  const agentName = value.agentName.trim();
  if (agentName.length < 1 || agentName.length > HISTORY_NAME_LIMIT) return null;
  if (value.selection !== "pinned" && value.selection !== "mostChatted") return null;
  if (typeof value.chatCount !== "number" || !Number.isInteger(value.chatCount) || value.chatCount < 0 || value.chatCount > 1_000_000) {
    return null;
  }
  // Send to Grok Bot stores Network cloud only. Local and iCloud stay on the device.
  if (value.storage !== "network") return null;
  if (value.allowed !== true) return null;
  if (!Array.isArray(value.turns) || value.turns.length > HISTORY_TURN_LIMIT) return null;

  const turns: HistoryTurn[] = [];
  for (const turn of value.turns) {
    const read = readTurn(turn);
    if (!read) return null;
    turns.push(read);
  }

  const document: HistoryDocument = {
    schema: HISTORY_SCHEMA,
    schemaVersion: HISTORY_SCHEMA_VERSION,
    bundleIdentifier: HISTORY_BUNDLE_ID,
    agentID: value.agentID.toLowerCase(),
    agentName,
    selection: value.selection,
    chatCount: value.chatCount,
    storage: value.storage,
    allowed: true,
    turns,
  };
  if (JSON.stringify(document).length > HISTORY_BODY_LIMIT) return null;
  return document;
}
