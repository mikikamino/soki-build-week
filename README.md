# Soki (想起) — Decision-aware memory

Soki is a prototype memory layer for long-running human–AI work. Instead of storing memories as isolated text snippets, it resolves five things before an answer is generated:

1. **State** — current, candidate, reopened, rejected, superseded, or warning
2. **Hierarchy** — which higher-order principle constrains a lower-level fact or draft
3. **Relationships** — supersedes, replaces, conflicts with, mirrors, or derives from
4. **Rationale** — why a value or creative decision was adopted or rejected
5. **Authority** — whether a source is an original decision log, a final master, or a derived summary

The central claim is simple:

> Many long-term memory failures are not failures to remember content. They are failures to remember the decision state around that content.

## Three demo cases

### A. Current price resolution

The memory store contains both old and current prices. Soki retrieves both, then uses explicit `supersedes` relationships to answer with the current values and suppress the old values from the answer.

### B. Higher-order creative constraints

A request to make a literary work “more readable as conventional fiction” conflicts with the work’s highest-order principle: **“The bone is fiction; the pressure and breath are poetry.”** Soki applies that principle before lower-level character facts and warns against repeating a documented flattening failure.

### C. Rejected candidate recovery

A “boat” metaphor still exists in the source history, but it was explicitly rejected and replaced by a “veil.” Soki retrieves the rejected candidate, its rejection reasons, the current replacement, and the structural relationship—without automatically reviving the rejected text. `reopen` moves it only to `candidate_reopened`; a later, separately recorded `re-adopt` operation is required to change current truth.

## Architecture

```mermaid
flowchart LR
  U[User input] --> I[Classify input]
  I --> R[Retrieve candidates]
  R --> V[Validate scope]
  V --> S[Resolve state]
  S --> G[Traverse relationships]
  G --> P[Apply priority]
  P --> C[Detect conflicts]
  C --> D[Bounded decision packet]
  D --> M[GPT-5.6 language layer]
  M --> A[Answer + reference reasons]
  A --> E[Append-only correction event]
  E --> S
```

The resolver exposes those eight stages in its trace. Runtime validation runs before resolution and reports malformed card fields, duplicate IDs, missing source/state references, broken relationship targets, and invalid forward supersession cycles with path-specific errors.

The deterministic engine decides which cards may be used. GPT-5.6 is a bounded language layer: it receives at most 12 selected and 12 suppressed cards plus the resolved conflicts and deterministic baseline. It may improve presentation, but it cannot override status, rejection, supersession, priority, stop conditions, or referenced-card IDs.

## Run locally

Requirements:

- Node.js 20 or later
- Optional: an OpenAI API key for live GPT-5.6 mode

```bash
npm install
npm test
npm start
```

Open `http://localhost:3000`.

Without `OPENAI_API_KEY`, all three demos work in deterministic demo mode.

For live GPT-5.6 mode, set the key in the server process environment. The browser never receives it.

```bash
OPENAI_API_KEY=your_key OPENAI_MODEL=gpt-5.6-terra npm start
```

PowerShell:

```powershell
$env:OPENAI_API_KEY = "your_key"
$env:OPENAI_MODEL = "gpt-5.6-terra"
npm start
```

Do not place an API key in browser code, `.env` files that may be committed, screenshots, or issue logs. Runtime corrections are written to `data/runtime/events.jsonl` by default; set `SOKI_EVENT_LOG` to use another local path.

## API endpoints

- `GET /api/state` — current cards and audit log
- `POST /api/query` — resolve a query, then optionally generate with GPT-5.6
- `POST /api/correct` — apply a user correction

Example:

```json
{
  "cardId": "SHIKORI-END-BOAT",
  "operation": "reopen",
  "reason": "The user explicitly wants to reconsider the old decision."
}
```

Reopening changes `rejected` to `candidate_reopened`. It does **not** replace the current text.

Re-adoption is deliberately separate and requires a reason:

```json
{
  "cardId": "SHIKORI-END-BOAT",
  "operation": "re-adopt",
  "reason": "The reconsidered candidate has now been explicitly approved."
}
```

