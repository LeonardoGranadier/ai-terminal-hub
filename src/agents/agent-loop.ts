import type {
  AIProvider,
  TokenHandler,
  TokenUsage,
  ToolCallingProvider,
  ToolResult
} from "../providers/types.js";
import type { AgentContext } from "./agent-context.js";
import type { CommandResult } from "../tools/run-command.js";
import type { PendingChange } from "../tools/edit-file.js";
import { compactHistory } from "./context-compaction.js";
import {
  mergeChangeKind,
  type CommandChange,
  type FileChangeKind
} from "../workspace/workspace-snapshot.js";
import { withStreamingRetry, type RetryOptions } from "../core/retry.js";
import {
  AgentCancelledError,
  ToolDeniedError,
  type ApprovalHandler,
  type ToolRegistry
} from "./tool-registry.js";

export type AgentEvent =
  | { type: "step"; step: number }
  | { type: "tool_start"; name: string; args: Record<string, unknown> }
  | {
      type: "tool_end";
      name: string;
      args: Record<string, unknown>;
      step: number;
      ok: boolean;
      chars: number;
      durationMs: number;
      // Saída devolvida ao modelo (só com ok), para a interface resumir ("84 linhas").
      output?: string;
      error?: string;
      // Presente quando a falha foi uma recusa do usuário na aprovação.
      denied?: "file" | "command" | "commit" | "mcp" | "browser";
    }
  | { type: "command_end"; result: CommandResult }
  | { type: "secrets_redacted"; tool: string; count: number; kinds: string[] }
  | { type: "command_changes"; command: string; changes: CommandChange[] }
  | { type: "compacted"; results: number; args: number; savedChars: number }
  // Consumo de uma chamada ao modelo, logo que ela termina (para o registro de gastos).
  | { type: "usage"; usage: TokenUsage }
  | { type: "retry"; attempt: number; maxAttempts: number; delayMs: number; error: unknown }
  // Ferramentas MCP desta tarefa: quantas entraram e o que ficou de fora (servidor
  // indisponível, definição trocada, schema incompatível ou limite).
  | {
      type: "mcp_tools";
      registered: string[];
      unavailable: { server: string; message: string }[];
      changed: { server: string; tool: string; kind: "changed" | "removed" }[];
      skipped: { server: string; tool: string; reason: string }[];
    };

export type AgentStopReason = "done" | "limit_reached" | "cancelled" | "cost_limit";

export interface AgentRunResult {
  answer: string;
  steps: number;
  toolCalls: number;
  stopReason: AgentStopReason;
  usage: TokenUsage;
  // Alterados por edit_file/create_file (registrados para /undo).
  changedFiles: string[];
  // Alterados por comandos aprovados: efeito líquido na tarefa.
  commandChanges: CommandFileChange[];
}

export interface CommandFileChange {
  path: string;
  kind: FileChangeKind;
  // Último comando que alterou o arquivo.
  command: string;
  // false se alguma das mudanças na tarefa ficou sem cópia: o /undo não reverte o arquivo.
  undoable: boolean;
}

interface LoopOptions {
  provider: AIProvider & ToolCallingProvider;
  system: string;
  context: AgentContext;
  registry: ToolRegistry;
  onToken?: TokenHandler;
  onEvent?: (event: AgentEvent) => void;
  approve?: ApprovalHandler;
  onChangeApplied?: (change: PendingChange) => void;
  retry?: RetryOptions;
  signal?: AbortSignal;
  cacheKey?: string;
  // Chamado ao atingir o limite de etapas; devolve quantas etapas a mais permitir (0 encerra).
  onLimitReached?: (steps: number) => Promise<number>;
  // Acrescentado a cada rodada de resultados; só anexa, então o prefixo do cache não muda.
  reminder?: string;
  // Consultado antes de cada chamada ao modelo; false encerra a tarefa (limite de custo).
  canCallModel?: () => boolean;
}

