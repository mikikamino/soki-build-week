import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { InMemoryEventLog, validateEvent } from "./event-log.js";
import { resolveDecision } from "./resolver.js";
import { validateDataset } from "./validation.js";

const clone = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

const targetsFor = (relation) => {
  if (typeof relation?.target === "string") return [relation.target];
  return Array.isArray(relation?.targets) ? relation.targets : [];
};

const mutableSnapshot = (card) => ({
  status: card.status,
  validity: clone(card.validity || {}),
  excluded_from_retrieval: Boolean(card.excluded_from_retrieval),
});

const allowedOperations = (card) => {
  const operations = [];
  if (card.excluded_from_retrieval) operations.push("restore_retrieval");
  else operations.push("mark_irrelevant");
  if (card.status === "current" || card.status === "warning") operations.push("mark_stale");
  if (card.status === "rejected") operations.push("reopen");
  if (card.status === "candidate_reopened") operations.push("restore_rejected", "re-adopt");
  return operations;
};

const operationAlias = (operation) => operation === "re_adopt" ? "re-adopt" : operation;

const truthChanged = (before, after) => Object.keys(after).some((cardId) =>
  (before[cardId].status === "current") !== (after[cardId].status === "current") ||
  before[cardId].validity?.is_current !== after[cardId].validity?.is_current,
);

const hasRelation = (card, type, target) => (card.relations || []).some((relation) =>
  relation.type === type && targetsFor(relation).includes(target),
);

const isConsistentReplacement = (candidate, replacement) => Boolean(
  candidate &&
  replacement &&
  candidate.entity_id === replacement.entity_id &&
  candidate.decision_key === replacement.decision_key &&
  hasRelation(candidate, "replaced_by", replacement.card_id) &&
  hasRelation(replacement, "replaces", candidate.card_id)
);

const snapshotWith = (snapshot, patch) => ({
  status: patch.status ?? snapshot.status,
  validity: patch.validity
    ? { ...(snapshot.validity || {}), ...patch.validity }
    : clone(snapshot.validity || {}),
  excluded_from_retrieval: patch.excluded_from_retrieval ?? snapshot.excluded_from_retrieval,
});

export class EngineTransitionError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "EngineTransitionError";
    this.code = code;
  }
}

export class MemoryEngine {
  constructor(dataset, {
    eventLog = new InMemoryEventLog(),
    clock = () => new Date().toISOString(),
    idFactory = () => `EVENT-${randomUUID()}`,
  } = {}) {
    const validated = validateDataset(dataset);
    this.dataset = clone(validated?.dataset || validated || dataset);
    this.runtimeChanges = new Map();
    this.eventLog = eventLog;
    this.clock = clock;
    this.idFactory = idFactory;
    this.replayEvents(this.eventLog.readAll());
  }

  getCard(cardId) {
    const base = this.dataset.cards.find((card) => card.card_id === cardId);
    if (!base) return null;
    return { ...clone(base), ...(clone(this.runtimeChanges.get(cardId)) || {}) };
  }

  getAllCards() {
    return this.dataset.cards.map((card) => this.getCard(card.card_id));
  }

  replayEvents(events) {
    for (const [eventIndex, input] of events.entries()) {
      let event;
      try {
        event = validateEvent(input);
      } catch (error) {
        throw new EngineTransitionError(
          "malformed_event",
          `Event ${eventIndex + 1} is malformed: ${error.message}`,
        );
      }

      for (const cardId of event.affected_cards) {
        const current = this.getCard(cardId);
        if (!current) {
          throw new EngineTransitionError(
            "unknown_event_card",
            `Event ${event.event_id || eventIndex + 1} targets unknown card ${cardId}.`,
          );
        }
        const actualBefore = mutableSnapshot(current);
        if (!isDeepStrictEqual(event.before[cardId], actualBefore)) {
          throw new EngineTransitionError(
            "event_chain_mismatch",
            `Event ${event.event_id} before-state does not match replay state for ${cardId}.`,
          );
        }
      }

      this.assertReplayTransition(event);
      for (const [cardId, snapshot] of Object.entries(event.after)) {
        this.runtimeChanges.set(cardId, clone(snapshot));
      }
    }
  }

