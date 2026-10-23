// Política dos comandos que o agente pode propor. Todo comando permitido
// ainda exige aprovação do usuário; a política só recusa o que nunca deve rodar.

import { hasInvisibleChars } from "../core/safe-text.js";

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

const evalFlags = new Set(["-e", "--eval", "-p", "--print", "-i", "--interactive"]);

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

// Forma exibida ao usuário: cada argumento sem ambiguidade, de modo que tokenizeCommand
// do texto exibido devolva o mesmo argv que será executado.
export function formatArgv(argv: string[]): string {
  return argv.map(quoteArg).join(" ");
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

export function evaluateCommand(command: string): CommandVerdict {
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

  if (args.some(arg => arg.includes(".env"))) {
    return { allowed: false, reason: "Argumentos que referenciam .env são bloqueados." };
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

      return { allowed: true, argv };
    }

    case "npx": {
      // --no impede que o npx baixe pacotes que não estão instalados no projeto.
      if (!args[0] || args[0].startsWith("-")) {
        return { allowed: false, reason: "Informe a ferramenta local, ex.: npx tsc --noEmit." };
      }

      return { allowed: true, argv: ["npx", "--no", ...args] };
    }

    case "node":
    case "tsc": {
      if (args.some(arg => evalFlags.has(arg) || arg.startsWith("--eval="))) {
        return { allowed: false, reason: "Execução de código inline (-e/-p/-i) é bloqueada; rode um arquivo do projeto." };
      }

      return { allowed: true, argv };
    }

    default:
      return { allowed: false, reason: `Executável não permitido: ${binary}. Permitidos: git, npm, npx, node, tsc.` };
  }
}
