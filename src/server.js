import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryEngine } from "./engine.js";
import { generateWithGPT } from "./gpt.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const publicDir = join(root, "public");
const dataset = JSON.parse(await readFile(join(root, "data", "memory_cards.json"), "utf8"));
const engine = new MemoryEngine(dataset);
const port = Number(process.env.PORT || 3000);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

const sendJson = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};

const parseBody = async (req) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
};

const serveStatic = async (pathname, res) => {
  const relative = pathname === "/" ? "index.html" : pathname.slice(1);
  const safe = normalize(relative).replace(/^(\.\.(\/|\\|$))+/, "");
  const filePath = join(publicDir, safe);
  if (!filePath.startsWith(publicDir)) throw new Error("Invalid path");
  const data = await readFile(filePath);
  res.writeHead(200, { "content-type": MIME[extname(filePath)] || "application/octet-stream" });
  res.end(data);
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);

    if (req.method === "GET" && url.pathname === "/api/state") {
      return sendJson(res, 200, {
        ...engine.publicState(),
        live_gpt_enabled: Boolean(process.env.OPENAI_API_KEY),
      });
    }

    if (req.method === "POST" && url.pathname === "/api/query") {
      const { query } = await parseBody(req);
      if (!query || typeof query !== "string") return sendJson(res, 400, { error: "query is required" });
      const resolution = engine.resolve(query);
      const language = await generateWithGPT(resolution);
      return sendJson(res, 200, { resolution, language });
    }

    if (req.method === "POST" && url.pathname === "/api/correct") {
      const body = await parseBody(req);
      const result = engine.applyCorrection(body);
      return sendJson(res, 200, result);
    }

    if (req.method === "GET") return await serveStatic(url.pathname, res);
    sendJson(res, 404, { error: "not found" });
  } catch (error) {
    const status = error.code === "ENOENT" ? 404 : 500;
    sendJson(res, status, { error: error.message });
  }
});

server.listen(port, () => {
  console.log(`Soki running at http://localhost:${port}`);
  console.log(process.env.OPENAI_API_KEY ? `GPT mode: ${process.env.OPENAI_MODEL || "gpt-5.6-terra"}` : "GPT mode: deterministic demo (no API key)");
});
