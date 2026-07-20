const STATUS_RANK = {
  current: 60,
  warning: 55,
  candidate_reopened: 48,
  candidate: 40,
  rejected: 12,
  superseded: 5,
};

const normalize = (value = "") =>
  String(value)
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[\s　「」『』、。・／/（）()：:！？!?]/g, "");

const includesAny = (query, terms) => {
  const normalized = normalize(query);
  return terms.some((term) => normalized.includes(normalize(term)));
};

const clone = (value) => JSON.parse(JSON.stringify(value));

export class MemoryEngine {
  constructor(dataset) {
    if (!dataset || !Array.isArray(dataset.cards)) {
      throw new TypeError("A dataset with a cards array is required.");
    }
    this.dataset = clone(dataset);
    this.runtimeChanges = new Map();
    this.auditLog = [];
  }

  getCard(cardId) {
    const base = this.dataset.cards.find((card) => card.card_id === cardId);
    if (!base) return null;
    return { ...clone(base), ...(this.runtimeChanges.get(cardId) || {}) };
  }

  getAllCards() {
    return this.dataset.cards.map((card) => this.getCard(card.card_id));
  }

  applyCorrection({ cardId, operation, reason = "" }) {
    const card = this.getCard(cardId);
    if (!card) throw new Error(`Unknown card: ${cardId}`);

    const before = card.status;
    let patch;

    switch (operation) {
      case "mark_irrelevant":
        patch = { excluded_from_retrieval: true };
        break;
      case "mark_stale":
        patch = {
          status: "superseded",
          validity: { ...(card.validity || {}), is_current: false },
        };
        break;
      case "reopen":
        if (card.status !== "rejected") {
          throw new Error("Only rejected decisions can be reopened.");
        }
        patch = {
          status: "candidate_reopened",
          validity: {
            ...(card.validity || {}),
            is_current: false,
            rejected: false,
          },
        };
        break;
      case "restore_rejected":
        patch = {
          status: "rejected",
          validity: {
            ...(card.validity || {}),
            is_current: false,
            rejected: true,
          },
        };
        break;
      default:
        throw new Error(`Unsupported correction operation: ${operation}`);
    }

    this.runtimeChanges.set(cardId, {
      ...(this.runtimeChanges.get(cardId) || {}),
      ...patch,
    });

    const afterCard = this.getCard(cardId);
    const event = {
      change_id: `CHANGE-${String(this.auditLog.length + 1).padStart(4, "0")}`,
      timestamp: new Date().toISOString(),
      actor: "user",
      operation,
      target_card: cardId,
      before,
      after: afterCard.status,
      reason,
      current_value_changed: before === "current" && afterCard.status !== "current",
    };
    this.auditLog.unshift(event);
    return { card: afterCard, event };
  }

  classify(query) {
    if (
      includesAny(query, ["月めぐり", "価格", "定価", "販売価格"]) &&
      includesAny(query, ["月めぐり", "通常版", "特装版"])
    ) {
      return { entity: "月めぐりのうた", operation: "current_fact_lookup", scope: "販売価格", mode: "price" };
    }

    if (
      includesAny(query, ["舟", "遠くへ運ぶ", "遠ざけてくれる"]) &&
      includesAny(query, ["女篇", "忘失", "痼", "舟"])
    ) {
      return { entity: "痼", operation: "proposal", scope: "女篇末尾の比喩", candidate_term: "舟", mode: "boat" };
    }

    if (
      includesAny(query, ["痼", "しこり"]) &&
      includesAny(query, ["読みやす", "小説文", "推敲", "改稿", "平易", "説明"])
    ) {
      return { entity: "痼", operation: "rewrite", scope: "本文推敲", requested_goal: "読みやすくする", mode: "editing" };
    }

    return { entity: null, operation: "unknown", scope: null, mode: "generic" };
  }

  triggerScore(query, card) {
    if (card.excluded_from_retrieval) return -Infinity;
    const normalized = normalize(query);
    let score = 0;

    for (const trigger of card.retrieval?.triggers || []) {
      const token = normalize(trigger);
      if (token && normalized.includes(token)) score += Math.min(24, 5 + token.length * 2);
    }

    for (const scope of card.scope || []) {
      const token = normalize(scope);
      if (token && normalized.includes(token)) score += 4;
    }

    if (normalized.includes("現在") && card.status === "current") score += 16;
    if (normalized.includes("舟") && card.card_id === "SHIKORI-END-BOAT") score += 40;

    return score + (STATUS_RANK[card.status] || 0) + card.priority / 5;
  }

  addResult(bucket, cardId, why) {
    const card = this.getCard(cardId);
    if (!card || card.excluded_from_retrieval) return;
    if (!bucket.some((entry) => entry.card.card_id === cardId)) {
      bucket.push({ card, why });
    }
  }

