import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import type { AgentEvent, AgentRunResult } from "../agents/agent-loop.js";
import { CodingAgent } from "../agents/coding-agent.js";
import type { ApprovalDecision, ApprovalRequest } from "../agents/tool-registry.js";
import { approvalNotice, describeApproval, taskEndNotice, taskErrorNotice } from "../cli/notices.js";
import { providerNames, type ProviderName } from "../config/models.js";
import { autoApproves, permissionMode, type PermissionMode } from "../config/permissions.js";
import { isModelAllowed, isProviderAllowed, modelsFor } from "../config/policy.js";
import { agentSummary, approvalSummary, isConfigured } from "../core/agent-shared.js";
import { auditCallArgs, auditCallError, auditText } from "../core/audit.js";
import { ChatManager } from "../core/chat.js";
import { calculateCost } from "../core/costs.js";
import { notifyMinSeconds, notifyState, sendTelegram, telegramConfig } from "../core/notify.js";
import type { LocalSession } from "../core/session-setup.js";
import { spendStatus, type SpendGuard } from "../core/spend-guard.js";
import { saveToolCall } from "../database/tool-log.js";
import type { McpManager } from "../mcp/manager.js";
import { createProvider } from "../providers/index.js";
import { describeProviderError } from "../providers/errors.js";
import { supportsTools, type ToolImage } from "../providers/types.js";
import { parsePlan, type PlanStep } from "../agents/plan.js";
import { applySkill, findSkill, listSkills } from "../config/skills.js";
import { loadSettings } from "../config/settings.js";
import { MAX_PROMPT_IMAGES } from "../core/prompt-images.js";
import { assertImagesAllowed, detectImageType, formatSize } from "../tools/read-image.js";
import { browserManager } from "../tools/browser.js";

// Uma conversa com o agente controlada pela página web. Roda uma tarefa por vez, transmite os
// eventos para quem estiver conectado (o celular, o navegador do PC) e guarda o histórico da
// conversa em memória para quem reconectar ver o que perdeu. As aprovações ficam pendentes até
// a página responder; o modo de permissão vale como no terminal.

export type WebEvent =
  | { type: "user"; text: string; skill?: string; images?: string[] }
  | { type: "plan"; steps: PlanStep[] }
  // O que o navegador do agente está vendo (print JPEG em base64).
  | { type: "browser"; url: string; title: string; image: string }
  | { type: "text"; text: string }
  | { type: "tool"; id: string; name: string; label: string; status: "running" | "ok" | "error" | "denied"; detail?: string }
  | { type: "approval"; id: string; kind: ApprovalRequest["kind"]; title: string; body: string; details: string[] }
  | { type: "approval_result"; id: string; decision: ApprovalDecision; auto: boolean }
  | { type: "done"; stopReason: AgentRunResult["stopReason"]; changedFiles: string[]; costUsd: number | null; steps: number }
  | { type: "error"; message: string }
  | { type: "notice"; message: string };

export interface WebState {
  project: string;
  running: boolean;
  provider: ProviderName;
  model: string;
  permissions: PermissionMode;
  spend: string;
  pendingApprovals: number;
}

export interface UploadedImage {
  name: string;
  // Conteúdo em base64, como o navegador lê o arquivo.
  data: string;
}

export interface SubmitOptions {
  skill?: string;
  images?: UploadedImage[];
}

export interface SkillOption {
  id: string;
  label: string;
}

export interface ModelOption {
  provider: ProviderName;
  models: string[];
}

type Listener = (event: WebEvent | { type: "state"; state: WebState }) => void;

// Quantos eventos ficam para quem reconecta (os textos longos contam como um só).
const MAX_TRANSCRIPT = 400;
// Corpo de uma aprovação (diff, comando) mostrado na página.
const MAX_APPROVAL_BODY = 60_000;

function toolLabel(name: string, args: Record<string, unknown>): string {
  const value = args.path ?? args.query ?? args.command ?? args.message;
  return typeof value === "string" ? `${name} ${value.length > 120 ? `${value.slice(0, 119)}…` : value}` : name;
}

