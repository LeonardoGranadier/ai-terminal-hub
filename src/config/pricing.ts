
export interface ModelPricing {
	inputPerMillion: number;
	outputPerMillion: number;
  }
  
  // Valores de exemplo para testar a funcionalidade.
  // Substitua pelos preços oficiais do seu contrato/API.
  export const modelPricing: Record<string, ModelPricing> = {
	"openai:gpt-5-mini": {
	  inputPerMillion: 0.25,
	  outputPerMillion: 2.00
	}
  };
  
  export function getModelPricing(
	provider: string,
	model: string
  ): ModelPricing | null {
	const key = `${provider.toLowerCase()}:${model}`;
  
	return modelPricing[key] ?? null;
  }
  