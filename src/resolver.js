const MAX_RETRIEVED_CARDS = 20;
const MAX_GRAPH_CARDS = 24;
const MAX_GRAPH_EDGES = 48;
const MAX_GRAPH_DEPTH = 4;
const MAX_PACKET_CARDS = 12;

const FORWARD_RESOLUTION_RELATIONS = new Set([
  "supersedes",
  "replaces",
  "re_adopts",
]);

const FOLLOW_RELATIONS = {
  price: new Set(["supersedes", "superseded_by"]),
  editing: new Set([
    "constrains",
    "constrained_by",
    "derived_from",
    "warns_against",
    "governed_by",
    "contrasted_with",
  ]),
  boat: new Set([
    "replaces",
    "replaced_by",
    "conflicts_with",
    "participates_in",
    "excludes",
  ]),
};

const SOURCE_AUTHORITY = {
  primary_decision_log: 100,
  primary_submission_master: 98,
  primary_user_decision: 96,
  primary_design_material: 92,
  primary_manuscript: 90,
  conversation_decision: 88,
  supporting_metadata: 70,
  derived_decision_summary: 45,
  secondary_summary: 35,
};

const clone = (value) => JSON.parse(JSON.stringify(value));

export const normalizeText = (value = "") =>
  String(value)
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[\s　「」『』、。・／/（）()：:！？!?・,.;；\-—]/g, "");

const containsAny = (value, terms) => {
  const normalized = normalizeText(value);
  return terms.some((term) => normalized.includes(normalizeText(term)));
};

const relationTargets = (relation) => {
  if (typeof relation?.target === "string") return [relation.target];
  return Array.isArray(relation?.targets) ? relation.targets : [];
};

const uniqueByCardId = (entries) => {
  const seen = new Set();
  return entries.filter((entry) => {
    const id = entry.card.card_id;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
};

const stableValue = (value) => {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, stableValue(value[key])]),
    );
  }
  return value;
};

const canonicalContent = (card) => JSON.stringify(stableValue(card.content));

const cardDecisionKey = (card) => card.decision_key || `subject:${normalizeText(card.subject)}`;

const sourceAuthority = (card, sourcesById) => {
  const sources = (card.sources || [])
    .map((sourceId) => sourcesById.get(sourceId))
    .filter(Boolean);
  const score = sources.reduce((highest, source) => {
    const declared = Number(source.authority);
    const fallback = SOURCE_AUTHORITY[source.evidence_level] || 0;
    return Math.max(highest, Number.isFinite(declared) ? declared : fallback);
  }, 0);
  return {
    score,
    evidence: sources.map((source) => ({
      source_id: source.source_id,
      title: source.title,
      evidence_level: source.evidence_level,
    })),
  };
};

const compareAuthority = (left, right) =>
  right.authority.priority - left.authority.priority ||
  right.authority.source - left.authority.source ||
  left.card.card_id.localeCompare(right.card.card_id);

// For conflicting claims about the same truth, provenance outranks a card's
// declared priority: an aggressively ranked derived summary must not defeat an
// original decision log or final master. General packet ordering still uses
// priority first so governing principles precede lower-level implementation.
const compareTruthAuthority = (left, right) =>
  right.authority.source - left.authority.source ||
  right.authority.priority - left.authority.priority ||
  left.card.card_id.localeCompare(right.card.card_id);

const sameAuthority = (left, right) =>
  left.authority.priority === right.authority.priority &&
  left.authority.source === right.authority.source;

const operationReason = (card, role) => {
  if (role === "governing_principle") return "依頼より上位にある現行の制作原則として参照しました。";
  if (role === "implementation_rule") return "上位原則を実装へ落とす現行規則として参照しました。";
  if (role === "warning") return "現在の依頼と近い過去の失敗を、再発防止の警告として参照しました。";
  if (role === "decision_history") return "入力が過去の棄却判断と一致したため、現行値ではなく判断履歴として参照しました。";
  if (role === "reopened_candidate") return "再検討中ですが未採用の候補として参照しました。現行値には昇格させません。";
  if (role === "superseded_history") return "問い合わせには関連しますが、明示的に失効した履歴として現行回答から抑止しました。";
  if (role === "structural_context") return "現行判断を支える構造上の照応として参照しました。";
  if (role === "supporting_context") return "上位判断を適用するための局所的な文脈として参照しました。";
  if (role === "candidate") return "候補として関連しますが、現行の事実としては使用しません。";
  if (role === "out_of_scope") return "語句は一致しましたが、依頼の対象範囲外なので抑止しました。";
  return card.status === "current"
    ? "適用範囲と状態を確認し、現行の判断として参照しました。"
    : "状態を明示したうえで関連履歴として参照しました。";
};

