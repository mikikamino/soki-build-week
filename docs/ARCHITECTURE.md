# Architecture and invariants

## Pipeline

1. `classify_input` identifies entity, operation, scope, and candidate term.
2. `retrieve_candidates` performs relevance retrieval only; score cannot decide truth.
3. `validate_scope` suppresses cards outside the requested entity or scope without deleting them.
4. `resolve_state` assigns selected/history/warning/reopened roles from authoritative state.
5. `traverse_relationships` walks a bounded graph and records paths and cycles.
6. `apply_priority` applies explicit replacement edges, hierarchy, source authority, and priority.
7. `detect_conflicts` stops on unlinked equal-authority current facts or missing current truth.
8. `construct_bounded_decision_packet` caps selected and suppressed cards before generation.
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
- Re-adoption is a distinct, reasoned event that atomically changes the prior current replacement.
- State mutation occurs only after an event has been appended successfully.

## Trust boundary

The server-side resolver is authoritative for card status, graph relationships, stop conditions, selected/suppressed IDs, deterministic answer, and reference reason. GPT-5.6 receives a bounded packet and may provide presentation text plus a reference explanation under a strict JSON schema. Parsed output is accepted only when its references remain inside the packet; otherwise the deterministic fallback is returned. The API key and upstream errors remain server-side, and Responses requests use `store: false`.

## Persistence boundary

The local demo uses an append-only JSONL event log. Each event contains the operation, reason, target, affected cards, full mutable before/after maps, and whether current truth changed. Replay validates every event and reconstructs runtime state at startup. The checked-in dataset remains the baseline; runtime event files are ignored by Git.
