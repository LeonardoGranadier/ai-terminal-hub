import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ApprovalDecision } from "../agents/tool-registry.js";
import { providerNames, type ProviderName } from "../config/models.js";
import { LoginLimiter, parseCookies, SESSION_COOKIE, SessionStore, tokenMatches } from "./auth.js";
import type { UploadedImage, WebAgentSession } from "./web-session.js";

// Servidor HTTP do `ai-hub serve`, sem dependências: a página (web/), a API em JSON e os
// eventos ao vivo por Server-Sent Events. Toda rota da API exige o cookie de sessão; os POST
// também exigem o cabeçalho X-AI-Hub (que um site de terceiros não consegue mandar sem a
// permissão de CORS, que nunca é dada) e, quando há Origin, que ela seja a própria página.

// web/ fica na raiz do pacote: dist/server/ e src/server/ estão dois níveis abaixo.
const WEB_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "web");

const ASSETS: Record<string, { file: string; type: string }> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "/app.css": { file: "app.css", type: "text/css; charset=utf-8" },
  "/manifest.webmanifest": { file: "manifest.webmanifest", type: "application/manifest+json" },
  "/icon.svg": { file: "icon.svg", type: "image/svg+xml" }
};

const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
    "manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(self), geolocation=()"
};

const MAX_BODY_BYTES = 256 * 1024;
// Mensagem com imagens: até 5 de 3 MB, que em base64 crescem um terço.
const MAX_MESSAGE_BYTES = 24 * 1024 * 1024;
const HEARTBEAT_MS = 20_000;

export interface ServerOptions {
  session: WebAgentSession;
  token: string;
  // Para os testes: relógio e pasta das páginas.
  now?: () => number;
  webDir?: string;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function send(res: ServerResponse, status: number, body: string, type: string, extra: Record<string, string> = {}): void {
  res.writeHead(status, { ...SECURITY_HEADERS, "Content-Type": type, "Cache-Control": "no-store", ...extra });
  res.end(body);
}

function sendJson(res: ServerResponse, status: number, data: unknown, extra: Record<string, string> = {}): void {
  send(res, status, JSON.stringify(data), "application/json; charset=utf-8", extra);
}

async function readJson(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of req) {
    size += (chunk as Buffer).length;

    if (size > limit) {
      throw new HttpError(413, "Pedido grande demais.");
    }

    chunks.push(chunk as Buffer);
  }

  try {
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as unknown;

    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error();
    }

    return data as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "JSON inválido.");
  }
}

// Atrás do Tailscale Serve ou da Cloudflare, o HTTPS termina no proxy: o cookie só sai com
// Secure quando o pedido chegou por HTTPS.
function isHttps(req: IncomingMessage): boolean {
  return req.headers["x-forwarded-proto"] === "https";
}

function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;

  if (!origin) {
    return true;
  }

  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function parseImages(value: unknown): UploadedImage[] {
  if (value === undefined || value === null) {
    return [];
  }

  if (!Array.isArray(value)) {
    throw new HttpError(400, "Imagens inválidas.");
  }

  return value.map(item => {
    const { name, data } = (item ?? {}) as Record<string, unknown>;

    if (typeof name !== "string" || typeof data !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
      throw new HttpError(400, "Imagens inválidas.");
    }

    return { name: name.slice(0, 120), data };
  });
}

const DECISIONS = new Set<ApprovalDecision>(["approve", "deny", "cancel"]);