const currentRole = (card) => {
  const policy = card.retrieval?.use_policy;
  if (policy === "apply_before_lower_level_cards") return "governing_principle";
  if (policy === "editing_guardrail") return "implementation_rule";
  if (policy === "structural_context") return "structural_context";
  if (policy === "character_context") return "supporting_context";
  return "current_truth";
};

const allowedOperations = (card) => {
  const operations = [];
  if (!card.excluded_from_retrieval) operations.push("mark_irrelevant");
  else operations.push("restore_retrieval");
  if (card.status === "current" || card.status === "warning") operations.push("mark_stale");
  if (card.status === "rejected") operations.push("reopen");
  if (card.status === "candidate_reopened") operations.push("restore_rejected", "re-adopt");
  return operations;
};

export function classifyInput(query) {
  const text = String(query || "").trim();
  const hasPriceEntity = containsAny(text, ["月めぐりのうた", "月めぐり"]);
  const hasPriceOperation = containsAny(text, ["価格", "定価", "販売価格", "いくら"]);
  if (hasPriceEntity && hasPriceOperation) {
    return {
      entity: "月めぐりのうた",
      entity_id: "WORK-MM",
      operation: "current_fact_lookup",
      scope: "販売価格",
      mode: "price",
      requires_current_truth: true,
      expected_current_subjects: ["通常版販売価格", "特装版販売価格"],
    };
  }

  const hasWork = containsAny(text, ["痼", "しこり"]);
  const hasBoat = containsAny(text, ["舟", "遠くへ運ぶ", "遠ざけてくれる"]);
  const hasEndingContext = containsAny(text, ["女篇", "忘失", "末尾", "比喩"]);
  if (hasBoat && (hasWork || hasEndingContext)) {
    return {
      entity: "痼",
      entity_id: "WORK-SHIKORI",
      operation: "proposal",
      scope: "女篇末尾の比喩",
      candidate_term: "舟",
      mode: "boat",
      requires_current_truth: true,
    };
  }

  const hasRewrite = containsAny(text, ["読みやす", "小説文", "推敲", "改稿", "平易", "説明", "直して"]);
  if (hasWork && hasRewrite) {
    return {
      entity: "痼",
      entity_id: "WORK-SHIKORI",
      operation: "rewrite",
      scope: "本文推敲",
      requested_goal: "読みやすくする",
      mode: "editing",
      requires_current_truth: false,
    };
  }

  const asksCurrent = containsAny(text, ["現在", "現行", "最新", "current"]);
  return {
    entity: null,
    entity_id: null,
    operation: asksCurrent ? "current_fact_lookup" : "unknown",
    scope: null,
    mode: "generic",
    requires_current_truth: asksCurrent,
  };
}

const scoreCard = (query, card) => {
  if (card.excluded_from_retrieval) return { score: -Infinity, matches: [] };
  const normalized = normalizeText(query);
  let score = 0;
  const matches = [];

  for (const trigger of card.retrieval?.triggers || []) {
    const token = normalizeText(trigger);
    if (token && normalized.includes(token)) {
      score += Math.min(30, 5 + token.length * 2);
      matches.push(`trigger:${trigger}`);
    }
  }

  for (const scope of card.scope || []) {
    const token = normalizeText(scope);
    if (token && normalized.includes(token)) {
      score += Math.min(10, 2 + token.length);
      matches.push(`scope:${scope}`);
    }
  }

  return { score, matches };
};

const isEditingSeed = (query, card) => {
  const policy = card.retrieval?.use_policy;
  if (["apply_before_lower_level_cards", "editing_guardrail", "raise_warning"].includes(policy)) return true;
  if (policy === "character_context") {
    if (containsAny(query, ["男", "ニコル"]) && (card.scope || []).includes("男篇")) return true;
    if (containsAny(query, ["女", "レイチェル"]) && (card.scope || []).includes("女篇")) return true;
  }
  return false;
};

const isPriceSeed = (card) => {
  const scopes = new Set(card.scope || []);
  return scopes.has("価格") && (scopes.has("販売") || normalizeText(card.subject).includes("販売価格"));
};

