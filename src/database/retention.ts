import { db } from "./connection.js";

// Prazo de retenção do histórico local: apaga o que tem conteúdo (mensagens, cópias do
// /undo, argumentos do /log) mais antigo que o prazo. A conversa continua listada, sem
// título nem mensagens, para que /usage e /costs não percam o consumo (só números).

export const EXPIRED_TITLE = "(conversa expirada)";

export interface PurgeReport {
  messages: number;
  sessions: number;
  undoTasks: number;
  toolCalls: number;
}

// Mesmo formato do CURRENT_TIMESTAMP do SQLite (UTC), para comparar como texto.
export function retentionCutoff(days: number, now = new Date()): string {
  return new Date(now.getTime() - days * 86_400_000).toISOString().replace("T", " ").slice(0, 19);
}

export function purgeOlderThan(days: number, now = new Date()): PurgeReport {
  const cutoff = retentionCutoff(days, now);

  let report: PurgeReport;
  db.exec("BEGIN IMMEDIATE");

  try {
    report = {
      messages: Number(db.prepare("DELETE FROM messages WHERE created_at < ?").run(cutoff).changes),
      // O título é o começo do primeiro pedido: também é conteúdo.
      sessions: Number(db.prepare(`
        UPDATE sessions SET title = ?
        WHERE updated_at < ? AND title <> ?
          AND NOT EXISTS (SELECT 1 FROM messages WHERE messages.session_id = sessions.id)
      `).run(EXPIRED_TITLE, cutoff, EXPIRED_TITLE).changes),
      undoTasks: Number(db.prepare("DELETE FROM agent_tasks WHERE created_at < ?").run(cutoff).changes),
      toolCalls: Number(db.prepare("DELETE FROM tool_calls WHERE created_at < ?").run(cutoff).changes)
    };

    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  // As páginas apagadas são zeradas (secure_delete); o checkpoint tira as cópias do WAL.
  if (purgedCount(report) > 0) {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }

  return report;
}

export function purgedCount(report: PurgeReport): number {
  return report.messages + report.sessions + report.undoTasks + report.toolCalls;
}
