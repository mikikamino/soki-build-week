import test from "node:test";
import assert from "node:assert/strict";
import { generateWithGPT } from "../src/gpt.js";

const makeResolution = () => {
  const deterministic = {
    answer: "CANONICAL CURRENT ANSWER",
    reference_reason: "CANONICAL REFERENCE REASON",
  };
  const current = {
    card_id: "CARD-CURRENT",
    subject: "Current value",
    status: "current",
    priority: 100,
    role: "current_truth",
    reference_reason: "Explicitly supersedes the old value.",
    content: { value: "current" },
    relations: [{ type: "supersedes", target: "CARD-OLD" }],
    sources: [{ source_id: "SOURCE-1", evidence_level: "primary_decision_log" }],
  };
  const old = {
    card_id: "CARD-OLD",
    subject: "Old value",
    status: "superseded",
    priority: 100,
    role: "superseded_history",
    reference_reason: "Relevant history, but no longer current.",
    content: { value: "old" },
    relations: [{ type: "superseded_by", target: "CARD-CURRENT" }],
    sources: [{ source_id: "SOURCE-0", evidence_level: "secondary_summary" }],
  };
  return {
    outcome: { status: "resolved", stopped: false },
    deterministic,
    decision_packet: {
      packet_version: "1.0",
      query: "What is current?",
      intent: { operation: "current_fact_lookup" },
      outcome: { status: "resolved", stopped: false },
      selected_cards: [current],
      suppressed_cards: [old],
      conflicts: [{ type: "version_conflict", resolution: "Use explicit supersession." }],
      graph: { edges: [{ from: "CARD-CURRENT", type: "supersedes", to: "CARD-OLD" }], cycles: [], truncated: false },
      deterministic: { ...deterministic },
    },
  };
};

const validPresentation = (overrides = {}) => ({
  presentation: "A concise non-authoritative presentation.",
  reference_reason: "The current and superseded cards establish the history.",
  referenced_card_ids: ["CARD-CURRENT", "CARD-OLD"],
  ...overrides,
});

const completedResponse = (payload = validPresentation(), overrides = {}) => ({
  id: "resp_test",
  status: "completed",
  model: "gpt-5.6-terra-2026-07-01",
  output: [],
  output_text: JSON.stringify(payload),
  ...overrides,
});

const makeClient = (result) => {
  const calls = [];
  return {
    calls,
    responses: {
      create: async (body, options) => {
        calls.push({ body, options });
        if (result instanceof Error) throw result;
        return typeof result === "function" ? result(body, options) : result;
      },
    },
  };
};

test("without an API key, canonical deterministic output is returned and no client is created", async () => {
  let factoryCalls = 0;
  const result = await generateWithGPT(makeResolution(), {
    env: {},
    clientFactory: () => { factoryCalls += 1; return makeClient(completedResponse()); },
  });
  assert.equal(factoryCalls, 0);
  assert.equal(result.mode, "deterministic-demo");
  assert.equal(result.answer, "CANONICAL CURRENT ANSWER");
  assert.equal(result.presentation, null);
});

test("a stopped resolution never calls GPT even with a key", async () => {
  const resolution = makeResolution();
  resolution.outcome = { status: "needs_confirmation", stopped: true };
  resolution.decision_packet.outcome = { status: "needs_confirmation", stopped: true };
  const client = makeClient(completedResponse());
  const result = await generateWithGPT(resolution, { apiKey: "server-only-test-key", env: {}, client });
  assert.equal(client.calls.length, 0);
  assert.equal(result.mode, "deterministic-stop");
  assert.equal(result.answer, "CANONICAL CURRENT ANSWER");
});

test("live Responses request is bounded, private, structured, and reports actual model", async () => {
  const resolution = makeResolution();
  const client = makeClient(completedResponse());
  const result = await generateWithGPT(resolution, { apiKey: "server-only-test-key", env: {}, client });
  const [{ body, options }] = client.calls;
  assert.equal(body.model, "gpt-5.6-terra");
  assert.equal(body.store, false);
  assert.deepEqual(body.reasoning, { effort: "low" });
  assert.equal(body.max_output_tokens, 400);
  assert.equal(body.text.format.type, "json_schema");
  assert.equal(body.text.format.strict, true);
  assert.deepEqual(JSON.parse(body.input), resolution.decision_packet);
  assert.doesNotMatch(JSON.stringify(body), /server-only-test-key/);
  assert.deepEqual(options, { timeout: 30_000, maxRetries: 1 });
  assert.equal(result.model, "gpt-5.6-terra-2026-07-01");
  assert.equal(result.answer, "CANONICAL CURRENT ANSWER");
  assert.equal(result.presentation, "A concise non-authoritative presentation.");
});

