import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryEngine, EngineTransitionError } from "./engine.js";
import { JsonlEventLog } from "./event-log.js";
import { generateWithGPT } from "./gpt.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const defaultPublicDir = join(root, "public");
const datasetPath = join(root, "data", "memory_cards.json");
const defaultEventPath = join(root, "data", "runtime", "events.jsonl");
const MAX_BODY_BYTES = 64 * 1024;
const MAX_QUERY_CHARS = 4_000;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }
}
const sendJson = (res, status, body) => {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(JSON.stringify(body));
};

const parseBody = async (req) => {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) {
      throw new HttpError(413, "payload_too_large", `Request bodies are limited to ${MAX_BODY_BYTES} bytes.`);
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("body must be an object");
    }
    return parsed;
  } catch {
    throw new HttpError(400, "invalid_json", "Request body must be a valid JSON object.");
  }
};

const serveStatic = async (pathname, res, publicDir) => {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw new HttpError(400, "invalid_path", "Invalid URL path.");
  }
  const relativePath = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const filePath = resolve(publicDir, relativePath);
  const withinPublic = filePath === resolve(publicDir) || filePath.startsWith(`${resolve(publicDir)}${sep}`);
  if (!withinPublic || relative(publicDir, filePath).startsWith("..")) {
    throw new HttpError(400, "invalid_path", "Invalid URL path.");
  }
  const data = await readFile(filePath);
  res.writeHead(200, {
    "content-type": MIME[extname(filePath)] || "application/octet-stream",
    "x-content-type-options": "nosniff",
  });
  res.end(data);
};

const publicError = (error) => {
  if (error instanceof HttpError) return { status: error.status, code: error.code, message: error.message };
  if (error instanceof EngineTransitionError) return { status: 400, code: error.code, message: error.message };
  if (error?.code === "ENOENT") return { status: 404, code: "not_found", message: "Resource not found." };
  return { status: 500, code: "internal_error", message: "The request could not be completed." };
};

export async function createDefaultEngine({ eventPath = process.env.SOKI_EVENT_LOG || defaultEventPath } = {}) {
  const dataset = JSON.parse(await readFile(datasetPath, "utf8"));
  return new MemoryEngine(dataset, { eventLog: new JsonlEventLog(eventPath) });
}

export function createSokiServer({
  engine,
  generate = generateWithGPT,
  publicDir = defaultPublicDir,
} = {}) {
  if (!engine) throw new TypeError("createSokiServer requires a MemoryEngine instance.");

  return http.createServer(async (req, res) => {
    try {
      const host = req.headers.host || "127.0.0.1";
      const url = new URL(req.url || "/", `http://${host}`);

      if (req.method === "GET" && url.pathname === "/api/state") {
        return sendJson(res, 200, {
          ...engine.publicState(),
          live_gpt_enabled: Boolean(process.env.OPENAI_API_KEY),
        });
      }

      if (req.method === "POST" && url.pathname === "/api/query") {
        const { query } = await parseBody(req);
        if (typeof query !== "string" || !query.trim()) {
          throw new HttpError(400, "query_required", "query is required");
        }
        if (query.length > MAX_QUERY_CHARS) {
          throw new HttpError(413, "query_too_long", `query is limited to ${MAX_QUERY_CHARS} characters`);
        }
        const resolution = engine.resolve(query.trim());
        const language = await generate(resolution);
        return sendJson(res, 200, { resolution, language });
      }

      if (req.method === "POST" && url.pathname === "/api/correct") {
        const body = await parseBody(req);
        const result = engine.applyCorrection(body);
        return sendJson(res, 200, result);
      }

      if (url.pathname.startsWith("/api/")) {
        return sendJson(res, 404, { error: "not_found", message: "API route not found." });
      }
      if (req.method === "GET" || req.method === "HEAD") {
        return await serveStatic(url.pathname, res, publicDir);
      }
      return sendJson(res, 404, { error: "not_found", message: "Route not found." });
    } catch (error) {
      const exposed = publicError(error);
      if (exposed.status >= 500) {
        console.error("Soki request failed", {
          name: error?.name,
          code: error?.code,
          status: error?.status,
        });
      }
      return sendJson(res, exposed.status, { error: exposed.code, message: exposed.message });
    }
  });
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : null;
const isMainModule = invokedPath === fileURLToPath(import.meta.url);

if (isMainModule) {
  const engine = await createDefaultEngine();
  const server = createSokiServer({ engine });
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || "127.0.0.1";
  server.listen(port, host, () => {
    console.log(`Soki running at http://${host}:${port}`);
    console.log(process.env.OPENAI_API_KEY
      ? `GPT mode: ${process.env.OPENAI_MODEL || "gpt-5.6-terra"}`
      : "GPT mode: deterministic demo (no API key)");
  });
}
