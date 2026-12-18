import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const SKIP = new Set(["node_modules", "dist", ".git", "package-lock.json"]);

async function files(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...await files(full));
    else found.push(full);
  }
  return found;
}

describe("repository", () => {
  it("does not contain tokens, service keys, or a project ref", async () => {
    const paths = await files(ROOT);
    assert.ok(paths.length > 0);
    const banned = [
      ["service", "role"].join("_"),
      ["SUPABASE", "SERVICE", "ROLE"].join("_"),
      ["SUPABASE", "ANON", "KEY"].join("_"),
      ["cpgzmruk", "lwlictmequsu"].join(""),
      ["ey", "J"].join(""),
    ];
    for (const file of paths) {
      const text = await readFile(file, "utf8");
      for (const word of banned) {
        assert.equal(text.includes(word), false, `${path.relative(ROOT, file)} contains ${word}`);
      }
    }
  });
});
