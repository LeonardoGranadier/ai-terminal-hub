
import { db } from "./connection.js";

export interface UsageRecord {
  session_id: number;
  provider: string;
  model: string;
  input_tokens: number | null;
  output_tokens: number | null;
  total_tokens: number | null;
}

export interface UsageSummary {
  requests: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  measured_requests: number;
}

export function saveUsage(
  usage: UsageRecord
): void {
  db.prepare(`
    INSERT INTO usage_records (
      session_id,
      provider,
      model,
      input_tokens,
      output_tokens,
      total_tokens
    )
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    usage.session_id,
    usage.provider,
    usage.model,
    usage.input_tokens,
    usage.output_tokens,
    usage.total_tokens
  );
}

export function getSessionUsage(
  sessionId: number
): UsageSummary {
  const row = db.prepare(`
    SELECT
      COUNT(*) AS requests,
      COUNT(total_tokens) AS measured_requests,
      COALESCE(SUM(input_tokens), 0) AS input_tokens,
      COALESCE(SUM(output_tokens), 0) AS output_tokens,
      COALESCE(SUM(total_tokens), 0) AS total_tokens
    FROM usage_records
    WHERE session_id = ?
  `).get(sessionId) as unknown as UsageSummary;

  return row;
}