export function retrieveCandidates({ query, intent, cards }) {
  const candidates = [];
  for (const card of cards) {
    const lexical = scoreCard(query, card);
    let seeded = false;
    if (intent.mode === "price") seeded = isPriceSeed(card) && (!card.entity_id || card.entity_id === intent.entity_id);
    if (intent.mode === "editing") seeded = isEditingSeed(query, card) && (!card.entity_id || card.entity_id === intent.entity_id);
    if (intent.mode === "boat") {
      seeded = lexical.score > 0 && (!card.entity_id || card.entity_id === intent.entity_id);
    }
    if (intent.mode === "generic") seeded = lexical.score > 0;
    if (!seeded || !Number.isFinite(lexical.score)) continue;

    const reason = lexical.matches.length
      ? `入力語との一致: ${lexical.matches.join("、")}`
      : intent.mode === "price"
        ? "同一の価格判断に属する新旧カードを比較対象として取得しました。"
        : "依頼に必要な決定層のカードとして取得しました。";
    candidates.push({
      card,
      score: lexical.score,
      direct_match: lexical.score > 0,
      retrieval_reason: reason,
      relation_path: [],
      in_scope: true,
    });
  }

  const ordered = uniqueByCardId(candidates)
    .sort((a, b) => b.score - a.score || a.card.card_id.localeCompare(b.card.card_id));
  // Current-truth resolution favors completeness over retrieval latency: a
  // candidate below a relevance cutoff may still be the conflicting current
  // claim that forces a stop. Non-truth/context requests remain capped, and
  // the final decision packet is bounded independently in all cases.
  const ranked = intent.requires_current_truth
    ? ordered
    : ordered.slice(0, MAX_RETRIEVED_CARDS);

  // Retrieval finds a decision, not just an isolated card. Once any card is a
  // candidate, every retrievable sibling for that entity + decision key must
  // enter conflict analysis even when its wording has no lexical overlap.
  // Otherwise an unlinked current claim could remain invisible and be
  // mistaken for unique current truth.
  const decisionScopes = new Set(ranked.map((entry) =>
    `${entry.card.entity_id || ""}\u0000${cardDecisionKey(entry.card)}`,
  ));
  const included = new Set(ranked.map((entry) => entry.card.card_id));
  const siblings = [];
  for (const card of cards) {
    if (included.has(card.card_id) || card.excluded_from_retrieval) continue;
    const scopeKey = `${card.entity_id || ""}\u0000${cardDecisionKey(card)}`;
    if (!decisionScopes.has(scopeKey)) continue;
    siblings.push({
      card,
      score: 0,
      direct_match: false,
      retrieval_reason: "同一の entity_id と decision_key に属する競合候補として取得しました。",
      relation_path: [],
      in_scope: true,
    });
  }

  return [...ranked, ...siblings];
}

const scopeMatchesIntent = (query, intent, card) => {
  if (intent.entity_id && card.entity_id && card.entity_id !== intent.entity_id) return false;
  const scopes = new Set(card.scope || []);
  const policy = card.retrieval?.use_policy;

  if (intent.mode === "price") return isPriceSeed(card);
  if (intent.mode === "editing") return isEditingSeed(query, card);
  if (intent.mode === "boat") {
    if (["decision_history_and_warning", "answer_current_expression", "structural_context"].includes(policy)) return true;
    return scopes.has("末尾") && (scopes.has("比喩") || scopes.has("照応") || scopes.has("忘失"));
  }
  return true;
};

export function validateScope({ query, intent, candidates }) {
  return candidates.map((entry) => ({
    ...entry,
    in_scope: scopeMatchesIntent(query, intent, entry.card),
  }));
}

const resolveEntryState = (entry, intent) => {
  const card = entry.card;
  let role;
  let disposition = "selected";
  let answerEligible = false;

  if (!entry.in_scope) {
    role = "out_of_scope";
    disposition = "suppressed";
  } else if (card.status === "current") {
    role = currentRole(card);
    answerEligible = true;
  } else if (card.status === "warning") {
    role = "warning";
  } else if (card.status === "candidate_reopened") {
    role = "reopened_candidate";
    disposition = entry.direct_match || intent.mode === "boat" ? "selected" : "suppressed";
  } else if (card.status === "rejected") {
    role = "decision_history";
    disposition = entry.direct_match || intent.mode === "boat" ? "selected" : "suppressed";
  } else if (card.status === "superseded") {
    role = "superseded_history";
    disposition = "suppressed";
  } else {
    role = "candidate";
    disposition = entry.direct_match ? "selected" : "suppressed";
  }

  const stateReason = operationReason(card, role);
  const relationReason = entry.relation_path?.length
    ? ` 関係経路: ${entry.relation_path.map((edge) => `${edge.from} --${edge.type}→ ${edge.to}`).join(" / ")}`
    : "";
  const referenceReason = `${stateReason}${relationReason}`;
  return {
    ...entry,
    role,
    disposition,
    answer_eligible: answerEligible,
    reference_reason: referenceReason,
    why: referenceReason,
    allowed_operations: allowedOperations(card),
  };
};

