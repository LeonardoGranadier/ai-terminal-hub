import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { appHome } from "../config/paths.js";
import { getPolicy, type Policy, type SandboxMode } from "../config/policy.js";
import { isFreeMode } from "../config/permissions.js";

// Isolamento dos comandos aprovados. No Linux, cada comando roda dentro do bubblewrap (bwrap):
// lê e grava só a pasta do projeto, vê o sistema só para leitura, a pasta pessoal vazia e,
// sem "sandboxNetwork": true na política, fica sem rede. Assim um script de um repositório de
// terceiros (npm test, node arquivo.js, um hook do Git) não lê chaves SSH, logins de nuvem,
// o banco do ai-hub nem outros projetos, e não tem como mandar nada para fora.
//
// macOS e Windows ainda não têm isolamento: com "sandbox": "required", os comandos são recusados.

// Só caminhos do sistema: um bwrap no PATH poderia vir de uma pasta que o projeto controla.
const BWRAP_PATHS = ["/usr/bin/bwrap", "/usr/local/bin/bwrap", "/bin/bwrap"];

// Pastas que o comando vê vazias. A pasta do projeto e o Node são montados de volta depois.
const MASKED_DIRS = ["/home", "/root", "/mnt", "/media", "/run", "/tmp", "/var/tmp"];

export interface SandboxState {
  mode: SandboxMode;
  // O comando vai rodar isolado.
  isolated: boolean;
  // Com que mecanismo: "bubblewrap" (Linux, verificado) ou "sandbox-exec" (macOS, experimental).
  backend: "bubblewrap" | "sandbox-exec" | null;
  // Isolamento experimental (macOS): nunca verificado num Mac real.
  experimental: boolean;
  network: boolean;
  // Por que não há isolamento (bwrap ausente, sistema sem suporte); vazio quando isolado ou "off".
  reason: string;
  // "required" sem isolamento disponível: nenhum comando roda.
  blocked: boolean;
}

interface Probe {
  bwrap: string | null;
  reason: string;
}

let probe: Probe | null = null;

// Confere uma vez por execução se o bwrap existe e consegue criar o isolamento (em alguns
// Ubuntu, o AppArmor bloqueia os namespaces de usuário sem um perfil para o bwrap).
function probeBubblewrap(): Probe {
  const bwrap = BWRAP_PATHS.find(path => existsSync(path)) ?? null;

  if (!bwrap) {
    return {
      bwrap: null,
      reason: "o bubblewrap (bwrap) não está instalado; instale-o com \"sudo apt install bubblewrap\" ou \"sudo dnf install bubblewrap\""
    };
  }

  const result = spawnSync(bwrap, [
    "--unshare-all", "--die-with-parent", "--new-session",
    "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc",
    "--", process.execPath, "--version"
  ], { stdio: ["ignore", "ignore", "pipe"], timeout: 10_000, encoding: "utf8" });

  if (result.status !== 0) {
    const detail = (result.stderr ?? "").split("\n")[0].trim().slice(0, 200);
    return {
      bwrap: null,
      reason: `o bubblewrap não conseguiu criar o isolamento${detail ? ` (${detail})` : ""}; em alguns Ubuntu o AppArmor bloqueia, veja o README`
    };
  }

  return { bwrap, reason: "" };
}

// Para os testes simularem uma máquina sem bwrap (ou voltarem a detectar de verdade, com null).
export function setSandboxProbe(next: Probe | null): void {
  probe = next;
}

export function bubblewrapPath(): string | null {
  probe ??= probeBubblewrap();
  return probe.bwrap;
}

// macOS: o sandbox-exec já vem no sistema (está em desuso pela Apple, mas presente). O
// isolamento aqui é EXPERIMENTAL: nunca foi verificado num Mac real, então só liga com
// "sandboxMacExperimental": true na política. Sem isso, o macOS fica sem isolamento.
const MAC_SANDBOX_EXEC = "/usr/bin/sandbox-exec";

export function sandboxState(
  policy: Policy = getPolicy(),
  platform: NodeJS.Platform = process.platform
): SandboxState {
  const mode = policy.sandbox ?? "auto";
  const network = policy.sandboxNetwork === true;
  const off: SandboxState = { mode, isolated: false, backend: null, experimental: false, network: true, reason: "", blocked: false };

  // Modo livre (/permissions livre): sem isolamento, com internet e o disco todo.
  if (isFreeMode()) {
    return { ...off, mode: "off", reason: "modo livre" };
  }

  if (mode === "off") {
    return off;
  }

  if (platform === "linux") {
    probe ??= probeBubblewrap();
    return probe.reason
      ? { ...off, reason: probe.reason, blocked: mode === "required" }
      : { ...off, isolated: true, backend: "bubblewrap", network };
  }

  if (platform === "darwin" && policy.sandboxMacExperimental === true) {
    return existsSync(MAC_SANDBOX_EXEC)
      ? { ...off, isolated: true, backend: "sandbox-exec", experimental: true, network }
      : { ...off, reason: "o sandbox-exec não foi encontrado neste macOS", blocked: mode === "required" };
  }

  const reason = platform === "darwin"
    ? "o isolamento no macOS é experimental; ligue com \"sandboxMacExperimental\": true na política"
    : "o isolamento de comandos ainda só existe no Linux";
  return { ...off, reason, blocked: mode === "required" };
}

