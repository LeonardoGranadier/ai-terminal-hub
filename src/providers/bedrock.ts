import type { BedrockMantleClientOptions } from "@anthropic-ai/bedrock-sdk";
import type { AgentRequest, AgentTurn, ChatMessage, TokenHandler, UsageHandler } from "./types.js";
import { AnthropicProvider } from "./anthropic.js";
import { models } from "../config/models.js";
import { bedrockSettings, explainCloudError } from "../config/cloud.js";

// Claude pela AWS (Amazon Bedrock), com o login da AWS da máquina em vez de chave de API.
// Usa o endpoint do Bedrock com a mesma API de mensagens do Claude (raciocínio, cache e
// ferramentas iguais aos da Anthropic). O SDK da AWS só é carregado quando o Bedrock é usado.
export class BedrockProvider extends AnthropicProvider {
  name = "Bedrock";
  model = models.bedrock;

  // testOptions: credenciais e endereço fixos, só para os testes.
  constructor(testOptions: Partial<BedrockMantleClientOptions> = {}) {
    super({
      client: async () => {
        const { region, baseUrl } = bedrockSettings();
        const { AnthropicBedrockMantle } = await import("@anthropic-ai/bedrock-sdk");

        return new AnthropicBedrockMantle({ awsRegion: region, baseURL: baseUrl, ...testOptions });
      }
    });
  }

  async chat(messages: ChatMessage[], onToken?: TokenHandler, onUsage?: UsageHandler, signal?: AbortSignal): Promise<string> {
    try {
      return await super.chat(messages, onToken, onUsage, signal);
    } catch (error) {
      throw explainCloudError(error, "bedrock");
    }
  }

  async chatWithTools(request: AgentRequest, onToken?: TokenHandler): Promise<AgentTurn> {
    try {
      return await super.chatWithTools(request, onToken);
    } catch (error) {
      throw explainCloudError(error, "bedrock");
    }
  }
}
