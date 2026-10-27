import { existsSync, readFileSync, rmSync } from "node:fs";

// O processo neto do servidor de teste regrava o arquivo a cada 50 ms (veja mcp-server.mjs).

// Antes de encerrar o servidor: o neto chegou a rodar.
export async function waitTicking(tick: string): Promise<void> {
  for (const started = Date.now(); !existsSync(tick); ) {
    if (Date.now() - started > 5000) {
      throw new Error(`o processo neto não chegou a rodar (${tick})`);
    }

    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

// Depois de encerrar: o arquivo parou de mudar, então o neto terminou.
export async function stopsTicking(tick: string): Promise<boolean> {
  const read = () => readFileSync(tick, "utf8");
  let last = read();

  // O encerramento leva um instante: espera duas leituras seguidas iguais, por até 5 s.
  for (const started = Date.now(); Date.now() - started < 5000;) {
    await new Promise(resolve => setTimeout(resolve, 300));
    const next = read();

    if (next === last) {
      rmSync(tick, { force: true });
      return true;
    }

    last = next;
  }

  return false;
}