export async function runAgentLoop(options: LoopOptions): Promise<AgentRunResult> {
  const { provider, system, context, registry, onToken, onEvent, approve, onChangeApplied, signal, cacheKey } = options;
  const tools = registry.definitions();
  const usage: TokenUsage = {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cachedInputTokens: 0,
    cacheWriteTokens: 0
  };
  let toolCalls = 0;
  let lastText = "";
  const changedFiles: string[] = [];
  const commandChanges: CommandFileChange[] = [];
  const toolContext = {
    approve,
    readsImages: provider.readsImages === true,
    onChangeApplied: (change: PendingChange) => {
      if (!changedFiles.includes(change.path)) {
        changedFiles.push(change.path);
      }

      onChangeApplied?.(change);
    },
    onCommandResult: (result: CommandResult) => {
      onEvent?.({ type: "command_end", result });
    },
    onCommandChanges: (command: string, changes: CommandChange[]) => {
      for (const change of changes) {
        const index = commandChanges.findIndex(entry => entry.path === change.path);
        const previous = index === -1 ? undefined : commandChanges[index];
        const kind = previous ? mergeChangeKind(previous.kind, change.kind) : change.kind;

        if (index !== -1) {
          commandChanges.splice(index, 1);
        }

        if (kind) {
          commandChanges.push({
            path: change.path,
            kind,
            command,
            undoable: change.undoable && (previous?.undoable ?? true)
          });
        }
      }

      onEvent?.({ type: "command_changes", command, changes });
    },
    onSecretsRedacted: (tool: string, count: number, kinds: string[]) => {
      onEvent?.({ type: "secrets_redacted", tool, count, kinds });
    },
    signal,
    changedFiles: () => [...changedFiles]
  };

  const cancelled = (steps: number): AgentRunResult => ({
    answer: lastText,
    steps,
    toolCalls,
    stopReason: "cancelled",
    usage,
    changedFiles,
    commandChanges
  });

  let maxSteps = context.maxSteps;

  for (let step = 1; ; step += 1) {
    if (step > maxSteps) {
      const extra = await options.onLimitReached?.(maxSteps) ?? 0;

      if (signal?.aborted) {
        return cancelled(maxSteps);
      }

      if (extra <= 0) {
        break;
      }

      maxSteps += extra;
    }

    if (signal?.aborted) {
      return cancelled(step - 1);
    }

    onEvent?.({ type: "step", step });

    if (options.canCallModel && !options.canCallModel()) {
      return { answer: lastText, steps: step - 1, toolCalls, stopReason: "cost_limit", usage, changedFiles, commandChanges };
    }

    const compaction = compactHistory(context.history, context.contextChars);

    if (compaction.compacted > 0 || compaction.compactedArgs > 0) {
      onEvent?.({
        type: "compacted",
        results: compaction.compacted,
        args: compaction.compactedArgs,
        savedChars: compaction.savedChars
      });
    }

    let turn;

    try {
      turn = await withStreamingRetry(
        streamToken => provider.chatWithTools(
          { system, messages: context.history, tools, signal, cacheKey },
          streamToken
        ),
        onToken,
        {
          ...options.retry,
          signal,
          onRetry: info => onEvent?.({ type: "retry", ...info })
        }
      );
    } catch (error) {
      // A interrupção da requisição é cancelamento, não falha.
      if (signal?.aborted) {
        return cancelled(step);
      }

      throw error;
    }

    addUsage(usage, turn.usage);

    if (turn.usage) {
      onEvent?.({ type: "usage", usage: turn.usage });
    }
    lastText = turn.text;

    context.add({
      role: "assistant",
      content: turn.text,
      toolCalls: turn.toolCalls,
      reasoning: turn.reasoning,
      providerContent: turn.providerContent
    });

    if (turn.toolCalls.length === 0) {
      return { answer: turn.text, steps: step, toolCalls, stopReason: "done", usage, changedFiles, commandChanges };
    }

    const results: ToolResult[] = [];

    for (const call of turn.toolCalls) {
      if (signal?.aborted) {
        return cancelled(step);
      }

      toolCalls += 1;
      onEvent?.({ type: "tool_start", name: call.name, args: call.args });
      const started = Date.now();

      try {
        const { text: content, images } = await registry.executeWithImages(call.name, call.args, toolContext);
        results.push({
          callId: call.id,
          name: call.name,
          content: content || "(vazio)",
          isError: false,
          ...(images.length > 0 ? { images } : {})
        });
        onEvent?.({ type: "tool_end", name: call.name, args: call.args, step, ok: true, chars: content.length, durationMs: Date.now() - started, output: content });
      } catch (error) {
        if (error instanceof AgentCancelledError || signal?.aborted) {
          onEvent?.({ type: "tool_end", name: call.name, args: call.args, step, ok: false, chars: 0, durationMs: Date.now() - started, error: "Tarefa cancelada pelo usuário." });
          return cancelled(step);
        }

        const message = error instanceof Error ? error.message : String(error);
        results.push({ callId: call.id, name: call.name, content: message, isError: true });
        const denied = error instanceof ToolDeniedError ? error.kind : undefined;
        onEvent?.({ type: "tool_end", name: call.name, args: call.args, step, ok: false, chars: 0, durationMs: Date.now() - started, error: message, denied });
      }
    }

    context.add({ role: "tool", results, ...(options.reminder ? { reminder: options.reminder } : {}) });
  }

  return {
    answer: lastText,
    steps: maxSteps,
    toolCalls,
    stopReason: "limit_reached",
    usage,
    changedFiles,
    commandChanges
  };
}

function addUsage(total: TokenUsage, turn: TokenUsage | null): void {
  if (!turn) {
    return;
  }

  total.inputTokens = (total.inputTokens ?? 0) + (turn.inputTokens ?? 0);
  total.cachedInputTokens = (total.cachedInputTokens ?? 0) + (turn.cachedInputTokens ?? 0);
  total.cacheWriteTokens = (total.cacheWriteTokens ?? 0) + (turn.cacheWriteTokens ?? 0);
  total.outputTokens = (total.outputTokens ?? 0) + (turn.outputTokens ?? 0);
  total.totalTokens = (total.totalTokens ?? 0) + (turn.totalTokens ?? 0);
}
