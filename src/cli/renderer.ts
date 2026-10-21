import chalk from "chalk";
import type { CommandResult } from "../tools/run-command.js";

export function printBanner(version: string): void {
  console.log(chalk.cyan(`
╔══════════════════════════════════════╗
║          AI TERMINAL HUB             ║
║               ${version.padEnd(21)}║
╚══════════════════════════════════════╝
`));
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

export function formatToolAction(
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

    case "git_status":
    case "git_diff":
    case "git_log":
      return `Consultando ${name.replace("_", " ")}`;

    default:
      return `Executando ${name}`;
  }
}

export function printDiff(diff: string): void {
  for (const line of diff.split("\n")) {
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
    console.log(chalk.gray(`    │ ${line}`));
  }
}
