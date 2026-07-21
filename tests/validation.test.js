import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatasetValidationError, validateDataset } from "../src/validation.js";

const dataset = JSON.parse(await readFile(new URL("../data/memory_cards.json", import.meta.url), "utf8"));
const copy = () => structuredClone(dataset);

test("checked-in dataset passes runtime validation and is cloned", () => {
  const input = copy();
  const result = validateDataset(input);
  assert.notEqual(result, input);
  assert.equal(result.cards.length, dataset.cards.length);
  assert.equal(result.version, "0.2");
});

test("malformed cards return aggregated JSON-path errors", () => {
  const input = copy();
  input.cards[0].card_id = "";
  input.cards[0].priority = 900;
  input.cards[0].scope = "price";
  input.cards[0].validity.is_current = true;

  assert.throws(
    () => validateDataset(input),
    (error) => {
      assert.ok(error instanceof DatasetValidationError);
      assert.ok(error.issues.length >= 4);
      assert.ok(error.issues.some((issue) => issue.path === "$.cards[0].card_id"));
      assert.ok(error.issues.some((issue) => issue.path === "$.cards[0].priority"));
      assert.ok(error.issues.some((issue) => issue.path === "$.cards[0].scope"));
      assert.ok(error.issues.some((issue) => issue.path === "$.cards[0].validity.is_current"));
      assert.match(error.message, /Dataset validation failed/);
      return true;
    },
  );
});

test("malformed array fields remain aggregate validation errors", () => {
  const input = copy();
  input.cards[0].sources = "SRC-MM-DECISION-LOG";
  input.cards[0].relations = "not-an-array";
  input.state_map.entities[0].active_cards = "not-an-array";

  assert.throws(
    () => validateDataset(input),
    (error) => {
      assert.ok(error instanceof DatasetValidationError);
      assert.ok(error.issues.some((issue) => issue.path === "$.cards[0].sources"));
      assert.ok(error.issues.some((issue) => issue.path === "$.cards[0].relations"));
      assert.ok(error.issues.some((issue) => issue.path === "$.state_map.entities[0].active_cards"));
      return true;
    },
  );
});

test("broken relationship targets fail with the precise relationship path", () => {
  const input = copy();
  input.cards[0].relations[0].target = "DOES-NOT-EXIST";
  assert.throws(
    () => validateDataset(input),
    (error) => error.issues.some((issue) =>
      issue.path === "$.cards[0].relations[0].target" && issue.code === "unknown_target"),
  );
});

test("unknown source references and state-map targets are rejected", () => {
  const input = copy();
  input.cards[0].sources.push("SRC-MISSING");
  input.state_map.entities[0].active_cards.push("CARD-MISSING");
  assert.throws(
    () => validateDataset(input),
    (error) =>
      error.issues.some((issue) => issue.code === "unknown_source") &&
      error.issues.some((issue) => issue.path.includes("state_map") && issue.code === "unknown_target"),
  );
});

test("noncanonical plural relationship targets are rejected", () => {
  const input = copy();
  input.cards[0].relations[0] = {
    type: "superseded_by",
    targets: ["MM-PRICE-REG-CURRENT"],
  };
  assert.throws(
    () => validateDataset(input),
    (error) => error.issues.some((issue) => issue.code === "noncanonical_relation"),
  );
});

test("truth-replacement edges cannot cross decision or entity boundaries", () => {
  const input = copy();
  const boat = input.cards.find((card) => card.card_id === "SHIKORI-END-BOAT");
  boat.relations.find((relation) => relation.type === "replaced_by").target = "MM-PRICE-REG-CURRENT";

  assert.throws(
    () => validateDataset(input),
    (error) =>
      error instanceof DatasetValidationError &&
      error.issues.some((issue) => issue.code === "relationship_scope_mismatch") &&
      error.issues.some((issue) => issue.code === "missing_inverse_relation"),
  );
});

test("benign inverse and symmetric cycles remain valid", () => {
  // The checked-in graph contains mirrors and inverse replacement pairs.
  assert.doesNotThrow(() => validateDataset(copy()));
});

test("cycles made entirely from forward truth edges are rejected", () => {
  const input = copy();
  const old = input.cards.find((card) => card.card_id === "MM-PRICE-REG-OLD");
  old.relations = [{ type: "supersedes", target: "MM-PRICE-REG-CURRENT" }];
  assert.throws(
    () => validateDataset(input),
    (error) => error.issues.some((issue) => issue.code === "forward_cycle"),
  );
});