  assertReplayTransition(event) {
    const target = this.getCard(event.target_card);
    if (!target || !event.affected_cards.includes(event.target_card)) {
      throw new EngineTransitionError(
        "invalid_event_transition",
        `Event ${event.event_id} must include a known target card in affected_cards.`,
      );
    }

    const expectedAfter = {};
    const targetBefore = event.before[event.target_card];
    const expectOnlyTarget = (snapshot) => {
      expectedAfter[event.target_card] = snapshot;
      if (event.affected_cards.length !== 1) {
        throw new EngineTransitionError(
          "invalid_event_transition",
          `Event ${event.event_id} operation ${event.operation} may affect only its target card.`,
        );
      }
    };

    switch (event.operation) {
      case "mark_irrelevant":
        if (targetBefore.excluded_from_retrieval) throw new EngineTransitionError("invalid_event_transition", `Event ${event.event_id} marks an already excluded card irrelevant.`);
        expectOnlyTarget(snapshotWith(targetBefore, { excluded_from_retrieval: true }));
        break;
      case "restore_retrieval":
        if (!targetBefore.excluded_from_retrieval) throw new EngineTransitionError("invalid_event_transition", `Event ${event.event_id} restores a card that was not excluded.`);
        expectOnlyTarget(snapshotWith(targetBefore, { excluded_from_retrieval: false }));
        break;
      case "mark_stale":
        if (!["current", "warning"].includes(targetBefore.status)) throw new EngineTransitionError("invalid_event_transition", `Event ${event.event_id} cannot mark ${targetBefore.status} stale.`);
        expectOnlyTarget(snapshotWith(targetBefore, { status: "superseded", validity: { is_current: false } }));
        break;
      case "reopen":
        if (targetBefore.status !== "rejected") throw new EngineTransitionError("invalid_event_transition", `Event ${event.event_id} cannot reopen ${targetBefore.status}.`);
        expectOnlyTarget(snapshotWith(targetBefore, {
          status: "candidate_reopened",
          validity: { is_current: false, rejected: false },
        }));
        break;
      case "restore_rejected":
        if (targetBefore.status !== "candidate_reopened") throw new EngineTransitionError("invalid_event_transition", `Event ${event.event_id} cannot reject ${targetBefore.status}.`);
        expectOnlyTarget(snapshotWith(targetBefore, {
          status: "rejected",
          validity: { is_current: false, rejected: true },
        }));
        break;
      case "re-adopt": { // Deliberately cannot be replayed as a shortcut around reopen.
        if (targetBefore.status !== "candidate_reopened" || !event.reason.trim()) {
          throw new EngineTransitionError("invalid_event_transition", `Event ${event.event_id} re-adoption requires a reopened target and reason.`);
        }
        const replacementIds = (target.relations || [])
          .filter((relation) => relation.type === "replaced_by")
          .flatMap(targetsFor);
        const replacements = replacementIds
          .map((cardId) => this.getCard(cardId))
          .filter((card) => card?.status === "current");
        if (replacements.length !== 1 || !isConsistentReplacement(target, replacements[0])) {
          throw new EngineTransitionError("invalid_event_transition", `Event ${event.event_id} has no unique, consistent current replacement.`);
        }
        const replacement = replacements[0];
        expectedAfter[target.card_id] = snapshotWith(targetBefore, {
          status: "current",
          validity: { is_current: true, rejected: false, re_adopted: true },
        });
        const replacementBefore = event.before[replacement.card_id];
        if (!replacementBefore) throw new EngineTransitionError("invalid_event_transition", `Event ${event.event_id} omits current replacement ${replacement.card_id}.`);
        expectedAfter[replacement.card_id] = snapshotWith(replacementBefore, {
          status: "superseded",
          validity: { is_current: false },
        });

        const structuralIds = (target.relations || [])
          .filter((relation) => relation.type === "conflicts_with")
          .flatMap(targetsFor)
          .filter((cardId) => {
            const card = this.getCard(cardId);
            return card?.status === "current" && card.retrieval?.use_policy === "structural_context";
          });
        for (const structuralId of structuralIds) {
          const structuralBefore = event.before[structuralId];
          if (!structuralBefore) throw new EngineTransitionError("invalid_event_transition", `Event ${event.event_id} omits structural card ${structuralId}.`);
          expectedAfter[structuralId] = snapshotWith(structuralBefore, {
            status: "superseded",
            validity: { is_current: false },
          });
        }
        break;
      }
      default:
        throw new EngineTransitionError("invalid_event_transition", `Event ${event.event_id} uses unsupported operation ${event.operation}.`);
    }

    const expectedIds = Object.keys(expectedAfter).sort();
    const actualIds = [...event.affected_cards].sort();
    if (!isDeepStrictEqual(expectedIds, actualIds) || !isDeepStrictEqual(expectedAfter, event.after)) {
      throw new EngineTransitionError(
        "invalid_event_transition",
        `Event ${event.event_id} after-state does not match operation ${event.operation}.`,
      );
    }
    const expectedTruthChange = truthChanged(event.before, expectedAfter);
    if (
      event.current_truth_changed !== expectedTruthChange ||
      (event.current_value_changed !== undefined && event.current_value_changed !== expectedTruthChange)
    ) {
      throw new EngineTransitionError(
        "invalid_event_transition",
        `Event ${event.event_id} has an incorrect current-truth change flag.`,
      );
    }
  }