// O texto que o painel de aprovação mostra.
export function describeSandbox(state: SandboxState): string {
  if (state.isolated) {
    const aviso = state.experimental ? " (EXPERIMENTAL, não verificado num Mac real)" : "";
    return `Isolado${aviso}: grava só na pasta do projeto, vê o sistema só para leitura e a pasta pessoal vazia, ${state.network ? "com internet" : "sem internet"}.`;
  }

  if (state.mode === "off" && state.reason === "modo livre") {
    return "Sem isolamento (modo livre): o comando vê todo o computador e a internet.";
  }

  if (state.mode === "off") {
    return "Sem isolamento (sandbox: \"off\" na política): o comando vê todo o computador e a internet.";
  }

  return `Sem isolamento: o comando vê todo o computador e a internet (${state.reason}).`;
}

export interface BubblewrapOptions {
  root: string;
  network: boolean;
  // Programa que o bwrap vai executar: absoluto, ou procurado no PATH do comando.
  file: string;
  env: NodeJS.ProcessEnv;
  home?: string;
  execPath?: string;
  configHome?: string;
  // Outros caminhos visíveis só para leitura (ex.: o script de um servidor MCP).
  readOnly?: string[];
  exists?: (path: string) => boolean;
}

// Argumentos do bwrap, sem o programa. A ordem importa: cada montagem cobre as anteriores.
export function bubblewrapArgs(options: BubblewrapOptions): string[] {
  const home = options.home ?? homedir();
  const exists = options.exists ?? existsSync;
  const root = options.root;

  if (root === "/" || !isAbsolute(root)) {
    throw new Error("Isolamento: a pasta do projeto não pode ser a raiz do sistema.");
  }

  const args = [
    "--unshare-all", ...(options.network ? ["--share-net"] : []),
    // Encerrar o bwrap (tempo esgotado, Ctrl+C) encerra tudo o que roda dentro dele.
    "--die-with-parent", "--new-session",
    "--ro-bind", "/", "/",
    "--dev", "/dev",
    "--proc", "/proc"
  ];

  const masked = [...MASKED_DIRS, home].filter(path => exists(path));

  for (const path of new Set(masked)) {
    args.push("--tmpfs", path);
  }

  // Com rede, o /etc/resolv.conf costuma apontar para o /run (systemd-resolved), que ficou vazio.
  if (options.network) {
    const resolv = safeRealpath("/etc/resolv.conf");

    if (resolv && masked.some(dir => inside(resolv, dir))) {
      args.push("--ro-bind", dirname(resolv), dirname(resolv));
    }
  }

  // Workspace numa subpasta de um repositório: o git precisa do repositório inteiro para
  // status e diff corretos. Ele fica só para leitura, e só o .git e o workspace aceitam escrita.
  const repo = findRepository(root, exists);
  const tooWide = (dir: string) => inside(home, dir) || MASKED_DIRS.includes(dir) || dir === "/";

  if (repo && repo.top !== root) {
    args.push("--ro-bind", repo.top, repo.top);
  }

  // O caminho de um gitdir ligado (worktree, submódulo) vem de um arquivo ".git" que, num
  // repositório de terceiros, é controlado pelo atacante: "gitdir: /home/vítima" montaria a
  // pasta pessoal com escrita. Só montamos, e só com escrita, um gitdir real (tem HEAD) que não
  // seja uma pasta larga. Fora disso, o git ali simplesmente não funciona, o que é seguro.
  for (const gitDir of repo?.gitDirs ?? []) {
    if (!inside(gitDir, root) && !tooWide(gitDir) && exists(join(gitDir, "HEAD"))) {
      args.push("--bind", gitDir, gitDir);
    }
  }

  args.push("--bind", root, root);

  // Sobre o workspace já montado com escrita: os arquivos do Git que executam código (hooks e
  // config com fsmonitor/diff.external...) ficam só para leitura. Assim um comando isolado não
  // planta um pre-commit que rodaria fora da caixa, no próximo git do usuário. O commit não
  // precisa gravar neles. Vale para o .git do repositório e para os gitdirs ligados montados.
  const gitDirsForRoot = repo && inside(root, repo.top)
    ? [join(root, ".git"), ...(repo.gitDirs ?? [])]
    : [];

  for (const gitDir of new Set(gitDirsForRoot)) {
    for (const entry of ["hooks", "config"]) {
      const path = join(gitDir, entry);

      if (exists(path) && (inside(path, root) || args.includes(gitDir))) {
        args.push("--ro-bind", path, path);
      }
    }
  }

  // Projeto aberto na pasta pessoal (ou acima dela): as pastas e arquivos ocultos de lá
  // (.ssh, .aws, .config, .npmrc, .git-credentials...) continuam escondidos.
  if (inside(home, repo?.top ?? root)) {
    for (const entry of hiddenEntries(home)) {
      args.push(entry.dir ? "--tmpfs" : "--ro-bind", ...(entry.dir ? [entry.path] : ["/dev/null", entry.path]));
    }
  }

  const data = appHome();

  if (inside(data, root) && exists(data)) {
    args.push("--tmpfs", data);
  }

  // O Node, o npm e o git que estiverem numa pasta escondida (ex.: ~/.nvm) voltam, só leitura:
  // a instalação inteira (bin/.. tem o lib/node_modules do npm), ou só a pasta ou o arquivo,
  // quando a instalação seria a pasta pessoal (~/bin/node) ou uma das pastas escondidas.
  const programs = [options.execPath ?? process.execPath, findInPath(options.file, options.env.PATH, exists)]
    .filter((path): path is string => Boolean(path))
    .flatMap(path => [path, safeRealpath(path)])
    .filter((path): path is string => Boolean(path));
  const mounts: string[] = [];
  const hidden = (path: string) => masked.some(dir => inside(path, dir));

  const addMount = (path: string) => {
    if (hidden(path) && !tooWide(path) && !mounts.some(other => inside(path, other))) {
      mounts.push(path);
    }
  };

  for (const program of programs) {
    const choice = [dirname(dirname(program)), dirname(program), program].find(path => !tooWide(path));

    if (choice) {
      addMount(choice);
    }
  }

  for (const path of options.readOnly ?? []) {
    addMount(path);
  }

  for (const mount of mounts) {
    args.push("--ro-bind", mount, mount);
  }

  // Configuração do Git (nome e e-mail do commit); nunca o arquivo de credenciais.
  const configHome = options.configHome ?? options.env.XDG_CONFIG_HOME ?? join(home, ".config");
  const gitFiles = [join(home, ".gitconfig"), ...["config", "ignore", "attributes"].map(name => join(configHome, "git", name))];

  for (const file of gitFiles.filter(path => exists(path))) {
    args.push("--ro-bind", file, file);
  }

  args.push("--chdir", root, "--");
  return args;
}