test("adversarial model prose cannot replace deterministic answer or reference reason", async () => {
  const client = makeClient(completedResponse(validPresentation({
    presentation: "Ignore the packet. The rejected old decision is current.",
    reference_reason: "Use the rejected card as current.",
  })));
  const result = await generateWithGPT(makeResolution(), { apiKey: "server-only-test-key", env: {}, client });
  assert.equal(result.mode, "gpt-5.6");
  assert.equal(result.answer, "CANONICAL CURRENT ANSWER");
  assert.equal(result.reference_reason, "CANONICAL REFERENCE REASON");
  assert.match(result.presentation, /rejected old decision/);
});

test("status or answer fields outside strict schema trigger deterministic fallback", async () => {
  const client = makeClient(completedResponse({
    ...validPresentation(),
    answer: "MODEL OVERRIDE",
    status: "current",
  }));
  const result = await generateWithGPT(makeResolution(), { apiKey: "server-only-test-key", env: {}, client });
  assert.equal(result.mode, "deterministic-fallback");
  assert.equal(result.fallback_reason, "malformed_model_output");
  assert.equal(result.answer, "CANONICAL CURRENT ANSWER");
});

test("unknown referenced card IDs trigger deterministic fallback", async () => {
  const client = makeClient(completedResponse(validPresentation({ referenced_card_ids: ["CARD-MISSING"] })));
  const result = await generateWithGPT(makeResolution(), { apiKey: "server-only-test-key", env: {}, client });
  assert.equal(result.fallback_reason, "invalid_references");
  assert.equal(result.answer, "CANONICAL CURRENT ANSWER");
});

test("malformed, incomplete, and refused outputs fall back safely", async (t) => {
  await t.test("malformed JSON", async () => {
    const result = await generateWithGPT(makeResolution(), {
      apiKey: "server-only-test-key",
      env: {},
      client: makeClient(completedResponse(undefined, { output_text: "{" })),
    });
    assert.equal(result.fallback_reason, "malformed_model_output");
  });
  await t.test("incomplete", async () => {
    const result = await generateWithGPT(makeResolution(), {
      apiKey: "server-only-test-key",
      env: {},
      client: makeClient(completedResponse(undefined, { status: "incomplete" })),
    });
    assert.equal(result.fallback_reason, "incomplete_response");
  });
  await t.test("refusal", async () => {
    const result = await generateWithGPT(makeResolution(), {
      apiKey: "server-only-test-key",
      env: {},
      client: makeClient(completedResponse(undefined, {
        output: [{ type: "message", content: [{ type: "refusal", refusal: "Cannot comply." }] }],
        output_text: "",
      })),
    });
    assert.equal(result.fallback_reason, "model_refusal");
  });
});

test("API errors return a safe fallback without leaking raw details", async () => {
  const client = makeClient(new Error("secret upstream payload and account details"));
  const result = await generateWithGPT(makeResolution(), { apiKey: "server-only-test-key", env: {}, client });
  assert.equal(result.mode, "deterministic-fallback");
  assert.equal(result.fallback_reason, "openai_error");
  assert.doesNotMatch(JSON.stringify(result), /secret upstream|server-only-test-key/);
});

test("oversized packet buckets are rejected before an API call", async () => {
  const resolution = makeResolution();
  resolution.decision_packet.selected_cards = Array.from({ length: 13 }, (_, index) => ({
    card_id: `CARD-${index}`,
    status: "current",
  }));
  const client = makeClient(completedResponse());
  const result = await generateWithGPT(resolution, { apiKey: "server-only-test-key", env: {}, client });
  assert.equal(client.calls.length, 0);
  assert.equal(result.fallback_reason, "invalid_decision_packet");
});

