import { hasCostLimits, type Policy } from "../config/policy.js";
import { getModelPricing } from "../config/pricing.js";
import type { ProviderName } from "../config/models.js";
import { estimateSpend, recordSpend, spentSince } from "../database/spend.js";
import type { TokenUsage } from "../providers/types.js";
import type { AuditLog } from "./audit.js";
import { checkCostLimits, describeCostLimit, formatShortUSD, periodStarts } from "./cost-limits.js";

// Gasto e limites de custo da política, iguais no terminal e no `ai-hub serve`: cada chamada ao
// modelo é registrada (base dos limites e do relatório da empresa) e, antes de cada chamada,
// confere se algum limite já foi atingido.
export interface SpendGuard {
  // Registra o gasto de uma chamada e devolve o custo (0 sem preço).
  track(providerName: string, model: string, usage: TokenUsage): number;
  // Motivo para não chamar o modelo agora, ou null.
  block(providerName: ProviderName, model: string, taskSpent?: number): string | null;
}

export function createSpendGuard(policy: Policy, audit: AuditLog, onRecordError: (error: unknown) => void): SpendGuard {
  let warned = false;

  return {
    track(providerName, model, usage) {
      let cost: number | null;

      try {
        cost = recordSpend(providerName, model, usage);
      } catch (error) {
        cost = estimateSpend(providerName, model, usage);

        if (!warned) {
          warned = true;
          onRecordError(error);
        }
      }

      audit.record("model_call", {
        provider: providerName,
        model,
        inputTokens: usage.inputTokens ?? 0,
        outputTokens: usage.outputTokens ?? 0,
        costUsd: cost
      });

      return cost ?? 0;
    },

    // Com limite de custo, um modelo sem preço cadastrado também é recusado: não haveria como
    // medir o gasto.
    block(providerName, model, taskSpent = 0) {
      if (!hasCostLimits(policy)) {
        return null;
      }

      if (!getModelPricing(providerName, model)) {
        return `O modelo ${model} não tem preço cadastrado, e a política da empresa define limite de custo. Escolha outro modelo com /use.`;
      }

      const hit = checkCostLimits(policy.costLimits, spentSince, taskSpent);

      if (hit) {
        audit.record("cost_limit", { provider: providerName, model, limit: hit.kind, spentUsd: hit.spent, limitUsd: hit.limit });
        return describeCostLimit(hit);
      }

      return null;
    }
  };
}

// "hoje US$ 1,20 de US$ 10,00": uso do limite mais curto, para a barra de status.
export function spendStatus(limits: Policy["costLimits"]): string {
  try {
    const periods = periodStarts();

    if (limits.dailyUsd !== undefined) {
      return `hoje ${formatShortUSD(spentSince(periods.day))} de ${formatShortUSD(limits.dailyUsd)}`;
    }

    if (limits.monthlyUsd !== undefined) {
      return `no mês ${formatShortUSD(spentSince(periods.month))} de ${formatShortUSD(limits.monthlyUsd)}`;
    }
  } catch {
    // Sem o registro de gastos, a linha de status fica sem o valor.
  }

  return "";
}