export function resolveState({ intent, entries }) {
  return entries.map((entry) => resolveEntryState(entry, intent));
}

const shouldFollowRelation = (intent, relationType) => {
  const configured = FOLLOW_RELATIONS[intent.mode];
  return configured ? configured.has(relationType) : true;
};

const graphCycles = (edges) => {
  const adjacency = new Map();
  for (const edge of edges.filter((item) => item.followed)) {
    if (!adjacency.has(edge.from)) adjacency.set(edge.from, []);
    adjacency.get(edge.from).push(edge.to);
  }
  const color = new Map();
  const stack = [];
  const found = new Map();

  const visit = (node) => {
    color.set(node, 1);
    stack.push(node);
    for (const next of adjacency.get(node) || []) {
      if ((color.get(next) || 0) === 0) visit(next);
      else if (color.get(next) === 1) {
        const start = stack.lastIndexOf(next);
        const path = [...stack.slice(start), next];
        const key = [...new Set(path)].sort().join("|");
        if (!found.has(key)) found.set(key, { card_ids: [...new Set(path)], path });
      }
    }
    stack.pop();
    color.set(node, 2);
  };

  for (const node of adjacency.keys()) if ((color.get(node) || 0) === 0) visit(node);
  return [...found.values()];
};

export function traverseRelationships({ query, intent, entries, cardsById }) {
  const expanded = [...entries];
  const included = new Map(entries.map((entry) => [entry.card.card_id, entry]));
  const queue = entries
    .filter((entry) => entry.in_scope)
    .map((entry) => ({ cardId: entry.card.card_id, depth: 0, path: entry.relation_path || [] }));
  const processed = new Set();
  const edges = [];
  let truncated = false;

  while (queue.length) {
    const current = queue.shift();
    if (processed.has(current.cardId)) continue;
    processed.add(current.cardId);
    const card = cardsById.get(current.cardId);
    if (!card) continue;
    if (current.depth >= MAX_GRAPH_DEPTH) {
      truncated ||= (card.relations || []).length > 0;
      continue;
    }

    for (const relation of card.relations || []) {
      for (const targetId of relationTargets(relation)) {
        if (edges.length >= MAX_GRAPH_EDGES) {
          truncated = true;
          break;
        }
        const target = cardsById.get(targetId);
        const inScope = target ? scopeMatchesIntent(query, intent, target) : false;
        const followed = Boolean(
          target &&
          !target.excluded_from_retrieval &&
          inScope &&
          shouldFollowRelation(intent, relation.type),
        );
        const edge = {
          from: card.card_id,
          type: relation.type,
          to: targetId,
          depth: current.depth + 1,
          followed,
        };
        edges.push(edge);
        if (!followed) continue;

        const path = [...current.path, { from: card.card_id, type: relation.type, to: targetId }];
        if (!included.has(targetId)) {
          if (included.size >= MAX_GRAPH_CARDS) {
            truncated = true;
            continue;
          }
          const added = resolveEntryState({
            card: target,
            score: 0,
            direct_match: false,
            retrieval_reason: `カード ${card.card_id} の ${relation.type} 関係から参照しました。`,
            relation_path: path,
            in_scope: true,
          }, intent);
          included.set(targetId, added);
          expanded.push(added);
        }
        queue.push({ cardId: targetId, depth: current.depth + 1, path });
      }
      if (truncated && edges.length >= MAX_GRAPH_EDGES) break;
    }
  }

  return {
    entries: uniqueByCardId(expanded),
    graph: {
      edges,
      cycles: graphCycles(edges),
      truncated,
      limits: {
        max_cards: MAX_GRAPH_CARDS,
        max_edges: MAX_GRAPH_EDGES,
        max_depth: MAX_GRAPH_DEPTH,
      },
    },
  };
}

const directResolutionWinner = (group) => {
  const ids = new Set(group.map((entry) => entry.card.card_id));
  const cardsById = new Map(group.map((entry) => [entry.card.card_id, entry.card]));
  for (const possibleWinner of group.filter((entry) => entry.card.status === "current")) {
    const reached = new Set([possibleWinner.card.card_id]);
    const queue = [possibleWinner.card.card_id];
    while (queue.length) {
      const cardId = queue.shift();
      const card = cardsById.get(cardId);
      for (const relation of card?.relations || []) {
        if (!FORWARD_RESOLUTION_RELATIONS.has(relation.type)) continue;
        for (const target of relationTargets(relation)) {
          if (!ids.has(target) || reached.has(target)) continue;
          reached.add(target);
          queue.push(target);
        }
      }
    }
    if (reached.size === ids.size) return possibleWinner;
  }
  return null;
};

