
import {
	getModelPricing
  } from "../config/pricing.js";
  
  export interface CostInput {
	provider: string;
	model: string;
	// Total de entrada, incluindo os tokens lidos e gravados em cache.
	inputTokens: number;
	outputTokens: number;
	cachedInputTokens?: number;
	cacheWriteTokens?: number;
  }
  
  export interface CostResult {
	inputCost: number;
	outputCost: number;
	totalCost: number;
	// Quanto custaria sem cache, para mostrar a economia.
	costWithoutCache: number;
  }
  
  export function calculateCost(
	input: CostInput
  ): CostResult | null {
	const pricing = getModelPricing(
	  input.provider,
	  input.model
	);
  
	if (!pricing) {
	  return null;
	}
  
	const cached = input.cachedInputTokens ?? 0;
	const written = input.cacheWriteTokens ?? 0;
	const uncached = Math.max(0, input.inputTokens - cached - written);
  
	const inputCost =
	  (uncached * pricing.inputPerMillion +
		cached * (pricing.cachedInputPerMillion ?? pricing.inputPerMillion) +
		written * (pricing.cacheWritePerMillion ?? pricing.inputPerMillion)) /
	  1_000_000;
  
	const outputCost =
	  (input.outputTokens / 1_000_000) *
	  pricing.outputPerMillion;
  
	const costWithoutCache =
	  (input.inputTokens * pricing.inputPerMillion +
		input.outputTokens * pricing.outputPerMillion) /
	  1_000_000;
  
	return {
	  inputCost,
	  outputCost,
	  totalCost: inputCost + outputCost,
	  costWithoutCache
	};
  }
  
  export function formatUSD(value: number): string {
	return `US$ ${value.toFixed(6)}`;
  }
  