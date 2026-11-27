import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ProjectContext } from "../workspace/project-context.js";
import { SENSITIVE_PATHSPECS } from "../workspace/file-permissions.js";
import { formatCommand } from "./command-policy.js";
import { assertSafeGitConfig } from "./git-safety.js";
import { isolateExecutable, sandboxEnv, sandboxState } from "./sandbox.js";
import { isFreeMode } from "../config/permissions.js";

const allowedBinaries = new Set(["git", "npm", "npx", "node", "tsc"]);

// Somente variáveis necessárias para os binários; chaves de API nunca são repassadas.
const inheritedEnvKeys = ["PATH", "HOME", "USER", "LANG", "LC_ALL", "TERM", "TMPDIR", "SHELL"];

// No Windows o npm precisa de COMSPEC para rodar scripts, e muitos programas de SYSTEMROOT;
// as pastas do usuário guardam a configuração e o cache do npm.
const windowsEnvKeys = [
  "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP",
  "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA"
];

// Limite por stream; o excesso é descartado do início para preservar o final (onde ficam os erros).
export const MAX_COMMAND_OUTPUT = 200_000;

export function buildCommandEnv(
  source: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  // CI evita modos interativos/watch em ferramentas de teste.
  const env: NodeJS.ProcessEnv = { GIT_TERMINAL_PROMPT: "0", CI: "true" };
  const keys = platform === "win32" ? [...inheritedEnvKeys, ...windowsEnvKeys] : inheritedEnvKeys;

  for (const key of keys) {
    if (source[key] !== undefined) {
      env[key] = source[key];
    }
  }

  return env;
}

export interface Executable {
  file: string;
  args: string[];
}

// O que de fato é executado, sempre sem shell.
//
// No Windows, npm e npx são scripts .cmd, que o Node não executa sem shell (e com shell os
// argumentos passariam pelo cmd.exe). Em vez disso, o próprio Node roda o npm que vem
// junto com ele. O tsc vem do projeto (node_modules/typescript) em qualquer sistema: é o que
// o projeto usa, e não depende de uma instalação global.
export function resolveExecutable(
  binary: string,
  args: string[],
  root: string,
  platform: NodeJS.Platform = process.platform,
  execPath = process.execPath
): Executable {
  if (binary === "tsc") {
    const local = join(root, "node_modules", "typescript", "bin", "tsc");

    if (existsSync(local)) {
      return { file: execPath, args: [local, ...args] };
    }

    if (platform === "win32") {
      throw new Error("O TypeScript não está instalado no projeto (node_modules/typescript). Instale-o ou use npx tsc.");
    }
  }

  if (platform === "win32" && (binary === "npm" || binary === "npx")) {
    const cli = join(dirname(execPath), "node_modules", "npm", "bin", `${binary}-cli.js`);

    if (!existsSync(cli)) {
      throw new Error(`${binary} não encontrado junto ao Node (${cli}).`);
    }

    return { file: execPath, args: [cli, ...args] };
  }

  return { file: binary, args };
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

  // As exclusões de arquivos sensíveis citam .env, mas são acrescentadas pela política.
  if (args.some(arg => !SENSITIVE_PATHSPECS.includes(arg) && (arg.includes(".env") || arg.includes("..")))) {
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

  // Toda execução do git passa por aqui, inclusive git_status e git_diff, que rodam sem aprovação.
  // No modo livre, a configuração do repositório não é conferida.
  if (binary === "git" && !isFreeMode()) {
    assertSafeGitConfig(workspace.root, buildCommandEnv());
  }

  // Todo comando, aprovado ou não (git status, hooks do commit), roda no isolamento quando há.
  const sandbox = sandboxState();

  if (sandbox.blocked) {
    throw new Error(`Comando não executado: a política exige isolamento (sandbox: "required"), mas ${sandbox.reason}.`);
  }

  let env = buildCommandEnv();
  let executable = resolveExecutable(binary, args, workspace.root);

  if (sandbox.isolated) {
    // A pasta temporária do usuário pode estar escondida; dentro do isolamento, /tmp é vazio e próprio.
    env = sandboxEnv(workspace.root, env);
    executable = isolateExecutable(sandbox, {
      file: executable.file, args: executable.args, env, root: workspace.root, network: sandbox.network
    });
  }

  return runProcess(executable.file, executable.args, { cwd: workspace.root, env, shell: false },
    formatCommand([binary, ...args]), timeoutMs, signal);
}

// Modo livre (/permissions livre): o comando inteiro vai para o shell do sistema (sh no Linux e
// no macOS, cmd.exe no Windows), sem lista de comandos, sem isolamento e com o ambiente completo.
export function runShellCommand(
  workspace: ProjectContext,
  command: string,
  timeoutMs = 20_000,
  signal?: AbortSignal
): Promise<CommandResult> {
  if (signal?.aborted) {
    throw new Error("Comando cancelado antes de iniciar.");
  }

  return runProcess(command, [], { cwd: workspace.root, env: { ...process.env, CI: "true" }, shell: true },
    command, timeoutMs, signal);
}

function runProcess(
  file: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; shell: boolean },
  label: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<CommandResult> {
  return new Promise((resolvePromise, reject) => {
    const started = Date.now();
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env,
      shell: options.shell,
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
        command: label,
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

  // No Windows não há grupo de processos: o taskkill /T encerra a árvore (npm → node).
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }

  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Processo já encerrado.
  }
}
