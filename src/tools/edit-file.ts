import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { createUnifiedDiff } from "./diff.js";
import {
  assertWritableFile,
  maxFileBytes
} from "../workspace/file-permissions.js";
import { isProtectedSegment } from "../workspace/ignore-rules.js";
import { isFreeMode } from "../config/permissions.js";
import type { ProjectContext } from "../workspace/project-context.js";
import { SECRET_MARKER } from "../core/secret-scan.js";

// Alteração calculada, ainda não gravada. Só é aplicada após aprovação do usuário.
export interface PendingChange {
  kind: "edit" | "create";
  path: string;
  before: string | null;
  after: string;
  beforeHash: string | null;
  diff: string;
}

// Formato de read_file: número alinhado à direita seguido de dois espaços.
const NUMBERED_LINE = /^ *\d+(?: {2}|$)/;

// Modelos às vezes copiam os números de linha exibidos por read_file para old_text.
// Só remove quando todas as linhas têm o prefixo; caso contrário, devolve null.
export function stripLineNumbers(text: string): string | null {
  const lines = text.split("\n");

  if (!lines.every(line => NUMBERED_LINE.test(line))) {
    return null;
  }

  return lines.map(line => line.replace(NUMBERED_LINE, "")).join("\n");
}

// Remove `count` espaços do início de cada linha não vazia; null se alguma tiver menos.
export function dedentBy(text: string, count: number): string | null {
  const lines = text.split("\n");
  const prefix = " ".repeat(count);

  if (!lines.every(line => line.trim() === "" || line.startsWith(prefix))) {
    return null;
  }

  return lines
    .map(line => (line.startsWith(prefix) ? line.slice(count) : line.replace(/^ +/, "")))
    .join("\n");
}

// Modelos às vezes removem os números de linha do read_file mas deixam o recuo
// de alinhamento. Testa recuos crescentes e aceita só se o trecho ficar único.
function findWithExtraIndent(
  content: string,
  oldText: string,
  newText: string
): { oldText: string; newText: string } | null {
  const indents = oldText
    .split("\n")
    .filter(line => line.trim() !== "")
    .map(line => line.length - line.trimStart().length);

  const maxExtra = indents.length > 0 ? Math.min(...indents) : 0;

  for (let extra = 1; extra <= maxExtra; extra += 1) {
    const candidate = dedentBy(oldText, extra);

    if (candidate && content.split(candidate).length - 1 === 1) {
      const dedentedNew = dedentBy(newText, extra);
      return dedentedNew === null ? null : { oldText: candidate, newText: dedentedNew };
    }
  }

  return null;
}

export function prepareEdit(
  workspace: ProjectContext,
  filePath: string,
  oldText: string,
  newText: string
): PendingChange {
  if (!oldText) {
    throw new Error("old_text não pode ser vazio. Para arquivos novos, use create_file.");
  }

  if (oldText === newText) {
    throw new Error("old_text e new_text são iguais; nada a alterar.");
  }

  const fullPath = workspace.resolveFile(filePath);
  const path = workspace.relativePath(fullPath);

  assertEditablePath(path);

  const limit = maxFileBytes();

  if (statSync(fullPath).size > limit) {
    throw new Error(`Arquivo muito grande para edição. Limite: ${limit / 1000} KB.`);
  }

  const before = readFileSync(fullPath, "utf8");

  // O modelo só vê o marcador no lugar de segredos; gravá-lo apagaria o valor real.
  if (!before.includes(SECRET_MARKER) && (oldText.includes(SECRET_MARKER) || newText.includes(SECRET_MARKER))) {
    throw new Error(
      "O trecho contém um segredo omitido, que você não vê. Escolha um old_text e um new_text " +
      "que não incluam essas linhas, ou peça ao usuário para editá-las."
    );
  }

  if (!before.includes(oldText)) {
    const strippedOld = stripLineNumbers(oldText);

    if (strippedOld && before.includes(strippedOld)) {
      oldText = strippedOld;
      newText = stripLineNumbers(newText) ?? newText;
    } else {
      const reindented = findWithExtraIndent(before, oldText, newText);

      if (reindented) {
        ({ oldText, newText } = reindented);
      }
    }

    if (oldText === newText) {
      throw new Error("old_text e new_text são iguais; nada a alterar.");
    }
  }

  const occurrences = before.split(oldText).length - 1;

  if (occurrences === 0) {
    throw new Error("Trecho old_text não encontrado. Leia o arquivo novamente e copie o trecho exato.");
  }

  if (occurrences > 1) {
    throw new Error(`Trecho old_text aparece ${occurrences} vezes. Inclua mais linhas de contexto para torná-lo único.`);
  }

  const index = before.indexOf(oldText);
  const after = before.slice(0, index) + newText + before.slice(index + oldText.length);

  assertContentSize(after);

  return {
    kind: "edit",
    path,
    before,
    after,
    beforeHash: hashContent(before),
    diff: createUnifiedDiff(path, before, after)
  };
}

