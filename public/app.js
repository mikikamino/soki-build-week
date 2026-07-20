const $ = (selector) => document.querySelector(selector);
const STATUS_LABEL = {
  current: "現行",
  warning: "警告",
  rejected: "棄却済み",
  superseded: "失効済み",
  candidate: "候補",
  candidate_reopened: "再検討中",
};
let state = null;

async function request(path, options = {}) {
  const response = await fetch(path, {
    headers: { "content-type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || `Request failed: ${response.status}`);
  return body;
}

function statusClass(status) {
  return `status-${status}`;
}

function getCard(id) {
  return state?.cards.find((card) => card.card_id === id);
}

function renderState() {
  const regular = getCard("MM-PRICE-REG-CURRENT");
  const special = getCard("MM-PRICE-SPECIAL-CURRENT");
  const principle = getCard("SHIKORI-PRINCIPLE-POETIC-NOVEL");
  const veil = getCard("SHIKORI-END-VEIL");
  const boat = getCard("SHIKORI-END-BOAT");

  $("#state").innerHTML = [
    ["通常版価格", `${regular?.content?.amount_jpy?.toLocaleString("ja-JP") || "—"}円 / ${STATUS_LABEL[regular?.status] || regular?.status}`],
    ["特装版価格", `${special?.content?.amount_jpy?.toLocaleString("ja-JP") || "—"}円 / ${STATUS_LABEL[special?.status] || special?.status}`],
    ["『痼』上位原則", principle?.content?.statement || "—"],
    ["女篇末尾", `ヴェール / ${STATUS_LABEL[veil?.status] || veil?.status}`],
    ["舟案", STATUS_LABEL[boat?.status] || boat?.status],
  ].map(([title, value]) => `<div class="state-item"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(value)}</span></div>`).join("");

  $("#audit").classList.toggle("empty", !state.audit.length);
  $("#audit").innerHTML = state.audit.length
    ? state.audit.map((item) => `<div class="audit-entry"><strong>${escapeHtml(item.target_card)}</strong><br>${escapeHtml(item.operation)}<br>${escapeHtml(item.timestamp)}</div>`).join("")
    : "まだ訂正操作はありません。";
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;",
  })[char]);
}

function correctionButton(label, cardId, operation) {
  const button = document.createElement("button");
  button.className = "action";
  button.type = "button";
  button.textContent = label;
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      await request("/api/correct", {
        method: "POST",
        body: JSON.stringify({ cardId, operation, reason: `UI operation: ${label}` }),
      });
      await loadState();
      await runQuery();
    } catch (error) {
      showError(error.message);
    } finally {
      button.disabled = false;
    }
  });
  return button;
}

function renderMemoryCard(entry, allowActions = true) {
  const node = $("#cardTemplate").content.firstElementChild.cloneNode(true);
  const { card, why } = entry;
  const status = node.querySelector(".status");
  status.textContent = STATUS_LABEL[card.status] || card.status;
  status.classList.add(statusClass(card.status));
  node.querySelector(".subject").textContent = card.subject;
  node.querySelector(".card-id").textContent = card.card_id;
  node.querySelector(".why").textContent = why;
  node.querySelector(".content").textContent = JSON.stringify(card.content, null, 2);

  const actions = node.querySelector(".actions");
  if (allowActions) {
    actions.append(
      correctionButton("この参照は違う", card.card_id, "mark_irrelevant"),
      correctionButton("この情報は古い", card.card_id, "mark_stale"),
    );
    if (card.status === "rejected") actions.append(correctionButton("この判断を開き直す", card.card_id, "reopen"));
    if (card.status === "candidate_reopened") actions.append(correctionButton("棄却状態へ戻す", card.card_id, "restore_rejected"));
  }
  return node;
}

function renderEntries(root, entries, allowActions = true) {
  root.innerHTML = "";
  if (!entries.length) {
    root.innerHTML = '<div class="empty">該当なし</div>';
    return;
  }
  entries.forEach((entry) => root.append(renderMemoryCard(entry, allowActions)));
}

function renderConflicts(conflicts) {
  const root = $("#conflicts");
  root.innerHTML = conflicts.length
    ? conflicts.map((item) => `<div class="conflict"><strong>${escapeHtml(item.type)}</strong>${escapeHtml(item.resolution)}</div>`).join("")
    : '<div class="empty">競合なし</div>';
}

function showError(message) {
  $("#error").hidden = false;
  $("#error").textContent = message;
}

async function loadState() {
  state = await request("/api/state");
  $("#modeText").textContent = state.live_gpt_enabled ? "GPT-5.6 live mode" : "Deterministic demo mode";
  $("#modelText").textContent = state.live_gpt_enabled ? state.model_default : "API keyなしでも三デモは動作します";
  renderState();
}

async function runQuery() {
  const query = $("#query").value.trim();
  if (!query) return showError("質問を入力してください。");
  $("#error").hidden = true;
  $("#run").disabled = true;
  $("#run").textContent = "解決中…";
  try {
    const body = await request("/api/query", { method: "POST", body: JSON.stringify({ query }) });
    $("#result").hidden = false;
    $("#answer").textContent = body.language.answer;
    $("#reason").textContent = body.language.reference_reason;
    $("#answerMode").textContent = body.language.mode === "gpt-5.6" ? body.language.model : "deterministic demo";
    renderEntries($("#selected"), body.resolution.selected, true);
    renderEntries($("#suppressed"), body.resolution.suppressed, false);
    renderConflicts(body.resolution.conflicts);
  } catch (error) {
    showError(error.message);
  } finally {
    $("#run").disabled = false;
    $("#run").textContent = "想起する";
  }
}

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
  $("#error").hidden = true;
});

loadState().catch((error) => showError(error.message));
