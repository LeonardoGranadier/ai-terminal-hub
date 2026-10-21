import { spawn } from "node:child_process";
import type { ProjectContext } from "../workspace/project-context.js";

const allowedBinaries = new Set(["git", "npm", "npx", "node", "tsc"]);

// Somente variáveis necessárias para os binários; chaves de API nunca são repassadas.
const inheritedEnvKeys = ["PATH", "HOME", "USER", "LANG", "LC_ALL", "TERM", "TMPDIR", "SHELL"];

export function buildCommandEnv(
  source: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { GIT_TERMINAL_PROMPT: "0" };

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
}

export function runWorkspaceCommand(
  workspace: ProjectContext,
  binary: string,
  args: string[] = [],
  timeoutMs = 20_000
): Promise<CommandResult> {
  if (!allowedBinaries.has(binary)) {
    throw new Error(`Comando não permitido: ${binary}`);
  }

  if (args.some(arg => arg.includes(".env") || arg.includes(".."))) {
    throw new Error("Argumento bloqueado por segurança.");
  }

  return new Promise((resolvePromise, reject) => {
    const child = spawn(binary, args, {
      cwd: workspace.root,
      env: buildCommandEnv(),
      shell: false
    });

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`Tempo esgotado ao executar ${binary}.`));
    }, timeoutMs);

    child.stdout.on("data", chunk => {
      stdout += String(chunk);
    });

    child.stderr.on("data", chunk => {
      stderr += String(chunk);
    });

    child.on("error", error => {
      clearTimeout(timer);
      reject(error);
    });

    child.on("close", exitCode => {
      clearTimeout(timer);
      resolvePromise({
        command: [binary, ...args].join(" "),
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        exitCode
      });
    });
  });
}
