import { hubEvents } from "../core/events.js";
import type { AIProvider, TokenHandler } from "../providers/types.js";
import type { AgentContext } from "./agent-context.js";
import type { ToolArgs, ToolRegistry } from "./tool-registry.js";

interface LoopOptions {
  provider: AIProvider;
  context: AgentContext;
  registry: ToolRegistry;
  onToken?: TokenHandler;
}

interface ToolCall {
  tool: string;
  args?: ToolArgs;
}

export async function runAgentLoop(options: LoopOptions): Promise<string> {
  const { provider, context, registry, onToken } = options;
  let lastAnswer = "";

  for (let step = 0; step < context.maxSteps; step += 1) {
    const answer = await provider.chat(context.history, onToken);
    lastAnswer = answer;
    context.add("assistant", answer);

    const call = parseToolCall(answer);

    if (!call) {
      return answer;
    }

    hubEvents.emitEvent({
      type: "tool",
      name: call.tool,
      args: call.args ?? {}
    });

    try {
      const result = await registry.execute(call.tool, call.args);
      context.add("user", `Resultado da tool ${call.tool}:\n${result || "(vazio)"}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      hubEvents.emitEvent({ type: "error", message });
      context.add("user", `Erro da tool ${call.tool}: ${message}`);
    }
  }

  return lastAnswer;
}

function parseToolCall(answer: string): ToolCall | null {
  const match = answer.match(/\{[\s\S]*"tool"[\s\S]*\}/);

  if (!match) {
    return null;
  }

  try {
    const parsed = JSON.parse(match[0]) as ToolCall;
    return parsed.tool ? parsed : null;
  } catch {
    return null;
  }
}
