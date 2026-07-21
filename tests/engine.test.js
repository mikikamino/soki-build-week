import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { MemoryEngine, EngineTransitionError } from "../src/engine.js";
import { InMemoryEventLog } from "../src/event-log.js";

const dataset = JSON.parse(await readFile(new URL("../data/memory_cards.json", import.meta.url), "utf8"));

const makeEngine = (eventLog = new InMemoryEventLog()) => {
  let id = 0;
  return new MemoryEngine(dataset, {
    eventLog,
    clock: () => "2026-07-21T12:00:00.000Z",
    idFactory: () => `EVENT-TEST-${++id}`,
  });
};

test("reopen changes only the rejected candidate and preserves current replacement", () => {
  const engine = makeEngine();
  const result = engine.applyCorrection({
    cardId: "SHIKORI-END-BOAT",
    operation: "reopen",
    reason: "Compare the old metaphor again.",
  });

  assert.equal(result.card.status, "candidate_reopened");
  assert.equal(engine.getCard("SHIKORI-END-VEIL").status, "current");
  assert.deepEqual(result.event.affected_cards, ["SHIKORI-END-BOAT"]);
  assert.equal(result.event.before["SHIKORI-END-BOAT"].status, "rejected");
  assert.equal(result.event.after["SHIKORI-END-BOAT"].status, "candidate_reopened");
  assert.equal(result.event.current_truth_changed, false);

  const resolution = engine.resolve("女篇の忘失を、遠くへ運ぶ舟のように表現したらどうかな？");
  assert.equal(resolution.selected.find((entry) => entry.card.card_id === "SHIKORI-END-BOAT").card.status, "candidate_reopened");
  assert.equal(resolution.selected.find((entry) => entry.card.card_id === "SHIKORI-END-VEIL").card.status, "current");
  assert.match(resolution.deterministic.answer, /現行本文はまだ『ヴェール』/);
});
test("re-adopt is impossible before reopen", () => {
  const engine = makeEngine();
  assert.throws(
    () => engine.applyCorrection({
      cardId: "SHIKORI-END-BOAT",
      operation: "re-adopt",
      reason: "Explicitly choose the boat.",
    }),
    (error) => error instanceof EngineTransitionError && error.code === "reopen_required",
  );
  assert.equal(engine.correctionHistory().length, 0);
});

test("re-adopt requires a recorded reason", () => {
  const engine = makeEngine();
  engine.applyCorrection({ cardId: "SHIKORI-END-BOAT", operation: "reopen", reason: "review" });
  assert.throws(
    () => engine.applyCorrection({ cardId: "SHIKORI-END-BOAT", operation: "re-adopt", reason: "" }),
    (error) => error instanceof EngineTransitionError && error.code === "reason_required",
  );
});

test("re-adopt atomically makes boat current and preserves replaced cards as history", () => {
  const engine = makeEngine();
  engine.applyCorrection({ cardId: "SHIKORI-END-BOAT", operation: "reopen", reason: "review" });
  const result = engine.applyCorrection({
    cardId: "SHIKORI-END-BOAT",
    operation: "re_adopt",
    reason: "The revised ending deliberately chooses distance over the prior pairing.",
  });

  assert.equal(result.event.operation, "re-adopt");
  assert.equal(result.event.current_truth_changed, true);
  assert.deepEqual(new Set(result.event.affected_cards), new Set([
    "SHIKORI-END-BOAT",
    "SHIKORI-END-VEIL",
    "SHIKORI-END-PAIR-SHIELD-VEIL",
  ]));
  assert.equal(engine.getCard("SHIKORI-END-BOAT").status, "current");
  assert.equal(engine.getCard("SHIKORI-END-VEIL").status, "superseded");
  assert.equal(engine.getCard("SHIKORI-END-PAIR-SHIELD-VEIL").status, "superseded");
  assert.equal(engine.getAllCards().length, dataset.cards.length);

  const resolution = engine.resolve("女篇の忘失を、遠くへ運ぶ舟のように表現したらどうかな？");
  assert.equal(resolution.outcome.status, "resolved");
  assert.equal(resolution.selected.find((entry) => entry.card.card_id === "SHIKORI-END-BOAT").card.status, "current");
  assert.match(resolution.deterministic.answer, /明示的な再採用/);
});

test("JSONL-compatible event replay reconstructs runtime state", () => {
  const eventLog = new InMemoryEventLog();
  const first = makeEngine(eventLog);
  first.applyCorrection({ cardId: "SHIKORI-END-BOAT", operation: "reopen", reason: "review" });

  const replayed = makeEngine(eventLog);
  assert.equal(replayed.getCard("SHIKORI-END-BOAT").status, "candidate_reopened");
  assert.equal(replayed.getCard("SHIKORI-END-VEIL").status, "current");
  assert.equal(replayed.correctionHistory().length, 1);
});

