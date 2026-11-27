import { randomBytes, timingSafeEqual, createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appHome, PRIVATE_DIR } from "../config/paths.js";

// Login do `ai-hub serve`: um token longo e aleatório, guardado só na máquina (serve-token, com
// acesso só para o usuário). Quem acerta o token ganha um cookie de sessão HttpOnly e
// SameSite=Strict. Tentativas erradas demais travam o login por um tempo, para ninguém
// adivinhar o token na força bruta.

export function tokenPath(): string {
  return join(appHome(), "serve-token");
}

// Lê o token guardado ou cria um novo (32 bytes aleatórios). AI_HUB_SERVE_TOKEN tem prioridade.
export function loadServeToken(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.AI_HUB_SERVE_TOKEN?.trim();

  if (fromEnv) {
    if (fromEnv.length < 24) {
      throw new Error("AI_HUB_SERVE_TOKEN precisa ter pelo menos 24 caracteres.");
    }

    return fromEnv;
  }

  try {
    const saved = readFileSync(tokenPath(), "utf8").trim();

    if (saved.length >= 24) {
      return saved;
    }
  } catch {
    // Ainda não existe: cria abaixo.
  }

  return rotateServeToken();
}

// Gera um token novo e invalida o anterior (os cookies em memória caem ao reiniciar o servidor).
export function rotateServeToken(): string {
  const token = randomBytes(32).toString("base64url");
  mkdirSync(dirname(tokenPath()), { recursive: true, mode: PRIVATE_DIR });
  writeFileSync(tokenPath(), `${token}\n`, { mode: 0o600 });
  return token;
}

// Comparação em tempo constante (pelo hash, para os tamanhos sempre baterem).
export function tokenMatches(expected: string, given: string): boolean {
  const a = createHash("sha256").update(expected).digest();
  const b = createHash("sha256").update(given).digest();
  return timingSafeEqual(a, b);
}

export const SESSION_COOKIE = "ai_hub_session";
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;

export class SessionStore {
  private readonly sessions = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  create(): { id: string; maxAgeSeconds: number } {
    const id = randomBytes(32).toString("base64url");
    this.sessions.set(id, this.now() + SESSION_MS);
    return { id, maxAgeSeconds: SESSION_MS / 1000 };
  }

  valid(id: string | undefined): boolean {
    if (!id) {
      return false;
    }

    const expires = this.sessions.get(id);

    if (expires === undefined) {
      return false;
    }

    if (expires < this.now()) {
      this.sessions.delete(id);
      return false;
    }

    return true;
  }

  revoke(id: string | undefined): void {
    if (id) {
      this.sessions.delete(id);
    }
  }
}

// Trava global (não por IP: atrás do Tailscale ou da Cloudflare o IP de origem não é confiável):
// a partir de MAX_FAILURES erros numa janela, o login fica fechado até a janela passar.
const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60 * 1000;

export class LoginLimiter {
  private failures: number[] = [];

  constructor(private readonly now: () => number = Date.now) {}

  private recent(): number[] {
    const since = this.now() - WINDOW_MS;
    this.failures = this.failures.filter(time => time > since);
    return this.failures;
  }

  // Segundos até poder tentar de novo, ou 0 se pode.
  lockedFor(): number {
    const recent = this.recent();

    if (recent.length < MAX_FAILURES) {
      return 0;
    }

    return Math.ceil((recent[0] + WINDOW_MS - this.now()) / 1000);
  }

  fail(): void {
    this.failures.push(this.now());
  }

  succeed(): void {
    this.failures = [];
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};

  for (const part of (header ?? "").split(";")) {
    const index = part.indexOf("=");

    if (index > 0) {
      cookies[part.slice(0, index).trim()] = part.slice(index + 1).trim();
    }
  }

  return cookies;
}
