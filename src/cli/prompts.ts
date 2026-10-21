import type { Interface } from "node:readline/promises";
import chalk from "chalk";

export async function ask(
  rl: Interface,
  message: string
): Promise<string> {
  return (await rl.question(message)).trim();
}

export async function confirm(
  rl: Interface,
  message: string
): Promise<boolean> {
  const answer = (
    await rl.question(chalk.yellow(`${message} (s/N) `))
  )
    .trim()
    .toLowerCase();

  return answer === "s";
}