The `re-adopt` event atomically records the candidate becoming current and its previous replacement becoming superseded. Every event stores complete before/after mutable-state snapshots and the affected card IDs. Events are replayed on startup; cards are not deleted to hide obsolete or rejected history.

## Tests

The test suite verifies that:

- old prices are retrieved but suppressed from current answers;
- the highest-order literary principle is selected before lower-level memories;
- the rejected boat metaphor is not treated as current;
- reopening a rejected decision does not silently replace the current veil, while explicit re-adoption does;
- event append failure is atomic, valid JSONL history replays after restart, and forged or out-of-order transitions are rejected;
- malformed cards, missing graph targets, cross-decision replacement edges, invalid forward cycles, and benign inverse cycles are distinguished;
- equal-authority unlinked current facts stop for source confirmation;
- the resolver stops when no current truth can be established;
- GPT output cannot promote suppressed cards or override the deterministic answer;
- request-size, malformed JSON, correction, and static-server behavior are enforced.

```bash
npm test
```

Latest verified result (2026-07-21): **58 tests passed, 0 failed** on Node.js 24.14.0. The three demos were also exercised through the running browser UI in deterministic mode, including the separate reopen and re-adopt correction flow.

## GPT-5.6 integration

When `OPENAI_API_KEY` is present, `src/gpt.js` calls the OpenAI Responses API with `gpt-5.6-terra` by default, `store: false`, low reasoning effort, a strict JSON schema, and a server-side timeout. Refusals, incomplete output, malformed JSON, unknown references, schema drift, and API failures fall back to the deterministic answer without exposing raw upstream errors. Without a key—or when deterministic resolution stops—the full state-resolution behavior remains available locally.

## How Codex contributed — 2026-07-21

This primary Codex session materially rebuilt the scaffold rather than renaming or cosmetically rearranging it:

- Split the resolver into eight inspectable stages and turned the product invariants into deterministic selection, suppression, conflict, and stop rules.
- Added aggregate runtime validation and graph checks so invalid data fails at startup with actionable paths instead of producing a plausible but unsafe answer.
- Designed and implemented an append-only JSONL event abstraction with replay, complete before/after snapshots, duplicate-event protection, and mutation-after-append atomicity.
- Separated `reopen` from `re-adopt`. Codex helped make the product decision that re-adoption must be a second explicit, reasoned event and must atomically supersede the prior replacement and its structural support card.
- Tightened the model boundary: deterministic truth remains canonical; GPT-5.6 can supply only bounded presentation and reference explanation under strict parsing and safe fallback.
- Reworked the UI around selected memories, suppressed histories, conflict evidence, per-card reference reasons, current state, and auditable correction history.
- Expanded the suite from a small scaffold test to 58 unit and HTTP integration tests, then used the running app to verify all three product demos and the correction state machine.

Codex accelerated two engineering decisions in particular. First, equal-authority current facts with no explicit relationship now stop for source confirmation rather than letting retrieval score or the model guess. Second, graph validation rejects causal forward cycles such as `supersedes`/`replaces` while allowing expected inverse or symmetric relationship loops; treating all cycles as malformed would have erased useful decision structure.

## Data and privacy

The demo data contains no purchaser names, addresses, phone numbers, email addresses, bank details, or API keys. It uses a small set of creator-owned literary and pricing decisions. Raw private conversation logs are not required to run the app.

## Limitations

- Memory cards are manually curated.
- The local JSONL event log is single-process demo storage; it has no locking, signatures, access control, compaction, or schema migration.
- Retrieval is intentionally small and lexical rather than an embedding/vector implementation.
- The demo covers three decision patterns rather than arbitrary account-wide memory.
- The live API path is covered by mocked integration tests; a real API call requires the operator's own server-side key.
- Automated extraction from conversations and external memory systems is future work.

## Future work

- production event-store locking, migration, signatures, and retention controls;
- automated candidate-card extraction with user review;
- direct source anchors back to original logs;
- branching decision histories;
- user-owned storage integration, including Obsidian;
- project-level permissions and retention controls.

## License

MIT. The literary excerpts and decision examples remain creator-owned sample data and should not be reused outside this demonstration without permission.
