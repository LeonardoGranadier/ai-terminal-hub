import type { AIProvider, TokenHandler } from "../providers/types.js";
import { AgentContext } from "./agent-context.js";
import { runAgentLoop } from "./agent-loop.js";
import {
  createDefaultTools,
  type ToolRegistry
} from "./tool-registry.js";
import type { ProjectContext } from "../workspace/project-context.js";

export class CodingAgent {
  private readonly context: AgentContext;
  private readonly registry: ToolRegistry;

  constructor(
    private readonly provider: AIProvider,
    workspace: ProjectContext
  ) {
    this.context = new AgentContext(workspace);
    this.registry = createDefaultTools(workspace);
  }

  async run(goal: string, onToken?: TokenHandler): Promise<string> {
    const tools = this.registry
      .list()
      .map(tool => `- ${tool.name}: ${tool.description}`)
      .join("\n");

    this.context.add(
      "user",
      [
        "Você é um agente de código no workspace local.",
        "Se precisar de uma tool, responda APENAS com JSON:",
        '{"tool":"read_file","args":{"path":"src/index.ts"}}',
        "Quando terminar, responda em texto normal, sem JSON de tool.",
        "",
        "Tools disponíveis:",
        tools,
        "",
        `Pedido: ${goal}`
      ].join("\n")
    );

    return runAgentLoop({
      provider: this.provider,
      context: this.context,
      registry: this.registry,
      onToken
    });
  }
}