  resolve(query) {
    return resolveDecision({
      query,
      cards: this.getAllCards(),
      sources: this.dataset.sources || [],
    });
  }

  applyCorrection({ cardId, operation, reason = "", actor = "user" }) {
    const normalizedOperation = operationAlias(String(operation || ""));
    const card = this.getCard(cardId);
    if (!card) {
      throw new EngineTransitionError("unknown_card", `Unknown card: ${cardId}`);
    }
    if (normalizedOperation === "re-adopt" && !String(reason).trim()) {
      throw new EngineTransitionError(
        "reason_required",
        "Re-adoption requires an explicit reason so the new decision is auditable.",
      );
    }

    const changes = new Map();
    const setChange = (targetCard, patch) => {
      changes.set(targetCard.card_id, {
        ...targetCard,
        ...patch,
        validity: patch.validity ? clone(patch.validity) : clone(targetCard.validity || {}),
      });
    };

    switch (normalizedOperation) {
      case "mark_irrelevant": {
        if (card.excluded_from_retrieval) {
          throw new EngineTransitionError("already_excluded", `${cardId} is already excluded from retrieval.`);
        }
        setChange(card, { excluded_from_retrieval: true });
        break;
      }
      case "restore_retrieval": {
        if (!card.excluded_from_retrieval) {
          throw new EngineTransitionError("not_excluded", `${cardId} is not excluded from retrieval.`);
        }
        setChange(card, { excluded_from_retrieval: false });
        break;
      }
      case "mark_stale": {
        if (!new Set(["current", "warning"]).has(card.status)) {
          throw new EngineTransitionError("invalid_transition", "Only current or active warning cards can be marked stale.");
        }
        setChange(card, {
          status: "superseded",
          validity: { ...(card.validity || {}), is_current: false },
        });
        break;
      }
      case "reopen": {
        if (card.status !== "rejected") {
          throw new EngineTransitionError("invalid_transition", "Only rejected decisions can be reopened.");
        }
        setChange(card, {
          status: "candidate_reopened",
          validity: {
            ...(card.validity || {}),
            is_current: false,
            rejected: false,
          },
        });
        break;
      }
      case "restore_rejected": {
        if (card.status !== "candidate_reopened") {
          throw new EngineTransitionError("invalid_transition", "Only reopened candidates can return to rejected state.");
        }
        setChange(card, {
          status: "rejected",
          validity: {
            ...(card.validity || {}),
            is_current: false,
            rejected: true,
          },
        });
        break;
      }
      case "re-adopt": {
        if (card.status !== "candidate_reopened") {
          throw new EngineTransitionError(
            "reopen_required",
            "A rejected decision must be reopened before it can be re-adopted.",
          );
        }
        const replacementIds = (card.relations || [])
          .filter((relation) => relation.type === "replaced_by")
          .flatMap(targetsFor);
        const currentReplacements = replacementIds
          .map((replacementId) => this.getCard(replacementId))
          .filter((replacement) => replacement?.status === "current");
        if (
          currentReplacements.length !== 1 ||
          !isConsistentReplacement(card, currentReplacements[0])
        ) {
          throw new EngineTransitionError(
            "replacement_mismatch",
            "Re-adoption requires exactly one current replacement with the same entity, decision key, and inverse edge.",
          );
        }

        setChange(card, {
          status: "current",
          validity: {
            ...(card.validity || {}),
            is_current: true,
            rejected: false,
            re_adopted: true,
          },
        });
        const replacement = currentReplacements[0];
        setChange(replacement, {
          status: "superseded",
          validity: {
            ...(replacement.validity || {}),
            is_current: false,
          },
        });

        // A structural card whose active claim explicitly excludes the
        // re-adopted candidate can no longer remain an active rationale. It is
        // preserved as superseded history in the same atomic event.
        const structuralIds = (card.relations || [])
          .filter((relation) => relation.type === "conflicts_with")
          .flatMap(targetsFor);
        for (const structuralId of structuralIds) {
          const structural = this.getCard(structuralId);
          if (structural?.status !== "current" || structural.retrieval?.use_policy !== "structural_context") continue;
          setChange(structural, {
            status: "superseded",
            validity: { ...(structural.validity || {}), is_current: false },
          });
        }
        break;
      }
      default:
        throw new EngineTransitionError(
          "unsupported_operation",
          `Unsupported correction operation: ${operation}`,
        );
    }

    const before = {};
    const after = {};
    for (const [changedCardId, changedCard] of changes) {
      before[changedCardId] = mutableSnapshot(this.getCard(changedCardId));
      after[changedCardId] = mutableSnapshot(changedCard);
    }

    const currentTruthChanged = truthChanged(before, after);
    const event = {
      event_id: this.idFactory(),
      timestamp: this.clock(),
      actor,
      operation: normalizedOperation,
      target_card: cardId,
      affected_cards: Object.keys(after),
      before,
      after,
      reason: String(reason).trim(),
      current_truth_changed: currentTruthChanged,
      current_value_changed: currentTruthChanged,
    };

    // Durability boundary: if the append fails, runtime state is untouched.
    this.eventLog.append(event);
    for (const [changedCardId, snapshot] of Object.entries(after)) {
      this.runtimeChanges.set(changedCardId, clone(snapshot));
    }

    return {
      card: this.getCard(cardId),
      affected_cards: event.affected_cards.map((changedCardId) => this.getCard(changedCardId)),
      event: clone(event),
    };
  }

