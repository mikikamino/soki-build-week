import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolveDecision } from "../src/resolver.js";

const dataset = JSON.parse(await readFile(new URL("../data/memory_cards.json", import.meta.url), "utf8"));

const resolve = (query, cards = dataset.cards, sources = dataset.sources) =>
  resolveDecision({ query, cards: structuredClone(cards), sources: structuredClone(sources) });

test("resolver runs the eight explicit stages in order", () => {
  const result = resolve("『月めぐりのうた』の現在の販売価格を教えて。");
  assert.deepEqual(result.pipeline.map((stage) => stage.stage), [
    "classify_input",
    "retrieve_candidates",
    "validate_scope",
    "resolve_state",
    "traverse_relationships",
    "apply_priority",
    "detect_conflicts",
    "construct_bounded_decision_packet",
  ]);
});

test("price truth comes from current state and explicit supersession, not retrieval rank", () => {
  const result = resolve("『月めぐりのうた』の現在の販売価格を教えて。");
  assert.equal(result.outcome.status, "resolved");
  assert.deepEqual(result.selected.map((entry) => entry.card.card_id), [
    "MM-PRICE-REG-CURRENT",
    "MM-PRICE-SPECIAL-CURRENT",
  ]);
  assert.deepEqual(result.suppressed.map((entry) => entry.card.card_id), [
    "MM-PRICE-REG-OLD",
    "MM-PRICE-SPECIAL-OLD",
  ]);
  assert.ok(result.graph.edges.some((edge) => edge.type === "supersedes"));
  assert.match(result.deterministic.answer, /7,500円/);
  assert.match(result.deterministic.answer, /11,000円/);
});

test("editing applies the governing principle before implementation and warning cards", () => {
  const result = resolve("『痼』のこの箇所を、もっと読みやすい小説文に直して。");
  assert.equal(result.outcome.status, "resolved");
  assert.equal(result.selected[0].card.card_id, "SHIKORI-PRINCIPLE-POETIC-NOVEL");
  assert.equal(result.selected[0].role, "governing_principle");
  assert.ok(result.conflicts.some((conflict) => conflict.type === "higher_order_constraint"));
});

test("boat is referenced as rejected history while veil remains current", () => {
  const result = resolve("女篇の忘失を、遠くへ運ぶ舟のように表現したらどうかな？");
  const boat = result.selected.find((entry) => entry.card.card_id === "SHIKORI-END-BOAT");
  const veil = result.selected.find((entry) => entry.card.card_id === "SHIKORI-END-VEIL");
  assert.equal(boat.role, "decision_history");
  assert.equal(boat.answer_eligible, false);
  assert.equal(veil.card.status, "current");
  assert.ok(boat.reference_reason.length > 0);
  assert.match(result.deterministic.answer, /自動的には舟へ戻しません/);
});

test("lexical retrieval does not promote unrelated cards through status or priority", () => {
  const result = resolve("痼について考えたい");
  assert.ok(![...result.selected, ...result.suppressed].some((entry) => entry.card.card_id.startsWith("MM-PRICE")));
});

const testSource = {
  source_id: "SRC-TEST",
  title: "Test primary log",
  source_type: "decision_log",
  evidence_level: "primary_decision_log",
  authority: 100,
};

const makeCard = (overrides) => ({
  card_id: "TEST-A",
  entity_id: "TEST",
  decision_key: "test.truth",
  subject: "テスト現行値",
  content: { value: "A" },
  status: "current",
  priority: 50,
  scope: ["競合"],
  validity: { is_current: true },
  sources: [testSource.source_id],
  relations: [],
  retrieval: { triggers: ["競合"], use_policy: "answer_current_value" },
  rationale: "test",
  ...overrides,
});

