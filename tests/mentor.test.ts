import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { NO_POLICY, parsePolicy, setPolicy } from "../src/config/policy.js";
import {
  instructionsPath,
  mentorEnabled,
  personalizationAllowed,
  readPersonalInstructions,
  setMentor
} from "../src/config/mentor.js";
import { buildSystemPrompt } from "../src/agents/coding-agent.js";
import { ProjectContext } from "../src/workspace/project-context.js";

let root: string;
let prevHome: string | undefined;
let prevEnv: string | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ai-hub-mentor-"));
  prevHome = process.env.AI_HUB_HOME;
  prevEnv = process.env.AI_HUB_MENTOR;
  process.env.AI_HUB_HOME = root;
  delete process.env.AI_HUB_MENTOR;
  setPolicy(NO_POLICY);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  if (prevHome === undefined) { delete process.env.AI_HUB_HOME; } else { process.env.AI_HUB_HOME = prevHome; }
  if (prevEnv === undefined) { delete process.env.AI_HUB_MENTOR; } else { process.env.AI_HUB_MENTOR = prevEnv; }
  setPolicy(NO_POLICY);
});

describe("modo mentor", () => {
  // Precisa vir antes dos testes que chamam setMentor: eles fixam a escolha da sessão no módulo.
  it("desligado por padrão; AI_HUB_MENTOR serve de padrão", () => {
    assert.equal(mentorEnabled(), false);
    process.env.AI_HUB_MENTOR = "1";
    assert.equal(mentorEnabled(), true);
  });

  it("/mentor liga, desliga e guarda a escolha entre sessões", () => {
    assert.equal(setMentor(true), true);
    assert.equal(mentorEnabled(), true);
    assert.match(readFileSync(join(root, "preferencias.json"), "utf8"), /"mentor": true/);

    assert.equal(setMentor(false), true);
    assert.equal(mentorEnabled(), false);
    assert.match(readFileSync(join(root, "preferencias.json"), "utf8"), /"mentor": false/);
  });

  it("lê instrucoes.md e corta espaços, só quando existe", () => {
    assert.equal(readPersonalInstructions(), null);
    writeFileSync(instructionsPath(), "  Prefira TypeScript estrito.  \n");
    assert.equal(readPersonalInstructions(), "Prefira TypeScript estrito.");
  });

  it("a política da empresa desliga toda a personalização", () => {
    setMentor(true);
    writeFileSync(instructionsPath(), "Minhas regras.");
    setPolicy(parsePolicy(JSON.stringify({ personalInstructions: false }), "teste.json"));

    assert.equal(personalizationAllowed(), false);
    assert.equal(mentorEnabled(), false);
    assert.equal(setMentor(true), false);
    assert.equal(readPersonalInstructions(), null);
  });

  it("o system prompt ganha o bloco mentor e as instruções pessoais", () => {
    const workspace = new ProjectContext(root);

    setMentor(false);
    assert.doesNotMatch(buildSystemPrompt(workspace, false), /Modo mentor/);

    setMentor(true);
    const comMentor = buildSystemPrompt(workspace, false);
    assert.match(comMentor, /Modo mentor/);

    writeFileSync(instructionsPath(), "Explique em analogias.");
    assert.match(buildSystemPrompt(workspace, false), /Explique em analogias\./);
  });
});