function approvalView(request: ApprovalRequest): { title: string; body: string; details: string[] } {
  if (request.kind === "file") {
    return {
      title: `${request.change.kind === "create" ? "Criar" : "Alterar"} ${request.change.path}`,
      body: request.change.diff,
      details: []
    };
  }

  if (request.kind === "commit") {
    return {
      title: `Commit de ${request.plan.files.length} arquivo(s)`,
      body: [request.plan.message, "", ...request.plan.status, "", request.plan.stat].join("\n").trim(),
      details: request.plan.hooks.length > 0 ? [`Hooks ativos: ${request.plan.hooks.join(", ")}`] : []
    };
  }

  if (request.kind === "browser") {
    return { title: `Navegador: ${request.action}`, body: request.url, details: [request.reason] };
  }

  if (request.kind === "mcp") {
    return {
      title: `Ferramenta ${request.tool} (MCP ${request.server})`,
      body: JSON.stringify(request.args, null, 2),
      details: []
    };
  }

  return { title: "Rodar comando", body: request.command, details: request.details };
}

export class WebAgentSession {
  private readonly chat: ChatManager;
  private readonly listeners = new Set<Listener>();
  private transcript: WebEvent[] = [];
  private readonly pending = new Map<string, (decision: ApprovalDecision) => void>();
  private controller: AbortController | null = null;
  private lastNoticeError: string | null = null;

  constructor(
    private readonly local: LocalSession,
    private readonly spend: SpendGuard,
    private readonly mcp: McpManager | null,
    // Endereço da página, para o link nos avisos do Telegram.
    private readonly publicUrl: string | null = null,
    // Para os testes: a conversa com um provedor falso.
    chat?: ChatManager
  ) {
    if (chat) {
      this.chat = chat;
      return;
    }

    const available = this.availableProviders();

    if (available.length === 0) {
      throw new Error("Nenhuma API configurada. Preencha a chave de pelo menos um provedor no .env.");
    }

    this.chat = new ChatManager(createProvider(available[0]), available[0]);
  }

  private availableProviders(): ProviderName[] {
    return providerNames.filter(name => isConfigured(name) && isProviderAllowed(name));
  }

  get project(): string {
    return basename(this.local.workspace.root);
  }

  get running(): boolean {
    return this.controller !== null;
  }

  state(): WebState {
    const provider = this.chat.getProvider();
    return {
      project: this.project,
      running: this.running,
      provider: this.chat.getProviderName(),
      model: provider.model,
      permissions: permissionMode(),
      spend: spendStatus(this.local.policy.costLimits),
      pendingApprovals: this.pending.size
    };
  }

  models(): ModelOption[] {
    return this.availableProviders().map(provider => ({
      provider,
      models: modelsFor(provider).filter(model => isModelAllowed(provider, model))
    }));
  }

  skills(): SkillOption[] {
    return listSkills().map(skill => ({ id: skill.id, label: skill.label }));
  }

