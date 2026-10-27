import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appHome } from "../config/paths.js";

// Chave do histórico local (AES-256, 32 bytes). Ordem:
//   1. AI_HUB_DB_KEY: a empresa entrega a chave pelo cofre de segredos dela;
//   2. o cofre do sistema, protegido pela senha de login: Keychain no macOS (security),
//      DPAPI no Windows (PowerShell) e Secret Service no Linux (secret-tool, GNOME/KDE);
//   3. sem cofre: um arquivo só do usuário, separado do banco. Protege o banco copiado
//      sozinho (um backup), não quem lê a pasta inteira.

export type KeySource = "env" | "keychain" | "file";

export interface HistoryKey {
  key: Buffer;
  source: KeySource;
  // Onde está a chave, para as mensagens ("Keychain do macOS", o caminho do arquivo...).
  detail: string;
  // Por que o cofre do sistema não foi usado (vazio quando foi).
  keychainProblem: string;
  // A chave foi criada agora (primeira abertura com esta origem).
  created: boolean;
}

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  // ENOENT: o programa não existe.
  missing: boolean;
}

export type Runner = (command: string, args: string[], input?: string) => RunResult;

const SERVICE = "ai-terminal-hub";
const ACCOUNT = "historico";
const KEY_BYTES = 32;

export const defaultRunner: Runner = (command, args, input) => {
  const result = spawnSync(command, args, {
    input,
    encoding: "utf8",
    timeout: 15_000,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"]
  });
  const error = result.error as NodeJS.ErrnoException | undefined;

  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    missing: error?.code === "ENOENT"
  };
};

// Chave em base64 ou hexadecimal, sempre com 32 bytes.
export function parseKey(text: string): Buffer | null {
  const value = text.trim();

  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    return Buffer.from(value, "hex");
  }

  return /^[A-Za-z0-9+/]{43}=$/.test(value) ? Buffer.from(value, "base64") : null;
}

interface Keychain {
  name: string;
  // null: a chave ainda não existe. Lança erro quando o cofre não pode ser usado.
  read(): string | null;
  write(value: string): void;
}

class KeychainUnavailable extends Error {}

function firstLine(text: string): string {
  return text.trim().split("\n")[0].slice(0, 200);
}

function keychainFor(platform: NodeJS.Platform, run: Runner, home: string): Keychain | null {
  if (platform === "darwin") {
    return {
      name: "Keychain do macOS",
      read() {
        const result = run("security", ["find-generic-password", "-s", SERVICE, "-a", ACCOUNT, "-w"]);

        if (result.missing) {
          throw new KeychainUnavailable("o comando security não foi encontrado");
        }

        // 44: o item não existe.
        if (result.status === 44) {
          return null;
        }

        if (result.status !== 0) {
          throw new KeychainUnavailable(`o Keychain recusou a leitura (${firstLine(result.stderr)})`);
        }

        return result.stdout.trim();
      },
      write(value) {
        // O security só aceita a senha no argumento: ela aparece por um instante na lista de
        // processos, visível só para o próprio usuário, que já consegue ler o Keychain.
        const result = run("security", ["add-generic-password", "-U", "-s", SERVICE, "-a", ACCOUNT, "-l", "AI Terminal Hub: chave do histórico", "-w", value]);

        if (result.status !== 0) {
          throw new KeychainUnavailable(`o Keychain recusou a gravação (${firstLine(result.stderr)})`);
        }
      }
    };
  }

  if (platform === "win32") {
    // O DPAPI cifra com a conta do Windows; o resultado, que só ela abre, fica num arquivo.
    const file = join(home, "historico.key.dpapi");
    const script = (operation: "Protect" | "Unprotect") =>
      "Add-Type -AssemblyName System.Security; $in = [Console]::In.ReadToEnd().Trim(); " +
      `$out = [Security.Cryptography.ProtectedData]::${operation}([Convert]::FromBase64String($in), $null, 'CurrentUser'); ` +
      "[Console]::Out.Write([Convert]::ToBase64String($out))";
    const powershell = (operation: "Protect" | "Unprotect", input: string) => {
      const result = run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script(operation)], input);

      if (result.missing) {
        throw new KeychainUnavailable("o PowerShell não foi encontrado");
      }

      if (result.status !== 0) {
        throw new KeychainUnavailable(`o DPAPI recusou a operação (${firstLine(result.stderr)})`);
      }

      return result.stdout.trim();
    };

    return {
      name: "DPAPI do Windows",
      read: () => existsSync(file) ? powershell("Unprotect", readFileSync(file, "utf8")) : null,
      write(value) {
        writeFileSync(file, powershell("Protect", value), { mode: 0o600 });
      }
    };
  }

  if (platform === "linux") {
    const attributes = ["service", SERVICE, "account", ACCOUNT];

    return {
      name: "chaveiro do sistema (Secret Service)",
      read() {
        const result = run("secret-tool", ["lookup", ...attributes]);

        if (result.missing) {
          throw new KeychainUnavailable("o secret-tool não está instalado (sudo apt install libsecret-tools)");
        }

        // Sem o item, o secret-tool termina com 1 e não escreve nada.
        if (result.status === 1 && !result.stdout.trim() && !result.stderr.trim()) {
          return null;
        }

        if (result.status !== 0) {
          throw new KeychainUnavailable(`o chaveiro não respondeu (${firstLine(result.stderr) || `código ${result.status}`})`);
        }

        return result.stdout.trim();
      },
      write(value) {
        // O valor vai pelo stdin, nunca nos argumentos.
        const result = run("secret-tool", ["store", "--label=AI Terminal Hub: chave do histórico", ...attributes], value);

        if (result.status !== 0) {
          throw new KeychainUnavailable(`o chaveiro recusou a gravação (${firstLine(result.stderr) || `código ${result.status}`})`);
        }
      }
    };
  }

  return null;
}

