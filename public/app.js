const $ = (selector) => document.querySelector(selector);

const STATUS_LABEL = {
  current: "現行",
  warning: "警告",
  rejected: "棄却済み",
  superseded: "失効済み",
  candidate: "候補",
  candidate_reopened: "再検討中",
  unresolved: "要確認",
  none: "なし",
};

const ROLE_LABEL = {
  current_truth: "現行の根拠",
  governing_principle: "上位原則",
  implementation_rule: "実装規則",
  structural_context: "構造的根拠",
  supporting_context: "補助根拠",
  warning: "警告事例",
  decision_history: "判断履歴",
  superseded_history: "失効履歴",
  reopened_candidate: "再検討候補",
  candidate: "未採用候補",
  out_of_scope: "範囲外",
};

const DISPOSITION_LABEL = {
  selected: "参照",
  referenced: "参照",
  suppressed: "抑止",
};

const OPERATION_INFO = {
  reopen: {
    label: "再検討に戻す",
    description: "棄却済みの判断を再検討中へ戻します。現行の置換先は変わりません。",
    preview: "棄却済み → 再検討中 ／ 現行変更なし",
  },
  restore_rejected: {
    label: "再検討をやめる",
    description: "再検討中の候補を棄却済みへ戻します。過去の判断履歴は保持されます。",
    preview: "再検討中 → 棄却済み ／ 現行変更なし",
  },
  "re-adopt": {
    label: "再採用する",
    description: "再検討中の候補を現行として再採用し、現在の置換先を履歴へ移します。",
    preview: "再検討中 → 現行 ／ 現行の置換先を変更",
  },
  mark_irrelevant: {
    label: "この参照は違う",
    description: "カードを検索対象外にします。カードと判断履歴そのものは削除しません。",
    preview: "検索対象 → 検索対象外",
  },
  restore_retrieval: {
    label: "検索対象へ戻す",
    description: "検索対象外のカードを再び候補取得の対象に戻します。",
    preview: "検索対象外 → 検索対象",
  },
  mark_stale: {
    label: "この情報は古い",
    description: "カードを現行情報ではなく失効済みの履歴として記録します。",
    preview: "現行 → 失効済み",
  },
};

const OUTCOME_LABEL = {
  resolved: "解決済み",
  needs_confirmation: "確認が必要",
  stopped: "確認が必要",
  unresolved: "確認が必要",
};

const STOP_REASON_LABEL = {
  equal_authority_ambiguity: "同等の権威を持つ現行値が競合しています。",
  no_current_truth: "現行値に対応するカードを確定できません。",
};

const CONFLICT_TYPE_LABEL = {
  higher_order_constraint: "上位原則との競合",
  rejected_candidate: "棄却済み候補",
  reopened_not_readopted: "再検討と再採用の分離",
  explicit_readoption: "明示的な再採用",
  version_conflict: "版・価格の競合",
  relationship_resolution: "関係による解決",
  authority_resolution: "権威による解決",
  equal_authority_ambiguity: "同権威の曖昧性",
  no_current_truth: "現行情報を確定不能",
};

let state = { cards: [], audit: [], current_summary: [] };
let pendingCorrection = null;

const asArray = (value) => Array.isArray(value) ? value : [];

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;",
  })[char]);
}

