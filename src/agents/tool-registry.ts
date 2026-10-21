import { listProjectFiles } from "../tools/list-files.js";
import { readProjectFile } from "../tools/read-file.js";
import { searchProjectCode } from "../tools/search-code.js";
import { gitDiff, gitLog, gitStatus } from "../tools/git-tools.js";
import type { ProjectContext } from "../workspace/project-context.js";

export type ToolArgs = Record<string, string | number | boolean | undefined>;

export interface Tool {
  name: string;
  description: string;
  execute(args: ToolArgs): Promise<string> | string;
}

export class ToolRegistry {
  private readonly tools = new Map<string, Tool>();

  register(tool: Tool): void {
    this.tools.set(tool.name, tool);
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  list(): Tool[] {
    return [...this.tools.values()];
  }

  async execute(name: string, args: ToolArgs = {}): Promise<string> {
    const tool = this.tools.get(name);

    if (!tool) {
      throw new Error(`Tool desconhecida: ${name}`);
    }

    return String(await tool.execute(args));
  }
}

export function createDefaultTools(workspace: ProjectContext): ToolRegistry {
  const registry = new ToolRegistry();

  registry.register({
    name: "list_files",
    description: "Lista arquivos do workspace.",
    execute: () => listProjectFiles(workspace).join("\n")
  });

  registry.register({
    name: "read_file",
    description: "Lê um arquivo de texto do workspace. Args: path",
    execute: args => readProjectFile(workspace, String(args.path ?? ""))
  });

  registry.register({
    name: "search_code",
    description: "Busca um termo no código. Args: query",
    execute: args => {
      const hits = searchProjectCode(workspace, String(args.query ?? ""));
      return hits
        .map(hit => `${hit.file}:${hit.line}: ${hit.text}`)
        .join("\n");
    }
  });

  registry.register({
    name: "git_status",
    description: "Mostra git status do workspace.",
    execute: () => gitStatus(workspace)
  });

  registry.register({
    name: "git_diff",
    description: "Mostra git diff do workspace.",
    execute: () => gitDiff(workspace)
  });

  registry.register({
    name: "git_log",
    description: "Mostra commits recentes. Args: limit",
    execute: args => gitLog(workspace, Number(args.limit) || 8)
  });

  return registry;
}
