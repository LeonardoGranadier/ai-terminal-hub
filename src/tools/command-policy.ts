// Política dos comandos que o agente pode propor. Todo comando permitido
// ainda exige aprovação do usuário; a política só recusa o que nunca deve rodar.

import { posix, win32 } from "node:path";
import { hasInvisibleChars } from "../core/safe-text.js";
import { isSensitiveFile, SENSITIVE_PATHSPECS } from "../workspace/file-permissions.js";

export type CommandVerdict =
  | { allowed: true; argv: string[] }
  | { allowed: false; reason: string };

const shellOperators = new Set(["|", "&", ";", "<", ">", "`", "$", "(", ")", "\n", "\r"]);

const readOnlyGitCommands = new Set([
  "status",
  "diff",
  "log",
  "show",
  "blame",
  "ls-files",
  "rev-parse"
]);

const blockedNpmCommands = new Set([
  "install", "i", "ci", "add", "uninstall", "remove", "rm", "un",
  "update", "up", "upgrade", "publish", "unpublish", "deprecate",
  "link", "ln", "exec", "x", "init", "create", "login", "logout",
  "adduser", "token", "owner", "access", "config", "set", "pkg",
  "version", "dist-tag", "cache", "prune", "dedupe", "audit", "fund"
]);

// Subcomandos que mostram conteúdo, nomes ou hashes de arquivos versionados: recebem as
// exclusões de arquivos sensíveis, como o git_diff (um .env commitado não aparece em git log -p).
// O status entra para ficar restrito ao workspace, como os demais.
const pathspecGitCommands = new Set(["status", "diff", "log", "show", "ls-files"]);

// Exibido no lugar das exclusões. Não pode vir do modelo: o tokenizador recusa "<" e ">".
export const SENSITIVE_EXCLUSION_LABEL = "<exceto .env, chaves e credenciais>";

// Opções que fazem um git "de leitura" gravar arquivos, ler fora do repositório
// ou rodar programas externos (drivers de diff/textconv).
const blockedGitOptions = ["--output", "--ext-diff", "--textconv", "--no-index", "--contents", "--open-files-in-pager", "-O"];

// Opções do npm aceitas antes de "--"; as demais alteram configuração (ex.: --script-shell,
// --node-options, --prefix, --userconfig) e permitiriam rodar outro programa.
const allowedNpmOptions = new Set(["--if-present", "--silent", "-s", "--workspaces", "--ws", "--include-workspace-root"]);
const allowedNpmValueOptions = ["--workspace", "-w"];

// Opções do node aceitas antes do arquivo. As demais (-e, -p, --import, --require,
// --loader, --inspect, --env-file...) executam código inline, carregam módulos arbitrários,
// abrem portas ou gravam fora do workspace.
const allowedNodeOptions = new Set([
  "--test", "--test-only", "--enable-source-maps", "--no-warnings", "--no-deprecation",
  "--trace-warnings", "--trace-deprecation", "--trace-uncaught",
  "--experimental-strip-types", "--experimental-test-coverage", "--experimental-vm-modules"
]);
// Exigem a forma --opcao=valor: com o valor separado, o valor seria lido como o arquivo
// e o que vem depois deixaria de ser verificado.
const allowedNodeValueOptions = new Set([
  "--test-name-pattern", "--test-skip-pattern", "--test-reporter", "--test-concurrency", "--test-timeout"
]);

// Divide o comando em argumentos sem shell. Aspas simples e duplas agrupam;
// operadores de shell fora de aspas são recusados em vez de interpretados.
export function tokenizeCommand(command: string): string[] {
  // Mesmo entre aspas: o comando aprovado precisa ser exatamente o que aparece na tela.
  if (hasInvisibleChars(command)) {
    throw new Error("O comando contém caracteres de controle ou invisíveis (ex.: sequências ANSI, marcas bidi).");
  }

  const args: string[] = [];
  let current = "";
  let quote: "'" | "\"" | null = null;
  let hasToken = false;

  for (const char of command) {
    if (quote) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }

    if (char === "'" || char === "\"") {
      quote = char;
      hasToken = true;
      continue;
    }

    if (char === " " || char === "\t") {
      if (hasToken) {
        args.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }

    if (shellOperators.has(char)) {
      throw new Error(`Operador de shell não suportado: ${JSON.stringify(char)}. Rode um único comando, sem pipes ou redirecionamentos.`);
    }

    current += char;
    hasToken = true;
  }

  if (quote) {
    throw new Error("Aspas não fechadas no comando.");
  }

  if (hasToken) {
    args.push(current);
  }

  return args;
}

