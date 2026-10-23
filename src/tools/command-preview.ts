import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// O que um comando aprovado vai de fato executar. "npm test" parece inofensivo, mas roda o
// script do package.json (e os pre/post), que num repositório de terceiros pode ser qualquer
// coisa. Os textos vêm do projeto: são dados não confiáveis e a interface os exibe escapados.

export function describeExecution(root: string, argv: string[]): string[] {
  const [binary, ...args] = argv;

  switch (binary) {
    case "npm":
      return [...describeNpmScripts(root, args), ...describeNpmrc(root)];

    case "npx": {
      const tool = args.find(arg => !arg.startsWith("-")) ?? "";
      const local = existsSync(join(root, "node_modules", ".bin", tool));
      return [
        local
          ? `Roda node_modules/.bin/${tool}, instalado no projeto.`
          : `${tool} não está em node_modules/.bin: o npx usa o que estiver instalado no sistema (não baixa nada).`,
        ...describeNpmrc(root)
      ];
    }

    case "tsc":
      return [existsSync(join(root, "node_modules", "typescript", "bin", "tsc"))
        ? "Roda o TypeScript do projeto (node_modules/typescript)."
        : "Roda o tsc instalado no sistema."];

    case "node": {
      const file = args.find(arg => !arg.startsWith("-"));
      return [file
        ? `Executa ${file} sem restrições: o conteúdo do arquivo não é verificado.`
        : "Roda os testes do projeto com node --test."];
    }

    default:
      return [];
  }
}

function describeNpmScripts(root: string, args: string[]): string[] {
  const name = args[0] === "test" || args[0] === "t" ? "test" : args[1];

  if (!name) {
    return [];
  }

  const separator = args.indexOf("--");
  const npmArgs = separator === -1 ? args : args.slice(0, separator);

  if (npmArgs.some(arg => arg.startsWith("--workspace") || arg.startsWith("-w") || arg === "--ws")) {
    return [`Roda o script "${name}" dos pacotes do workspace npm (não verificado aqui).`];
  }

  let scripts: Record<string, unknown>;

  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts?: Record<string, unknown> };
    scripts = pkg.scripts ?? {};
  } catch {
    return ["Não foi possível ler o package.json para mostrar o script."];
  }

  // O npm roda pre<nome> e post<nome> junto com o script.
  const lines = [`pre${name}`, name, `post${name}`]
    .filter(script => typeof scripts[script] === "string")
    .map(script => {
      // Inteiro (um corte esconderia o fim) e numa linha só: uma quebra no script
      // poderia imitar outras linhas da aprovação.
      return `${script}: ${String(scripts[script]).replace(/\r?\n/g, "\\n")}`;
    });

  return lines.length > 0 ? lines : [`O script "${name}" não existe no package.json.`];
}

// O .npmrc do projeto pode trocar o shell dos scripts ou injetar opções no node
// (script-shell, node-options). O conteúdo não é exibido: pode ter tokens.
function describeNpmrc(root: string): string[] {
  return existsSync(join(root, ".npmrc"))
    ? ["Atenção: o projeto tem um .npmrc, que pode mudar como o npm roda os scripts (script-shell, node-options)."]
    : [];
}
