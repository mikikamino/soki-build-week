import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";

const clone = (value) => JSON.parse(JSON.stringify(value));
const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

export class EventLogError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "EventLogError";
    this.code = code;
    this.details = details;
  }
}

export function validateEvent(input) {
  if (!isObject(input)) throw new EventLogError("invalid_event", "Event must be an object.");
  const event = clone(input);
  for (const field of ["event_id", "timestamp", "operation", "target_card"]) {
    if (typeof event[field] !== "string" || !event[field].trim()) {
      throw new EventLogError("invalid_event", `Event field ${field} must be a non-empty string.`);
    }
  }
  if (Number.isNaN(Date.parse(event.timestamp))) {
    throw new EventLogError("invalid_event", "Event timestamp must be an ISO-compatible date string.");
  }
  if (!Array.isArray(event.affected_cards) || event.affected_cards.length === 0) {
    throw new EventLogError("invalid_event", "Event affected_cards must be a non-empty array.");
  }
  if (new Set(event.affected_cards).size !== event.affected_cards.length) {
    throw new EventLogError("invalid_event", "Event affected_cards must not contain duplicates.");
  }
  if (!event.affected_cards.every((cardId) => typeof cardId === "string" && cardId.trim())) {
    throw new EventLogError("invalid_event", "Every affected card ID must be a non-empty string.");
  }
  if (!isObject(event.before) || !isObject(event.after)) {
    throw new EventLogError("invalid_event", "Event before and after fields must be state maps.");
  }
  for (const cardId of event.affected_cards) {
    for (const phase of ["before", "after"]) {
      const snapshot = event[phase][cardId];
      if (!isObject(snapshot)) {
        throw new EventLogError("invalid_event", `Event ${phase}.${cardId} must be a state snapshot.`);
      }
      if (typeof snapshot.status !== "string" || !snapshot.status.trim()) {
        throw new EventLogError("invalid_event", `Event ${phase}.${cardId}.status must be a string.`);
      }
      if (!isObject(snapshot.validity) || typeof snapshot.validity.is_current !== "boolean") {
        throw new EventLogError(
          "invalid_event",
          `Event ${phase}.${cardId}.validity.is_current must be a boolean.`,
        );
      }
      if (typeof snapshot.excluded_from_retrieval !== "boolean") {
        throw new EventLogError(
          "invalid_event",
          `Event ${phase}.${cardId}.excluded_from_retrieval must be a boolean.`,
        );
      }
    }
  }
  const beforeKeys = Object.keys(event.before).sort();
  const afterKeys = Object.keys(event.after).sort();
  const affected = [...event.affected_cards].sort();
  if (JSON.stringify(beforeKeys) !== JSON.stringify(affected) || JSON.stringify(afterKeys) !== JSON.stringify(affected)) {
    throw new EventLogError("invalid_event", "before/after map keys must exactly match affected_cards.");
  }
  if (typeof event.reason !== "string") {
    throw new EventLogError("invalid_event", "Event reason must be a string.");
  }
  if (typeof event.current_truth_changed !== "boolean") {
    throw new EventLogError("invalid_event", "Event current_truth_changed must be a boolean.");
  }
  return event;
}

export class InMemoryEventLog {
  #events;

  constructor(initial = []) {
    if (!Array.isArray(initial)) throw new EventLogError("invalid_log", "Initial events must be an array.");
    this.#events = [];
    for (const event of initial) this.append(event);
  }

  readAll() {
    return clone(this.#events);
  }

  append(input) {
    const event = validateEvent(input);
    if (this.#events.some((existing) => existing.event_id === event.event_id)) {
      throw new EventLogError("duplicate_event", `Duplicate event_id ${event.event_id}.`);
    }
    this.#events.push(clone(event));
    return clone(event);
  }
}

export class JsonlEventLog {
  constructor(filePath) {
    if (typeof filePath !== "string" || !filePath.trim()) {
      throw new EventLogError("invalid_path", "A JSONL event-log path is required.");
    }
    this.filePath = resolve(filePath);
  }

  readAll() {
    if (!existsSync(this.filePath)) return [];
    const raw = readFileSync(this.filePath, "utf8");
    const events = [];
    const eventIds = new Set();
    raw.split(/\r?\n/).forEach((line, index) => {
      if (!line.trim()) return;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch (error) {
        throw new EventLogError(
          "malformed_jsonl",
          `Cannot parse event log ${this.filePath} at line ${index + 1}.`,
          { line: index + 1, cause: error.message },
        );
      }
      let event;
      try {
        event = validateEvent(parsed);
      } catch (error) {
        throw new EventLogError(
          "malformed_event",
          `Invalid event in ${this.filePath} at line ${index + 1}: ${error.message}`,
          { line: index + 1, cause: error.code },
        );
      }
      if (eventIds.has(event.event_id)) {
        throw new EventLogError(
          "duplicate_event",
          `Duplicate event_id ${event.event_id} in ${this.filePath} at line ${index + 1}.`,
          { line: index + 1 },
        );
      }
      eventIds.add(event.event_id);
      events.push(event);
    });
    return clone(events);
  }

  append(input) {
    const event = validateEvent(input);
    if (this.readAll().some((existing) => existing.event_id === event.event_id)) {
      throw new EventLogError("duplicate_event", `Duplicate event_id ${event.event_id}.`);
    }
    mkdirSync(dirname(this.filePath), { recursive: true });
    appendFileSync(this.filePath, `${JSON.stringify(event)}\n`, { encoding: "utf8", flag: "a" });
    return clone(event);
  }
}

