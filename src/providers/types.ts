
export type Role = "user" | "assistant";

export interface ChatMessage {
  role: Role;
  content: string;
  // Imagens anexadas pelo usuário no prompt. Só ficam na memória da conversa atual: o
  // histórico salvo guarda apenas o texto.
  images?: ToolImage[];
}

export type TokenHandler = (token: string) => void;

export interface TokenUsage {
  // Total de tokens de entrada, incluindo os lidos e gravados em cache.
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  // Parte da entrada lida do cache (cobrada mais barato).
  cachedInputTokens?: number | null;
  // Parte da entrada gravada em cache (Anthropic cobra um adicional).
  cacheWriteTokens?: number | null;
}

export type UsageHandler = (usage: TokenUsage) => void;

export interface AIProvider {
  name: string;
  model: string;
  // O modelo enxerga imagens (anexadas no prompt ou devolvidas por ferramentas).
  readonly readsImages?: boolean;

  chat(
    messages: ChatMessage[],
    onToken?: TokenHandler,
    onUsage?: UsageHandler,
    signal?: AbortSignal
  ): Promise<string>;
}

// ---- Tool calling (usado pelo Coding Agent) ----

export interface JsonSchemaProperty {
  type: "string" | "integer" | "number" | "boolean";
  description?: string;
}

export interface ToolInputSchema {
  type: "object";
  // Ferramentas MCP trazem schemas mais ricos (listas, objetos, enum), já reduzidos a um
  // subconjunto que todos os provedores aceitam.
  properties: Record<string, JsonSchemaProperty | Record<string, unknown>>;
  required?: string[];
}

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: ToolInputSchema;
}

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  // Assinatura opaca que o Gemini exige de volta junto com a chamada.
  thoughtSignature?: string;
}

// Imagem devolvida por uma ferramenta (read_file de um PNG, por exemplo), em base64.
export interface ToolImage {
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  data: string;
}

export interface ToolResult {
  callId: string;
  name: string;
  content: string;
  isError: boolean;
  images?: ToolImage[];
}

export type AgentMessage =
  | { role: "user"; content: string; images?: ToolImage[] }
  // reasoning: raciocínio devolvido por alguns modelos (ex.: deepseek-reasoner),
  // que precisa ser reenviado durante a mesma tarefa.
  // providerContent: resposta original do provedor, reenviada sem alteração
  // (preserva raciocínio e o prefixo do cache).
  | {
      role: "assistant";
      content: string;
      toolCalls: ToolCall[];
      reasoning?: string;
      providerContent?: ProviderContent;
    }
  // reminder: texto do próprio harness enviado depois dos resultados, na mesma mensagem.
  | { role: "tool"; results: ToolResult[]; reminder?: string };

export interface ProviderContent {
  provider: string;
  items: unknown[];
}

export interface AgentRequest {
  system: string;
  messages: AgentMessage[];
  tools: ToolDefinition[];
  signal?: AbortSignal;
  // Identificador estável (por workspace) para os provedores roteiarem ao mesmo cache.
  cacheKey?: string;
}

export interface AgentTurn {
  text: string;
  toolCalls: ToolCall[];
  usage: TokenUsage | null;
  reasoning?: string;
  providerContent?: ProviderContent;
}

export interface ToolCallingProvider {
  // O modelo enxerga imagens nos resultados das ferramentas.
  readonly readsImages?: boolean;

  chatWithTools(
    request: AgentRequest,
    onToken?: TokenHandler
  ): Promise<AgentTurn>;
}

export function supportsTools(
  provider: AIProvider
): provider is AIProvider & ToolCallingProvider {
  return typeof (provider as Partial<ToolCallingProvider>).chatWithTools === "function";
}
