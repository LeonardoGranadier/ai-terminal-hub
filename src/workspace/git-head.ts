import { closeSync, constants, fstatSync, openSync, readSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { escapeInvisible } from "../core/safe-text.js";

// Branch atual para o cabeçalho da CLI. Lê o .git/HEAD direto, sem rodar o git: abrir a
// CLI num repositório de terceiros não pode executar nada da configuração dele.

const MAX_HEAD_BYTES = 1024;

// Só arquivos comuns, abertos sem bloquear: um FIFO ou dispositivo no lugar do .git (um
// repositório de terceiros, vindo de tar ou zip) travaria a abertura da CLI.
function readSmall(path: string): string | null {
  let fd: number | null = null;

  try {
    if (!statSync(path).isFile()) {
      return null;
    }

    fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));

    if (!fstatSync(fd).isFile()) {
      return null;
    }

    const buffer = Buffer.alloc(MAX_HEAD_BYTES);
    const read = readSync(fd, buffer, 0, MAX_HEAD_BYTES, 0);
    return buffer.subarray(0, read).toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      closeSync(fd);
    }
  }
}

// Pasta do git do repositório que contém `start` (.git pode ser um arquivo "gitdir: ..." em
// worktrees e submódulos), ou null fora de um repositório.
function findGitDir(start: string): string | null {
  let dir = resolve(start);

  while (true) {
    const candidate = join(dir, ".git");

    try {
      if (statSync(candidate).isDirectory()) {
        return candidate;
      }

      const pointer = /^gitdir:\s*(.+)$/m.exec(readSmall(candidate) ?? "");

      if (pointer) {
        const target = pointer[1].trim();
        return isAbsolute(target) ? target : resolve(dir, target);
      }
    } catch {
      // Sem .git nesta pasta: sobe um nível.
    }

    const parent = dirname(dir);

    if (parent === dir) {
      return null;
    }

    dir = parent;
  }
}

// Nome do branch, os 7 primeiros caracteres do commit (HEAD destacado) ou null.
export function currentBranch(root: string): string | null {
  const gitDir = findGitDir(root);
  const head = gitDir ? readSmall(join(gitDir, "HEAD"))?.trim() : undefined;

  if (!head) {
    return null;
  }

  const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head);

  if (ref) {
    return escapeInvisible(ref[1]);
  }

  return /^[0-9a-f]{40,64}$/.test(head) ? head.slice(0, 7) : null;
}
