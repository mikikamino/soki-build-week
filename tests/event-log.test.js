import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { EventLogError, InMemoryEventLog, JsonlEventLog } from "../src/event-log.js";

const snapshot = (status, isCurrent) => ({
  status,
  validity: { is_current: isCurrent },
  excluded_from_retrieval: false,
});

const makeEvent = (overrides = {}) => ({
  event_id: "EVENT-1",
  timestamp: "2026-07-21T12:00:00.000Z",
  actor: "user",
  operation: "reopen",
  target_card: "CARD-A",
  affected_cards: ["CARD-A"],
  before: { "CARD-A": snapshot("rejected", false) },
  after: { "CARD-A": snapshot("candidate_reopened", false) },
  reason: "Review the old decision.",
  current_truth_changed: false,
  current_value_changed: false,
  ...overrides,
});

test("in-memory event log is append-only and returns defensive clones", () => {
  const log = new InMemoryEventLog();
  const event = makeEvent();
  log.append(event);
  event.after["CARD-A"].status = "current";

  const read = log.readAll();
  assert.equal(read.length, 1);
  assert.equal(read[0].after["CARD-A"].status, "candidate_reopened");
  read[0].after["CARD-A"].status = "changed";
  assert.equal(log.readAll()[0].after["CARD-A"].status, "candidate_reopened");
  assert.throws(() => log.append(makeEvent()), (error) => error.code === "duplicate_event");
});

test("event validation requires exact before/after snapshots", () => {
  const log = new InMemoryEventLog();
  const event = makeEvent({ after: {} });
  assert.throws(
    () => log.append(event),
    (error) => error instanceof EventLogError && error.code === "invalid_event",
  );
});

test("JSONL event log persists one immutable event per line and replays it", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "soki-events-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = join(directory, "events.jsonl");
  const log = new JsonlEventLog(filePath);
  log.append(makeEvent());
  log.append(makeEvent({
    event_id: "EVENT-2",
    operation: "re-adopt",
    before: { "CARD-A": snapshot("candidate_reopened", false) },
    after: { "CARD-A": snapshot("current", true) },
    current_truth_changed: true,
  }));

  const lines = (await readFile(filePath, "utf8")).trim().split(/\r?\n/);
  assert.equal(lines.length, 2);
  assert.deepEqual(log.readAll().map((event) => event.event_id), ["EVENT-1", "EVENT-2"]);
});

test("JSONL parser reports the exact malformed line", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "soki-events-bad-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = join(directory, "events.jsonl");
  await writeFile(filePath, `${JSON.stringify(makeEvent())}\n{bad json}\n`, "utf8");
  const log = new JsonlEventLog(filePath);
  assert.throws(
    () => log.readAll(),
    (error) => error instanceof EventLogError && error.code === "malformed_jsonl" && error.details.line === 2,
  );
});