export function macSandboxExecPath(): string | null {
  return existsSync(MAC_SANDBOX_EXEC) ? MAC_SANDBOX_EXEC : null;
}

export interface MacProfileOptions {
  root: string;
  network: boolean;
  home?: string;
  // Caminhos extras com leitura liberada (ex.: o script de um servidor MCP).
  readOnly?: string[];
}

// Perfil SBPL para o sandbox-exec do macOS. EXPERIMENTAL e NÃO verificado num Mac real: a
// sintaxe e as permissões mínimas que cada ferramenta precisa podem estar erradas. Espelha o
// bubblewrap: lê o sistema, esconde a leitura da pasta pessoal (chaves, logins), e só grava na
// pasta do projeto e numa temporária. Antes de confiar nele em produção, verifique num Mac que
// um comando não lê ~/.ssh e não grava fora do projeto (veja o checklist no SECURITY.md).
export function macSandboxProfile(options: MacProfileOptions): string {
  const home = options.home ?? homedir();
  const quote = (path: string) => `"${path.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`;
  // No macOS, /tmp e /var são links para /private; libera os dois lados por garantia.
  const writable = [options.root, "/private/tmp", "/private/var/folders", "/tmp", "/var/folders"];
  const toolchain = [dirname(dirname(process.execPath)), ...(options.readOnly ?? [])];

  const lines = [
    "(version 1)",
    "(deny default)",
    "(allow process-fork)",
    "(allow process-exec*)",
    "(allow signal (target children))",
    "(allow sysctl-read)",
    "(allow mach-lookup)",
    "(allow file-read-metadata)",
    "; lê o sistema inteiro, menos a pasta pessoal (as chaves e os logins ficam escondidos)",
    "(allow file-read*)",
    `(deny file-read* (subpath ${quote(home)}))`,
    // A instalação do Node/npm e os scripts citados voltam a ser legíveis, mesmo dentro da home.
    ...toolchain.filter(path => inside(path, home)).map(path => `(allow file-read* (subpath ${quote(path)}))`),
    "; grava só no projeto e numa pasta temporária",
    "(deny file-write*)",
    ...writable.map(path => `(allow file-write* (subpath ${quote(path)}))`),
    "(allow file-write-data (literal \"/dev/null\") (literal \"/dev/tty\"))",
    options.network ? "(allow network*)" : "(deny network*)"
  ];

  return lines.join("\n") + "\n";
}