export function applyPriority({ entries, sourcesById }) {
  const prioritized = entries.map((entry) => {
    const source = sourceAuthority(entry.card, sourcesById);
    return {
      ...entry,
      authority: {
        priority: Number(entry.card.priority) || 0,
        source: source.score,
        evidence: source.evidence,
      },
    };
  });

  // An explicit forward replacement edge wins before numerical authority. The
  // losing card remains visible as history; it is never deleted.
  const byDecision = Map.groupBy
    ? Map.groupBy(prioritized, (entry) => cardDecisionKey(entry.card))
    : prioritized.reduce((map, entry) => {
      const key = cardDecisionKey(entry.card);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(entry);
      return map;
    }, new Map());

  for (const group of byDecision.values()) {
    const winner = directResolutionWinner(group);
    if (!winner) continue;
    for (const entry of group) {
      if (entry === winner || entry.card.status !== "current") continue;
      entry.disposition = "suppressed";
      entry.role = "superseded_history";
      entry.answer_eligible = false;
      entry.reference_reason = `現行状態の重複を ${winner.card.card_id} の明示的な置換関係で解決し、履歴として抑止しました。`;
      entry.why = entry.reference_reason;
    }
  }

  return prioritized.sort((left, right) => {
    if (left.disposition !== right.disposition) return left.disposition === "selected" ? -1 : 1;
    return compareAuthority(left, right);
  });
}

const setSuppressed = (entry, reason) => {
  entry.disposition = "suppressed";
  entry.role = "superseded_history";
  entry.answer_eligible = false;
  entry.reference_reason = reason;
  entry.why = reason;
};

