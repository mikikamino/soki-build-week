const clone = (value) => JSON.parse(JSON.stringify(value));

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

const forwardTargets = (card, forwardTypes) => (Array.isArray(card?.relations) ? card.relations : [])
  .filter((relation) => forwardTypes.has(relation.type))
  .map((relation) => relation.target)
  .filter((target) => typeof target === "string");

export class DatasetValidationError extends TypeError {
  constructor(issues) {
    const detail = issues.map((issue) => `- ${issue.path}: ${issue.message}`).join("\n");
    super(`Dataset validation failed with ${issues.length} issue${issues.length === 1 ? "" : "s"}:\n${detail}`);
    this.name = "DatasetValidationError";
    this.code = "invalid_dataset";
    this.issues = clone(issues);
  }
}

const addIssue = (issues, path, code, message) => issues.push({ path, code, message });

const validateStringArray = (issues, value, path, { nonEmpty = true } = {}) => {
  if (!Array.isArray(value)) {
    addIssue(issues, path, "type", "must be an array of strings");
    return [];
  }
  if (nonEmpty && value.length === 0) addIssue(issues, path, "empty", "must not be empty");
  value.forEach((item, index) => {
    if (typeof item !== "string" || !item.trim()) {
      addIssue(issues, `${path}[${index}]`, "type", "must be a non-empty string");
    }
  });
  return value.filter((item) => typeof item === "string" && item.trim());
};

const findForwardCycles = (cards, relationTypes) => {
  const cardsById = new Map(cards.map((card) => [card.card_id, card]));
  const color = new Map();
  const stack = [];
  const cycles = new Map();

  const visit = (cardId) => {
    color.set(cardId, 1);
    stack.push(cardId);
    const card = cardsById.get(cardId);
    for (const targetId of forwardTargets(card, relationTypes)) {
      if (!cardsById.has(targetId)) continue;
      if ((color.get(targetId) || 0) === 0) visit(targetId);
      else if (color.get(targetId) === 1) {
        const start = stack.lastIndexOf(targetId);
        const path = [...stack.slice(start), targetId];
        const key = [...new Set(path)].sort().join("|");
        if (!cycles.has(key)) cycles.set(key, path);
      }
    }
    stack.pop();
    color.set(cardId, 2);
  };

  for (const cardId of cardsById.keys()) if ((color.get(cardId) || 0) === 0) visit(cardId);
  return [...cycles.values()];
};

