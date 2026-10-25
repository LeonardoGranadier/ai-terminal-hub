import chalk from "chalk";
import { homedir } from "node:os";
import { stdout } from "node:process";
import type { CommandResult } from "../tools/run-command.js";
import { escapeInvisible, sanitizeOutputLine } from "../core/safe-text.js";
import type { StoredToolCall } from "../database/tool-log.js";
import { box, symbols, truncateStart } from "./theme.js";
import { displayWidth } from "./input-reflow.js";

// Mostra a pasta pessoal como "~", como no prompt do shell.
export function shortenHome(path: string, home = homedir()): string {
  if (path === home) {
    return "~";
  }

  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

// Cabeçalho da abertura: uma caixa com o título e uma linha por grupo de informações
// (a primeira em destaque). Cada grupo é unido com o separador do tema.
export function formatHeader(title: string, lines: string[][], columns = stdout.columns ?? 80): string {
  return box(
    lines.map(parts => parts.filter(Boolean).join(` ${symbols.separator} `)),
    {
      title,
      columns,
      paint: (line, index) => index === 0 ? chalk.cyan(line) : chalk.gray(line)
    }
  );
}

// Pasta do projeto e branch na primeira linha do cabeçalho: o caminho cede espaço pelo começo.
export function workspaceLine(root: string, branch: string | null, columns = stdout.columns ?? 80): string[] {
  const reserved = 4 + (branch ? displayWidth(branch) + 3 : 0);
  return [truncateStart(shortenHome(escapeInvisible(root)), Math.max(columns - reserved, 12)), branch ?? ""];
}

export function printBanner(title: string, lines: string[][]): void {
  console.log();
  console.log(formatHeader(title, lines));
  console.log();
}

export function printSuccess(message: string): void {
  console.log(chalk.green(`✓ ${message}`));
}

export function printInfo(message: string): void {
  console.log(chalk.cyan(message));
}

export function printError(message: string): void {
  console.log(chalk.red(message));
}

export function printHint(message: string): void {
  console.log(chalk.gray(message));
}

export function printFileList(files: string[]): void {
  console.log(chalk.bold("\nARQUIVOS DO PROJETO\n"));

  if (files.length === 0) {
    console.log("Nenhum arquivo encontrado.");
  } else {
    for (const file of files) {
      console.log(`  ${file}`);
    }
  }

  console.log();
}

// Os argumentos vêm do modelo: escapes neles poderiam reescrever a linha exibida.
export function formatToolAction(
  name: string,
  args: Record<string, unknown>
): string {
  return escapeInvisible(describeToolAction(name, args));
}

function describeToolAction(
  name: string,
  args: Record<string, unknown>
): string {
  switch (name) {
    case "list_files":
      return "Listando arquivos";

    case "read_file": {
      const range = args.start_line || args.end_line
        ? ` (linhas ${args.start_line ?? 1}-${args.end_line ?? "fim"})`
        : "";
      return `Lendo ${String(args.path)}${range}`;
    }

    case "search_code":
      return `Procurando "${String(args.query)}"`;

    case "edit_file":
      return `Propondo alteração em ${String(args.path)}`;

    case "create_file":
      return `Propondo criar ${String(args.path)}`;

    case "run_command":
      return `Propondo executar: ${String(args.command)}`;

    case "git_commit":
      return `Propondo commit: ${String(args.message).split("\n")[0]}`;

    case "git_status":
    case "git_diff":
    case "git_log":
      return `Consultando ${name.replace("_", " ")}`;

    default:
      return `Executando ${name}`;
  }
}

// O diff vem de conteúdo proposto pelo modelo: escapes ANSI nele poderiam esconder linhas.
export function printDiff(diff: string): void {
  for (const line of escapeInvisible(diff).split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) {
      console.log(chalk.bold(line));
    } else if (line.startsWith("@@")) {
      console.log(chalk.cyan(line));
    } else if (line.startsWith("+")) {
      console.log(chalk.green(line));
    } else if (line.startsWith("-")) {
      console.log(chalk.red(line));
    } else {
      console.log(chalk.gray(line));
    }
  }
}

// Mostra o status e as últimas linhas; a saída completa vai apenas para o modelo.
export function printCommandResult(result: CommandResult, tailLines = 12): void {
  const seconds = (result.durationMs / 1000).toFixed(1);
  const status = result.cancelled
    ? chalk.yellow(`■ interrompido (${seconds} s)`)
    : result.timedOut
    ? chalk.red(`✗ tempo esgotado (${seconds} s)`)
    : result.exitCode === 0
      ? chalk.green(`✓ exit 0 (${seconds} s)`)
      : chalk.red(`✗ exit ${result.exitCode} (${seconds} s)`);

  console.log(`    ${status}`);

  const lines = [result.stdout, result.stderr]
    .filter(Boolean)
    .join("\n")
    .split("\n")
    .filter(line => line.trim() !== "");

  for (const line of lines.slice(-tailLines)) {
    // A cor cinza envolve a linha; sanitizeOutputLine encerra as cores do próprio comando.
    console.log(chalk.gray("    │ ") + sanitizeOutputLine(line));
  }
}

function formatTime(date: Date): string {
  return date.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
}

export function printToolCallList(calls: StoredToolCall[]): void {
  if (calls.length === 0) {
    console.log(chalk.gray("Nenhuma chamada de ferramenta registrada neste projeto."));
    return;
  }

  console.log(chalk.bold("\nÚLTIMAS CHAMADAS DE FERRAMENTAS\n"));

  let lastRun = "";

  for (const call of calls) {
    // Separa visualmente as tarefas (cada /agent gera um run_id).
    if (call.runId !== lastRun) {
      console.log(chalk.gray(`  ── ${formatTime(call.createdAt)} · ${call.provider} · ${call.model}`));
      lastRun = call.runId;
    }

    const status = call.ok ? chalk.green("✓") : chalk.red("✗");
    const action = formatToolAction(call.tool, call.args);
    const error = call.ok ? "" : chalk.red(` — ${escapeInvisible(call.error ?? "erro")}`);

    console.log(`  ${status} ${chalk.gray(`#${call.id}`)} ${action}${error}`);
  }

  console.log(chalk.gray("\nUse /log ID para ver os argumentos completos.\n"));
}

export function printToolCallDetail(call: StoredToolCall): void {
  console.log(chalk.bold(`\nCHAMADA #${call.id} · ${call.tool}\n`));
  console.log(chalk.gray(`  ${formatTime(call.createdAt)} · ${call.provider} · ${call.model} · etapa ${call.step}`));
  console.log(chalk.gray(`  ${call.durationMs} ms · saída: ${call.outputChars} caracteres`));
  console.log(call.ok ? chalk.green("  Status: ok") : chalk.red(`  Status: erro — ${escapeInvisible(call.error ?? "")}`));
  console.log(chalk.bold("\n  Argumentos:"));

  for (const [key, value] of Object.entries(call.args)) {
    const text = typeof value === "string" ? value : JSON.stringify(value);

    // Strings com quebra de linha (old_text, new_text, content) são mostradas em bloco.
    if (typeof value === "string" && value.includes("\n")) {
      console.log(chalk.cyan(`  ${key}:`));
      for (const line of text.split("\n")) {
        console.log(chalk.gray("  │ ") + escapeInvisible(line));
      }
    } else {
      console.log(`${chalk.cyan(`  ${key}:`)} ${JSON.stringify(value)}`);
    }
  }

  console.log();
}