// Caminho absoluto (POSIX ou Windows) ou relativo à pasta pessoal, inclusive como valor
// de opção (--outDir=/tmp). Caminhos com ".." são recusados na execução.
function isOutsidePath(arg: string): boolean {
  const value = arg.startsWith("-") && arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : arg;
  return value.startsWith("~") || posix.isAbsolute(value) || win32.isAbsolute(value);
}

// .env em qualquer posição, ou um arquivo de credenciais como caminho, valor de opção
// (--file=secrets.yml) ou objeto do git (HEAD:config/credentials.json).
function isSensitiveArg(arg: string): boolean {
  if (arg.toLowerCase().includes(".env")) {
    return true;
  }

  const value = arg.startsWith("-") && arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : arg;
  return isSensitiveFile(value.slice(value.lastIndexOf(":") + 1));
}

// Forma exibida ao usuário: cada argumento sem ambiguidade, de modo que tokenizeCommand
// do texto exibido devolva o mesmo argv que será executado.
export function formatArgv(argv: string[]): string {
  return argv.map(quoteArg).join(" ");
}

// Forma exibida na aprovação e na saída: igual a formatArgv, com as exclusões de arquivos
// sensíveis resumidas.
export function formatCommand(argv: string[]): string {
  const count = SENSITIVE_PATHSPECS.length;
  const tail = argv.slice(-count);

  if (argv.length > count && tail.every((arg, index) => arg === SENSITIVE_PATHSPECS[index])) {
    return `${formatArgv(argv.slice(0, -count))} ${SENSITIVE_EXCLUSION_LABEL}`;
  }

  return formatArgv(argv);
}