async function request(path, options = {}) {
  const response = await fetch(path, {
    headers: { "content-type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const raw = await response.text();
  let body = {};
  try {
    body = raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error(`Invalid JSON response: ${response.status}`);
  }
  if (!response.ok) throw new Error(body.message || body.error || `Request failed: ${response.status}`);
  return body;
}

function statusClass(status) {
  return `status-${String(status || "unknown").replace(/[^a-z0-9_-]/gi, "-")}`;
}

function statusLabel(status) {
  return STATUS_LABEL[status] || status || "状態不明";
}

function canonicalOperation(operation) {
  return operation === "re_adopt" ? "re-adopt" : operation;
}

function getCard(cardId) {
  return state.cards.find((card) => card.card_id === cardId);
}

function summarizeCard(card) {
  const content = card?.content || {};
  if (Number.isFinite(content.amount_jpy)) {
    return `${content.amount_jpy.toLocaleString("ja-JP")}円${content.tax_included ? "（税込）" : ""}`;
  }
  return content.expression || content.statement || content.proposal || content.rule || content.core || card?.subject || "—";
}

function summaryItems() {
  if (Array.isArray(state.current_summary) && state.current_summary.length) return state.current_summary;
  return state.cards
    .filter((card) => ["current", "candidate_reopened"].includes(card.status))
    .slice(0, 8)
    .map((card) => ({
      label: card.subject,
      value: summarizeCard(card),
      status: card.status,
      card_ids: [card.card_id],
    }));
}

function renderCurrentState() {
  const root = $("#state");
  const items = summaryItems();
  if (!items.length) {
    root.innerHTML = '<div class="empty">現行情報を表示できません。</div>';
    return;
  }
  root.innerHTML = items.map((item) => {
    const cardIds = asArray(item.card_ids || (item.card_id ? [item.card_id] : []));
    return `<div class="state-item">
      <div class="state-title">
        <strong>${escapeHtml(item.label || item.title || "現在地")}</strong>
        ${item.status ? `<span class="status ${statusClass(item.status)}">${escapeHtml(statusLabel(item.status))}</span>` : ""}
      </div>
      <span class="state-value">${escapeHtml(item.value ?? item.summary ?? "—")}</span>
      ${cardIds.length ? `<code>${escapeHtml(cardIds.join(", "))}</code>` : ""}
    </div>`;
  }).join("");
}

function snapshotStatus(snapshot, cardId) {
  const resolved = snapshot?.[cardId] || snapshot;
  if (typeof resolved === "string") return resolved;
  return resolved?.status || resolved?.card?.status || null;
}

function formatTimestamp(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value || "日時不明";
  return new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium", timeStyle: "medium" }).format(date);
}

function renderAudit() {
  const root = $("#audit");
  const events = [...state.audit].sort((left, right) => new Date(right.timestamp || 0) - new Date(left.timestamp || 0));
  root.classList.toggle("empty", !events.length);
  if (!events.length) {
    root.textContent = "まだ訂正操作はありません。";
    return;
  }
  root.innerHTML = events.map((event) => {
    const targetId = event.target_card || event.target_card_id || "対象不明";
    const targetCard = getCard(targetId);
    const beforeStatus = snapshotStatus(event.before ?? event.before_state, targetId);
    const afterStatus = snapshotStatus(event.after ?? event.after_state, targetId);
    const operation = canonicalOperation(event.operation);
    const operationInfo = OPERATION_INFO[operation] || { label: operation || "訂正" };
    const affected = asArray(event.affected_cards || event.affected_card_ids);
    const truthChanged = event.current_truth_changed ?? event.current_value_changed;
    return `<article class="audit-entry">
      <div class="audit-marker" aria-hidden="true"></div>
      <div class="audit-head">
        <strong>${escapeHtml(operationInfo.label)}</strong>
        <time datetime="${escapeHtml(event.timestamp)}">${escapeHtml(formatTimestamp(event.timestamp))}</time>
      </div>
      <div class="audit-target">${escapeHtml(targetCard?.subject || targetId)}<code>${escapeHtml(targetId)}</code></div>
      <div class="audit-transition"><span>${escapeHtml(statusLabel(beforeStatus))}</span><span aria-hidden="true">→</span><span>${escapeHtml(statusLabel(afterStatus))}</span></div>
      <p class="audit-reason"><strong>理由</strong> ${escapeHtml(event.reason || "理由未記録")}</p>
      <div class="audit-flags">
        <span class="${truthChanged ? "truth-changed" : "truth-preserved"}">${truthChanged ? "現行変更あり" : "現行変更なし"}</span>
        ${affected.length ? `<span>影響: ${escapeHtml(affected.join(", "))}</span>` : ""}
        <code>${escapeHtml(event.event_id || "")}</code>
      </div>
      <details class="audit-details"><summary>状態スナップショット</summary><pre>${escapeHtml(JSON.stringify({ before: event.before, after: event.after }, null, 2))}</pre></details>
    </article>`;
  }).join("");
}

function renderState() {
  renderCurrentState();
  renderAudit();
}

function normalizeAllowedOperations(entry) {
  const raw = entry.allowed_operations ?? entry.card?.allowed_operations;
  if (Array.isArray(raw)) return raw.map((item) => typeof item === "string" ? { operation: item } : item);
  if (entry.card?.status === "rejected") return [{ operation: "reopen" }];
  if (entry.card?.status === "candidate_reopened") return [{ operation: "restore_rejected" }, { operation: "re-adopt" }];
  return [];
}

function normalizeEntry(rawEntry, fallbackDisposition) {
  const card = rawEntry.card || rawEntry;
  return {
    ...rawEntry,
    card,
    role: rawEntry.role || (card.status === "current" ? "current_truth" : "decision_history"),
    disposition: rawEntry.disposition || fallbackDisposition,
    reference_reason: rawEntry.reference_reason || rawEntry.why || "参照理由は記録されていません。",
    relation_path: rawEntry.relation_path || [],
  };
}

function formatRelation(item) {
  if (typeof item === "string") return item;
  if (item?.from && item?.to) return `${item.from} —${item.type || "関連"}→ ${item.to}`;
  return item?.target ? `${item.type || "関連"} → ${item.target}` : JSON.stringify(item);
}

function correctionButton(entry, operationSpec) {
  const operation = canonicalOperation(operationSpec.operation || operationSpec.name);
  const info = OPERATION_INFO[operation] || { label: operation };
  const button = document.createElement("button");
  button.className = `action${operation === "re-adopt" ? " action-commit" : operation === "reopen" ? " action-review" : ""}`;
  button.type = "button";
  button.textContent = operationSpec.label || info.label;
  button.addEventListener("click", () => openCorrectionDialog(entry, { ...operationSpec, operation }));
  return button;
}

function renderMemoryCard(rawEntry, fallbackDisposition) {
  const entry = normalizeEntry(rawEntry, fallbackDisposition);
  const node = $("#cardTemplate").content.firstElementChild.cloneNode(true);
  const { card } = entry;
  const status = node.querySelector(".status");
  status.textContent = statusLabel(card.status);
  status.classList.add(statusClass(card.status));
  node.querySelector(".role").textContent = ROLE_LABEL[entry.role] || entry.role;
  node.querySelector(".subject").textContent = card.subject;
  node.querySelector(".card-id").textContent = card.card_id;
  node.querySelector(".disposition").textContent = DISPOSITION_LABEL[entry.disposition] || entry.disposition;
  node.querySelector(".priority").textContent = `優先度 ${card.priority ?? "—"}`;
  const authority = node.querySelector(".authority");
  authority.textContent = entry.authority
    ? `出典権威 ${entry.authority.source ?? "—"}`
    : "";
  authority.hidden = !entry.authority;
  node.querySelector(".why").textContent = entry.reference_reason;
  node.querySelector(".sources").textContent = asArray(card.sources).join(", ") || "出典未記録";
  node.querySelector(".relation-path").textContent = asArray(entry.relation_path).map(formatRelation).join(" ／ ") || "直接取得";
  node.querySelector(".content").textContent = JSON.stringify(card.content || {}, null, 2);
  const actions = node.querySelector(".actions");
  const allowed = normalizeAllowedOperations(entry);
  allowed.forEach((operation) => actions.append(correctionButton(entry, operation)));
  actions.hidden = !allowed.length;
  return node;
}

function renderEntries(root, entries, disposition) {
  root.replaceChildren();
  if (!entries.length) {
    root.innerHTML = '<div class="empty">該当なし</div>';
    return;
  }
  entries.forEach((entry) => root.append(renderMemoryCard(entry, disposition)));
}

function normalizeOutcome(resolution) {
  const source = typeof resolution.outcome === "string" ? { status: resolution.outcome } : resolution.outcome || {};
  const status = source.status || (source.stopped ? "needs_confirmation" : "resolved");
  return {
    status,
    stopped: Boolean(source.stopped || ["needs_confirmation", "stopped", "unresolved"].includes(status)),
    stop_reason: source.stop_reason,
    confirmation_prompt: source.confirmation_prompt,
  };
}

function renderOutcome(outcome, selected) {
  const reopened = selected.some((entry) => (entry.card || entry).status === "candidate_reopened");
  const banner = $("#outcomeBanner");
  banner.className = `outcome-banner ${outcome.stopped ? "outcome-stopped" : reopened ? "outcome-reopened" : "outcome-resolved"}`;
  $("#outcomeStatus").textContent = OUTCOME_LABEL[outcome.status] || (outcome.stopped ? "確認が必要" : "解決済み");
  $("#outcomeDetail").textContent = STOP_REASON_LABEL[outcome.stop_reason]
    || (reopened
      ? "再検討中の候補は現行として採用せず、現在の置換先を維持しています。"
      : "状態・関係・優先順位を解決し、回答に使える記憶を確定しました。");
  const prompt = $("#confirmationPrompt");
  prompt.hidden = !outcome.confirmation_prompt;
  prompt.textContent = outcome.confirmation_prompt || "";
}

function renderConflicts(conflicts, outcome) {
  const root = $("#conflicts");
  root.replaceChildren();
  if (!conflicts.length) {
    root.innerHTML = '<div class="empty">競合なし</div>';
    return;
  }
  conflicts.forEach((conflict) => {
    const unresolved = conflict.status === "unresolved" || outcome.stopped;
    const node = document.createElement("article");
    node.className = `conflict ${unresolved ? "conflict-unresolved" : "conflict-resolved"}`;
    node.innerHTML = `<div class="conflict-head">
        <strong>${escapeHtml(CONFLICT_TYPE_LABEL[conflict.type] || conflict.type)}</strong>
        <span class="conflict-status">${unresolved ? "未解決・停止" : "解決済み"}</span>
      </div>
      <div class="conflict-row"><span>依頼・候補</span><p>${escapeHtml(conflict.request || "記録なし")}</p></div>
      <div class="conflict-row"><span>制約・競合証拠</span><p>${escapeHtml(conflict.constraint || "記録なし")}</p></div>
      <div class="conflict-row"><span>解決結果</span><p>${escapeHtml(conflict.resolution || "確認が必要です。")}</p></div>
      ${asArray(conflict.card_ids).length ? `<div class="conflict-cards">関連カード: ${escapeHtml(conflict.card_ids.join(", "))}</div>` : ""}`;
    root.append(node);
  });
}

function showError(message) {
  $("#error").hidden = false;
  $("#error").textContent = message;
}

function hideError() {
  $("#error").hidden = true;
  $("#error").textContent = "";
}

async function loadState() {
  const raw = await request("/api/state");
  state = {
    ...raw,
    cards: asArray(raw.cards),
    audit: asArray(raw.audit || raw.events),
    current_summary: asArray(raw.current_summary),
  };
  $("#modeText").textContent = state.live_gpt_enabled ? "GPT-5.6 live mode" : "Deterministic demo mode";
  $("#modelText").textContent = state.live_gpt_enabled ? state.model_default : "API keyなしでも三デモは動作します";
  renderState();
}

function renderQueryResponse(body) {
  const resolution = body.resolution || body;
  const selected = asArray(resolution.selected || resolution.decision_packet?.selected_cards);
  const suppressed = asArray(resolution.suppressed || resolution.decision_packet?.suppressed_cards);
  const conflicts = asArray(resolution.conflicts || resolution.decision_packet?.conflicts);
  const language = body.language || resolution.deterministic || {};
  const outcome = normalizeOutcome(resolution);
  $("#result").hidden = false;
  renderOutcome(outcome, selected);
  $("#answerCard").hidden = outcome.stopped;
  if (!outcome.stopped) {
    $("#answer").textContent = language.answer || resolution.deterministic?.answer;
    $("#reason").textContent = language.reference_reason || resolution.deterministic?.reference_reason;
    $("#answerMode").textContent = language.model || (language.mode?.includes("gpt") ? "GPT-5.6" : "deterministic demo");
  }
  renderEntries($("#selected"), selected, "selected");
  renderEntries($("#suppressed"), suppressed, "suppressed");
  renderConflicts(conflicts, outcome);
}

async function runQuery() {
  const query = $("#query").value.trim();
  if (!query) return showError("質問を入力してください。");
  hideError();
  $("#run").disabled = true;
  $("#run").textContent = "解決中…";
  try {
    renderQueryResponse(await request("/api/query", { method: "POST", body: JSON.stringify({ query }) }));
  } catch (error) {
    showError(error.message);
  } finally {
    $("#run").disabled = false;
    $("#run").textContent = "想起する";
  }
}

function openCorrectionDialog(entry, operationSpec) {
  const operation = canonicalOperation(operationSpec.operation);
  const info = OPERATION_INFO[operation] || { label: operation, description: "訂正を記録します。", preview: entry.card.status };
  pendingCorrection = { entry, operation };
  $("#correctionTitle").textContent = `${operationSpec.label || info.label} — ${entry.card.subject}`;
  $("#correctionDescription").textContent = operationSpec.description || info.description;
  $("#correctionPreview").textContent = operationSpec.preview || info.preview;
  $("#correctionReason").value = "";
  $("#correctionError").hidden = true;
  $("#confirmCorrection").textContent = operation === "re-adopt" ? "再採用を確定し、履歴に記録" : "履歴に記録して実行";
  const dialog = $("#correctionDialog");
  dialog.classList.toggle("is-commit", operation === "re-adopt");
  dialog.showModal();
  $("#correctionReason").focus();
}

function closeCorrectionDialog() {
  if ($("#correctionDialog").open) $("#correctionDialog").close();
  pendingCorrection = null;
}

$("#correctionForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!pendingCorrection) return;
  const reason = $("#correctionReason").value.trim();
  if (!reason) return $("#correctionReason").reportValidity();
  $("#confirmCorrection").disabled = true;
  $("#cancelCorrection").disabled = true;
  try {
    await request("/api/correct", {
      method: "POST",
      body: JSON.stringify({
        cardId: pendingCorrection.entry.card.card_id,
        operation: pendingCorrection.operation,
        reason,
      }),
    });
    closeCorrectionDialog();
    await loadState();
    if ($("#query").value.trim()) await runQuery();
  } catch (error) {
    $("#correctionError").hidden = false;
    $("#correctionError").textContent = error.message;
  } finally {
    $("#confirmCorrection").disabled = false;
    $("#cancelCorrection").disabled = false;
  }
});

$("#cancelCorrection").addEventListener("click", closeCorrectionDialog);
$("#run").addEventListener("click", runQuery);
$("#query").addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") runQuery();
});
document.querySelectorAll(".demo").forEach((button) => button.addEventListener("click", () => {
  $("#query").value = button.dataset.query;
  runQuery();
}));
$("#resetView").addEventListener("click", () => {
  $("#query").value = "";
  $("#result").hidden = true;
  hideError();
});

loadState().catch((error) => showError(error.message));
