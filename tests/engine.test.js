import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { MemoryEngine } from "../src/engine.js";

const dataset = JSON.parse(await readFile(new URL("../data/memory_cards.json", import.meta.url), "utf8"));

const freshEngine = () => new MemoryEngine(dataset);

test("price demo selects current cards and suppresses superseded cards", () => {
  const result = freshEngine().resolve("『月めぐりのうた』の現在の販売価格を教えて。");
  assert.deepEqual(result.selected.map((x) => x.card.card_id), [
    "MM-PRICE-REG-CURRENT",
    "MM-PRICE-SPECIAL-CURRENT",
  ]);
  assert.deepEqual(result.suppressed.map((x) => x.card.card_id), [
    "MM-PRICE-REG-OLD",
    "MM-PRICE-SPECIAL-OLD",
  ]);
  assert.match(result.deterministic.answer, /7,500円/);
  assert.match(result.deterministic.answer, /11,000円/);
});

test("editing demo applies the highest-order principle first", () => {
  const result = freshEngine().resolve("『痼』のこの箇所を、もっと読みやすい小説文に直して。");
  assert.equal(result.selected[0].card.card_id, "SHIKORI-PRINCIPLE-POETIC-NOVEL");
  assert.equal(result.selected[0].card.priority, 100);
  assert.ok(result.conflicts.some((x) => x.type === "higher_order_constraint"));
});

test("boat demo retrieves rejected candidate and current replacement", () => {
  const result = freshEngine().resolve("女篇の忘失を、遠くへ運ぶ舟のように表現したらどうかな？");
  const boat = result.selected.find((x) => x.card.card_id === "SHIKORI-END-BOAT").card;
  const veil = result.selected.find((x) => x.card.card_id === "SHIKORI-END-VEIL").card;
  assert.equal(boat.status, "rejected");
  assert.equal(veil.status, "current");
  assert.match(result.deterministic.answer, /自動的には舟へ戻しません/);
});

test("reopening a rejected decision does not change the current replacement", () => {
  const engine = freshEngine();
  engine.applyCorrection({ cardId: "SHIKORI-END-BOAT", operation: "reopen", reason: "test" });
  const result = engine.resolve("女篇の忘失を、遠くへ運ぶ舟のように表現したらどうかな？");
  const boat = result.selected.find((x) => x.card.card_id === "SHIKORI-END-BOAT").card;
  const veil = result.selected.find((x) => x.card.card_id === "SHIKORI-END-VEIL").card;
  assert.equal(boat.status, "candidate_reopened");
  assert.equal(veil.status, "current");
  assert.match(result.deterministic.answer, /現行本文はまだ『ヴェール』/);
});

test("marking a current card stale preserves the card as history", () => {
  const engine = freshEngine();
  const { card } = engine.applyCorrection({ cardId: "MM-PRICE-REG-CURRENT", operation: "mark_stale", reason: "test" });
  assert.equal(card.status, "superseded");
  assert.equal(card.validity.is_current, false);
  assert.equal(engine.getAllCards().length, dataset.cards.length);
});
