import { db } from "./connection.js";
import type { ChatMessage } from "../providers/types.js";
import type { ProviderName } from "../config/models.js";

export interface Session {
  id: number;
  title: string;
  provider: ProviderName;
  model: string;
  created_at: string;
  updated_at: string;
}

export function createSession(
  provider: ProviderName,
  model: string
): Session {
  const result = db.prepare(`
    INSERT INTO sessions (title, provider, model)
    VALUES (?, ?, ?)
  `).run("Nova conversa", provider, model);

  return getSession(Number(result.lastInsertRowid))!;
}

export function getSession(id: number): Session | null {
  const row = db.prepare(`
    SELECT * FROM sessions WHERE id = ?
  `).get(id);

  return (row as unknown as Session | undefined) ?? null;
}

export function listSessions(): Session[] {
  return db.prepare(`
    SELECT * FROM sessions
    ORDER BY updated_at DESC, id DESC
  `).all() as unknown as Session[];
}

export function getMessages(
  sessionId: number
): ChatMessage[] {
  const rows = db.prepare(`
    SELECT role, content FROM messages
    WHERE session_id = ?
    ORDER BY id ASC
  `).all(sessionId);

  return rows as unknown as ChatMessage[];
}

export function saveExchange(
  sessionId: number,
  userMessage: string,
  assistantMessage: string
): void {
  db.exec("BEGIN IMMEDIATE");

  try {
    const insert = db.prepare(`
      INSERT INTO messages (session_id, role, content)
      VALUES (?, ?, ?)
    `);

    insert.run(sessionId, "user", userMessage);
    insert.run(sessionId, "assistant", assistantMessage);

    const session = getSession(sessionId);

    if (!session) {
      throw new Error("Sessão não encontrada");
    }

    const title = session.title === "Nova conversa"
      ? userMessage.slice(0, 60) || "Nova conversa"
      : session.title;

    db.prepare(`
      UPDATE sessions
      SET title = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(title, sessionId);

    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function clearSession(sessionId: number): void {
  db.exec("BEGIN IMMEDIATE");

  try {
    db.prepare(`
      DELETE FROM messages WHERE session_id = ?
    `).run(sessionId);

    db.prepare(`
      UPDATE sessions
      SET title = 'Nova conversa',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(sessionId);

    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

// Retorna a última sessão que possui mensagens
export function getLastSession(): Session | null {
	const row = db.prepare(`
	  SELECT s.*
	  FROM sessions s
	  WHERE EXISTS (
		SELECT 1
		FROM messages m
		WHERE m.session_id = s.id
	  )
	  ORDER BY s.updated_at DESC, s.id DESC
	  LIMIT 1
	`).get();
  
	return (row as unknown as Session | undefined) ?? null;
  }
  
  // Lista sessões com quantidade de mensagens
  export interface SessionWithCount extends Session {
	message_count: number;
  }
  
  export function listSessionsWithCount(): SessionWithCount[] {
	return db.prepare(`
	  SELECT
		s.*,
		COUNT(m.id) AS message_count
	  FROM sessions s
	  LEFT JOIN messages m ON m.session_id = s.id
	  GROUP BY s.id
	  ORDER BY s.updated_at DESC, s.id DESC
	`).all() as unknown as SessionWithCount[];
  }
  
  // Exclui uma sessão e suas mensagens
  export function deleteSession(id: number): boolean {
	const result = db.prepare(`
	  DELETE FROM sessions WHERE id = ?
	`).run(id);
  
	return result.changes > 0;
  }
  
  // Exclui apenas sessões sem mensagens
  export function deleteEmptySessions(): number {
	const result = db.prepare(`
	  DELETE FROM sessions
	  WHERE NOT EXISTS (
		SELECT 1 FROM messages
		WHERE messages.session_id = sessions.id
	  )
	`).run();
  
	return Number(result.changes);
  }