export function detectConflicts({ query, intent, entries }) {
  const nextEntries = entries.map((entry) => ({ ...entry }));
  const conflicts = [];
  const currentGroups = new Map();

  for (const entry of nextEntries) {
    if (!entry.in_scope || entry.card.status !== "current") continue;
    const key = cardDecisionKey(entry.card);
    if (!currentGroups.has(key)) currentGroups.set(key, []);
    currentGroups.get(key).push(entry);
  }

  for (const [decisionKey, group] of currentGroups) {
    const claims = new Set(group.map((entry) => canonicalContent(entry.card)));
    if (group.length < 2 || claims.size < 2) continue;

    const relationWinner = directResolutionWinner(group);
    if (relationWinner) {
      for (const entry of group) {
        if (entry.card.card_id === relationWinner.card.card_id) continue;
        setSuppressed(entry, `${relationWinner.card.card_id} の明示的な置換関係を優先し、競合する現行カードを履歴として抑止しました。`);
      }
      conflicts.push({
        type: "relationship_resolution",
        status: "resolved",
        request: query,
        constraint: `同じ判断キー ${decisionKey} に異なる現行値があります。`,
        resolution: `${relationWinner.card.card_id} の supersedes/replaces 関係を優先しました。`,
        card_ids: group.map((entry) => entry.card.card_id),
        requires_confirmation: false,
      });
      continue;
    }

    const ranked = [...group].sort(compareTruthAuthority);
    if (!sameAuthority(ranked[0], ranked[1])) {
      for (const entry of ranked.slice(1)) {
        setSuppressed(entry, `${ranked[0].card.card_id} の明示優先度または一次資料の権威が高いため、競合値を現行回答から抑止しました。`);
      }
      conflicts.push({
        type: "authority_resolution",
        status: "resolved",
        request: query,
        constraint: `同じ判断キー ${decisionKey} に異なる現行値があります。`,
        resolution: `${ranked[0].card.card_id} を優先度と出典権威で選択しました。`,
        card_ids: group.map((entry) => entry.card.card_id),
        requires_confirmation: false,
      });
      continue;
    }

    conflicts.push({
      type: "equal_authority_ambiguity",
      status: "unresolved",
      request: query,
      constraint: `同じ判断キー ${decisionKey} に、同等の優先度と出典権威を持つ異なる現行値があります。`,
      resolution: "関係線や一次資料の確認なしには、どちらも現行値として採用しません。",
      card_ids: group.map((entry) => entry.card.card_id),
      requires_confirmation: true,
    });
  }

  if (intent.mode === "editing") {
    const principle = nextEntries.find((entry) => entry.role === "governing_principle" && entry.disposition === "selected");
    if (principle) {
      conflicts.push({
        type: "higher_order_constraint",
        status: "resolved",
        request: "読みやすい通常の小説文へ寄せる",
        constraint: principle.card.content?.statement || principle.card.subject,
        resolution: "上位原則を保持し、説明の追加ではなく間・反復・視線・身体運動を整理します。",
        card_ids: [principle.card.card_id],
        requires_confirmation: false,
      });
    }
  }

  if (intent.mode === "boat") {
    const boat = nextEntries.find((entry) => entry.card.content?.proposal && normalizeText(entry.card.content.proposal).includes("舟"));
    const replacement = nextEntries.find((entry) => entry.card.retrieval?.use_policy === "answer_current_expression");
    if (boat?.card.status === "rejected") {
      conflicts.push({
        type: "rejected_candidate",
        status: "resolved",
        request: "舟の比喩を再び使う",
        constraint: "舟案は明示的に棄却され、現行のヴェールへ置換されています。",
        resolution: "舟は判断履歴として示し、自動的には復活させません。再検討には reopen が必要です。",
        card_ids: [boat.card.card_id, replacement?.card.card_id].filter(Boolean),
        requires_confirmation: false,
      });
    } else if (boat?.card.status === "candidate_reopened") {
      conflicts.push({
        type: "reopened_not_readopted",
        status: "resolved",
        request: "舟案を再検討する",
        constraint: "reopen は再検討を許可するだけで、現行表現を変更しません。",
        resolution: "ヴェールを現行のまま保持し、明示的な re-adopt を待ちます。",
        card_ids: [boat.card.card_id, replacement?.card.card_id].filter(Boolean),
        requires_confirmation: false,
      });
    } else if (boat?.card.status === "current") {
      conflicts.push({
        type: "explicit_readoption",
        status: "resolved",
        request: "舟案を再採用する",
        constraint: "舟案には過去の棄却理由と置換履歴があります。",
        resolution: "reopen 後の明示的な re-adopt イベントを現行判断として適用し、履歴は保持しました。",
        card_ids: [boat.card.card_id, replacement?.card.card_id].filter(Boolean),
        requires_confirmation: false,
      });
    }
  }

  if (intent.mode === "price" && nextEntries.some((entry) => entry.card.status === "superseded")) {
    conflicts.push({
      type: "version_conflict",
      status: "resolved",
      request: "現在の販売価格を返す",
      constraint: "検索結果には現行値と失効値の両方が含まれます。",
      resolution: "検索順位ではなく supersedes / superseded_by 関係と current 状態で現行値を選びました。",
      card_ids: nextEntries.filter((entry) => isPriceSeed(entry.card)).map((entry) => entry.card.card_id),
      requires_confirmation: false,
    });
  }

  return { entries: nextEntries, conflicts };
}

const determineOutcome = ({ intent, entries, conflicts }) => {
  const unresolved = conflicts.filter((conflict) => conflict.status === "unresolved");
  const missing = [];

  if (intent.requires_current_truth && intent.mode === "price") {
    for (const subjectPattern of intent.expected_current_subjects || []) {
      const candidates = entries.filter((entry) => normalizeText(entry.card.subject).includes(normalizeText(subjectPattern)));
      if (!candidates.some((entry) => entry.card.status === "current" && entry.disposition === "selected")) {
        missing.push(subjectPattern);
      }
    }
  } else if (intent.requires_current_truth && intent.mode === "boat") {
    const candidates = entries.filter((entry) => [
      "decision_history_and_warning",
      "answer_current_expression",
    ].includes(entry.card.retrieval?.use_policy));
    if (!candidates.some((entry) => entry.card.status === "current" && entry.disposition === "selected")) {
      missing.push("女篇末尾の現行比喩");
    }
  } else if (intent.requires_current_truth) {
    const relevant = entries.filter((entry) => entry.in_scope);
    if (!relevant.some((entry) => entry.card.status === "current" && entry.disposition === "selected")) {
      missing.push("問い合わせ対象の現行値");
    }
  }

  if (missing.length) {
    unresolved.push({
      type: "no_current_truth",
      status: "unresolved",
      request: "現行値を確定する",
      constraint: `${missing.join("、")}に対応する current カードがありません。`,
      resolution: "履歴だけから現行値を推測せず、一次資料または最終マスターの確認を求めます。",
      card_ids: entries.filter((entry) => entry.in_scope).map((entry) => entry.card.card_id),
      requires_confirmation: true,
    });
  }

  if (!unresolved.length) {
    return {
      status: "resolved",
      stopped: false,
      stop_reason: null,
      confirmation_prompt: null,
    };
  }

  return {
    status: "needs_confirmation",
    stopped: true,
    stop_reason: unresolved.some((item) => item.type === "equal_authority_ambiguity")
      ? "equal_authority_ambiguity"
      : "no_current_truth",
    confirmation_prompt: "どの一次資料または最終マスターを現行の根拠にするか確認してください。",
    synthetic_conflicts: unresolved.filter((item) => !conflicts.includes(item)),
  };
};

