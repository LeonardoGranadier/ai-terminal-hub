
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
    onUsage?: UsageHandler
  ): Promise<string>;
}
