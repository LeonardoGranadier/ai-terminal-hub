import { runWorkspaceCommand } from "./run-command.js";
import type { ProjectContext } from "../workspace/project-context.js";

export async function gitStatus(workspace: ProjectContext): Promise<string> {
  const result = await runWorkspaceCommand(workspace, "git", [
    "status",
    "--short",
    "--branch"
  ]);

  return formatGitResult(result.stdout, result.stderr);
}

export async function gitDiff(workspace: ProjectContext): Promise<string> {
  const result = await runWorkspaceCommand(workspace, "git", ["diff"]);
  return formatGitResult(result.stdout, result.stderr);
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

  return formatGitResult(result.stdout, result.stderr);
}

function formatGitResult(stdout: string, stderr: string): string {
  return [stdout, stderr].filter(Boolean).join("\n") || "(sem saída)";
}