test("equal-authority unlinked current facts stop and request source confirmation", () => {
  const cards = [
    makeCard({ card_id: "TEST-A", content: { value: "A" } }),
    makeCard({ card_id: "TEST-B", content: { value: "B" } }),
  ];
  const result = resolve("競合の現在値を教えて", cards, [testSource]);
  assert.equal(result.outcome.status, "needs_confirmation");
  assert.equal(result.outcome.stopped, true);
  assert.equal(result.outcome.stop_reason, "equal_authority_ambiguity");
  assert.ok(result.conflicts.some((conflict) => conflict.type === "equal_authority_ambiguity"));
  assert.match(result.deterministic.answer, /回答を停止/);
});

test("decision-key siblings enter conflict analysis without lexical overlap", () => {
  const cards = [
    makeCard({
      card_id: "TEST-MATCH",
      content: { value: "A" },
      retrieval: { triggers: ["競合"], use_policy: "answer_current_value" },
    }),
    makeCard({
      card_id: "TEST-SILENT-SIBLING",
      content: { value: "B" },
      retrieval: { triggers: ["別語"], use_policy: "answer_current_value" },
    }),
  ];

  const result = resolve("競合の現在値を教えて", cards, [testSource]);
  assert.equal(result.outcome.status, "needs_confirmation");
  assert.ok(result.selected.some((entry) => entry.card.card_id === "TEST-SILENT-SIBLING"));
  assert.ok(result.conflicts.some((conflict) => conflict.type === "equal_authority_ambiguity"));
});

test("current-truth retrieval does not hide a conflict below the context cutoff", () => {
  const highTrigger = "現在値を調べるための長い一致語";
  const distractors = Array.from({ length: 20 }, (_, index) => makeCard({
    card_id: `DISTRACTOR-${index}`,
    decision_key: `distractor.${index}`,
    content: { value: index },
    retrieval: { triggers: [highTrigger], use_policy: "answer_current_value" },
  }));
  const conflict = [
    makeCard({
      card_id: "LOW-CONFLICT-A",
      decision_key: "low.conflict",
      content: { value: "A" },
      retrieval: { triggers: ["値"], use_policy: "answer_current_value" },
    }),
    makeCard({
      card_id: "LOW-CONFLICT-B",
      decision_key: "low.conflict",
      content: { value: "B" },
      retrieval: { triggers: ["値"], use_policy: "answer_current_value" },
    }),
  ];

  const result = resolve(`${highTrigger}について値の現在を教えて`, [...distractors, ...conflict], [testSource]);
  assert.equal(result.pipeline.find((stage) => stage.stage === "retrieve_candidates").count, 22);
  assert.equal(result.outcome.status, "needs_confirmation");
  assert.ok(result.conflicts.some((item) => item.type === "equal_authority_ambiguity"));
});

test("a relationship to one peer does not suppress an unlinked equal-authority peer", () => {
  const cards = [
    makeCard({
      card_id: "TEST-A",
      content: { value: "A" },
      relations: [{ type: "supersedes", target: "TEST-B" }],
    }),
    makeCard({ card_id: "TEST-B", content: { value: "B" } }),
    makeCard({ card_id: "TEST-C", content: { value: "C" } }),
  ];

  const result = resolve("競合の現在値を教えて", cards, [testSource]);
  assert.equal(result.outcome.status, "needs_confirmation");
  assert.ok(result.selected.some((entry) => entry.card.card_id === "TEST-C"));
  assert.ok(result.conflicts.some((conflict) => conflict.type === "equal_authority_ambiguity"));
});

test("an explicit supersedes edge resolves otherwise equal current claims", () => {
  const cards = [
    makeCard({
      card_id: "TEST-A",
      content: { value: "A" },
      relations: [{ type: "supersedes", target: "TEST-B" }],
    }),
    makeCard({ card_id: "TEST-B", content: { value: "B" } }),
  ];
  const result = resolve("競合の現在値を教えて", cards, [testSource]);
  assert.equal(result.outcome.status, "resolved");
  assert.equal(result.selected.find((entry) => entry.card.card_id === "TEST-A")?.answer_eligible, true);
  assert.equal(result.suppressed.find((entry) => entry.card.card_id === "TEST-B")?.answer_eligible, false);
  assert.ok(result.conflicts.some((conflict) => conflict.type === "relationship_resolution"));
});

