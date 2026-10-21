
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
    onToken?: TokenHandler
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
    };

    // Executa a requisição com streaming
    const answer = await this.provider.chat(
      messages,
      onToken,
      onUsage
    );

    // Cria a sessão somente após resposta bem-sucedida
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
      const usage: TokenUsage = tokenUsage;

      saveUsage({
        session_id: this.sessionId,
        provider: this.providerName,
        model: this.provider.model,
        input_tokens: usage.inputTokens,
        output_tokens: usage.outputTokens,
        total_tokens: usage.totalTokens
      });
    }

    return answer;
  }
}
