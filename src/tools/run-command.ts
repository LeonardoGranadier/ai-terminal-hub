import { spawn } from "node:child_process";
import type { ProjectContext } from "../workspace/project-context.js";

const allowedBinaries = new Set(["git", "npm", "npx", "node", "tsc"]);

// Somente variáveis necessárias para os binários; chaves de API nunca são repassadas.
const inheritedEnvKeys = ["PATH", "HOME", "USER", "LANG", "LC_ALL", "TERM", "TMPDIR", "SHELL"];

// Limite por stream; o excesso é descartado do início para preservar o final (onde ficam os erros).
export const MAX_COMMAND_OUTPUT = 200_000;

export function buildCommandEnv(
  source: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  // CI evita modos interativos/watch em ferramentas de teste.
  const env: NodeJS.ProcessEnv = { GIT_TERMINAL_PROMPT: "0", CI: "true" };

  for (const key of inheritedEnvKeys) {
    if (source[key] !== undefined) {
      env[key] = source[key];
    }
  }

  return env;
}

export interface CommandResult {
  command: string;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  cancelled: boolean;
  durationMs: number;
}

export function runWorkspaceCommand(
  workspace: ProjectContext,
  binary: string,
  args: string[] = [],
  timeoutMs = 20_000,
  signal?: AbortSignal
): Promise<CommandResult> {
  if (!allowedBinaries.has(binary)) {
    throw new Error(`Comando não permitido: ${binary}`);
  }

  if (args.some(arg => arg.includes(".env") || arg.includes(".."))) {
    throw new Error("Argumento bloqueado por segurança.");
  }

  return spawnWorkspaceCommand(workspace, binary, args, timeoutMs, signal);
}

// Execução sem o filtro genérico de argumentos: só para ferramentas que validam
// os próprios argumentos (ex.: git_commit, cuja mensagem pode conter "..").
export function spawnWorkspaceCommand(
  workspace: ProjectContext,
  binary: string,
  args: string[] = [],
  timeoutMs = 20_000,
  signal?: AbortSignal
): Promise<CommandResult> {
  if (!allowedBinaries.has(binary)) {
    throw new Error(`Comando não permitido: ${binary}`);
  }

  if (signal?.aborted) {
    throw new Error("Comando cancelado antes de iniciar.");
  }

  return new Promise((resolvePromise, reject) => {
    const started = Date.now();
    const child = spawn(binary, args, {
      cwd: workspace.root,
      env: buildCommandEnv(),
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      // Grupo próprio para que o timeout encerre também os subprocessos (ex.: npm → node).
      detached: process.platform !== "win32"
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let cancelled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeoutMs);

    const onAbort = () => {
      cancelled = true;
      killTree(child.pid);
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", chunk => {
      stdout = keepTail(stdout + String(chunk));
    });

    child.stderr.on("data", chunk => {
      stderr = keepTail(stderr + String(chunk));
    });

    child.on("error", error => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(error);
    });

    child.on("close", exitCode => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolvePromise({
        command: [binary, ...args].join(" "),
        // Só o fim é aparado: espaços iniciais têm significado (ex.: " M" no git status).
        stdout: stdout.trimEnd(),
        stderr: stderr.trimEnd(),
        exitCode,
        timedOut,
        cancelled,
        durationMs: Date.now() - started
      });
    });
  });
}

function keepTail(output: string): string {
  return output.length > MAX_COMMAND_OUTPUT
    ? output.slice(output.length - MAX_COMMAND_OUTPUT)
    : output;
}

function killTree(pid: number | undefined): void {
  if (pid === undefined) {
    return;
  }

  try {
    process.kill(process.platform === "win32" ? pid : -pid, "SIGKILL");
  } catch {
    // Processo já encerrado.
  }
}
