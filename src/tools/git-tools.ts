import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  runWorkspaceCommand,
  spawnWorkspaceCommand,
  type CommandResult
} from "./run-command.js";
import { isSensitiveFile, SENSITIVE_MATCH_PATHSPECS, SENSITIVE_PATHSPECS } from "../workspace/file-permissions.js";
import { isProtectedSegment } from "../workspace/ignore-rules.js";
import type { ProjectContext } from "../workspace/project-context.js";

export async function gitStatus(workspace: ProjectContext): Promise<string> {
  // "." restringe ao workspace quando ele é uma subpasta do repositório.
  const result = await runWorkspaceCommand(workspace, "git", [
    "status",
    "--short",
    "--branch",
    "--",
    "."
  ]);

  return formatGitResult(result);
}

// Arquivos sensíveis ficam fora do diff, mesmo que estejam versionados. Os pathspecs
// contêm ".env", então a chamada não passa pelo filtro genérico de argumentos.
export async function gitDiff(workspace: ProjectContext): Promise<string> {
  const result = await spawnWorkspaceCommand(workspace, "git", ["diff", "--", ".", ...SENSITIVE_PATHSPECS]);
  return formatGitResult(result) + await describeSensitiveExclusions(workspace);
}

const MAX_SENSITIVE_NAMES = 20;

// Nomes (nunca o conteúdo) dos arquivos sensíveis no índice ou em qualquer commit.
export async function listTrackedSensitiveFiles(
  workspace: ProjectContext,
  signal?: AbortSignal
): Promise<string[] | null> {
  try {
    const [index, history] = await Promise.all([
      spawnWorkspaceCommand(workspace, "git", ["ls-files", "-z", "--", ...SENSITIVE_MATCH_PATHSPECS], 10_000, signal),
      spawnWorkspaceCommand(workspace, "git", ["log", "--all", "-z", "--format=", "--name-only", "--", ...SENSITIVE_MATCH_PATHSPECS], 10_000, signal)
    ]);

    if (index.exitCode !== 0 || index.timedOut) {
      return null;
    }

    // Repositório sem commits: o log falha, mas o índice basta.
    const names = [index.stdout, history.exitCode === 0 ? history.stdout : ""]
      .flatMap(output => output.split("\0"))
      .map(name => name.trim())
      .filter(Boolean);

    return [...new Set(names)].sort();
  } catch {
    return null;
  }
}

// Nota ao modelo: sem ela, a ausência dos arquivos na saída parece dizer que não estão
// versionados, e o modelo tranquiliza o usuário por engano.
export async function describeSensitiveExclusions(workspace: ProjectContext, signal?: AbortSignal): Promise<string> {
  const names = await listTrackedSensitiveFiles(workspace, signal);

  if (names === null) {
    return "\n[Arquivos sensíveis (.env, chaves, credenciais) foram omitidos desta saída pelo AI Terminal Hub; a ausência deles não indica que não estejam versionados.]";
  }

  if (names.length === 0) {
    return "\n[Nenhum arquivo sensível (.env, chaves, credenciais) está versionado neste repositório, no índice ou no histórico.]";
  }

  const shown = names.slice(0, MAX_SENSITIVE_NAMES).join(", ");
  const more = names.length > MAX_SENSITIVE_NAMES ? ` e mais ${names.length - MAX_SENSITIVE_NAMES}` : "";

  return `\n[Arquivos sensíveis versionados (no índice ou no histórico), omitidos desta saída pelo AI Terminal Hub: ${shown}${more}. ` +
    "O conteúdo não é exibido. Se forem segredos reais, avise o usuário: eles podem estar expostos no histórico do Git.]";
}

export async function gitLog(
  workspace: ProjectContext,
  limit = 8
): Promise<string> {
  const result = await runWorkspaceCommand(workspace, "git", [
    "log",
    `-${limit}`,
    "--oneline"
  ]);

  return formatGitResult(result);
}

function formatGitResult(result: CommandResult): string {
  if (result.timedOut) {
    throw new Error(`Tempo esgotado ao executar ${result.command}.`);
  }

  return [result.stdout, result.stderr].filter(Boolean).join("\n") || "(sem saída)";
}

export interface CommitPlan {
  message: string;
  files: string[];
  // Linhas de `git status --porcelain` dos arquivos (ex.: " M src/a.ts", "?? src/b.ts").
  status: string[];
  // Resumo de linhas alteradas por arquivo, quando há commit anterior.
  stat: string;
  // Hooks do repositório que o git add e o git commit vão executar, e a pasta deles
  // (relativa ao workspace quando está dentro dele).
  hooks: string[];
  hooksDir: string;
}

