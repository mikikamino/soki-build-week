# Architecture and invariants

## Pipeline

1. Classify entity, operation, scope, and candidate term.
2. Retrieve candidate cards by explicit demo rules or generic triggers.
3. Remove cards excluded only for the current retrieval context.
4. Resolve state (`current`, `candidate`, `candidate_reopened`, `rejected`, `superseded`, `warning`).
5. Traverse relationships and identify current replacements.
6. Apply priority; higher-order principles precede local facts.
7. Detect conflicts and stop when current truth is ambiguous.
8. Construct a bounded decision packet.
9. Generate language with GPT-5.6 or deterministic fallback.
10. Accept user corrections as append-only events.

## Invariants

- Rejected and superseded cards remain searchable history.
- Search similarity does not determine current truth.
- Reopening is not re-adoption.
- A rejected card cannot become current without an explicit re-adopt event.
- A lower-level card cannot override a current higher-order constraint.
- Derived summaries cannot override a conflicting primary decision log.
- Every applied card must have a visible reference reason.
- Unresolvable equal-authority conflicts stop the answer rather than guessing.

## Trust boundary

The server-side resolver is authoritative for card status and graph relationships. GPT-5.6 receives a bounded packet and is used for contextual language generation, explanation, and nuanced response construction. It must not mutate the graph or promote a suppressed card.