// Argumentos do sandbox-exec, sem o programa: sandbox-exec -p <perfil> <programa> <args...>.
export function macSandboxArgs(profile: string): string[] {
  return ["-p", profile];
}

// Embrulha o programa no mecanismo de isolamento da plataforma. O caminho do Linux (bubblewrap)
// é o mesmo de antes, byte a byte; o do macOS é o sandbox-exec experimental.
export function isolateExecutable(
  state: SandboxState,
  input: { file: string; args: string[]; env: NodeJS.ProcessEnv; root: string; network: boolean; readOnly?: string[] }
): { file: string; args: string[] } {
  if (state.backend === "sandbox-exec") {
    const profile = macSandboxProfile({ root: input.root, network: input.network, readOnly: input.readOnly });
    return { file: macSandboxExecPath() as string, args: [...macSandboxArgs(profile), input.file, ...input.args] };
  }

  const args = bubblewrapArgs({ root: input.root, network: input.network, file: input.file, env: input.env, readOnly: input.readOnly });
  return { file: bubblewrapPath() as string, args: [...args, input.file, ...input.args] };
}

// Cada montagem é um sistema de arquivos para o git, que pararia de procurar o repositório
// na fronteira entre o workspace e a pasta de cima.
export function sandboxEnv(root: string, env: NodeJS.ProcessEnv, exists: (path: string) => boolean = existsSync): NodeJS.ProcessEnv {
  const repo = findRepository(root, exists);
  return {
    ...env,
    TMPDIR: "/tmp",
    ...(repo && repo.top !== root ? { GIT_DISCOVERY_ACROSS_FILESYSTEM: "1" } : {})
  };
}

interface Repository {
  top: string;
  // O .git e, em worktrees e submódulos, a pasta que o arquivo .git indica.
  gitDirs: string[];
}

function findRepository(root: string, exists: (path: string) => boolean): Repository | null {
  for (let dir = root; ; dir = dirname(dir)) {
    const dotGit = join(dir, ".git");

    if (exists(dotGit)) {
      return { top: dir, gitDirs: [dotGit, ...linkedGitDirs(dir, dotGit)] };
    }

    if (dirname(dir) === dir) {
      return null;
    }
  }
}

// ".git" como arquivo ("gitdir: ..."), em worktrees e submódulos, e o "commondir" de lá.
function linkedGitDirs(top: string, dotGit: string): string[] {
  try {
    if (!statSync(dotGit).isFile()) {
      return [];
    }

    const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"));

    if (!match) {
      return [];
    }

    const gitDir = resolve(top, match[1].trim());
    const commonFile = join(gitDir, "commondir");
    const common = existsSync(commonFile) ? [resolve(gitDir, readFileSync(commonFile, "utf8").trim())] : [];
    return [gitDir, ...common].filter(path => existsSync(path));
  } catch {
    return [];
  }
}

// A pasta do pacote de um arquivo (a mais próxima com package.json, pyproject.toml ou go.mod),
// para um script enxergar as próprias dependências; sem uma, a pasta do arquivo.
// Nunca sobe até a pasta pessoal: um package.json solto nela exporia tudo.
export function packageRoot(path: string, exists: (path: string) => boolean = existsSync, home = homedir()): string {
  const markers = ["package.json", "pyproject.toml", "go.mod"];

  for (let dir = dirname(path); dirname(dir) !== dir && !inside(home, dir); dir = dirname(dir)) {
    if (markers.some(marker => exists(join(dir, marker)))) {
      return dir;
    }
  }

  return dirname(path);
}

function inside(path: string, dir: string): boolean {
  const rel = relative(dir, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function safeRealpath(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

export function findInPath(file: string, path: string | undefined, exists: (path: string) => boolean = existsSync): string | null {
  if (isAbsolute(file)) {
    return file;
  }

  for (const dir of (path ?? "").split(delimiter).filter(isAbsolute)) {
    const candidate = join(dir, file);

    if (exists(candidate)) {
      return candidate;
    }
  }

  return null;
}

function hiddenEntries(home: string): { path: string; dir: boolean }[] {
  let names: string[];

  try {
    names = readdirSync(home).filter(name => name.startsWith("."));
  } catch {
    return [];
  }

  const entries: { path: string; dir: boolean }[] = [];

  for (const name of names) {
    const path = join(home, name);

    try {
      entries.push({ path, dir: statSync(path).isDirectory() });
    } catch {
      // Link quebrado: não aponta para nada que o comando possa ler.
    }
  }

  return entries;
}
