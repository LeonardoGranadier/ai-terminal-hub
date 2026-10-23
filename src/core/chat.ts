
import type {
  AIProvider,
  ChatMessage,
  TokenHandler,
  TokenUsage,
  UsageHandler
} from "../providers/types.js";

import type {
  ProviderName
} from "../config/models.js";

import {
  createSession,
  getMessages,
  saveExchange,
  clearSession
} from "../database/sessions.js";

import {
  saveUsage
} from "../database/usage.js";

import {
  withStreamingRetry,
  type RetryInfo
} from "./retry.js";

export class ChatManager {
  private history: ChatMessage[] = [];
  private sessionId: number | null = null;

  constructor(
    private provider: AIProvider,
    private providerName: ProviderName
  ) {}

  // Retorna o provedor atual
  getProvider(): AIProvider {
    return this.provider;
  }

  // Retorna o nome do provedor
  getProviderName(): ProviderName {
    return this.providerName;
  }

  // Retorna o ID da sessão atual
  getSessionId(): number | null {
    return this.sessionId;
  }

  // Retorna uma cópia do histórico
  getHistory(): ChatMessage[] {
    return [...this.history];
  }

  // Recupera uma sessão existente
  setSession(
    id: number,
    provider: AIProvider,
    name: ProviderName
  ): void {
    this.sessionId = id;
    this.provider = provider;
    this.providerName = name;
    this.history = getMessages(id);
  }

  // Inicia uma nova conversa sem criar sessão vazia
  newConversation(
    provider: AIProvider,
    name: ProviderName
  ): void {
    this.sessionId = null;
    this.history = [];
    this.provider = provider;
    this.providerName = name;
  }

  // Limpa o histórico atual
  clear(): void {
    if (this.sessionId !== null) {
      clearSession(this.sessionId);
    }

    this.history = [];
  }

  // Envia mensagem, recebe resposta e salva o consumo
  async send(
    prompt: string,
    onToken?: TokenHandler,
    onRetry?: (info: RetryInfo) => void,
    signal?: AbortSignal,
    onUsageReported?: UsageHandler
  ): Promise<string> {
    const messages: ChatMessage[] = [
      ...this.history,
      {
        role: "user",
        content: prompt
      }
    ];

    let tokenUsage: TokenUsage | null = null;

    const onUsage: UsageHandler = usage => {
      tokenUsage = usage;
      onUsageReported?.(usage);
    };

    // Executa a requisição com streaming (com novas tentativas em erros temporários)
    const answer = await withStreamingRetry(
      streamToken => this.provider.chat(
        messages,
        streamToken,
        onUsage,
        signal
      ),
      onToken,
      { onRetry, signal }
    );

    this.recordExchange(prompt, answer, tokenUsage);

    return answer;
  }

  // Registra uma execução do /agent na conversa: pedido, resposta final e consumo
  recordAgentRun(
    goal: string,
    answer: string,
    usage: TokenUsage
  ): void {
    this.recordExchange(goal, answer, usage);
  }

  // Cria a sessão se necessário, salva a troca e o consumo
  private recordExchange(
    prompt: string,
    answer: string,
    tokenUsage: TokenUsage | null
  ): void {
    if (this.sessionId === null) {
      const session = createSession(
        this.providerName,
        this.provider.model
      );

      this.sessionId = session.id;
    }

    // Salva pergunta e resposta no SQLite
    saveExchange(
      this.sessionId,
      prompt,
      answer
    );

    // Atualiza o histórico em memória
    this.history.push(
      {
        role: "user",
        content: prompt
      },
      {
        role: "assistant",
        content: answer
      }
    );

    // Registra o consumo quando a API fornece métricas
    if (tokenUsage !== null) {
      saveUsage({
        session_id: this.sessionId,
        provider: this.providerName,
        model: this.provider.model,
        input_tokens: tokenUsage.inputTokens,
        output_tokens: tokenUsage.outputTokens,
        total_tokens: tokenUsage.totalTokens,
        cached_input_tokens: tokenUsage.cachedInputTokens ?? null,
        cache_write_tokens: tokenUsage.cacheWriteTokens ?? null
      });
    }
  }
}