export function prepareCreate(
  workspace: ProjectContext,
  filePath: string,
  content: string
): PendingChange {
  const fullPath = resolveNewFile(workspace, filePath);
  const path = workspace.relativePath(fullPath);

  assertEditablePath(path);
  assertContentSize(content);

  if (content.includes(SECRET_MARKER)) {
    throw new Error("O conteúdo contém o marcador de segredo omitido; escreva o arquivo sem ele.");
  }

  return {
    kind: "create",
    path,
    before: null,
    after: content,
    beforeHash: null,
    diff: createUnifiedDiff(path, null, content)
  };
}

// Revalida caminho e conteúdo no momento da gravação (o arquivo pode ter mudado durante a aprovação).
export function applyChange(
  workspace: ProjectContext,
  change: PendingChange
): string {
  if (change.kind === "create") {
    const fullPath = resolveNewFile(workspace, change.path);

    mkdirSync(dirname(fullPath), { recursive: true });
    workspace.assertInside(realpathSync(dirname(fullPath)));

    // "wx" falha se o arquivo surgiu nesse meio-tempo, sem sobrescrever.
    writeFileSync(fullPath, change.after, { encoding: "utf8", flag: "wx" });

    return change.path;
  }

  const fullPath = workspace.resolveFile(change.path);
  const current = readFileSync(fullPath, "utf8");

  if (hashContent(current) !== change.beforeHash) {
    throw new Error("O arquivo foi modificado desde a proposta. Alteração não aplicada.");
  }

  writeFileAtomic(fullPath, change.after);

  return change.path;
}

// Grava em arquivo temporário no mesmo diretório e renomeia, preservando permissões.
export function writeFileAtomic(fullPath: string, content: string): void {
  const mode = statSync(fullPath).mode;
  const tempPath = `${fullPath}.ai-hub-${process.pid}-${Date.now()}.tmp`;

  try {
    writeFileSync(tempPath, content, { encoding: "utf8", mode, flag: "wx" });
    renameSync(tempPath, fullPath);
  } catch (error) {
    if (existsSync(tempPath)) {
      unlinkSync(tempPath);
    }

    throw error;
  }
}

// Recria um arquivo que não existe mais (usado pelo /undo), com as mesmas validações de create.
export function restoreRemovedFile(workspace: ProjectContext, path: string, content: string): void {
  const fullPath = resolveNewFile(workspace, path);

  mkdirSync(dirname(fullPath), { recursive: true });
  workspace.assertInside(realpathSync(dirname(fullPath)));
  writeFileSync(fullPath, content, { encoding: "utf8", flag: "wx" });
}

function resolveNewFile(workspace: ProjectContext, filePath: string): string {
  const target = resolve(workspace.root, filePath);

  workspace.assertInside(target);

  if (existsSync(target)) {
    throw new Error("O arquivo já existe. Use edit_file para alterá-lo.");
  }

  // Valida o ancestral existente mais próximo para impedir escape por symlink.
  let ancestor = dirname(target);

  while (!existsSync(ancestor)) {
    ancestor = dirname(ancestor);
  }

  const realAncestor = realpathSync(ancestor);

  workspace.assertInside(realAncestor);

  if (!statSync(realAncestor).isDirectory()) {
    throw new Error("O caminho de destino passa por um arquivo, não por um diretório.");
  }

  return resolve(realAncestor, relative(ancestor, target));
}

function assertEditablePath(path: string): void {
  if (isFreeMode()) {
    return;
  }

  if (path.split(/[\\/]/).some(segment => isProtectedSegment(segment))) {
    throw new Error("Edição bloqueada em diretórios protegidos (.git, node_modules, dist...).");
  }

  assertWritableFile(path);
}

function assertContentSize(content: string): void {
  const limit = maxFileBytes();

  if (Buffer.byteLength(content, "utf8") > limit) {
    throw new Error(`Conteúdo resultante excede ${limit / 1000} KB.`);
  }
}

export function hashContent(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}
