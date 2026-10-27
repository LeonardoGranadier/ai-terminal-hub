import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { db, wipeFreedContent } from "./connection.js";
import { loadHistoryKey, type HistoryKey } from "./history-key.js";

// Conteúdo do histórico local cifrado campo a campo (o SQLite do Node não cifra o arquivo):
// conversas, títulos, cópias do /undo e argumentos e erros do /log. Números de consumo,
// caminhos e datas ficam abertos: não são conteúdo, e as consultas dependem deles.
//
// AES-256-GCM, com um nonce aleatório por valor. O nome do campo entra como dado autenticado:
// um valor copiado para outro campo não abre. Formato: "enc1:" + base64(nonce | tag | cifrado).

const PREFIX = "enc1:";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export const UNREADABLE = "[conteúdo ilegível: gravado com outra chave do histórico]";

export type Field =
  | "sessions.title"
  | "messages.content"
  | "agent_tasks.label"
  | "agent_task_files.before_content"
  | "tool_calls.args_json"
  | "tool_calls.error";

// Textos fixos da CLI, que não são conteúdo do usuário e as consultas comparam.
const FIXED_TEXTS = new Set(["Nova conversa", "(conversa expirada)"]);

let current: HistoryKey | null = null;

export function historyKey(): HistoryKey {
  current ??= loadHistoryKey();
  return current;
}

// Para os testes e para a abertura da CLI, que carrega a chave antes de tudo.
export function setHistoryKey(key: HistoryKey | null): void {
  current = key;
}

export function seal(field: Field, value: string): string {
  if (FIXED_TEXTS.has(value)) {
    return value;
  }

  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", historyKey().key, nonce);
  cipher.setAAD(Buffer.from(field));
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);

  return PREFIX + Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString("base64");
}

export function sealNullable(field: Field, value: string | null): string | null {
  return value === null ? null : seal(field, value);
}

export function isSealed(value: string): boolean {
  return value.startsWith(PREFIX);
}

// Valores antigos, gravados antes da criptografia, voltam como estão (a abertura da CLI os
// cifra). Com a chave errada, o valor vira um aviso, sem derrubar a CLI.
export function open(field: Field, value: string): string {
  if (!isSealed(value)) {
    return value;
  }

  try {
    const data = Buffer.from(value.slice(PREFIX.length), "base64");
    const decipher = createDecipheriv("aes-256-gcm", historyKey().key, data.subarray(0, NONCE_BYTES));
    decipher.setAAD(Buffer.from(field));
    decipher.setAuthTag(data.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES));

    return Buffer.concat([decipher.update(data.subarray(NONCE_BYTES + TAG_BYTES)), decipher.final()]).toString("utf8");
  } catch {
    return UNREADABLE;
  }
}

export function openNullable(field: Field, value: string | null): string | null {
  return value === null ? null : open(field, value);
}

// O /undo não pode restaurar um aviso no lugar do arquivo: a cópia ilegível é tratada à parte.
export function openUndoCopy(value: string | null): { readable: boolean; value: string | null } {
  if (value === null || !isSealed(value)) {
    return { readable: true, value };
  }

  const opened = open("agent_task_files.before_content", value);
  return opened === UNREADABLE ? { readable: false, value: null } : { readable: true, value: opened };
}

const COLUMNS: { table: string; column: string; field: Field }[] = [
  { table: "sessions", column: "title", field: "sessions.title" },
  { table: "messages", column: "content", field: "messages.content" },
  { table: "agent_tasks", column: "label", field: "agent_tasks.label" },
  { table: "agent_task_files", column: "before_content", field: "agent_task_files.before_content" },
  { table: "tool_calls", column: "args_json", field: "tool_calls.args_json" },
  { table: "tool_calls", column: "error", field: "tool_calls.error" }
];

// Identificador da chave (não a chave): avisa quando o histórico foi gravado com outra.
export function keyId(key: Buffer): string {
  return createHash("sha256").update("ai-hub-historico\0").update(key).digest("hex").slice(0, 16);
}

export interface EncryptionReport {
  // Valores que estavam abertos e foram cifrados agora.
  encrypted: number;
  // O histórico existente foi gravado com outra chave (e ficará ilegível).
  keyChanged: boolean;
}

export interface HistoryKeyStatus {
  // O banco já tem conteúdo cifrado (de uma abertura anterior).
  hasSealed: boolean;
  // Tem conteúdo cifrado, mas com outra chave: a atual não o lê.
  keyChanged: boolean;
}

// Só leitura: diz se o banco já foi cifrado e se a chave atual o lê. A CLI consulta antes de
// mexer no banco, para recusar abrir quando a chave não bate (veja terminal.ts).
export function historyKeyStatus(): HistoryKeyStatus {
  db.exec("CREATE TABLE IF NOT EXISTS history_meta (name TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const stored = (db.prepare("SELECT value FROM history_meta WHERE name = 'key_id'").get() as { value: string } | undefined)?.value;
  const hasSealed = COLUMNS.some(({ table, column }) =>
    db.prepare(`SELECT 1 FROM ${table} WHERE ${column} LIKE '${PREFIX}%' LIMIT 1`).get() !== undefined
  );

  return { hasSealed, keyChanged: stored !== undefined && stored !== keyId(historyKey().key) && hasSealed };
}

// Na abertura da CLI: cifra o que ainda estava aberto (bancos de versões anteriores) e tira as
// cópias abertas do arquivo.
export function encryptExistingHistory(): EncryptionReport {
  const id = keyId(historyKey().key);
  const status = historyKeyStatus();

  // Chave não bate com o histórico já cifrado: não mexer no banco. Cifrar o que restar sob a
  // chave nova dividiria o histórico em duas chaves, e sobrescrever o key_id esconderia a troca
  // nas próximas aberturas. A CLI recusa abrir nesse caso (veja terminal.ts).
  if (status.keyChanged) {
    return { encrypted: 0, keyChanged: true };
  }

  let encrypted = 0;

  db.exec("BEGIN IMMEDIATE");

  try {
    for (const { table, column, field } of COLUMNS) {
      const rows = db.prepare(`
        SELECT rowid AS id, ${column} AS value FROM ${table}
        WHERE ${column} IS NOT NULL AND ${column} NOT LIKE '${PREFIX}%'
      `).all() as unknown as { id: number; value: string }[];
      const update = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`);

      for (const row of rows) {
        if (!FIXED_TEXTS.has(row.value)) {
          update.run(seal(field, row.value), row.id);
          encrypted += 1;
        }
      }
    }

    db.prepare("CREATE TABLE IF NOT EXISTS history_meta (name TEXT PRIMARY KEY, value TEXT NOT NULL)").run();
    db.prepare("INSERT INTO history_meta (name, value) VALUES ('key_id', ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value").run(id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  // Num banco real, 8 de 67 mensagens continuavam abertas no arquivo sem isto.
  if (encrypted > 0) {
    wipeFreedContent();
  }

  return { encrypted, keyChanged: false };
}
