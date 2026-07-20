import OpenAI from "openai";

const compactCard = ({ card, why }) => ({
  card_id: card.card_id,
  subject: card.subject,
  status: card.status,
  priority: card.priority,
  content: card.content,
  relations: card.relations,
  why_selected: why,
});

export async function generateWithGPT(resolution) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return {
      mode: "deterministic-demo",
      model: null,
      ...resolution.deterministic,
    };
  }

  const model = process.env.OPENAI_MODEL || "gpt-5.6-terra";
  const client = new OpenAI({ apiKey });

  const system = `You are the language layer for Soki, a decision-aware memory system.
The deterministic engine has already selected and suppressed memory cards.
You must not override card status, supersession, rejection, or priority.
Use CURRENT cards for current claims. Use REJECTED and SUPERSEDED cards only to explain history or warnings.
If a rejected item is candidate_reopened, say that it is under reconsideration but do not present it as current.
Answer in the same language as the user. Be direct and concise.
Return two labeled sections exactly:
ANSWER:
REFERENCE REASON:`;

  const payload = {
    user_query: resolution.query,
    intent: resolution.intent,
    selected_cards: resolution.selected.map(compactCard),
    suppressed_cards: resolution.suppressed.map(compactCard),
    detected_conflicts: resolution.conflicts,
    deterministic_baseline: resolution.deterministic,
  };

  const response = await client.responses.create({
    model,
    reasoning: { effort: "low" },
    store: false,
    input: [
      { role: "system", content: system },
      { role: "user", content: JSON.stringify(payload, null, 2) },
    ],
  });

  const text = response.output_text || "";
  const marker = "REFERENCE REASON:";
  const [answerPart, reasonPart = ""] = text.split(marker);
  const answer = answerPart.replace(/^\s*ANSWER:\s*/i, "").trim();
  const reference_reason = reasonPart.trim();

  return {
    mode: "gpt-5.6",
    model,
    answer: answer || resolution.deterministic.answer,
    reference_reason: reference_reason || resolution.deterministic.reference_reason,
    response_id: response.id,
  };
}
