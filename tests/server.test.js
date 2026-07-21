import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { MemoryEngine } from "../src/engine.js";
import { InMemoryEventLog } from "../src/event-log.js";
import { createSokiServer } from "../src/server.js";

const dataset = JSON.parse(await readFile(new URL("../data/memory_cards.json", import.meta.url), "utf8"));
const engine = new MemoryEngine(dataset, { eventLog: new InMemoryEventLog() });
const generate = async (resolution) => ({
  mode: "deterministic-demo",
  model: null,
  ...resolution.deterministic,
});
const server = createSokiServer({ engine, generate });
let baseUrl;

before(async () => {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

test("state endpoint exposes runtime mode without leaking an API key", async () => {
  const response = await fetch(`${baseUrl}/api/state`);
  assert.equal(response.status, 200);
  const raw = await response.text();
  assert.doesNotMatch(raw, /OPENAI_API_KEY/);
  const state = JSON.parse(raw);
  assert.ok(Array.isArray(state.cards));
  assert.ok(Array.isArray(state.current_summary));
});

test("query endpoint returns deterministic resolution and language", async () => {
  const response = await fetch(`${baseUrl}/api/query`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: "『月めぐりのうた』の現在の販売価格を教えて。" }),
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.resolution.outcome.status, "resolved");
  assert.equal(body.language.answer, body.resolution.deterministic.answer);
});

test("malformed JSON receives a bounded client error", async () => {
  const response = await fetch(`${baseUrl}/api/query`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{",
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    error: "invalid_json",
    message: "Request body must be a valid JSON object.",
  });
});

test("oversized queries are rejected before model generation", async () => {
  const response = await fetch(`${baseUrl}/api/query`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: "x".repeat(4_001) }),
  });
  assert.equal(response.status, 413);
  const body = await response.json();
  assert.equal(body.error, "query_too_long");
});

test("correction endpoint returns the append-only event", async () => {
  const response = await fetch(`${baseUrl}/api/correct`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      cardId: "SHIKORI-END-BOAT",
      operation: "reopen",
      reason: "Server integration test",
    }),
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.card.status, "candidate_reopened");
  assert.equal(body.event.operation, "reopen");
  assert.equal(body.event.current_truth_changed, false);
});

test("static UI is served from the public directory", async () => {
  const response = await fetch(`${baseUrl}/`);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /想起/);
});

