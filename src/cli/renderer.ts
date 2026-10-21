import chalk from "chalk";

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

    case "git_status":
    case "git_diff":
    case "git_log":
      return `Consultando ${name.replace("_", " ")}`;

    default:
      return `Executando ${name}`;
  }
}
