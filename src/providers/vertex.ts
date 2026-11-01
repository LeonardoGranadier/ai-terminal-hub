import { GoogleGenAI, type GoogleGenAIOptions } from "@google/genai";
import type { AnthropicVertex } from "@anthropic-ai/vertex-sdk";
import type {
  AgentRequest,
  AgentTurn,
  AIProvider,
  ChatMessage,
  TokenHandler,
  ToolCallingProvider,
  UsageHandler
} from "./types.js";
import { AnthropicProvider } from "./anthropic.js";
import { GeminiProvider } from "./gemini.js";
import { models } from "../config/models.js";
import { CloudConfigError, explainCloudError, vertexSettings } from "../config/cloud.js";

// Claude e Gemini pelo Google Cloud (Vertex AI), com as credenciais padrão do Google em vez de
// chave de API. Cada família usa o próprio cliente; o modelo escolhido decide qual.

type VertexClaudeOptions = ConstructorParameters<typeof AnthropicVertex>[0];

export interface VertexOptions {
  // Autenticação e endereço fixos, só para os testes.
  claude?: Partial<VertexClaudeOptions>;
  gemini?: Partial<GoogleGenAIOptions>;
  idleTimeoutMs?: number;
}

export class VertexProvider implements AIProvider, ToolCallingProvider {
  name = "Vertex AI";
  model = models.vertex;
  readonly readsImages = true;

  private readonly claude: AnthropicProvider;
  private readonly gemini: GeminiProvider;

  constructor(options: VertexOptions = {}) {
    this.claude = new AnthropicProvider({
      client: async () => {
        const { projectId, region, baseUrl } = vertexSettings();
        const { AnthropicVertex } = await import("@anthropic-ai/vertex-sdk");

        return new AnthropicVertex({ projectId, region, baseURL: `${baseUrl}/v1`, ...options.claude });
      }
    });

    this.gemini = new GeminiProvider({
      idleTimeoutMs: options.idleTimeoutMs,
      client: () => {
        const { projectId, region, baseUrl } = vertexSettings();

        // Projeto e região explícitos: o SDK não usa GEMINI_API_KEY nem GOOGLE_API_KEY. Ele avisa
        // isso com console.debug, que sairia no meio da tela; a construção é síncrona.
        const debug = console.debug;
        console.debug = () => {};

        try {
          return new GoogleGenAI({
            vertexai: true,
            project: projectId,
            location: region,
            httpOptions: { baseUrl },
            ...options.gemini
          });
        } finally {
          console.debug = debug;
        }
      }
    });
  }

  private target(): AnthropicProvider | GeminiProvider {
    const target = /^gemini-/.test(this.model) ? this.gemini : /^claude-/.test(this.model) ? this.claude : null;

    if (!target) {
      throw new CloudConfigError(`Modelo ${this.model} não suportado no Vertex: use um Claude (claude-...) ou um Gemini (gemini-...).`);
    }

    target.model = this.model;
    return target;
  }

  async chat(messages: ChatMessage[], onToken?: TokenHandler, onUsage?: UsageHandler, signal?: AbortSignal): Promise<string> {
    try {
      return await this.target().chat(messages, onToken, onUsage, signal);
    } catch (error) {
      throw explainCloudError(error, "vertex");
    }
  }

  async chatWithTools(request: AgentRequest, onToken?: TokenHandler): Promise<AgentTurn> {
    try {
      return await this.target().chatWithTools(request, onToken);
    } catch (error) {
      throw explainCloudError(error, "vertex");
    }
  }
}
