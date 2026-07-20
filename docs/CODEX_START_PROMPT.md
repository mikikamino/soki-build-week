# Primary Codex build prompt

Use this prompt in **one main Codex thread**. This should be the thread where the majority of the core implementation is built, tested, and documented. At the end, run `/feedback` and save the Session ID.

---

You are working on **Soki (想起)**, a decision-aware memory prototype for OpenAI Build Week.

The repository contains a product specification, sample decision-memory data, a preliminary resolver, a simple Node server, a UI, and tests. Treat the existing code as a scaffold and specification—not as finished core work.

## Product goal

A conventional memory system retrieves semantically relevant text. Soki must also resolve whether that text is current, superseded, rejected, reopened, or only a warning; which higher-order principle constrains it; what replaced it; and why the decision was made.

The app must demonstrate three cases:

1. Old and current prices are both retrieved, but explicit supersession determines the answer.
2. A rewrite request conflicts with a higher-order literary principle, which must be applied before lower-level character facts.
3. A rejected “boat” metaphor is retrieved as decision history, but must not be automatically revived; the current “veil” remains active unless the user explicitly reopens and later re-adopts the old decision.

## Required Codex work

Meaningfully rebuild or refactor the core in this session. Do not merely rename files or make cosmetic changes.

1. Review the dataset and schema. Add runtime validation with clear errors for malformed cards and broken relationship targets.
2. Refactor the resolver into explicit pipeline stages:
   - classify input
   - retrieve candidates
   - validate scope
   - resolve state
   - traverse relationships
   - apply priority
   - detect conflicts
   - construct a bounded decision packet
3. Add an append-only event log abstraction. It may use a JSON file for the local demo, but must preserve before/after state and distinguish reopening from re-adoption.
4. Add a `re-adopt` operation that is intentionally separate from `reopen`, with tests proving that reopening does not change the current replacement.
5. Review the GPT-5.6 Responses API integration. Keep the API key server-side, use `store: false`, and ensure the model cannot override deterministic statuses. Improve parsing and error fallback.
6. Improve the UI so the user can see:
   - selected cards
   - suppressed cards
   - conflict resolution
   - reference reason
   - correction history
7. Expand tests to cover malformed graph data, cycles, equal-priority ambiguity, and the stop condition when current truth cannot be resolved.
8. Run all tests and report results.
9. Update README with a dated “How Codex contributed” section describing concrete implementation and design decisions from this thread.
10. Make clear, logically grouped commits. Do not include secrets or private raw logs.

## Non-negotiable invariants

- Never delete rejected or superseded memories merely to avoid retrieval.
- Retrieval relevance alone must never determine current truth.
- Reopening a decision is not re-adopting it.
- If two current facts of equal authority conflict without a relationship, stop and ask for source confirmation.
- Prefer original decision logs and final masters over derived summaries.
- Explain why each memory was referenced.

## Validation

Run:

```bash
npm install
npm test
npm start
```

Verify the three demos manually. If `OPENAI_API_KEY` is unavailable, deterministic mode must still demonstrate the complete state-resolution behavior. Live GPT-5.6 mode must activate automatically when the key is supplied.

At the end, summarize:

- files changed;
- core behaviors added;
- tests added and results;
- specific places where Codex accelerated implementation or helped make an engineering/product decision.

Then run `/feedback` in this same thread and preserve the generated Session ID for the Devpost submission.
