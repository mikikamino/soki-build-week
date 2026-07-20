# Soki (想起) — Decision-aware memory

Soki is a prototype memory layer for long-running human–AI work. Instead of storing memories as isolated text snippets, it resolves four things before an answer is generated:

1. **State** — current, candidate, reopened, rejected, superseded, or warning
2. **Hierarchy** — which higher-order principle constrains a lower-level fact or draft
3. **Relationships** — supersedes, replaces, conflicts with, mirrors, or derives from
4. **Rationale** — why a value or creative decision was adopted or rejected

The central claim is simple:

> Many long-term memory failures are not failures to remember content. They are failures to remember the decision state around that content.

## Three demo cases

### A. Current price resolution

The memory store contains both old and current prices. Soki retrieves both, then uses explicit `supersedes` relationships to answer with the current values and suppress the old values from the answer.

### B. Higher-order creative constraints

A request to make a literary work “more readable as conventional fiction” conflicts with the work’s highest-order principle: **“The bone is fiction; the pressure and breath are poetry.”** Soki applies that principle before lower-level character facts and warns against repeating a documented flattening failure.

### C. Rejected candidate recovery

A “boat” metaphor still exists in the source history, but it was explicitly rejected and replaced by a “veil.” Soki retrieves the rejected candidate, its rejection reasons, the current replacement, and the structural relationship—without automatically reviving the rejected text.

## Architecture

```mermaid
flowchart LR
  U[User input] --> I[Intent and scope classification]
  I --> R[Relevant memory retrieval]
  R --> S[State resolution]
  S --> G[Relationship graph resolution]
  G --> P[Priority and conflict resolution]
  P --> D[Deterministic decision packet]
  D --> M[GPT-5.6 language layer]
  M --> A[Answer + reference reason]
  A --> C[User correction]
  C --> E[Event log / updated state]
```

The deterministic engine decides which cards may be used. GPT-5.6 is the language layer: it receives only the resolved cards, suppressed cards, conflicts, and a deterministic baseline. It is explicitly instructed not to override status, rejection, supersession, or priority.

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

For live GPT-5.6 mode:

```bash
cp .env.example .env
# Add OPENAI_API_KEY to your shell environment or load it securely.
OPENAI_MODEL=gpt-5.6-terra npm start
```

Do not place an API key in browser code or commit it to the repository.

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

## Tests

The test suite verifies that:

- old prices are retrieved but suppressed from current answers;
- the highest-order literary principle is selected before lower-level memories;
- the rejected boat metaphor is not treated as current;
- reopening a rejected decision does not silently replace the current veil;
- stale information remains in history instead of being deleted.

```bash
npm test
```

## GPT-5.6 integration

When `OPENAI_API_KEY` is present, `src/gpt.js` calls the OpenAI Responses API with `gpt-5.6-terra` by default and `store: false`. The model receives a bounded decision packet after deterministic state and relationship resolution. This prevents semantic similarity alone from promoting obsolete or rejected memories.

## Codex collaboration

> **Submission note:** The repository contains a prepared specification and scaffold. Before submission, the primary Codex thread must meaningfully build or refactor the core implementation, add dated commits, run tests, and produce the required `/feedback` Session ID. Do not claim Codex work that did not occur.

The intended primary Codex task is in [`docs/CODEX_START_PROMPT.md`](docs/CODEX_START_PROMPT.md). The README should be updated after that session with concrete examples of what Codex changed, which tests it added, and which product decisions were made with it.

## Data and privacy

The demo data contains no purchaser names, addresses, phone numbers, email addresses, bank details, or API keys. It uses a small set of creator-owned literary and pricing decisions. Raw private conversation logs are not required to run the app.

## Limitations

- Memory cards are manually curated.
- Runtime corrections are currently held in memory and reset when the server restarts.
- The demo covers three decision patterns rather than arbitrary account-wide memory.
- Automated extraction from conversations and external memory systems is future work.

## Future work

- persistent append-only decision event log;
- automated candidate-card extraction with user review;
- direct source anchors back to original logs;
- branching decision histories;
- user-owned storage integration, including Obsidian;
- project-level permissions and retention controls.

## License

MIT. The literary excerpts and decision examples remain creator-owned sample data and should not be reused outside this demonstration without permission.