export function keyFilePath(home = appHome()): string {
  return join(home, "historico.key");
}

function readKeyFile(file: string): Buffer | null {
  if (!existsSync(file)) {
    return null;
  }

  const key = parseKey(readFileSync(file, "utf8"));

  if (!key) {
    throw new Error(`O arquivo da chave do histórico (${file}) está corrompido. Apague-o para criar uma chave nova; o histórico antigo ficará ilegível.`);
  }

  return key;
}

export interface LoadKeyOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  run?: Runner;
  home?: string;
}

export function loadHistoryKey(options: LoadKeyOptions = {}): HistoryKey {
  const env = options.env ?? process.env;
  const home = options.home ?? appHome(env);
  const file = keyFilePath(home);

  if (env.AI_HUB_DB_KEY) {
    const key = parseKey(env.AI_HUB_DB_KEY);

    if (!key) {
      throw new Error("AI_HUB_DB_KEY deve ter 32 bytes, em base64 (44 caracteres) ou hexadecimal (64 caracteres).");
    }

    return { key, source: "env", detail: "AI_HUB_DB_KEY", keychainProblem: "", created: false };
  }

  const keychain = keychainFor(options.platform ?? process.platform, options.run ?? defaultRunner, home);
  let keychainProblem = keychain ? "" : "este sistema não tem um cofre suportado";

  if (keychain) {
    try {
      const stored = keychain.read();

      if (stored !== null) {
        const key = parseKey(stored);

        if (!key) {
          throw new Error(`A chave do histórico no ${keychain.name} está corrompida. Remova o item "${SERVICE}" para criar uma nova; o histórico antigo ficará ilegível.`);
        }

        return { key, source: "keychain", detail: keychain.name, keychainProblem: "", created: false };
      }

      // Primeira vez com o cofre: a chave do arquivo (de quando não havia cofre) vai para ele,
      // para o histórico antigo continuar legível, e o arquivo é apagado.
      const fromFile = readKeyFile(file);
      const key = fromFile ?? randomBytes(KEY_BYTES);
      keychain.write(key.toString("base64"));

      if (parseKey(keychain.read() ?? "")?.equals(key) !== true) {
        throw new KeychainUnavailable("a chave gravada no cofre não pôde ser lida de volta");
      }

      rmSync(file, { force: true });
      return { key, source: "keychain", detail: keychain.name, keychainProblem: "", created: fromFile === null };
    } catch (error) {
      if (!(error instanceof KeychainUnavailable)) {
        throw error;
      }

      keychainProblem = error.message;
    }
  }

  let key = readKeyFile(file);
  const created = key === null;

  if (!key) {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    key = randomBytes(KEY_BYTES);
    writeFileSync(file, key.toString("base64") + "\n", { mode: 0o600, flag: "wx" });
  }

  try {
    chmodSync(file, 0o600);
  } catch {
    // Sem permissões POSIX (Windows): a pasta já é do usuário.
  }

  return { key, source: "file", detail: file, keychainProblem, created };
}
