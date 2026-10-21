
export type Role = "user" | "assistant";

export interface ChatMessage {
  role: Role;
  content: string;
}

export type TokenHandler = (token: string) => void;

export interface TokenUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
}

export type UsageHandler = (usage: TokenUsage) => void;

export interface AIProvider {
  name: string;
  model: string;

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
  properties: Record<string, JsonSchemaProperty>;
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

export interface ToolResult {
  callId: string;
  name: string;
  content: string;
  isError: boolean;
}

export type AgentMessage =
  | { role: "user"; content: string }
  // reasoning: raciocínio devolvido por alguns modelos (ex.: deepseek-reasoner),
  // que precisa ser reenviado durante a mesma tarefa.
  | { role: "assistant"; content: string; toolCalls: ToolCall[]; reasoning?: string }
  | { role: "tool"; results: ToolResult[] };

export interface AgentRequest {
  system: string;
  messages: AgentMessage[];
  tools: ToolDefinition[];
  signal?: AbortSignal;
}

export interface AgentTurn {
  text: string;
  toolCalls: ToolCall[];
  usage: TokenUsage | null;
  reasoning?: string;
}

export interface ToolCallingProvider {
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
