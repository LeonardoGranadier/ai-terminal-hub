import { rmSync } from "node:fs";
import { appVersion } from "../config/paths.js";
import { getPolicy, loadPolicy, minDefined, setPolicy, type Policy } from "../config/policy.js";
import { loadSettings } from "../config/settings.js";
import { encryptExistingHistory, historyKey, historyKeyStatus } from "../database/history-crypto.js";
import { keyFilePath, type HistoryKey } from "../database/history-key.js";
import { sqliteJournalStore } from "../database/journal.js";
import { purgedCount, purgeOlderThan } from "../database/retention.js";
import { ChangeJournal } from "../workspace/change-journal.js";
import { ProjectContext } from "../workspace/project-context.js";
import { AuditLog, expandAuditPath } from "./audit.js";

// Abertura de uma sessão local, igual para o terminal e para o `ai-hub serve`: política,
// chave do histórico, auditoria, cifra do histórico antigo, prazo de retenção e o registro do
// /undo. Qualquer falha que impeça abrir com segurança devolve null, depois de explicar.

export interface SetupReporter {
  // Motivo para não abrir, com uma dica opcional do que fazer.
  fatal(message: string, hint?: string): void;
  info(message: string): void;
  warn(message: string): void;
  // A auditoria parou de gravar no meio da sessão.
  auditFailure(message: string): void;
}

export interface LocalSession {
  workspace: ProjectContext;
  policy: Policy;
  key: HistoryKey;
  audit: AuditLog;
  auditPath: string | null;
  journal: ChangeJournal;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function keyPlace(key: HistoryKey): string {
  return key.source === "file" ? `arquivo (${key.detail})` : key.detail;
}

export function openLocalSession(report: SetupReporter, root?: string): LocalSession | null {
  // Sem uma política válida a CLI não abre: rodar sem as regras da empresa seria pior.
  try {
    setPolicy(loadPolicy());
  } catch (error) {
    report.fatal(errorText(error), "A CLI não abre com a política da empresa inválida. Corrija o arquivo ou fale com a equipe de TI.");
    return null;
  }

  const workspace = new ProjectContext(root);
  const policy = getPolicy();

  // A chave do histórico vem antes de tudo o que lê ou grava conversas.
  let key: HistoryKey;

  try {
    key = historyKey();
  } catch (error) {
    report.fatal(errorText(error));
    return null;
  }

  if (policy.historyEncryption === "required" && key.source === "file") {
    report.fatal(
      `A política da empresa exige a chave do histórico no cofre do sistema, mas ${key.keychainProblem}.`,
      "Instale o cofre indicado, defina AI_HUB_DB_KEY com a chave que a empresa entregar ou fale com a equipe de TI."
    );
    return null;
  }

  // Histórico já cifrado, mas a chave atual não o lê (chaveiro fora do ar numa sessão SSH, chave
  // apagada, AI_HUB_DB_KEY trocada). A CLI NÃO abre: seguir gravaria conversas novas com a chave
  // nova e deixaria as antigas ilegíveis, dividindo o histórico em duas chaves sem volta.
  if (historyKeyStatus().keyChanged) {
    // Se a chave veio de um arquivo recém-criado nesta abertura, apaga-o: do contrário, uma
    // reabertura com o chaveiro de volta migraria essa chave aleatória para dentro dele.
    if (key.source === "file" && key.created) {
      rmSync(keyFilePath(), { force: true });
    }

    report.fatal(
      "O histórico local foi cifrado com outra chave; a chave atual não o lê.",
      key.source === "file"
        ? `A CLI não encontrou o cofre do sistema (${key.keychainProblem}) e usaria uma chave diferente. ` +
          "Abra numa sessão com o cofre disponível, instale o cofre indicado ou defina AI_HUB_DB_KEY com a chave original. " +
          "Para recomeçar sem o histórico antigo, apague o ai-hub.db."
        : "Defina AI_HUB_DB_KEY com a chave original, ou apague o ai-hub.db para recomeçar sem o histórico antigo."
    );
    return null;
  }

  const auditPath = policy.auditLog ? expandAuditPath(policy.auditLog) : null;
  const audit = new AuditLog(auditPath, { workspace: workspace.root, version: appVersion() }, error => {
    report.auditFailure(
      `\nAuditoria: não foi possível gravar em ${auditPath} (${errorText(error)}). ` +
      "A política da empresa exige o registro: nenhum pedido vai ao provedor até a CLI ser reaberta.\n"
    );
  });

  // Exigida pela política e indisponível: a CLI não abre.
  try {
    audit.start({ policy: policy.sources, mcpServers: Object.keys(policy.mcp ?? {}), historyKey: key.source });
  } catch (error) {
    report.fatal(
      `Auditoria: não foi possível gravar em ${auditPath} (${errorText(error)}).`,
      "A política da empresa exige o registro de auditoria. Verifique a pasta ou fale com a equipe de TI."
    );
    return null;
  }

  // Bancos de versões anteriores: o conteúdo ainda aberto é cifrado agora.
  try {
    const encrypted = encryptExistingHistory();

    if (encrypted.encrypted > 0) {
      audit.record("history_encrypted", { values: encrypted.encrypted, keySource: key.source });
      // Com a chave num arquivo recém-criado, o aviso logo abaixo diz onde ela está.
      const place = key.source === "file" && key.created ? "" : `, com a chave em ${keyPlace(key)}`;
      report.info(`Histórico local criptografado: ${encrypted.encrypted} registro(s) que estavam abertos${place}.`);
    }
    // keyChanged já foi tratado acima (a CLI recusa abrir); aqui ele nunca é verdadeiro.
  } catch (error) {
    report.warn(`Aviso: não foi possível criptografar o histórico antigo (${errorText(error)}). Tentaremos na próxima abertura.`);
  }

  if (key.source === "file" && key.created) {
    report.info(
      `Histórico local criptografado com a chave em ${key.detail}, porque ${key.keychainProblem}. ` +
      "Ela protege o banco copiado sozinho (um backup, por exemplo), não quem tem acesso à sua pasta pessoal."
    );
  }

  // Prazo do histórico local: o menor entre a política da empresa e o do usuário. Roda antes
  // de carregar o /undo, para que cópias vencidas não voltem à memória.
  const retentionDays = minDefined(policy.retentionDays, loadSettings().historyRetentionDays);

  if (retentionDays !== null) {
    try {
      const purged = purgeOlderThan(retentionDays);
      audit.record("retention_purge", { days: retentionDays, ...purged });

      if (purgedCount(purged) > 0) {
        report.info(
          `Histórico local mantido por ${retentionDays} dia(s): apagados ${purged.messages} mensagem(ns), ` +
          `${purged.undoTasks} tarefa(s) do /undo e ${purged.toolCalls} registro(s) do /log mais antigos.`
        );
      }
    } catch (error) {
      report.warn(
        `Aviso: não foi possível aplicar o prazo de ${retentionDays} dia(s) ao histórico local ` +
        `(${errorText(error)}). Tentaremos na próxima abertura.`
      );
    }
  }

  const journal = new ChangeJournal({
    store: sqliteJournalStore,
    workspaceRoot: workspace.root,
    onError: error => report.warn(
      `Aviso: não foi possível salvar o registro do /undo (${errorText(error)}). Ele vale só nesta sessão.`
    )
  });

  return { workspace, policy, key, audit, auditPath, journal };
}
