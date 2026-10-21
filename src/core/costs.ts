
import {
	getModelPricing
  } from "../config/pricing.js";
  
  export interface CostInput {
	provider: string;
	model: string;
	inputTokens: number;
	outputTokens: number;
  }
  
  export interface CostResult {
	inputCost: number;
	outputCost: number;
	totalCost: number;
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
  
	const inputCost =
	  (input.inputTokens / 1_000_000) *
	  pricing.inputPerMillion;
  
	const outputCost =
	  (input.outputTokens / 1_000_000) *
	  pricing.outputPerMillion;
  
	return {
	  inputCost,
	  outputCost,
	  totalCost: inputCost + outputCost
	};
  }
  
  export function formatUSD(value: number): string {
	return `US$ ${value.toFixed(6)}`;
  }
  