// Acrescenta as exclusões depois de "--". Sem "--", os argumentos que são caminhos (existem
// no workspace ou têm curinga) vão para depois dele, como o git faria; os demais seguem
// como revisões. Sem caminho nenhum, entra ".": só com exclusões o git consideraria o
// repositório inteiro, e o workspace pode ser uma subpasta dele (até um repositório na
// pasta pessoal).
function withSensitiveExclusions(argv: string[], subIndex: number, isPath: (arg: string) => boolean): string[] {
  const separator = argv.indexOf("--", subIndex + 1);

  if (separator !== -1) {
    const paths = argv.slice(separator + 1);
    return [...argv, ...(paths.length > 0 ? [] : ["."]), ...SENSITIVE_PATHSPECS];
  }

  const rest = argv.slice(subIndex + 1);
  const isPathArg = (arg: string) => !arg.startsWith("-") && (/[*?[]/.test(arg) || isPath(arg));
  const paths = rest.filter(isPathArg);

  return [
    ...argv.slice(0, subIndex + 1),
    ...rest.filter(arg => !isPathArg(arg)),
    "--",
    ...(paths.length > 0 ? paths : ["."]),
    ...SENSITIVE_PATHSPECS
  ];
}

function quoteArg(arg: string): string {
  if (/^[A-Za-z0-9_@%+=:,./\\-]+$/.test(arg)) {
    return arg;
  }

  if (!arg.includes("'")) {
    return `'${arg}'`;
  }

  if (!arg.includes("\"")) {
    return `"${arg}"`;
  }

  // Tem os dois tipos de aspas: concatena trechos, como no shell ('a'"'"'b').
  return arg.split("'").map(part => `'${part}'`).join(`"'"`);
}

// isPath diz se um argumento existe no workspace (para separar caminhos de revisões no git).
export function evaluateCommand(command: string, isPath: (arg: string) => boolean = () => false): CommandVerdict {
  let argv: string[];

  try {
    argv = tokenizeCommand(command.trim());
  } catch (error) {
    return { allowed: false, reason: error instanceof Error ? error.message : String(error) };
  }

  const [binary, ...args] = argv;

  if (!binary) {
    return { allowed: false, reason: "Comando vazio." };
  }

  const sensitive = args.find(isSensitiveArg);

  if (sensitive !== undefined) {
    return { allowed: false, reason: `Argumento que referencia arquivo sensível (.env, credenciais, chaves): ${sensitive}` };
  }

  const outside = binary === "npx" ? undefined : args.find(isOutsidePath);

  if (outside !== undefined) {
    return {
      allowed: false,
      reason: `Caminho fora do workspace: ${outside}. Use caminhos relativos à raiz do projeto.`
    };
  }

  switch (binary) {
    case "git": {
      const sub = args.find(arg => !arg.startsWith("-"));

      if (args[0]?.startsWith("-") || !sub || !readOnlyGitCommands.has(sub)) {
        return {
          allowed: false,
          reason: `Somente git ${[...readOnlyGitCommands].join(", ")} são permitidos nesta versão.`
        };
      }

      const blocked = args.find(arg =>
        blockedGitOptions.some(option => arg === option || arg.startsWith(`${option}=`) ||
          (option === "-O" && arg.startsWith("-O")))
      );

      if (blocked) {
        return { allowed: false, reason: `Opção do git bloqueada: ${blocked} (grava arquivos, lê fora do repositório ou roda programas externos).` };
      }

      // Pathspec mágico: ":/" aponta para a raiz do repositório, fora do workspace.
      const magic = args.find(arg => /^:[/!^]/.test(arg));

      if (magic) {
        return { allowed: false, reason: `Pathspec mágico não permitido: ${magic}. Use caminhos relativos ao workspace.` };
      }

      if (pathspecGitCommands.has(sub)) {
        // O git exige exatamente um pathspec com --follow, e as exclusões somam vários.
        if (args.includes("--follow")) {
          return { allowed: false, reason: "git log --follow não é suportado (as exclusões de arquivos sensíveis usam vários pathspecs). Use git log -p -- <arquivo>." };
        }

        return { allowed: true, argv: withSensitiveExclusions(argv, argv.indexOf(sub), isPath) };
      }

      return { allowed: true, argv };
    }

    case "npm": {
      const sub = args[0];

      if (!sub || sub.startsWith("-") || blockedNpmCommands.has(sub)) {
        return {
          allowed: false,
          reason: "Instalação, publicação e alteração de dependências/configuração do npm são bloqueadas. Use npm test ou npm run <script>."
        };
      }

      if (sub !== "test" && sub !== "t" && sub !== "run" && sub !== "run-script") {
        return { allowed: false, reason: `npm ${sub} não é permitido. Use npm test ou npm run <script>.` };
      }

      const separator = args.indexOf("--");
      const npmArgs = separator === -1 ? args : args.slice(0, separator);
      const option = npmArgs.find(arg =>
        arg.startsWith("-") &&
        !allowedNpmOptions.has(arg) &&
        !allowedNpmValueOptions.some(name => arg.startsWith(`${name}=`))
      );

      if (option) {
        return {
          allowed: false,
          reason: `Opção do npm não permitida: ${option}. Argumentos para o script vão depois de "--" (ex.: npm test -- --grep login).`
        };
      }

      return { allowed: true, argv };
    }

    case "npx": {
      // --no impede que o npx baixe pacotes que não estão instalados no projeto.
      if (!args[0] || args[0].startsWith("-")) {
        return { allowed: false, reason: "Informe a ferramenta local, ex.: npx tsc --noEmit." };
      }

      return { allowed: true, argv: ["npx", "--no", ...args] };
    }

    case "node": {
      // Só as opções antes do arquivo são do node; as seguintes vão para o script.
      for (const arg of args) {
        if (arg === "--" || !arg.startsWith("-")) {
          break;
        }

        const name = arg.split("=")[0];
        const valid = arg.includes("=")
          ? allowedNodeValueOptions.has(name)
          : allowedNodeOptions.has(arg);

        if (!valid) {
          const hint = allowedNodeValueOptions.has(arg) ? ` Use a forma ${arg}=valor.` : "";
          return {
            allowed: false,
            reason: `Opção do node não permitida: ${arg} (pode executar código inline, carregar módulos ou abrir portas).${hint} Rode um arquivo do projeto.`
          };
        }
      }

      return { allowed: true, argv };
    }

    case "tsc":
      // Caminhos absolutos e ".." já foram recusados: saída (--outDir etc.) fica no workspace.
      return { allowed: true, argv };

    default:
      return { allowed: false, reason: `Executável não permitido: ${binary}. Permitidos: git, npm, npx, node, tsc.` };
  }
}