  correctionHistory() {
    return this.eventLog.readAll();
  }

  currentSummary() {
    const cards = this.getAllCards();
    const regular = cards.find((card) => card.status === "current" && card.subject.includes("通常版販売価格"));
    const special = cards.find((card) => card.status === "current" && card.subject.includes("特装版販売価格"));
    const principle = cards.find((card) => card.status === "current" && card.retrieval?.use_policy === "apply_before_lower_level_cards");
    const metaphors = cards.filter((card) =>
      card.status === "current" &&
      ["decision_history_and_warning", "answer_current_expression"].includes(card.retrieval?.use_policy),
    );
    const reopened = cards.filter((card) => card.status === "candidate_reopened");
    const formatPrice = (priceCard) => priceCard
      ? `${Number(priceCard.content?.amount_jpy).toLocaleString("ja-JP")}円`
      : "要確認";
    const metaphorValue = metaphors.map((metaphor) =>
      metaphor.content?.proposal ? "舟" : metaphor.content?.expression ? "ヴェール" : metaphor.subject,
    ).join(" / ") || "要確認";

    return [
      { label: "通常版価格", value: formatPrice(regular), status: regular?.status || "unresolved", card_ids: regular ? [regular.card_id] : [] },
      { label: "特装版価格", value: formatPrice(special), status: special?.status || "unresolved", card_ids: special ? [special.card_id] : [] },
      { label: "『痼』上位原則", value: principle?.content?.statement || "要確認", status: principle?.status || "unresolved", card_ids: principle ? [principle.card_id] : [] },
      { label: "女篇末尾の現行比喩", value: metaphorValue, status: metaphors.length === 1 ? "current" : "unresolved", card_ids: metaphors.map((card) => card.card_id) },
      { label: "再検討中", value: reopened.length ? reopened.map((card) => card.subject).join(" / ") : "なし", status: reopened.length ? "candidate_reopened" : "none", card_ids: reopened.map((card) => card.card_id) },
    ];
  }

  publicState() {
    return {
      cards: this.getAllCards().map((card) => ({ ...card, allowed_operations: allowedOperations(card) })),
      audit: clone(this.correctionHistory()),
      current_summary: this.currentSummary(),
      model_default: process.env.OPENAI_MODEL || "gpt-5.6-terra",
    };
  }
}