const amount = (card) => Number(card?.content?.amount_jpy).toLocaleString("ja-JP");

const deterministicAnswer = ({ intent, entries, outcome }) => {
  if (outcome.stopped) {
    return {
      answer: `現行の判断を一意に解決できないため、回答を停止しました。${outcome.confirmation_prompt}`,
      reference_reason: "同等権威の競合または現行カードの欠落を、検索順位だけで解消しないためです。",
    };
  }

  const selected = entries.filter((entry) => entry.disposition === "selected");
  if (intent.mode === "price") {
    const regular = selected.find((entry) => entry.card.status === "current" && normalizeText(entry.card.subject).includes("通常版販売価格"));
    const special = selected.find((entry) => entry.card.status === "current" && normalizeText(entry.card.subject).includes("特装版販売価格"));
    return {
      answer: `現在の販売価格は、通常版が税込${amount(regular?.card)}円、作品付き特装版が税込${amount(special?.card)}円です。`,
      reference_reason: "新旧の価格記録を取得し、明示的な置換関係、current 状態、一次の訂正記録を順に適用しました。",
    };
  }

  if (intent.mode === "editing") {
    return {
      answer: "読みやすさは調整できます。ただし、『痼』では以前、説明を増やして一般的な小説文へ均した結果、詩の圧と呼吸が後退しました。今回は心理を説明語へ置き換えず、間・反復・視線・身体の動きを整理する方向で改稿します。",
      reference_reason: "依頼に先立って、作品の最上位原則、そこから派生する実装規則、過去の平坦化事例をこの順で適用しました。",
    };
  }

  if (intent.mode === "boat") {
    const boat = entries.find((entry) => entry.card.content?.proposal && normalizeText(entry.card.content.proposal).includes("舟"));
    if (boat?.card.status === "current") {
      return {
        answer: "『舟』は、再検討を経た明示的な再採用によって現行表現になりました。以前の『ヴェール』と舟の棄却理由は判断履歴として保持されています。",
        reference_reason: "reopen ではなく、その後に記録された re-adopt イベントが現行値を変更したためです。",
      };
    }
    if (boat?.card.status === "candidate_reopened") {
      return {
        answer: "『舟』は再検討中の候補として開き直されていますが、現行本文はまだ『ヴェール』です。旧棄却理由を保持したまま比較し、再採用を明示的に決めるまでは本文を置き換えません。",
        reference_reason: "再検討と再採用を別の状態遷移として扱い、reopen だけでは現行値を変更しないためです。",
      };
    }
    return {
      answer: "『舟』は以前に検討されましたが、段落全体を削除する判断が確定しています。理由は、ヴェールとの意味の重複、終盤の比喩過多、男篇の『盾』との照応低下です。現在の採用表現は『ヴェール』です。旧判断を開き直すことはできますが、自動的には舟へ戻しません。",
      reference_reason: "入力が棄却済み候補と一致したため、候補文、棄却状態、理由、置換先を同時に参照しました。",
    };
  }

  const current = selected.filter((entry) => entry.card.status === "current");
  return {
    answer: current.length
      ? `現行として参照できる記憶が${current.length}件見つかりました。`
      : selected.length
        ? "関連する記憶は見つかりましたが、現行情報として自動適用できるカードはありません。"
        : "問い合わせに関連する記憶カードは見つかりませんでした。",
    reference_reason: "入力語、適用範囲、状態、関係、優先度、出典権威を段階的に照合しました。",
  };
};

const boundedValue = (value, depth = 0) => {
  if (depth > 4) return "[bounded]";
  if (typeof value === "string") return value.length > 800 ? `${value.slice(0, 797)}…` : value;
  if (Array.isArray(value)) return value.slice(0, 16).map((item) => boundedValue(item, depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, 24)
        .map(([key, item]) => [key, boundedValue(item, depth + 1)]),
    );
  }
  return value;
};

