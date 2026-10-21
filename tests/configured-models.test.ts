import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { getConfiguredModels, models } from "../src/config/models.js";

const keys = ["XAI_MODEL", "XAI_MODELS", "GROK_MODEL", "GROK_MODELS", "DEEPSEEK_MODEL", "DEEPSEEK_MODELS"];
const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));

afterEach(() => {
  for (const key of keys) {
    if (saved[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = saved[key];
    }
  }
});

describe("getConfiguredModels", () => {
  it("inclui o modelo padrão efetivo mesmo sem variável no .env", () => {
    for (const key of keys) delete process.env[key];

    assert.deepEqual(getConfiguredModels("deepseek"), [models.deepseek]);
    assert.equal(getConfiguredModels("gemini")[0], models.gemini);
  });

  it("Grok lista XAI_MODEL e XAI_MODELS", () => {
    for (const key of keys) delete process.env[key];
    process.env.XAI_MODEL = "grok-a";
    process.env.XAI_MODELS = "grok-b, grok-a";

    assert.deepEqual(getConfiguredModels("grok"), [models.grok, "grok-a", "grok-b"]);
  });

  it("Grok continua aceitando GROK_MODEL e GROK_MODELS", () => {
    for (const key of keys) delete process.env[key];
    process.env.GROK_MODEL = "grok-c";
    process.env.GROK_MODELS = "grok-d";

    assert.deepEqual(getConfiguredModels("grok"), [models.grok, "grok-c", "grok-d"]);
  });

  it("outros provedores mantêm o padrão seguido da lista", () => {
    for (const key of keys) delete process.env[key];
    process.env.DEEPSEEK_MODEL = "deepseek-flash";
    process.env.DEEPSEEK_MODELS = "deepseek-flash,deepseek-v4-pro";

    // O padrão efetivo (models.deepseek) vem primeiro; repetições são removidas.
    assert.deepEqual(
      getConfiguredModels("deepseek"),
      [...new Set([models.deepseek, "deepseek-flash", "deepseek-v4-pro"])]
    );
  });
});