test("valid reopen and re-adoption history replays to the same atomic truth", () => {
  const eventLog = new InMemoryEventLog();
  const first = makeEngine(eventLog);
  first.applyCorrection({ cardId: "SHIKORI-END-BOAT", operation: "reopen", reason: "review" });
  first.applyCorrection({ cardId: "SHIKORI-END-BOAT", operation: "re-adopt", reason: "approve" });

  const replayed = makeEngine(eventLog);
  assert.equal(replayed.getCard("SHIKORI-END-BOAT").status, "current");
  assert.equal(replayed.getCard("SHIKORI-END-VEIL").status, "superseded");
  assert.equal(replayed.getCard("SHIKORI-END-PAIR-SHIELD-VEIL").status, "superseded");
  assert.equal(replayed.correctionHistory().length, 2);
});

test("event replay rejects forged re-adoption that skips reopening", () => {
  const sourceLog = new InMemoryEventLog();
  const source = makeEngine(sourceLog);
  source.applyCorrection({ cardId: "SHIKORI-END-BOAT", operation: "reopen", reason: "review" });
  source.applyCorrection({ cardId: "SHIKORI-END-BOAT", operation: "re-adopt", reason: "approve" });
  const [, validReadoption] = sourceLog.readAll();
  const forged = structuredClone(validReadoption);
  forged.event_id = "EVENT-FORGED-READOPTION";
  forged.before["SHIKORI-END-BOAT"] = sourceLog.readAll()[0].before["SHIKORI-END-BOAT"];
  const forgedLog = { readAll: () => [forged], append: () => {} };

  assert.throws(
    () => makeEngine(forgedLog),
    (error) => error instanceof EngineTransitionError && error.code === "invalid_event_transition",
  );
});

test("event replay rejects out-of-order history", () => {
  const sourceLog = new InMemoryEventLog();
  const source = makeEngine(sourceLog);
  source.applyCorrection({ cardId: "SHIKORI-END-BOAT", operation: "reopen", reason: "review" });
  source.applyCorrection({ cardId: "SHIKORI-END-BOAT", operation: "re-adopt", reason: "approve" });
  const events = sourceLog.readAll().reverse();
  const outOfOrderLog = { readAll: () => events, append: () => {} };

  assert.throws(
    () => makeEngine(outOfOrderLog),
    (error) => error instanceof EngineTransitionError && error.code === "event_chain_mismatch",
  );
});

test("re-adoption rejects a replacement outside the same entity and decision", () => {
  const engine = makeEngine();
  engine.applyCorrection({ cardId: "SHIKORI-END-BOAT", operation: "reopen", reason: "review" });
  const boat = engine.dataset.cards.find((card) => card.card_id === "SHIKORI-END-BOAT");
  boat.relations.find((relation) => relation.type === "replaced_by").target = "MM-PRICE-REG-CURRENT";

  assert.throws(
    () => engine.applyCorrection({ cardId: "SHIKORI-END-BOAT", operation: "re-adopt", reason: "approve" }),
    (error) => error instanceof EngineTransitionError && error.code === "replacement_mismatch",
  );
  assert.equal(engine.getCard("SHIKORI-END-VEIL").status, "current");
  assert.equal(engine.getCard("MM-PRICE-REG-CURRENT").status, "current");
});

test("append failure leaves runtime state untouched", () => {
  const failingLog = {
    readAll: () => [],
    append: () => { throw new Error("disk unavailable"); },
  };
  const engine = makeEngine(failingLog);
  assert.throws(
    () => engine.applyCorrection({ cardId: "SHIKORI-END-BOAT", operation: "reopen", reason: "review" }),
    /disk unavailable/,
  );
  assert.equal(engine.getCard("SHIKORI-END-BOAT").status, "rejected");
});

test("stale current price is not returned as current truth and causes a stop", () => {
  const engine = makeEngine();
  engine.applyCorrection({
    cardId: "MM-PRICE-REG-CURRENT",
    operation: "mark_stale",
    reason: "The regular edition price needs source confirmation.",
  });

  const result = engine.resolve("『月めぐりのうた』の現在の販売価格を教えて。");
  assert.equal(result.outcome.status, "needs_confirmation");
  assert.equal(result.outcome.stop_reason, "no_current_truth");
  assert.ok(!result.selected.some((entry) => entry.card.card_id === "MM-PRICE-REG-CURRENT"));
  assert.ok(result.suppressed.some((entry) => entry.card.card_id === "MM-PRICE-REG-CURRENT"));
  assert.match(result.deterministic.answer, /回答を停止/);
  assert.equal(engine.getAllCards().length, dataset.cards.length);
});

test("public correction history preserves before and after maps", () => {
  const engine = makeEngine();
  engine.applyCorrection({ cardId: "SHIKORI-END-BOAT", operation: "reopen", reason: "review" });
  const state = engine.publicState();
  assert.equal(state.audit.length, 1);
  assert.equal(state.audit[0].before["SHIKORI-END-BOAT"].status, "rejected");
  assert.equal(state.audit[0].after["SHIKORI-END-BOAT"].status, "candidate_reopened");
  assert.ok(state.current_summary.some((item) => item.label === "女篇末尾の現行比喩" && item.value === "ヴェール"));
});
