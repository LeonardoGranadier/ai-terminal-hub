
export interface ModelPricing {
	inputPerMillion: number;
	outputPerMillion: number;
  }
  
  // Preços públicos em US$ por 1M tokens, consultados em 2026-10-21.
  // Estimativa: não considera cache de entrada nem descontos de contrato.
  // Revise periodicamente nas páginas oficiais de cada provedor.
  export const modelPricing: Record<string, ModelPricing> = {
	// developers.openai.com/api/docs/pricing (gpt-5.5: até 272K tokens de entrada)
	"openai:gpt-5.5": {
	  inputPerMillion: 5.00,
	  outputPerMillion: 30.00
	},
	"openai:gpt-5-mini": {
	  inputPerMillion: 0.25,
	  outputPerMillion: 2.00
	},
	"openai:gpt-4.1": {
	  inputPerMillion: 2.00,
	  outputPerMillion: 8.00
	},

	// Tabela oficial da API Anthropic (cache de 2026-10-06)
	"anthropic:claude-opus-5-5": {
	  inputPerMillion: 4.00,
	  outputPerMillion: 20.00
	},

	// ai.google.dev/gemini-api/docs/pricing (saída inclui tokens de raciocínio).
	// Sobe para 1.50 / 7.50 em 2027-01-01.
	"gemini:gemini-3.8-flash": {
	  inputPerMillion: 0.75,
	  outputPerMillion: 3.75
	},

	// docs.x.ai/docs/models (prompts < 200K tokens; acima disso, 4.00 / 12.00)
	"grok:grok-4.7": {
	  inputPerMillion: 2.00,
	  outputPerMillion: 6.00
	},

	// api-docs.deepseek.com/quick_start/pricing — preço de pico (fora do pico é metade).
	// deepseek-chat/deepseek-reasoner são nomes legados não listados na página;
	// assumido o preço do Flash, para o qual os nomes legados apontam.
	"deepseek:deepseek-flash": {
	  inputPerMillion: 0.30,
	  outputPerMillion: 1.20
	},
	"deepseek:deepseek-chat": {
	  inputPerMillion: 0.30,
	  outputPerMillion: 1.20
	},
	"deepseek:deepseek-reasoner": {
	  inputPerMillion: 0.30,
	  outputPerMillion: 1.20
	},
	"deepseek:deepseek-v4-pro": {
	  inputPerMillion: 1.32,
	  outputPerMillion: 3.96
	}
  };
  
  export function getModelPricing(
	provider: string,
	model: string
  ): ModelPricing | null {
	const key = `${provider.toLowerCase()}:${model}`;
  
	return modelPricing[key] ?? null;
  }
  