// Hooks que rodam durante git add e git commit.
const COMMIT_HOOKS = [
  "pre-commit", "prepare-commit-msg", "commit-msg", "post-commit",
  "post-index-change", "reference-transaction"
];

// Pasta efetiva dos hooks (respeita core.hooksPath) e os que estão ativos nela. No Windows o
// git roda o arquivo mesmo sem permissão de execução.
export async function listCommitHooks(
  workspace: ProjectContext,
  signal?: AbortSignal
): Promise<{ dir: string; hooks: string[] }> {
  const result = await git(workspace, ["rev-parse", "--git-path", "hooks"], signal);
  const dir = resolve(workspace.root, result.stdout);
  const hooks = COMMIT_HOOKS.filter(name => {
    try {
      const stat = statSync(join(dir, name));
      return stat.isFile() && (process.platform === "win32" || (stat.mode & 0o111) !== 0);
    } catch {
      return false;
    }
  });

  return { dir, hooks };
}

const MAX_COMMIT_MESSAGE = 2_000;

// Valida mensagem e arquivos e monta o resumo mostrado na aprovação. Não grava nada.
export async function prepareCommit(
  workspace: ProjectContext,
  message: string,
  paths: string[],
  signal?: AbortSignal
): Promise<CommitPlan> {
  const trimmed = message.trim();

  if (!trimmed) {
    throw new Error("Informe a mensagem do commit.");
  }

  if (trimmed.length > MAX_COMMIT_MESSAGE || trimmed.includes("\0")) {
    throw new Error("Mensagem de commit inválida ou longa demais.");
  }

  if (paths.length === 0) {
    throw new Error("Nenhum arquivo para commitar. Informe paths ou altere arquivos nesta tarefa.");
  }

  const files = [...new Set(paths.map(path => committablePath(workspace, path)))];

  const inside = await git(workspace, ["rev-parse", "--is-inside-work-tree"], signal);

  if (inside.exitCode !== 0 || inside.stdout !== "true") {
    throw new Error("O workspace não é um repositório Git.");
  }

  const status = await git(workspace, ["status", "--porcelain", "--", ...files], signal);
  const lines = status.stdout.split("\n").filter(Boolean);

  if (lines.length === 0) {
    throw new Error("Os arquivos informados não têm alterações para commitar.");
  }

  const hasHead = (await git(workspace, ["rev-parse", "--verify", "--quiet", "HEAD"], signal)).exitCode === 0;
  const stat = hasHead
    ? (await git(workspace, ["diff", "HEAD", "--stat", "--", ...files], signal)).stdout
    : "";

  const { dir, hooks } = await listCommitHooks(workspace, signal);

  const relativeDir = workspace.relativePath(dir);
  const hooksDir = relativeDir.startsWith("..") ? dir : relativeDir;

  return { message: trimmed, files, status: lines, stat, hooks, hooksDir };
}

// Adiciona só os arquivos do plano e faz o commit apenas deles (git commit -- paths),
// sem levar o que o usuário já tinha deixado no stage.
export async function commitFiles(
  workspace: ProjectContext,
  plan: CommitPlan,
  signal?: AbortSignal
): Promise<string> {
  const add = await git(workspace, ["add", "--", ...plan.files], signal);

  if (add.exitCode !== 0) {
    throw new Error(`git add falhou: ${add.stderr || add.stdout}`);
  }

  const commit = await git(workspace, ["commit", "-m", plan.message, "--", ...plan.files], signal, 60_000);

  if (commit.cancelled) {
    throw new Error("Commit interrompido.");
  }

  if (commit.exitCode !== 0) {
    throw new Error(`git commit falhou: ${commit.stderr || commit.stdout}`);
  }

  const hash = await git(workspace, ["rev-parse", "--short", "HEAD"], signal);
  return hash.stdout;
}

// Caminho relativo validado: dentro do workspace, sem segredos nem diretórios protegidos.
function committablePath(workspace: ProjectContext, path: string): string {
  const relativePath = workspace.relativePath(workspace.resolveFile(path));

  if (isSensitiveFile(relativePath)) {
    throw new Error(`Commit bloqueado para arquivo sensível: ${relativePath}`);
  }

  if (relativePath.split(/[\\/]/).some(segment => isProtectedSegment(segment))) {
    throw new Error(`Commit bloqueado para diretório protegido: ${relativePath}`);
  }

  return relativePath;
}

function git(
  workspace: ProjectContext,
  args: string[],
  signal?: AbortSignal,
  timeoutMs = 20_000
): Promise<CommandResult> {
  return spawnWorkspaceCommand(workspace, "git", args, timeoutMs, signal);
}
