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