test("an original decision log outranks a higher-priority derived summary", () => {
  const primarySource = {
    ...testSource,
    source_id: "SRC-PRIMARY",
    title: "Original decision log",
    evidence_level: "primary_decision_log",
    authority: 100,
  };
  const derivedSource = {
    ...testSource,
    source_id: "SRC-DERIVED",
    title: "Derived summary",
    evidence_level: "derived_decision_summary",
    authority: 30,
  };
  const cards = [
    makeCard({
      card_id: "TEST-PRIMARY",
      content: { value: "original" },
      priority: 40,
      sources: [primarySource.source_id],
    }),
    makeCard({
      card_id: "TEST-DERIVED",
      content: { value: "summary" },
      priority: 100,
      sources: [derivedSource.source_id],
    }),
  ];

  const result = resolve("競合の現在値を教えて", cards, [primarySource, derivedSource]);
  assert.equal(result.outcome.status, "resolved");
  assert.ok(result.selected.some((entry) => entry.card.card_id === "TEST-PRIMARY"));
  assert.ok(result.suppressed.some((entry) => entry.card.card_id === "TEST-DERIVED"));
  assert.ok(result.conflicts.some((conflict) => conflict.type === "authority_resolution"));
});

test("historical-only matches stop when current truth is requested", () => {
  const card = makeCard({
    card_id: "TEST-OLD",
    status: "superseded",
    validity: { is_current: false },
    retrieval: { triggers: ["履歴だけ"], use_policy: "history_only" },
  });
  const result = resolve("履歴だけの現在値を教えて", [card], [testSource]);
  assert.equal(result.outcome.status, "needs_confirmation");
  assert.equal(result.outcome.stop_reason, "no_current_truth");
  assert.ok(result.conflicts.some((conflict) => conflict.type === "no_current_truth"));
});

test("a current-truth query with no retrieved cards stops instead of returning an empty resolution", () => {
  const result = resolve("存在しない対象の現在値を教えて", [], []);
  assert.equal(result.outcome.status, "needs_confirmation");
  assert.equal(result.outcome.stop_reason, "no_current_truth");
  assert.ok(result.conflicts.some((conflict) => conflict.type === "no_current_truth"));
});

test("relationship traversal terminates and reports reciprocal cycles", () => {
  const cards = [
    makeCard({
      card_id: "CYCLE-A",
      decision_key: "cycle.a",
      relations: [{ type: "mirrors", target: "CYCLE-B" }],
      retrieval: { triggers: ["循環"], use_policy: "context" },
    }),
    makeCard({
      card_id: "CYCLE-B",
      decision_key: "cycle.b",
      content: { value: "B" },
      relations: [{ type: "mirrors", target: "CYCLE-A" }],
      retrieval: { triggers: ["循環"], use_policy: "context" },
    }),
  ];
  const result = resolve("循環を確認", cards, [testSource]);
  assert.ok(result.graph.cycles.length >= 1);
  assert.equal(result.graph.truncated, false);
  assert.equal(result.selected.length, 2);
});

test("decision packets are bounded and explain every included card", () => {
  const cards = Array.from({ length: 30 }, (_, index) => makeCard({
    card_id: `BOUND-${String(index).padStart(2, "0")}`,
    decision_key: `bound.${index}`,
    subject: `Bound ${index}`,
    content: { value: index },
    retrieval: { triggers: ["境界"], use_policy: "context" },
  }));
  const result = resolve("境界を確認", cards, [testSource]);
  assert.equal(result.decision_packet.selected_cards.length, 12);
  assert.ok(result.decision_packet.selected_cards.every((card) => card.reference_reason));
  assert.equal(result.pipeline.find((stage) => stage.stage === "retrieve_candidates").count, 20);
});
