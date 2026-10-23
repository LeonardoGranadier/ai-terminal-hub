import { spawnSync } from "node:child_process";
import { escapeInvisible } from "../core/safe-text.js";

// Configurações do git que executam programas. Num repositório baixado (zip com .git, pasta
// de terceiros), o .git/config pode defini-las e um simples git status ou git diff rodaria
// código sem aprovação. Só o escopo do repositório (local/worktree) é verificado: a
// configuração global e a do sistema são do próprio usuário.
const dangerousKeys = [
  /^core\.(fsmonitor|sshcommand|gitproxy|askpass|editor|pager|worktree)$/,
  /^sequence\.editor$/,
  /^pager\./,
  /^diff\.external$/,
  /^diff\..+\.(command|textconv)$/,
  /^filter\..+\.(clean|smudge|process)$/,
  /^merge\..+\.driver$/,
  /^gpg\.(.+\.)?program$/,
  /^credential\.(.+\.)?helper$/,
  /^interactive\.difffilter$/
];

// Valores que não executam nada: o fsmonitor nativo do git e os filtros do Git LFS.
const safeValues: Record<string, RegExp> = {
  "core.fsmonitor": /^(true|false|yes|no|on|off|0|1|)$/i,
  "filter.lfs.clean": /^git-lfs clean -- %f$/,
  "filter.lfs.smudge": /^git-lfs smudge -- %f$/,
  "filter.lfs.process": /^git-lfs filter-process$/
};

export interface GitConfigEntry {
  scope: string;
  key: string;
  value: string;
}

// Saída de `git config --list --show-scope -z`: escopo NUL chave LF valor NUL.
export function parseGitConfigList(output: string): GitConfigEntry[] {
  const parts = output.split("\0");
  const entries: GitConfigEntry[] = [];

  for (let index = 0; index + 1 < parts.length; index += 2) {
    const [key, ...value] = parts[index + 1].split("\n");
    entries.push({ scope: parts[index], key: key.toLowerCase(), value: value.join("\n") });
  }

  return entries;
}

export function findDangerousGitConfig(entries: GitConfigEntry[]): string[] {
  const keys = entries
    .filter(entry => entry.scope === "local" || entry.scope === "worktree")
    .filter(entry => dangerousKeys.some(pattern => pattern.test(entry.key)))
    .filter(entry => !safeValues[entry.key]?.test(entry.value.trim()))
    .map(entry => entry.key);

  return [...new Set(keys)];
}

// Lista a configuração (sem executar nada do repositório) e recusa rodar o git se o
// repositório definir comandos externos. Fora de um repositório, não há o que verificar.
export function assertSafeGitConfig(cwd: string, env: NodeJS.ProcessEnv): void {
  const result = spawnSync("git", ["config", "--list", "--show-scope", "-z"], {
    cwd,
    env,
    encoding: "utf8",
    shell: false,
    timeout: 10_000
  });

  if (result.error) {
    throw result.error;
  }

  const dangerous = findDangerousGitConfig(parseGitConfigList(result.stdout ?? ""));

  if (dangerous.length > 0) {
    throw new Error(
      `A configuração deste repositório (.git/config) define comandos externos: ${escapeInvisible(dangerous.join(", "))}. ` +
      "Por segurança, o AI Terminal Hub não roda o git aqui, porque esses comandos rodariam sem aprovação. " +
      "Se o repositório é seu e você confia nele, revise com git config --local --list e remova essas entradas."
    );
  }
}
