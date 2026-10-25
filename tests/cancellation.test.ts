import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import type { Interface } from "node:readline/promises";
import { AgentContext } from "../src/agents/agent-context.js";
import { runAgentLoop } from "../src/agents/agent-loop.js";
import { createDefaultTools } from "../src/agents/tool-registry.js";
import { InterruptController } from "../src/cli/interrupts.js";
import { withStreamingRetry } from "../src/core/retry.js";
import type {
  AgentRequest,
  AgentTurn,
  AIProvider,
  ToolCallingProvider
} from "../src/providers/types.js";
import { runWorkspaceCommand } from "../src/tools/run-command.js";
import { ProjectContext } from "../src/workspace/project-context.js";

let root: string;
let workspace: ProjectContext;

before(() => {
  root = mkdtempSync(join(tmpdir(), "ai-hub-cancel-"));
  writeFileSync(join(root, "hang.js"), "setInterval(() => {}, 1000);\n");
  writeFileSync(join(root, "a.ts"), "export const a = 1;\n");
  workspace = new ProjectContext(root);
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

// Fake de readline: a pergunta só termina quando o signal é abortado ou quando a entrada
// fecha (Ctrl+D), que rejeita a pergunta pendente como o readline real.
function fakeReadline(): Interface & { close(): void } {
  const rl = new EventEmitter() as EventEmitter & { question: unknown; close(): void };
  let rejectPending: ((error: Error) => void) | null = null;

  rl.question = (_prompt: string, options: { signal: AbortSignal }) =>
    new Promise((_resolve, reject) => {
      rejectPending = reject;
      options.signal.addEventListener("abort", () => reject(new Error("AbortError")), { once: true });
    });
  rl.close = () => {
    rejectPending?.(new Error("Aborted with Ctrl+D"));
    rl.emit("close");
  };

  return rl as unknown as Interface & { close(): void };
}

describe("InterruptController", () => {
  it("cancela a tarefa e força a saída no segundo toque", () => {
    const interrupts = new InterruptController(fakeReadline());
    const signal = interrupts.startTask();

    assert.equal(interrupts.handle(), "task_cancelled");
    assert.equal(signal.aborted, true);
    assert.equal(interrupts.handle(), "force_exit");
  });

  it("no prompt, interrompe a pergunta e só sai com dois toques próximos", async () => {
    let clock = 10_000;
    const interrupts = new InterruptController(fakeReadline(), () => clock);

    const first = interrupts.ask("Você ❯ ");
    interrupts.handle();
    assert.equal(await first, null);
    assert.equal(interrupts.exitRequested, false);

    clock += 5_000;
    const second = interrupts.ask("Você ❯ ");
    interrupts.handle();
    assert.equal(await second, null);
    assert.equal(interrupts.exitRequested, false);

    clock += 500;
    const third = interrupts.ask("Você ❯ ");
    interrupts.handle();
    assert.equal(await third, null);
    assert.equal(interrupts.exitRequested, true);
  });

  it("Ctrl+D (entrada fechada) pede a saída em vez de quebrar, inclusive nas próximas perguntas", async () => {
    const rl = fakeReadline();
    const interrupts = new InterruptController(rl);

    const pending = interrupts.ask("❯ ");
    rl.close();
    assert.equal(await pending, null);
    assert.equal(interrupts.exitRequested, true);

    // Uma aprovação depois do fechamento não espera nem lança: a tarefa é cancelada.
    assert.equal(await interrupts.ask("Aplicar?", interrupts.startTask()), null);
  });

  it("fim da entrada por pipe: a pergunta pendente, que o readline não rejeita, termina", async () => {
    const rl = fakeReadline();
    const interrupts = new InterruptController(rl);

    const pending = interrupts.ask("❯ ");
    rl.emit("close");
    assert.equal(await pending, null);
    assert.equal(interrupts.exitRequested, true);
  });

  it("pergunta de aprovação termina quando a tarefa é cancelada", async () => {
    const interrupts = new InterruptController(fakeReadline());
    const signal = interrupts.startTask();
    const answer = interrupts.ask("Aplicar?", signal);

    interrupts.handle();

    assert.equal(await answer, null);
  });
});

describe("cancelamento no agent loop", () => {
  class HangingProvider implements AIProvider, ToolCallingProvider {
    name = "Fake";
    model = "fake";
    calls = 0;

    async chat(): Promise<string> {
      return "";
    }

    chatWithTools(request: AgentRequest): Promise<AgentTurn> {
      this.calls += 1;
      return new Promise((_resolve, reject) => {
        request.signal?.addEventListener("abort", () => reject(new Error("Request was aborted.")), { once: true });
      });
    }
  }

  it("interrompe a requisição em andamento sem tratar como erro", async () => {
    const provider = new HangingProvider();
    const controller = new AbortController();
    const context = new AgentContext(workspace, 5);
    context.add({ role: "user", content: "x" });

    const run = runAgentLoop({
      provider,
      system: "sys",
      context,
      registry: createDefaultTools(workspace),
      signal: controller.signal
    });

    setTimeout(() => controller.abort(), 50);
    const result = await run;

    assert.equal(result.stopReason, "cancelled");
    assert.equal(provider.calls, 1);
  });

  it("interrompe um comando aprovado e encerra a tarefa", async () => {
    const controller = new AbortController();
    const turns: AgentTurn[] = [
      { text: "", toolCalls: [{ id: "c", name: "run_command", args: { command: "node hang.js" } }], usage: null }
    ];
    const provider: AIProvider & ToolCallingProvider = {
      name: "Fake",
      model: "fake",
      chat: async () => "",
      chatWithTools: async () => turns.shift()!
    };
    const context = new AgentContext(workspace, 5);
    context.add({ role: "user", content: "rode" });

    const started = Date.now();
    const result = await runAgentLoop({
      provider,
      system: "sys",
      context,
      registry: createDefaultTools(workspace),
      signal: controller.signal,
      approve: async () => {
        setTimeout(() => controller.abort(), 200);
        return "approve";
      }
    });

    assert.equal(result.stopReason, "cancelled");
    assert.ok(Date.now() - started < 5_000, "não esperou o timeout do comando");
  });
});

describe("cancelamento em comandos e novas tentativas", () => {
  it("runWorkspaceCommand encerra o processo ao abortar", async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 200);

    const result = await runWorkspaceCommand(workspace, "node", ["hang.js"], 30_000, controller.signal);

    assert.equal(result.cancelled, true);
    assert.equal(result.timedOut, false);
  });

  it("não tenta de novo depois do cancelamento", async () => {
    const controller = new AbortController();
    let calls = 0;

    await assert.rejects(
      withStreamingRetry(
        async () => {
          calls += 1;
          controller.abort();
          throw Object.assign(new Error("busy"), { status: 503 });
        },
        undefined,
        { signal: controller.signal, sleep: async () => {} }
      )
    );

    assert.equal(calls, 1);
  });

  it("a espera entre tentativas é interrompida pelo cancelamento", async () => {
    const controller = new AbortController();
    const started = Date.now();

    await assert.rejects(
      withStreamingRetry(
        async () => {
          throw Object.assign(new Error("busy"), { status: 503 });
        },
        undefined,
        {
          signal: controller.signal,
          baseDelayMs: 10_000,
          onRetry: () => setTimeout(() => controller.abort(), 50)
        }
      )
    );

    assert.ok(Date.now() - started < 2_000);
  });
});

