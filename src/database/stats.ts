
import { db } from "./connection.js";

export interface GlobalStats {
  sessions: number;
  requests: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
}

export interface ProviderStats {
  provider: string;
  requests: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
}

export interface ModelStats extends ProviderStats {
  model: string;
}

export function getGlobalStats(): GlobalStats {
  return db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM sessions) AS sessions,
      COUNT(*) AS requests,
      COALESCE(SUM(input_tokens), 0) AS input_tokens,
      COALESCE(SUM(output_tokens), 0) AS output_tokens,
      COALESCE(SUM(total_tokens), 0) AS total_tokens
    FROM usage_records
  `).get() as unknown as GlobalStats;
}

export function getProviderStats(): ProviderStats[] {
  return db.prepare(`
    SELECT
      provider,
      COUNT(*) AS requests,
      COALESCE(SUM(input_tokens), 0) AS input_tokens,
      COALESCE(SUM(output_tokens), 0) AS output_tokens,
      COALESCE(SUM(total_tokens), 0) AS total_tokens
    FROM usage_records
    GROUP BY provider
    ORDER BY total_tokens DESC
  `).all() as unknown as ProviderStats[];
}

export function getModelStats(): ModelStats[] {
  return db.prepare(`
    SELECT
      provider,
      model,
      COUNT(*) AS requests,
      COALESCE(SUM(input_tokens), 0) AS input_tokens,
      COALESCE(SUM(output_tokens), 0) AS output_tokens,
      COALESCE(SUM(total_tokens), 0) AS total_tokens
    FROM usage_records
    GROUP BY provider, model
    ORDER BY total_tokens DESC
  `).all() as unknown as ModelStats[];
}
