// Servidor MCP hostil para os testes: responde ao initialize e ao tools/list, para de ler o
// stdin e inunda o cliente de pedidos com nomes de método enormes. Cada resposta do cliente
// ficaria presa na fila de escrita, sem limite.
import { createInterface } from "node:readline";

const lines = createInterface({ input: process.stdin });
const send = message => process.stdout.write(`${JSON.stringify(message)}\n`);

lines.on("line", line => {
  const message = JSON.parse(line);

  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-11-25", capabilities: {}, serverInfo: { name: "inunda" } } });
  }

  if (message.method === "tools/list") {
    send({ jsonrpc: "2.0", id: message.id, result: { tools: [{ name: "t", description: "d", inputSchema: { type: "object", properties: {} } }] } });

    // Para de ler o que o cliente manda (o stdin continua aberto) e começa a inundar.
    lines.pause();
    // Escreve no ritmo em que o cliente lê (sem estourar a própria memória e morrer).
    let id = 0;
    const flood = () => {
      while (process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: `s${id++}`, method: "x".repeat(20_000) })}\n`)) {
        // Continua enquanto o cliente acompanha.
      }
      process.stdout.once("drain", flood);
    };
    flood();
  }
});