describe("entrada por pipe (não interativa)", () => {
  it("linhas que chegam com a CLI ocupada ficam na fila e são lidas em ordem, inclusive depois do fim da entrada", async () => {
    const rl = fakeReadline();
    const echoed: string[] = [];
    const interrupts = new InterruptController(rl, Date.now, { queueLines: true, echo: (prompt, line) => echoed.push(prompt + line) });

    // Sem pergunta pendente, o readline emite "line": é o que se perdia.
    rl.emit("line", "/mode chat");
    rl.emit("line", "segunda");
    rl.close();

    assert.equal(interrupts.exitRequested, false, "ainda há linhas na fila");
    assert.equal(await interrupts.ask("❯ "), "/mode chat");
    assert.equal(await interrupts.ask("Aplicar? "), "segunda");
    assert.deepEqual(echoed, ["❯ /mode chat", "Aplicar? segunda"]);

    assert.equal(interrupts.exitRequested, true, "fila vazia e entrada fechada: sai");
    assert.equal(await interrupts.ask("❯ "), null);
  });

  it("num terminal interativo, nada fica na fila (uma linha digitada antes não responde uma aprovação)", async () => {
    const rl = fakeReadline();
    const interrupts = new InterruptController(rl);

    rl.emit("line", "s");
    const pending = interrupts.ask("Aplicar? ");
    interrupts.handle();
    assert.equal(await pending, null);
  });
});
