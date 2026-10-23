import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";

// Onde o AI Terminal Hub guarda as coisas do usuário.
//
// O .env e o banco ficam numa pasta do usuário, não na pasta de instalação: instalado com
// `npm install -g`, o pacote fica dentro do node_modules global, que pode exigir administrador
// e é substituído a cada atualização (levaria junto o histórico e o registro do /undo).

// Conversas, chaves e cópias para o /undo: pasta só do dono (sem efeito no Windows).
export const PRIVATE_DIR = 0o700;

// Pasta de instalação (a raiz com dist/ ou src/).
export const installRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// Versão instalada (do package.json), para o registro de auditoria.
export function appVersion(): string {
  try {
    return String(JSON.parse(readFileSync(join(installRoot, "package.json"), "utf8")).version ?? "desconhecida");
  } catch {
    return "desconhecida";
  }
}

// Versões antigas guardavam .env e banco aqui; continuam sendo lidos como alternativa.
export const legacyEnvPath = join(installRoot, ".env");
export const legacyDbPath = join(installRoot, "data", "ai-hub.db");

// AI_HUB_HOME, ou a pasta de configuração de cada sistema.
export function appHome(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home = homedir()
): string {
  if (env.AI_HUB_HOME) {
    return resolve(env.AI_HUB_HOME);
  }

  // Separador do sistema pedido, não do atual (os testes cobrem os três em qualquer máquina).
  if (platform === "win32") {
    return win32.join(env.APPDATA || win32.join(home, "AppData", "Roaming"), "ai-hub");
  }

  if (platform === "darwin") {
    return posix.join(home, "Library", "Application Support", "ai-hub");
  }

  return posix.join(env.XDG_CONFIG_HOME || posix.join(home, ".config"), "ai-hub");
}

export function userEnvPath(): string {
  return join(appHome(), ".env");
}

// Primeira execução: cria o .env do usuário a partir do exemplo, só com as chaves vazias.
// Devolve o caminho criado, ou null se já havia configuração.
export function ensureUserEnv(
  target = userEnvPath(),
  legacy = legacyEnvPath,
  example = join(installRoot, ".env.example")
): string | null {
  if (existsSync(target) || existsSync(legacy) || !existsSync(example)) {
    return null;
  }

  mkdirSync(dirname(target), { recursive: true, mode: PRIVATE_DIR });
  copyFileSync(example, target);
  // Vai guardar chaves de API: só o dono lê (sem efeito no Windows).
  chmodSync(target, 0o600);
  return target;
}