export function createHubServer(options: ServerOptions): Server {
  const { session, token } = options;
  const sessions = new SessionStore(options.now);
  const limiter = new LoginLimiter(options.now);
  const webDir = options.webDir ?? WEB_DIR;

  const authenticated = (req: IncomingMessage): boolean => sessions.valid(parseCookies(req.headers.cookie)[SESSION_COOKIE]);

  const handleApi = async (req: IncomingMessage, res: ServerResponse, path: string): Promise<void> => {
    if (req.method === "POST") {
      if (req.headers["x-ai-hub"] !== "1" || !sameOrigin(req)) {
        throw new HttpError(403, "Pedido recusado.");
      }
    }

    if (path === "/api/login" && req.method === "POST") {
      const wait = limiter.lockedFor();

      if (wait > 0) {
        throw new HttpError(429, `Tentativas demais. Tente de novo em ${Math.ceil(wait / 60)} min.`);
      }

      const body = await readJson(req);

      if (typeof body.token !== "string" || !tokenMatches(token, body.token.trim())) {
        limiter.fail();
        throw new HttpError(401, "Token incorreto.");
      }

      limiter.succeed();
      const created = sessions.create();
      const cookie = [
        `${SESSION_COOKIE}=${created.id}`,
        "HttpOnly",
        "SameSite=Strict",
        "Path=/",
        `Max-Age=${created.maxAgeSeconds}`,
        ...(isHttps(req) ? ["Secure"] : [])
      ].join("; ");
      sendJson(res, 200, { ok: true }, { "Set-Cookie": cookie });
      return;
    }

    if (!authenticated(req)) {
      throw new HttpError(401, "Faça login.");
    }

    if (path === "/api/logout" && req.method === "POST") {
      sessions.revoke(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
      sendJson(res, 200, { ok: true }, { "Set-Cookie": `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` });
      return;
    }

    if (path === "/api/state" && req.method === "GET") {
      sendJson(res, 200, { state: session.state(), models: session.models(), skills: session.skills() });
      return;
    }

    if (path === "/api/events" && req.method === "GET") {
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        Connection: "keep-alive",
        // O Nginx e alguns proxies seguram o fluxo sem isto.
        "X-Accel-Buffering": "no"
      });

      const write = (data: unknown): void => {
        res.write(`data: ${JSON.stringify(data)}\n\n`);
      };

      // Quem (re)conecta recebe a conversa inteira desde o começo.
      write({ type: "reset" });
      write({ type: "state", state: session.state() });

      for (const event of session.history()) {
        write(event);
      }

      const unsubscribe = session.subscribe(write);
      const heartbeat = setInterval(() => res.write(": ping\n\n"), HEARTBEAT_MS);
      req.on("close", () => {
        clearInterval(heartbeat);
        unsubscribe();
      });
      return;
    }

    if (req.method !== "POST") {
      throw new HttpError(404, "Não encontrado.");
    }

    const body = await readJson(req, path === "/api/message" ? MAX_MESSAGE_BYTES : MAX_BODY_BYTES);

    if (path === "/api/message") {
      session.submit(typeof body.text === "string" ? body.text : "", {
        ...(typeof body.skill === "string" && body.skill ? { skill: body.skill } : {}),
        images: parseImages(body.images)
      });
      sendJson(res, 200, { ok: true });
      return;
    }

    if (path === "/api/approval") {
      const decision = body.decision as ApprovalDecision;

      if (typeof body.id !== "string" || !DECISIONS.has(decision)) {
        throw new HttpError(400, "Aprovação inválida.");
      }

      if (!session.resolveApproval(body.id, decision)) {
        throw new HttpError(409, "Essa aprovação já foi respondida.");
      }

      sendJson(res, 200, { ok: true });
      return;
    }

    if (path === "/api/cancel") {
      sendJson(res, 200, { ok: session.cancel() });
      return;
    }

    if (path === "/api/new") {
      session.newConversation();
      sendJson(res, 200, { ok: true });
      return;
    }

    if (path === "/api/model") {
      const provider = body.provider as ProviderName;

      if (!providerNames.includes(provider) || typeof body.model !== "string") {
        throw new HttpError(400, "Modelo inválido.");
      }

      session.setModel(provider, body.model);
      sendJson(res, 200, { ok: true });
      return;
    }

    throw new HttpError(404, "Não encontrado.");
  };

  return createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;

    if (path.startsWith("/api/")) {
      handleApi(req, res, path).catch((error: unknown) => {
        if (res.headersSent) {
          res.end();
          return;
        }

        // Erros de uso (tarefa em andamento, modelo inválido) vêm da sessão como Error simples.
        const status = error instanceof HttpError ? error.status : 400;
        sendJson(res, status, { error: error instanceof Error ? error.message : String(error) });
      });
      return;
    }

    const asset = ASSETS[path];

    if (!asset || req.method !== "GET") {
      send(res, 404, "Não encontrado.", "text/plain; charset=utf-8");
      return;
    }

    try {
      send(res, 200, readFileSync(join(webDir, asset.file), "utf8"), asset.type);
    } catch {
      send(res, 500, "Página não encontrada na instalação.", "text/plain; charset=utf-8");
    }
  });
}
