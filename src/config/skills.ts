import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { personalizationAllowed } from "./mentor.js";
import { appHome } from "./paths.js";

// Skills: tipos de tarefa prontos. Cada uma é um bloco de instruções somado ao pedido, para o
// agente seguir um roteiro (corrigir bug, revisar, escrever testes...). Além das que vêm com o
// ai-hub, cada arquivo .md em <pasta de configuração>/skills vira uma skill pessoal: o nome do
// arquivo é o identificador, a primeira linha "# Título" (opcional) é o nome mostrado e o resto
// são as instruções. As pessoais seguem a chave personalInstructions da política.
// Uma skill ajusta só o roteiro da tarefa: não muda as regras de segurança nem as aprovações.

export interface Skill {
  id: string;
  label: string;
  instructions: string;
  custom: boolean;
}

const MAX_SKILL_BYTES = 20_000;
const MAX_CUSTOM_SKILLS = 50;

export const BUILTIN_SKILLS: Skill[] = [
  {
    id: "corrigir-bug",
    label: "Corrigir bug",
    custom: false,
    instructions:
      "Encontre a causa antes de mudar código: leia o código envolvido e, se der, reproduza o problema com um teste ou comando. " +
      "Faça a menor correção que resolve a causa, sem refatorar o resto. Depois rode os testes e explique o que causava o problema."
  },
  {
    id: "revisar",
    label: "Revisar código",
    custom: false,
    instructions:
      "Revise as alterações não commitadas (git_diff) ou o que o pedido indicar. Não edite nada. " +
      "Liste os problemas por gravidade (bugs, segurança, desempenho, legibilidade), cada um com arquivo:linha e a correção sugerida. " +
      "Se não houver problemas, diga isso."
  },
  {
    id: "explicar",
    label: "Explicar código",
    custom: false,
    instructions:
      "Explique como funciona o que o pedido indicar, citando arquivo:linha. Não edite nada. " +
      "Comece pelo panorama (para que serve, por onde entra, o que chama) e depois os detalhes importantes."
  },
  {
    id: "testes",
    label: "Escrever testes",
    custom: false,
    instructions:
      "Escreva testes para o que o pedido indicar, no estilo e com o framework que o projeto já usa. " +
      "Cubra o caminho normal, os erros e os casos limite. Rode os testes até passarem sem mudar o código testado; " +
      "se um teste revelar um bug, pare e avise em vez de alterar o teste para passar."
  },
  {
    id: "funcionalidade",
    label: "Criar funcionalidade",
    custom: false,
    instructions:
      "Antes de codar, veja como o projeto organiza código parecido e monte o plano com update_plan. " +
      "Implemente em passos pequenos, no estilo do projeto, atualizando o plano a cada passo, e rode os testes no fim."
  }
];

export function skillsDir(): string {
  return join(appHome(), "skills");
}

function slug(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// Skills pessoais da pasta skills/. Arquivos ilegíveis, vazios ou grandes demais ficam de fora.
export function customSkills(dir = skillsDir()): Skill[] {
  if (!personalizationAllowed()) {
    return [];
  }

  let names: string[];

  try {
    names = readdirSync(dir).filter(name => name.toLowerCase().endsWith(".md")).sort((a, b) => a.localeCompare(b, "pt-BR"));
  } catch {
    return [];
  }

  const skills: Skill[] = [];

  for (const name of names.slice(0, MAX_CUSTOM_SKILLS)) {
    try {
      const path = join(dir, name);

      if (!statSync(path).isFile() || statSync(path).size > MAX_SKILL_BYTES) {
        continue;
      }

      const text = readFileSync(path, "utf8").trim();
      const id = slug(name.slice(0, -3));

      if (!text || !id) {
        continue;
      }

      const [first, ...rest] = text.split(/\r?\n/);
      const titled = /^#\s+/.test(first);
      const instructions = (titled ? rest.join("\n") : text).trim();

      if (instructions) {
        skills.push({ id, label: titled ? first.replace(/^#\s+/, "").trim() : name.slice(0, -3), instructions, custom: true });
      }
    } catch {
      // Arquivo que sumiu ou sem permissão: fica de fora.
    }
  }

  return skills;
}

// As pessoais com o mesmo identificador substituem as que vêm com o ai-hub.
export function listSkills(): Skill[] {
  const custom = customSkills();
  const ids = new Set(custom.map(skill => skill.id));
  return [...BUILTIN_SKILLS.filter(skill => !ids.has(skill.id)), ...custom];
}

export function findSkill(id: string): Skill | null {
  const wanted = slug(id);
  return listSkills().find(skill => skill.id === wanted) ?? null;
}

// O pedido que vai ao agente: o roteiro da skill e, depois, o pedido do usuário.
export function applySkill(skill: Skill, request: string): string {
  return [
    `Tipo de tarefa: ${skill.label}.`,
    skill.instructions,
    "",
    "Pedido do usuário:",
    request.trim()
  ].join("\n");
}
