import { basename } from "node:path";
import { loadSettings } from "../config/settings.js";
import { isFreeMode } from "../config/permissions.js";

const blockedNames = new Set([
  ".env",
  ".env.local",
  ".env.production",
  ".env.development",
  ".envrc",
  ".npmrc",
  ".git-credentials",
  ".netrc",
  ".pgpass",
  ".htpasswd",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "id_dsa",
  "credentials",
  "credentials.json"
]);

// Arquivos de credenciais pelo formato do nome (secrets.yml, service-account-x.json, chave.pem).
const blockedPatterns = [
  /^secrets?\.(json|ya?ml|toml|ini|env|txt)$/,
  /^(service[-_]?account|client[-_]?secret).*\.json$/,
  /\.(pem|key|p12|pfx|jks|keystore)$/
];

// Pastas de login das nuvens e de chaves. Com o ai-hub aberto na pasta pessoal, o cache do
// SSO da AWS (.aws/sso/cache/*.json) e o login do Google (.config/gcloud/*.json) seriam .json
// comuns, com tokens dentro.
const blockedDirs = new Set([".aws", ".azure", ".ssh", ".gnupg", ".kube"]);

function inBlockedDir(filePath: string): boolean {
  const segments = filePath.split(/[\\/]+/).map(segment => segment.toLowerCase().replace(/[. ]+$/, ""));

  return segments.some((segment, index) =>
    blockedDirs.has(segment) || (segment === "gcloud" && [".config", "roaming"].includes(segments[index - 1]))
  );
}

const sensitiveGlobs = [
  ".env", ".env.*", ".envrc", ".npmrc", ".git-credentials", ".netrc", ".pgpass", ".htpasswd",
  "id_rsa", "id_ed25519", "id_ecdsa", "id_dsa", "credentials", "credentials.json",
  "secret.*", "secrets.*", "service*account*.json", "client*secret*.json",
  "*.pem", "*.key", "*.p12", "*.pfx", "*.jks", "*.keystore",
  ".aws/**", ".azure/**", ".ssh/**", ".gnupg/**", ".kube/**", ".config/gcloud/**"
];

// Mesmos arquivos como pathspecs de exclusão do git, para que diffs e logs não mostrem
// o conteúdo de um segredo que já foi commitado.
export const SENSITIVE_PATHSPECS = sensitiveGlobs.map(glob => `:(exclude,glob,icase)**/${glob}`);

// Os mesmos padrões para listar (só os nomes) os arquivos sensíveis versionados.
export const SENSITIVE_MATCH_PATHSPECS = sensitiveGlobs.map(glob => `:(glob,icase)**/${glob}`);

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
  ".txt",
  ".csv",
  ".xml",
  ".py",
  ".java",
  ".sql",
  ".yml",
  ".yaml",
  ".vue",
  ".svelte"
]);

// Imagens que o agente envia ao modelo (só leitura). GIF fica de fora: o Gemini não aceita.
const imageExtensions = new Set([".png", ".jpg", ".jpeg", ".webp"]);

// Formatos binários que a CLI lê (nunca grava/edita): só leitura.
const readableBinaryExtensions = new Set([".pdf", ...imageExtensions]);

export function isPdf(filePath: string): boolean {
  return basename(filePath).toLowerCase().endsWith(".pdf");
}

export function isImage(filePath: string): boolean {
  const name = basename(filePath).toLowerCase();
  return imageExtensions.has(name.slice(name.lastIndexOf(".")));
}

// Limite por arquivo para leitura e edição (MAX_FILE_BYTES no .env; padrão 100 KB).
export function maxFileBytes(): number {
  return loadSettings().maxFileBytes;
}

export function isSensitiveFile(filePath: string): boolean {
  // Pontos e espaços no fim são ignorados pelo Windows: "id_rsa." abre "id_rsa".
  const name = basename(filePath).toLowerCase().replace(/[. ]+$/, "");
  return blockedNames.has(name) || name.startsWith(".env.") || blockedPatterns.some(pattern => pattern.test(name)) ||
    inBlockedDir(filePath);
}

export function isAllowedExtension(filePath: string): boolean {
  const name = basename(filePath).toLowerCase();
  const extension = name.slice(name.lastIndexOf("."));
  return allowedExtensions.has(extension);
}

// No modo livre (/permissions livre), qualquer arquivo pode ser lido e gravado, inclusive os sensíveis.
export function assertReadableFile(filePath: string): void {
  if (isFreeMode()) {
    return;
  }

  if (isSensitiveFile(filePath)) {
    throw new Error("Leitura de arquivo sensível bloqueada.");
  }

  const name = basename(filePath).toLowerCase();
  const extension = name.slice(name.lastIndexOf("."));

  if (!isAllowedExtension(filePath) && !readableBinaryExtensions.has(extension)) {
    throw new Error("Tipo de arquivo não permitido nesta versão.");
  }
}

export function assertWritableFile(filePath: string): void {
  if (isFreeMode()) {
    return;
  }

  if (isSensitiveFile(filePath)) {
    throw new Error("Escrita em arquivo sensível bloqueada.");
  }

  if (!isAllowedExtension(filePath)) {
    throw new Error("Tipo de arquivo não permitido nesta versão.");
  }
}
