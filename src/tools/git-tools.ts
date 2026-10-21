import { runWorkspaceCommand, type CommandResult } from "./run-command.js";
import type { ProjectContext } from "../workspace/project-context.js";

export async function gitStatus(workspace: ProjectContext): Promise<string> {
  const result = await runWorkspaceCommand(workspace, "git", [
    "status",
    "--short",
    "--branch"
  ]);

  return formatGitResult(result);
}

export async function gitDiff(workspace: ProjectContext): Promise<string> {
  const result = await runWorkspaceCommand(workspace, "git", ["diff"]);
  return formatGitResult(result);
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
