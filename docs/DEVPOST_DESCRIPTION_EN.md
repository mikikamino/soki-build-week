# Devpost submission draft — English

## Project name

Soki (想起)

## Tagline

Memory that remembers the decision state, not just the words.

## Category

Apps for Your Life

## Inspiration

During a long literary revision, a “boat” metaphor was proposed, explicitly rejected, and replaced by a “veil.” The rejection reasons were preserved in the original conversation. Later, a derived memory summary kept the boat metaphor but lost the fact that it had been rejected. An AI reviewing the project then treated the rejected line as a possible final version.

The text had not been forgotten. Its **decision state** had.

This exposed a broader problem in long-running human–AI work: memory failures often come from losing whether information is current, obsolete, tentative, rejected, higher priority, or replaced—not from losing the information itself.

## What it does

Soki stores decisions as cards with:

- state: current, candidate, reopened, rejected, superseded, or warning;
- priority and scope;
- relationships such as supersedes, replaces, constrains, conflicts with, and mirrors;
- rationale and source references;
- correction policies, including “do not repropose.”

Before generating an answer, Soki retrieves relevant cards, resolves their state and relationships, applies higher-order constraints, and builds a bounded decision packet. GPT-5.6 then turns that resolved packet into a natural answer and a visible explanation of why each memory was referenced.

## Three demos

1. **Current price:** Old and new prices are both retrieved. Explicit supersession—not similarity or file timestamps—determines the answer.
2. **Creative constraint:** A request to rewrite a literary work as easier conventional fiction triggers a higher-order rule: “The bone is fiction; the pressure and breath are poetry.” The system warns against repeating a documented flattening failure.
3. **Rejected candidate:** A proposed boat metaphor is recognized as previously rejected. Soki explains the rejection reasons and current veil metaphor. The user may reopen the decision, but reopening does not silently re-adopt it.

## How GPT-5.6 is used

The deterministic resolver controls truth state, priority, and relationships. GPT-5.6 is used as a bounded language and judgment layer after that resolution. It receives selected cards, suppressed cards, conflicts, and a deterministic baseline. It is not allowed to promote rejected or superseded content.

## How Codex was used

[Replace after the primary Codex build session with exact, truthful details: resolver refactor, graph validation, event-log design, tests, UI work, and engineering decisions. Include the primary `/feedback` Session ID in the submission form.]

## What we learned

Semantic retrieval answers “what is related?” It does not answer “may this memory be used as current truth?” Long-term memory needs retrieval plus state resolution, relationship resolution, priority application, rationale, and user-controlled correction.

## Privacy

The demo uses a small creator-owned sample dataset and excludes purchaser identity, addresses, phone numbers, email addresses, bank details, and API keys. Raw private conversation logs are not required to run the project.

## What is next

Future versions could extract candidate cards from conversations for user review, link decisions back to original logs, persist branching histories, and synchronize with user-owned stores such as Obsidian.