  history(): WebEvent[] {
    return [...this.transcript];
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private broadcast(event: WebEvent | { type: "state"; state: WebState }): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Conexão que caiu: sai da lista quando o servidor perceber.
      }
    }
  }

  private emit(event: WebEvent): void {
    const last = this.transcript.at(-1);

    // Pedaços de texto seguidos viram um só no histórico.
    if (event.type === "plan" || event.type === "browser") {
      // Só o plano (e o print do navegador) mais recente da tarefa atual.
      let index = -1;

      for (let i = this.transcript.length - 1; i >= 0 && this.transcript[i].type !== "user"; i--) {
        if (this.transcript[i].type === event.type) {
          index = i;
          break;
        }
      }

      if (index >= 0) {
        this.transcript.splice(index, 1);
      }

      this.transcript.push(event);
    } else if (event.type === "text" && last?.type === "text") {
      last.text += event.text;
    } else if (event.type === "tool" && event.status !== "running") {
      let index = -1;

      for (let i = this.transcript.length - 1; i >= 0 && index < 0; i--) {
        const item = this.transcript[i];
        index = item.type === "tool" && item.id === event.id ? i : -1;
      }

      if (index >= 0) {
        this.transcript[index] = event;
      } else {
        this.transcript.push(event);
      }
    } else {
      this.transcript.push(event.type === "text" ? { ...event } : event);
    }

    if (this.transcript.length > MAX_TRANSCRIPT) {
      this.transcript = this.transcript.slice(-MAX_TRANSCRIPT);
    }

    this.broadcast(event);
  }

  private publishState(): void {
    this.broadcast({ type: "state", state: this.state() });
  }

  setModel(provider: ProviderName, model: string): void {
    if (this.running) {
      throw new Error("Espere a tarefa atual terminar para trocar de modelo.");
    }

    if (!this.availableProviders().includes(provider)) {
      throw new Error(`Provedor indisponível: ${provider}.`);
    }

    if (!isModelAllowed(provider, model) || !modelsFor(provider).includes(model)) {
      throw new Error(`Modelo não permitido: ${model}.`);
    }

    const next = createProvider(provider);
    next.model = model;
    this.chat.newConversation(next, provider);
    this.transcript = [];
    this.emit({ type: "notice", message: `Nova conversa com ${next.name} ${model}.` });
    this.publishState();
  }

  newConversation(): void {
    if (this.running) {
      throw new Error("Espere a tarefa atual terminar ou cancele antes de começar outra conversa.");
    }

    const provider = this.chat.getProvider();
    this.chat.newConversation(provider, this.chat.getProviderName());
    this.transcript = [];
    this.emit({ type: "notice", message: "Nova conversa." });
    this.publishState();
  }

  resolveApproval(id: string, decision: ApprovalDecision): boolean {
    const resolve = this.pending.get(id);

    if (!resolve) {
      return false;
    }

    this.pending.delete(id);
    resolve(decision);
    return true;
  }

  cancel(): boolean {
    if (!this.controller) {
      return false;
    }

    this.controller.abort();

    for (const [id, resolve] of this.pending) {
      this.pending.delete(id);
      resolve("cancel");
    }

    return true;
  }

  private sendNotice(kind: "task_end" | "task_error" | "approval", text: string | null): void {
    const config = telegramConfig();

    if (!text || !config || notifyState() !== "on") {
      return;
    }

    const withLink = this.publicUrl ? `${text}\n${this.publicUrl}` : text;

    void sendTelegram(withLink, config).then(result => {
      this.lastNoticeError = result.ok ? null : result.error;
      this.local.audit.record("notify", { kind, ok: result.ok, channel: "web" });
    });
  }

  // Começa uma tarefa. Erros de entrada (vazia, outra em andamento) voltam como exceção;
  // erros da própria tarefa viram evento "error".
  submit(goal: string, options: SubmitOptions = {}): void {
    const text = goal.trim();

    if (!text) {
      throw new Error("Mensagem vazia.");
    }

    if (this.running) {
      throw new Error("Já há uma tarefa em andamento. Espere ou cancele.");
    }

    const provider = this.chat.getProvider();

    if (!supportsTools(provider)) {
      throw new Error(`${provider.name} ainda não suporta o modo agente. Troque de modelo.`);
    }

    const skill = options.skill ? findSkill(options.skill) : null;

    if (options.skill && !skill) {
      throw new Error(`Skill desconhecida: ${options.skill}.`);
    }

    const images = this.validateImages(options.images ?? [], provider.readsImages === true);

    const { audit } = this.local;

    if (!audit.healthy) {
      throw new Error("Auditoria indisponível: a política da empresa exige o registro. Reinicie o ai-hub serve.");
    }

    const blocked = this.spend.block(this.chat.getProviderName(), provider.model);

    if (blocked) {
      throw new Error(blocked);
    }

    this.controller = new AbortController();
    this.emit({
      type: "user",
      text,
      ...(skill ? { skill: skill.label } : {}),
      ...(images.length > 0 ? { images: (options.images ?? []).map(image => image.name) } : {})
    });
    this.publishState();
    void this.run(skill ? applySkill(skill, text) : text, images).finally(() => {
      this.controller = null;
      this.publishState();
    });
  }

  // Mesmas regras das imagens do terminal: política, modelo com visão, formato pelos bytes,
  // MAX_IMAGE_BYTES e no máximo MAX_PROMPT_IMAGES por mensagem.
  private validateImages(uploads: UploadedImage[], readsImages: boolean): ToolImage[] {
    if (uploads.length === 0) {
      return [];
    }

    assertImagesAllowed();

    if (!readsImages) {
      throw new Error("Este modelo não lê imagens. Troque de modelo (Claude, GPT, Gemini e Grok leem).");
    }

    if (uploads.length > MAX_PROMPT_IMAGES) {
      throw new Error(`No máximo ${MAX_PROMPT_IMAGES} imagens por mensagem.`);
    }

    const limit = loadSettings().maxImageBytes;

    return uploads.map(upload => {
      const data = Buffer.from(upload.data, "base64");

      if (data.length > limit) {
        throw new Error(`${upload.name}: imagem grande demais (${formatSize(data.length)}; limite ${formatSize(limit)}).`);
      }

      const mimeType = detectImageType(data);

      if (!mimeType) {
        throw new Error(`${upload.name}: só PNG, JPEG ou WebP.`);
      }

      return { mimeType, data: data.toString("base64") };
    });
  }

  private async run(goal: string, images: ToolImage[] = []): Promise<void> {
    const { audit, journal, workspace } = this.local;
    const provider = this.chat.getProvider();

    if (!supportsTools(provider)) {
      return;
    }

    const providerName = this.chat.getProviderName();
    const signal = this.controller!.signal;
    const agent = new CodingAgent(provider, workspace, this.chat.getHistory(), this.mcp);
    const task = journal.begin(goal);
    const runId = randomUUID();
    const startedAt = Date.now();
    const minNoticeMs = notifyMinSeconds() * 1000;
    const toolIds: string[] = [];
    let taskSpent = 0;
    let costStop: string | null = null;

    audit.record("task_start", {
      task: runId,
      provider: providerName,
      model: provider.model,
      promptChars: goal.length,
      ...(images.length > 0 ? { images: images.length } : {}),
      channel: "web"
    });

    const onEvent = (event: AgentEvent): void => {
      // O plano vira checklist, não uma linha de ferramenta.
      if (event.type === "tool_start" && event.name === "update_plan") {
        toolIds.push("plan");
      } else if (event.type === "tool_start") {
        const id = randomUUID();
        toolIds.push(id);
        this.emit({ type: "tool", id, name: event.name, label: toolLabel(event.name, event.args), status: "running" });
      }

      if (event.type === "tool_end") {
        const id = toolIds.shift() ?? randomUUID();

        if (event.ok && event.name.startsWith("browser_") && browserManager.lastSnapshot) {
          const { url, title, screenshot } = browserManager.lastSnapshot;
          this.emit({ type: "browser", url, title, image: screenshot });
        }

        if (event.name === "update_plan") {
          try {
            if (event.ok) {
              this.emit({ type: "plan", steps: parsePlan(String(event.args.plan)) });
            }
          } catch {
            // Plano inválido: a ferramenta já devolveu o erro ao modelo.
          }
        } else {
          this.emit({
            type: "tool",
            id,
            name: event.name,
            label: toolLabel(event.name, event.args),
            status: event.ok ? "ok" : event.denied ? "denied" : "error",
            ...(event.ok ? {} : { detail: (event.error ?? "").slice(0, 500) })
          });
        }

        audit.record("tool", {
          task: runId,
          tool: event.name,
          args: auditCallArgs(event.name, event.args),
          ok: event.ok,
          ...(event.denied ? { denied: event.denied } : {}),
          ...(event.error && !event.denied ? auditCallError(event.name, event.error) : {}),
          durationMs: event.durationMs
        });

        try {
          saveToolCall({
            workspaceRoot: workspace.root,
            runId,
            provider: providerName,
            model: provider.model,
            step: event.step,
            tool: event.name,
            args: event.args,
            ok: event.ok,
            error: event.error,
            outputChars: event.chars,
            durationMs: event.durationMs
          });
        } catch {
          // O /log é auxiliar.
        }
      }

      if (event.type === "secrets_redacted") {
        audit.record("secrets_redacted", { task: runId, tool: event.tool, count: event.count, kinds: event.kinds });
      }

      if (event.type === "usage") {
        taskSpent += this.spend.track(providerName, provider.model, event.usage);
      }

      if (event.type === "retry") {
        this.emit({ type: "notice", message: `${provider.name} instável; tentando de novo (${event.attempt}/${event.maxAttempts})…` });
      }
    };

    const approve = async (request: ApprovalRequest): Promise<ApprovalDecision> => {
      const id = randomUUID();

      if (autoApproves(request)) {
        audit.record("approval", { task: runId, ...approvalSummary(request), decision: "approve", auto: permissionMode(), channel: "web" });
        this.emit({ type: "approval_result", id, decision: "approve", auto: true });
        this.emit({ type: "notice", message: `Aprovado sozinho (${permissionMode()}): ${describeApproval(request)}` });
        return "approve";
      }

      const view = approvalView(request);
      const body = view.body.length > MAX_APPROVAL_BODY
        ? `${view.body.slice(0, MAX_APPROVAL_BODY)}\n[… cortado na página: ${view.body.length} caracteres no total]`
        : view.body;
      const askedAt = Date.now();
      const timer = setTimeout(
        () => this.sendNotice("approval", approvalNotice(this.project, request, Date.now() - askedAt)),
        minNoticeMs
      );

      const decision = await new Promise<ApprovalDecision>(resolve => {
        this.pending.set(id, resolve);
        this.emit({ type: "approval", id, kind: request.kind, title: view.title, body, details: view.details });
        this.publishState();

        if (signal.aborted) {
          this.pending.delete(id);
          resolve("cancel");
        }
      }).finally(() => clearTimeout(timer));

      audit.record("approval", { task: runId, ...approvalSummary(request), decision, channel: "web" });
      this.emit({ type: "approval_result", id, decision, auto: false });
      this.publishState();
      return decision;
    };

    try {
      const result = await agent.run(
        goal,
        token => this.emit({ type: "text", text: token }),
        onEvent,
        approve,
        change => journal.record(task, change),
        signal,
        // Sem pergunta no meio: a tarefa para no limite e a pessoa pede para continuar.
        async () => 0,
        () => {
          costStop = this.spend.block(providerName, provider.model, taskSpent);
          return costStop === null;
        },
        images
      );

      const cost = calculateCost({
        provider: providerName,
        model: provider.model,
        inputTokens: result.usage.inputTokens ?? 0,
        outputTokens: result.usage.outputTokens ?? 0,
        cachedInputTokens: result.usage.cachedInputTokens ?? 0,
        cacheWriteTokens: result.usage.cacheWriteTokens ?? 0
      });

      if (result.stopReason === "cost_limit" && costStop) {
        this.emit({ type: "notice", message: `Tarefa parada: ${costStop}` });
      }

      if (result.stopReason === "limit_reached") {
        this.emit({ type: "notice", message: `Tarefa parada em ${result.steps} etapas, antes da resposta final. Peça para continuar.` });
      }

      const changedFiles = [...new Set([...result.changedFiles, ...result.commandChanges.map(change => change.path)])];
      this.emit({ type: "done", stopReason: result.stopReason, changedFiles, costUsd: cost?.totalCost ?? null, steps: result.steps });

      audit.record("task_end", {
        task: runId,
        provider: providerName,
        model: provider.model,
        stopReason: result.stopReason,
        steps: result.steps,
        toolCalls: result.toolCalls,
        inputTokens: result.usage.inputTokens ?? 0,
        outputTokens: result.usage.outputTokens ?? 0,
        estimatedCostUsd: cost?.totalCost ?? null,
        changedFiles: result.changedFiles,
        commandChangedFiles: result.commandChanges.map(change => change.path),
        channel: "web"
      });

      const durationMs = Date.now() - startedAt;

      if (durationMs >= minNoticeMs) {
        this.sendNotice("task_end", taskEndNotice({ project: this.project, result, durationMs, costUsd: cost?.totalCost ?? null }));
      }

      this.chat.recordAgentRun(goal, agentSummary(result), result.usage);
    } catch (error) {
      const message = describeProviderError(error, provider.name);
      audit.record("task_error", { task: runId, error: auditText(message), channel: "web" });
      this.emit({ type: "error", message });

      if (Date.now() - startedAt >= minNoticeMs) {
        this.sendNotice("task_error", taskErrorNotice(this.project, message, Date.now() - startedAt));
      }
    } finally {
      journal.discardIfEmpty(task);
    }
  }

  get noticeError(): string | null {
    return this.lastNoticeError;
  }
}