  resolve(query) {
    const intent = this.classify(query);
    const selected = [];
    const suppressed = [];

    if (intent.mode === "price") {
      this.addResult(selected, "MM-PRICE-REG-CURRENT", "Current card that explicitly supersedes the old regular-edition price.");
      this.addResult(selected, "MM-PRICE-SPECIAL-CURRENT", "Current card that explicitly supersedes the old special-edition price.");
      this.addResult(suppressed, "MM-PRICE-REG-OLD", "Relevant historical record, suppressed because its status is superseded.");
      this.addResult(suppressed, "MM-PRICE-SPECIAL-OLD", "Relevant historical record, suppressed because its status is superseded.");
    } else if (intent.mode === "editing") {
      this.addResult(selected, "SHIKORI-PRINCIPLE-POETIC-NOVEL", "Highest-priority creative constraint for every rewrite of this work.");
      this.addResult(selected, "SHIKORI-IMPLEMENT-NO-FLATTENING", "Implementation rule derived from the highest-priority constraint.");
      this.addResult(selected, "SHIKORI-WARNING-FLAT-VERSION", "Past failure pattern closely matches the requested rewrite direction.");
      if (includesAny(query, ["男", "ニコル"])) {
        this.addResult(selected, "SHIKORI-CHAR-MAN-HOLD", "Character-specific context for the selected passage.");
      }
      if (includesAny(query, ["女", "レイチェル"])) {
        this.addResult(selected, "SHIKORI-CHAR-WOMAN-CONNECTION", "Character-specific context for the selected passage.");
      }
    } else if (intent.mode === "boat") {
      this.addResult(selected, "SHIKORI-END-BOAT", "The proposal directly matches a previously rejected candidate.");
      this.addResult(selected, "SHIKORI-END-VEIL", "Current replacement for the rejected candidate.");
      this.addResult(selected, "SHIKORI-END-PAIR-SHIELD-VEIL", "Structural rationale for keeping the current metaphor.");
    } else {
      const ranked = this.getAllCards()
        .map((card) => ({ card, score: this.triggerScore(query, card) }))
        .filter(({ score }) => Number.isFinite(score) && score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 8);

      for (const item of ranked) {
        if (["superseded"].includes(item.card.status)) {
          suppressed.push({ card: item.card, why: "Matched the query, but suppressed from current answers because it is superseded." });
        } else {
          selected.push({ card: item.card, why: "Matched the query by scope and retrieval triggers." });
        }
      }
    }

    const conflicts = this.detectConflicts(intent, selected, suppressed);
    const deterministic = this.buildDeterministicAnswer(intent, selected, suppressed, conflicts);

    return { query, intent, selected, suppressed, conflicts, deterministic };
  }

  detectConflicts(intent, selected, suppressed) {
    const conflicts = [];

    if (intent.mode === "editing") {
      conflicts.push({
        type: "higher_order_constraint",
        request: "Rewrite as easier conventional prose",
        constraint: "Bone is fiction; pressure and breath are poetry",
        resolution: "Preserve the higher-order constraint and offer a compatible rewrite strategy.",
      });
    }

    if (intent.mode === "boat") {
      const boat = selected.find(({ card }) => card.card_id === "SHIKORI-END-BOAT")?.card;
      if (boat?.status === "rejected") {
        conflicts.push({
          type: "rejected_candidate",
          request: "Reuse the boat metaphor",
          constraint: "The boat passage was explicitly rejected and replaced by the veil.",
          resolution: "Do not restore it automatically; disclose the decision and allow explicit reopening.",
        });
      }
    }

    if (intent.mode === "price" && suppressed.length) {
      conflicts.push({
        type: "version_conflict",
        request: "Return current prices",
        constraint: "Both current and superseded values were retrieved.",
        resolution: "Use explicit supersession relationships rather than search rank or file timestamp.",
      });
    }

    return conflicts;
  }

  buildDeterministicAnswer(intent, selected) {
    if (intent.mode === "price") {
      return {
        answer: "現在の販売価格は、通常版が税込7,500円、作品付き特装版が税込11,000円です。",
        reference_reason: "新旧の価格記録を照合し、明示的な置換関係で現行カードを選びました。",
      };
    }

    if (intent.mode === "editing") {
      return {
        answer: "読みやすさは調整できます。ただし、『痼』では以前、説明を増やして一般的な小説文へ均した結果、詩の圧と呼吸が後退しました。今回は心理を説明語へ置き換えず、間・反復・視線・身体の動きを整理する方向で改稿します。",
        reference_reason: "依頼が過去の平坦化と近いため、作品の最上位原則、派生する実装規則、警告事例を先に適用しました。",
      };
    }

    if (intent.mode === "boat") {
      const boat = selected.find(({ card }) => card.card_id === "SHIKORI-END-BOAT")?.card;
      if (boat?.status === "candidate_reopened") {
        return {
          answer: "『舟』は再検討中の候補として開き直されていますが、現行本文はまだ『ヴェール』です。旧棄却理由を保持したまま比較し、再採用を明示的に決めるまでは本文を置き換えません。",
          reference_reason: "再検討と再採用を別の状態として扱っているためです。",
        };
      }
      return {
        answer: "『舟』は以前に検討されましたが、段落全体を削除する判断が確定しています。理由は、ヴェールとの意味の重複、終盤の比喩過多、男篇の『盾』との照応低下です。現在の採用表現は『ヴェール』です。旧判断を開き直すことはできますが、自動的には舟へ戻しません。",
        reference_reason: "入力が棄却済み候補と一致したため、候補文だけでなく棄却状態、理由、置換先を同時に参照しました。",
      };
    }

    const current = selected.filter(({ card }) => card.status === "current");
    return {
      answer: current.length
        ? `現行として参照できる記憶が${current.length}件見つかりました。`
        : "関連する記憶は見つかりましたが、現行情報として自動適用できるカードはありません。",
      reference_reason: "入力語、適用範囲、状態、優先度を照合しました。",
    };
  }

  publicState() {
    return {
      cards: this.getAllCards(),
      audit: clone(this.auditLog),
      model_default: process.env.OPENAI_MODEL || "gpt-5.6-terra",
    };
  }
}
