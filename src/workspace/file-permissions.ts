import { basename } from "node:path";
import { loadSettings } from "../config/settings.js";

const blockedNames = new Set([
  ".env",
  ".env.local",
  ".env.production",
  ".env.development",
  ".npmrc",
  "id_rsa",
  "id_ed25519"
]);

const allowedExtensions = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".json",
  ".css",
  ".scss",
  ".html",
  ".md",
  ".py",
  ".java",
  ".sql",
  ".yml",
  ".yaml",
  ".vue",
  ".svelte"
]);

// Limite por arquivo para leitura e edição (MAX_FILE_BYTES no .env; padrão 100 KB).
export function maxFileBytes(): number {
  return loadSettings().maxFileBytes;
}

export function isSensitiveFile(filePath: string): boolean {
  const name = basename(filePath).toLowerCase();
  return blockedNames.has(name) || name.startsWith(".env.");
}

export function isAllowedExtension(filePath: string): boolean {
  const name = basename(filePath).toLowerCase();
  const extension = name.slice(name.lastIndexOf("."));
  return allowedExtensions.has(extension);
}

export function assertReadableFile(filePath: string): void {
  if (isSensitiveFile(filePath)) {
    throw new Error("Leitura de arquivo sensível bloqueada.");
  }

  if (!isAllowedExtension(filePath)) {
    throw new Error("Tipo de arquivo não permitido nesta versão.");
  }
}

export function assertWritableFile(filePath: string): void {
  if (isSensitiveFile(filePath)) {
    throw new Error("Escrita em arquivo sensível bloqueada.");
  }

  if (!isAllowedExtension(filePath)) {
    throw new Error("Tipo de arquivo não permitido nesta versão.");
  }
}