export function validateDataset(input) {
  const issues = [];
  if (!isObject(input)) {
    throw new DatasetValidationError([{ path: "$", code: "type", message: "must be an object" }]);
  }

  const dataset = clone(input);
  if (typeof dataset.dataset_name !== "string" || !dataset.dataset_name.trim()) {
    addIssue(issues, "$.dataset_name", "required", "must be a non-empty string");
  }
  if (typeof dataset.version !== "string" || !dataset.version.trim()) {
    addIssue(issues, "$.version", "required", "must be a non-empty string");
  }

  const statuses = new Set(validateStringArray(issues, dataset.status_vocabulary, "$.status_vocabulary"));
  const relationTypes = new Set(validateStringArray(issues, dataset.relation_vocabulary, "$.relation_vocabulary"));

  if (!Array.isArray(dataset.sources)) addIssue(issues, "$.sources", "type", "must be an array");
  const sources = Array.isArray(dataset.sources) ? dataset.sources : [];
  const sourceIds = new Set();
  sources.forEach((source, index) => {
    const path = `$.sources[${index}]`;
    if (!isObject(source)) {
      addIssue(issues, path, "type", "must be an object");
      return;
    }
    if (typeof source.source_id !== "string" || !source.source_id.trim()) {
      addIssue(issues, `${path}.source_id`, "required", "must be a non-empty string");
    } else if (sourceIds.has(source.source_id)) {
      addIssue(issues, `${path}.source_id`, "duplicate", `duplicate source_id ${source.source_id}`);
    } else {
      sourceIds.add(source.source_id);
    }
    if (typeof source.title !== "string" || !source.title.trim()) {
      addIssue(issues, `${path}.title`, "required", "must be a non-empty string");
    }
    if (typeof source.evidence_level !== "string" || !source.evidence_level.trim()) {
      addIssue(issues, `${path}.evidence_level`, "required", "must be a non-empty string");
    }
    if (source.authority !== undefined && (!Number.isFinite(source.authority) || source.authority < 0 || source.authority > 100)) {
      addIssue(issues, `${path}.authority`, "range", "must be a number from 0 to 100");
    }
  });

  if (!Array.isArray(dataset.cards)) addIssue(issues, "$.cards", "type", "must be an array");
  const cards = Array.isArray(dataset.cards) ? dataset.cards : [];
  if (Array.isArray(dataset.cards) && dataset.cards.length === 0) addIssue(issues, "$.cards", "empty", "must not be empty");
  const cardIds = new Set();

  cards.forEach((card, index) => {
    const path = `$.cards[${index}]`;
    if (!isObject(card)) {
      addIssue(issues, path, "type", "must be an object");
      return;
    }
    if (typeof card.card_id !== "string" || !card.card_id.trim()) {
      addIssue(issues, `${path}.card_id`, "required", "must be a non-empty string");
    } else if (cardIds.has(card.card_id)) {
      addIssue(issues, `${path}.card_id`, "duplicate", `duplicate card_id ${card.card_id}`);
    } else {
      cardIds.add(card.card_id);
    }
    for (const field of ["entity_id", "decision_key", "subject", "rationale"]) {
      if (typeof card[field] !== "string" || !card[field].trim()) {
        addIssue(issues, `${path}.${field}`, "required", "must be a non-empty string");
      }
    }
    if (!isObject(card.content)) addIssue(issues, `${path}.content`, "type", "must be an object");
    if (typeof card.status !== "string" || !statuses.has(card.status)) {
      addIssue(issues, `${path}.status`, "enum", `must be one of: ${[...statuses].join(", ")}`);
    }
    if (!Number.isFinite(card.priority) || card.priority < 0 || card.priority > 100) {
      addIssue(issues, `${path}.priority`, "range", "must be a number from 0 to 100");
    }
    validateStringArray(issues, card.scope, `${path}.scope`);
    if (!isObject(card.validity) || typeof card.validity.is_current !== "boolean") {
      addIssue(issues, `${path}.validity.is_current`, "type", "must be a boolean");
    } else {
      const shouldBeCurrent = new Set(["current", "warning"]).has(card.status);
      if (card.validity.is_current !== shouldBeCurrent) {
        addIssue(
          issues,
          `${path}.validity.is_current`,
          "state_mismatch",
          `must be ${shouldBeCurrent} when status is ${card.status}`,
        );
      }
      if (card.status === "rejected" && card.validity.rejected !== true) {
        addIssue(issues, `${path}.validity.rejected`, "state_mismatch", "must be true for rejected cards");
      }
      if (card.status === "candidate_reopened" && card.validity.rejected === true) {
        addIssue(issues, `${path}.validity.rejected`, "state_mismatch", "must not be true for reopened candidates");
      }
    }
    validateStringArray(issues, card.sources, `${path}.sources`);
    if (!Array.isArray(card.relations)) {
      addIssue(issues, `${path}.relations`, "type", "must be an array");
    }
    if (!isObject(card.retrieval)) {
      addIssue(issues, `${path}.retrieval`, "type", "must be an object");
    } else {
      validateStringArray(issues, card.retrieval.triggers, `${path}.retrieval.triggers`);
      if (typeof card.retrieval.use_policy !== "string" || !card.retrieval.use_policy.trim()) {
        addIssue(issues, `${path}.retrieval.use_policy`, "required", "must be a non-empty string");
      }
    }
  });

  const cardsById = new Map(
    cards
      .filter((card) => isObject(card) && typeof card.card_id === "string" && card.card_id.trim())
      .map((card) => [card.card_id, card]),
  );

  // Cross-reference checks run after collecting all identifiers so errors are
  // complete rather than stopping at the first malformed card.
  cards.forEach((card, cardIndex) => {
    if (!isObject(card)) return;
    const path = `$.cards[${cardIndex}]`;
    (Array.isArray(card.sources) ? card.sources : []).forEach((sourceId, sourceIndex) => {
      if (typeof sourceId === "string" && !sourceIds.has(sourceId)) {
        addIssue(issues, `${path}.sources[${sourceIndex}]`, "unknown_source", `unknown source target ${sourceId}`);
      }
    });
    (Array.isArray(card.relations) ? card.relations : []).forEach((relation, relationIndex) => {
      const relationPath = `${path}.relations[${relationIndex}]`;
      if (!isObject(relation)) {
        addIssue(issues, relationPath, "type", "must be an object");
        return;
      }
      if (typeof relation.type !== "string" || !relationTypes.has(relation.type)) {
        addIssue(issues, `${relationPath}.type`, "enum", `must be one of: ${[...relationTypes].join(", ")}`);
      }
      if (Object.hasOwn(relation, "targets")) {
        addIssue(issues, `${relationPath}.targets`, "noncanonical_relation", "use one {type, target} edge per relationship target");
      }
      if (typeof relation.target !== "string" || !relation.target.trim()) {
        addIssue(issues, `${relationPath}.target`, "required", "must be a non-empty card_id");
      } else if (!cardIds.has(relation.target)) {
        addIssue(issues, `${relationPath}.target`, "unknown_target", `unknown relationship target ${relation.target}`);
      } else if (relation.target === card.card_id) {
        addIssue(issues, `${relationPath}.target`, "self_reference", "must not target the same card");
      } else if (new Set(["supersedes", "superseded_by", "replaces", "replaced_by"]).has(relation.type)) {
        const targetCard = cardsById.get(relation.target);
        if (targetCard) {
          if (
            typeof card.entity_id === "string" &&
            typeof targetCard.entity_id === "string" &&
            card.entity_id !== targetCard.entity_id
          ) {
            addIssue(
              issues,
              `${relationPath}.target`,
              "relationship_scope_mismatch",
              `${relation.type} must target a card with the same entity_id`,
            );
          }
          if (
            typeof card.decision_key === "string" &&
            typeof targetCard.decision_key === "string" &&
            card.decision_key !== targetCard.decision_key
          ) {
            addIssue(
              issues,
              `${relationPath}.target`,
              "relationship_scope_mismatch",
              `${relation.type} must target a card with the same decision_key`,
            );
          }
          const inverseType = {
            supersedes: "superseded_by",
            superseded_by: "supersedes",
            replaces: "replaced_by",
            replaced_by: "replaces",
          }[relation.type];
          const hasInverse = Array.isArray(targetCard.relations) && targetCard.relations.some((inverse) =>
            isObject(inverse) && inverse.type === inverseType && inverse.target === card.card_id,
          );
          if (!hasInverse) {
            addIssue(
              issues,
              relationPath,
              "missing_inverse_relation",
              `${relation.type} requires ${relation.target} --${inverseType}--> ${card.card_id}`,
            );
          }
        }
      }
    });
  });

  if (dataset.state_map !== undefined && !isObject(dataset.state_map)) {
    addIssue(issues, "$.state_map", "type", "must be an object when present");
  }
  const stateEntities = isObject(dataset.state_map) ? dataset.state_map.entities : undefined;
  if (stateEntities !== undefined && !Array.isArray(stateEntities)) {
    addIssue(issues, "$.state_map.entities", "type", "must be an array when state_map is present");
  }
  (Array.isArray(stateEntities) ? stateEntities : []).forEach((entity, entityIndex) => {
    if (!isObject(entity)) {
      addIssue(issues, `$.state_map.entities[${entityIndex}]`, "type", "must be an object");
      return;
    }
    for (const field of ["active_cards", "warning_cards", "rejected_cards"]) {
      if (entity[field] === undefined) continue;
      validateStringArray(issues, entity[field], `$.state_map.entities[${entityIndex}].${field}`, { nonEmpty: false });
      (Array.isArray(entity[field]) ? entity[field] : []).forEach((cardId, cardIndex) => {
        if (typeof cardId === "string" && !cardIds.has(cardId)) {
          addIssue(
            issues,
            `$.state_map.entities[${entityIndex}].${field}[${cardIndex}]`,
            "unknown_target",
            `unknown card target ${cardId}`,
          );
        }
      });
    }
  });

  // Reciprocal inverse and symmetric relations (mirrors, superseded_by, etc.)
  // are legitimate. Only cycles made entirely of forward truth edges are
  // malformed because they make "what replaced what" impossible to order.
  const forwardCycles = findForwardCycles(cards, new Set(["supersedes", "replaces"]));
  for (const cycle of forwardCycles) {
    addIssue(
      issues,
      "$.cards",
      "forward_cycle",
      `forward truth relationships form a cycle: ${cycle.join(" -> ")}`,
    );
  }

  if (issues.length) throw new DatasetValidationError(issues);
  return dataset;
}
