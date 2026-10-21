import type {
  AIProvider,
  TokenHandler,
  TokenUsage,
  ToolCallingProvider,
  ToolResult
} from "../providers/types.js";
import type { AgentContext } from "./agent-context.js";
import type { ToolRegistry } from "./tool-registry.js";

export type AgentEvent =
  | { type: "step"; step: number }
  | { type: "tool_start"; name: string; args: Record<string, unknown> }
  | { type: "tool_end"; name: string; ok: boolean; chars: number; durationMs: number; error?: string };

export type AgentStopReason = "done" | "limit_reached";

export interface AgentRunResult {
  answer: string;
  steps: number;
  toolCalls: number;
  stopReason: AgentStopReason;
  usage: TokenUsage;
}

interface LoopOptions {
  provider: AIProvider & ToolCallingProvider;
  system: string;
  context: AgentContext;
  registry: ToolRegistry;
  onToken?: TokenHandler;
  onEvent?: (event: AgentEvent) => void;
}

export async function runAgentLoop(options: LoopOptions): Promise<AgentRunResult> {
  const { provider, system, context, registry, onToken, onEvent } = options;
  const tools = registry.definitions();
  const usage: TokenUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  let toolCalls = 0;
  let lastText = "";

  for (let step = 1; step <= context.maxSteps; step += 1) {
    onEvent?.({ type: "step", step });

    const turn = await provider.chatWithTools(
      { system, messages: context.history, tools },
      onToken
    );

    addUsage(usage, turn.usage);
    lastText = turn.text;

    context.add({
      role: "assistant",
      content: turn.text,
      toolCalls: turn.toolCalls
    });

    if (turn.toolCalls.length === 0) {
      return { answer: turn.text, steps: step, toolCalls, stopReason: "done", usage };
    }

    const results: ToolResult[] = [];

    for (const call of turn.toolCalls) {
      toolCalls += 1;
      onEvent?.({ type: "tool_start", name: call.name, args: call.args });
      const started = Date.now();

      try {
        const content = await registry.execute(call.name, call.args);
        results.push({ callId: call.id, name: call.name, content: content || "(vazio)", isError: false });
        onEvent?.({ type: "tool_end", name: call.name, ok: true, chars: content.length, durationMs: Date.now() - started });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        results.push({ callId: call.id, name: call.name, content: message, isError: true });
        onEvent?.({ type: "tool_end", name: call.name, ok: false, chars: 0, durationMs: Date.now() - started, error: message });
      }
    }

    context.add({ role: "tool", results });
  }

  return {
    answer: lastText,
    steps: context.maxSteps,
    toolCalls,
    stopReason: "limit_reached",
    usage
  };
}

function addUsage(total: TokenUsage, turn: TokenUsage | null): void {
  if (!turn) {
    return;
  }

  total.inputTokens = (total.inputTokens ?? 0) + (turn.inputTokens ?? 0);
  total.outputTokens = (total.outputTokens ?? 0) + (turn.outputTokens ?? 0);
  total.totalTokens = (total.totalTokens ?? 0) + (turn.totalTokens ?? 0);
}
