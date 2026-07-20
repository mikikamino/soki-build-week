# Test report — pre-Codex scaffold

Environment:

- Node.js v22.16.0
- npm 10.9.2

Command:

```bash
npm test
```

Result:

```text
5 tests passed
0 tests failed
```

Covered behaviors:

1. Current prices are selected; superseded prices are retrieved but suppressed.
2. The highest-order literary principle is selected first for the rewrite case.
3. The rejected boat candidate and current veil replacement are both retrieved with distinct states.
4. Reopening the boat does not change the current veil.
5. Marking current information stale preserves the card as history.

Manual local check:

- server started at `http://localhost:3000` without an API key;
- deterministic demo mode was reported;
- the boat query returned rejected/current cards and the deterministic answer.