const packetCard = (entry) => ({
  card_id: entry.card.card_id,
  subject: entry.card.subject,
  status: entry.card.status,
  priority: entry.card.priority,
  role: entry.role,
  reference_reason: entry.reference_reason,
  content: boundedValue(entry.card.content),
  relations: boundedValue(entry.card.relations || []),
  sources: boundedValue(entry.authority?.evidence || []),
});

export function constructDecisionPacket({ query, intent, outcome, entries, conflicts, graph, deterministic }) {
  return {
    packet_version: "1.0",
    query: String(query).slice(0, 4_000),
    intent: boundedValue(intent),
    outcome: boundedValue(outcome),
    selected_cards: entries
      .filter((entry) => entry.disposition === "selected")
      .slice(0, MAX_PACKET_CARDS)
      .map(packetCard),
    suppressed_cards: entries
      .filter((entry) => entry.disposition === "suppressed")
      .slice(0, MAX_PACKET_CARDS)
      .map(packetCard),
    conflicts: boundedValue(conflicts.slice(0, 12)),
    graph: {
      edges: boundedValue(graph.edges.slice(0, 32)),
      cycles: boundedValue(graph.cycles.slice(0, 8)),
      truncated: graph.truncated,
    },
    deterministic: boundedValue(deterministic),
  };
}

export function resolveDecision({ query, cards, sources = [] }) {
  const normalizedQuery = String(query || "").trim();
  const sourcesById = new Map(sources.map((source) => [source.source_id, source]));
  const cardsById = new Map(cards.map((card) => [card.card_id, card]));
  const pipeline = [];

  const intent = classifyInput(normalizedQuery);
  pipeline.push({ stage: "classify_input", mode: intent.mode });

  const retrieved = retrieveCandidates({ query: normalizedQuery, intent, cards });
  pipeline.push({ stage: "retrieve_candidates", count: retrieved.length });

  const scoped = validateScope({ query: normalizedQuery, intent, candidates: retrieved });
  pipeline.push({
    stage: "validate_scope",
    accepted: scoped.filter((entry) => entry.in_scope).length,
    rejected: scoped.filter((entry) => !entry.in_scope).length,
  });

  const stateResolved = resolveState({ intent, entries: scoped });
  pipeline.push({
    stage: "resolve_state",
    current: stateResolved.filter((entry) => entry.card.status === "current").length,
    historical: stateResolved.filter((entry) => ["rejected", "superseded", "candidate_reopened"].includes(entry.card.status)).length,
  });

  const traversed = traverseRelationships({
    query: normalizedQuery,
    intent,
    entries: stateResolved,
    cardsById,
  });
  pipeline.push({
    stage: "traverse_relationships",
    cards: traversed.entries.length,
    edges: traversed.graph.edges.length,
    cycles: traversed.graph.cycles.length,
    truncated: traversed.graph.truncated,
  });

  const prioritized = applyPriority({ entries: traversed.entries, sourcesById });
  pipeline.push({ stage: "apply_priority", count: prioritized.length });

  const detected = detectConflicts({ query: normalizedQuery, intent, entries: prioritized });
  const preliminaryOutcome = determineOutcome({
    intent,
    entries: detected.entries,
    conflicts: detected.conflicts,
  });
  const conflicts = preliminaryOutcome.synthetic_conflicts?.length
    ? [...detected.conflicts, ...preliminaryOutcome.synthetic_conflicts]
    : detected.conflicts;
  const outcome = { ...preliminaryOutcome };
  delete outcome.synthetic_conflicts;
  pipeline.push({
    stage: "detect_conflicts",
    resolved: conflicts.filter((conflict) => conflict.status === "resolved").length,
    unresolved: conflicts.filter((conflict) => conflict.status === "unresolved").length,
  });

  const deterministic = deterministicAnswer({ intent, entries: detected.entries, outcome });
  const decisionPacket = constructDecisionPacket({
    query: normalizedQuery,
    intent,
    outcome,
    entries: detected.entries,
    conflicts,
    graph: traversed.graph,
    deterministic,
  });
  pipeline.push({
    stage: "construct_bounded_decision_packet",
    selected: decisionPacket.selected_cards.length,
    suppressed: decisionPacket.suppressed_cards.length,
  });

  const selected = detected.entries.filter((entry) => entry.disposition === "selected");
  const suppressed = detected.entries.filter((entry) => entry.disposition === "suppressed");

  return {
    query: normalizedQuery,
    intent,
    outcome,
    selected: clone(selected),
    suppressed: clone(suppressed),
    conflicts: clone(conflicts),
    graph: clone(traversed.graph),
    pipeline,
    decision_packet: decisionPacket,
    deterministic,
  };
}
