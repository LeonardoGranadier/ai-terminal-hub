import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { parsePlan, planSummary } from "../src/agents/plan.js";
import { createDefaultTools } from "../src/agents/tool-registry.js";
import { formatPlan } from "../src/cli/renderer.js";
import { NO_POLICY, parsePolicy, setPolicy } from "../src/config/policy.js";
import { applySkill, BUILTIN_SKILLS, customSkills, findSkill, listSkills } from "../src/config/skills.js";
import { ProjectContext } from "../src/workspace/project-context.js";

let home: string;
const prevHome = process.env.AI_HUB_HOME;

before(() => {
  home = mkdtempSync(join(tmpdir(), "ai-hub-skills-"));
  process.env.AI_HUB_HOME = home;
});

after(() => {
  rmSync(home, { recursive: true, force: true });
  if (prevHome === undefined) { delete process.env.AI_HUB_HOME; } else { process.env.AI_HUB_HOME = prevHome; }
});

afterEach(() => setPolicy(NO_POLICY));

describe("plano da tarefa", () => {
  it("lê as marcas, listas Markdown e linhas sem marca", () => {
    const steps = parsePlan("- [x] Abrir o site\n2. [>] Menu Produtos\n[ ] Preencher o formulário\n\nEnviar e conferir");
    assert.deepEqual(steps, [
      { text: "Abrir o site", status: "done" },
      { text: "Menu Produtos", status: "doing" },
      { text: "Preencher o formulário", status: "todo" },
      { text: "Enviar e conferir", status: "todo" }
    ]);
    assert.equal(planSummary(steps), "1/4 feitos; em andamento: Menu Produtos");
    assert.deepEqual(formatPlan(steps, true), ["[x] Abrir o site", "[>] Menu Produtos", "[ ] Preencher o formulário", "[ ] Enviar e conferir"]);
  });

  it("recusa plano vazio ou longo demais", () => {
    assert.throws(() => parsePlan("  \n "), /vazio/);
    assert.throws(() => parsePlan(Array.from({ length: 31 }, (_, i) => `[ ] passo ${i}`).join("\n")), /longo demais/);
  });

  it("update_plan é uma ferramenta sem efeito, que só resume o plano", async () => {
    const root = mkdtempSync(join(tmpdir(), "ai-hub-plan-"));

    try {
      const tools = createDefaultTools(new ProjectContext(root));
      assert.equal(await tools.execute("update_plan", { plan: "[x] a\n[ ] b" }), "Plano atualizado: 1/2 feitos.");
      await assert.rejects(tools.execute("update_plan", { plan: "" }), /vazio/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("skills", () => {
  it("vêm com as skills prontas, aplicadas antes do pedido", () => {
    assert.ok(BUILTIN_SKILLS.some(skill => skill.id === "corrigir-bug"));
    const skill = findSkill("Revisar");
    assert.equal(skill?.id, "revisar");
    const goal = applySkill(skill!, "  o login  ");
    assert.match(goal, /^Tipo de tarefa: Revisar código\./);
    assert.match(goal, /Pedido do usuário:\no login$/);
    assert.equal(findSkill("nao-existe"), null);
  });

  it("arquivos .md da pasta skills viram skills pessoais e podem substituir as prontas", () => {
    const dir = join(home, "skills");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "Testar Site.md"), "# Testar o site\nAbra cada página e confira os links.\n");
    writeFileSync(join(dir, "revisar.md"), "Revise só segurança.");
    writeFileSync(join(dir, "vazia.md"), "# Só título\n");
    writeFileSync(join(dir, "notas.txt"), "ignorado");

    const custom = customSkills();
    assert.deepEqual(custom.map(skill => [skill.id, skill.label]), [["revisar", "revisar"], ["testar-site", "Testar o site"]]);
    assert.equal(findSkill("testar-site")?.instructions, "Abra cada página e confira os links.");
    assert.equal(findSkill("revisar")?.instructions, "Revise só segurança.");
    assert.equal(listSkills().filter(skill => skill.id === "revisar").length, 1);
  });

  it("a política com personalInstructions: false ignora as skills pessoais", () => {
    setPolicy(parsePolicy(JSON.stringify({ personalInstructions: false }), "politica.json"));
    assert.deepEqual(customSkills(), []);
    assert.match(findSkill("revisar")?.instructions ?? "", /Liste os problemas/);
  });
});
