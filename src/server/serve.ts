import { appVersion } from "../config/paths.js";
import { overridePermissionMode, parsePermissionMode, type PermissionMode } from "../config/permissions.js";
import { escapeInvisible } from "../core/safe-text.js";
import { openLocalSession } from "../core/session-setup.js";
import { createSpendGuard } from "../core/spend-guard.js";
import { McpManager } from "../mcp/manager.js";
import { browserManager } from "../tools/browser.js";
import { mcpWorkingDir } from "../mcp/working-dir.js";
import { loadServeToken, rotateServeToken, tokenPath } from "./auth.js";
import { createHubServer } from "./http-server.js";
import { WebAgentSession } from "./web-session.js";

// `ai-hub serve`: abre o agente numa página web para usar pelo celular ou por outro computador.
// Por padrão só escuta em 127.0.0.1: o acesso de fora passa por um proxy com HTTPS e login
// próprio (Tailscale Serve, Cloudflare Tunnel + Access), nunca direto na internet.

const USAGE = `Uso: ai-hub serve [opções]

  --port N             Porta (padrão: 7682)
  --host ENDEREÇO      Endereço em que escuta (padrão: 127.0.0.1, só esta máquina)
  --permissions MODO   perguntar (padrão), edicoes ou livre, só nesta execução
  --url ENDEREÇO       Endereço público da página, para o link nos avisos do Telegram
  --new-token          Gera um token novo (o anterior para de valer)
  --help               Esta ajuda

Abra a pasta do projeto antes: o agente trabalha na pasta em que o comando roda.`;

interface ServeArgs {
  port: number;
  host: string;
  permissions: PermissionMode;
  url: string | null;
  newToken: boolean;
}

export function parseServeArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): ServeArgs | string {
  const args: ServeArgs = {
    port: Number(env.AI_HUB_SERVE_PORT) || 7682,
    host: env.AI_HUB_SERVE_HOST?.trim() || "127.0.0.1",
    permissions: "perguntar",
    url: env.AI_HUB_PUBLIC_URL?.trim() || null,
    newToken: false
  };

  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];

    if (flag === "--help" || flag === "-h") {
      return USAGE;
    }

    if (flag === "--new-token") {
      args.newToken = true;
      continue;
    }

    if (value === undefined || value.startsWith("--")) {
      return `Falta o valor de ${flag}.\n\n${USAGE}`;
    }

    i++;

    if (flag === "--port") {
      const port = Number(value);

      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return `Porta inválida: ${value}.`;
      }

      args.port = port;
    } else if (flag === "--host") {
      args.host = value;
    } else if (flag === "--permissions") {
      const mode = parsePermissionMode(value);

      if (!mode) {
        return `Modo de permissão inválido: ${value}. Use perguntar, edicoes ou livre.`;
      }

      args.permissions = mode;
    } else if (flag === "--url") {
      args.url = value;
    } else {
      return `Opção desconhecida: ${flag}.\n\n${USAGE}`;
    }
  }

  return args;
}

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

export async function runServe(argv: string[]): Promise<number> {
  const parsed = parseServeArgs(argv);

  if (typeof parsed === "string") {
    console.log(parsed);
    return parsed === USAGE ? 0 : 1;
  }

  const local = openLocalSession({
    fatal: (message, hint) => console.error(escapeInvisible(hint ? `${message}\n${hint}` : message)),
    info: message => console.log(message),
    warn: message => console.log(message),
    auditFailure: message => console.error(message)
  });

  if (!local) {
    return 1;
  }

  // A página começa em "perguntar", não importa o que o terminal guardou.
  overridePermissionMode(parsed.permissions);

  const spend = createSpendGuard(local.policy, local.audit, error => console.log(
    `Aviso: não foi possível gravar o registro de gastos (${error instanceof Error ? error.message : String(error)}).`
  ));
  const mcp = local.policy.mcp && Object.keys(local.policy.mcp).length > 0
    ? new McpManager(local.policy.mcp, { cwd: mcpWorkingDir(), clientVersion: appVersion() })
    : null;

  let session: WebAgentSession;

  try {
    session = new WebAgentSession(local, spend, mcp, parsed.url);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }

  let token: string;

  try {
    token = parsed.newToken ? rotateServeToken() : loadServeToken();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }

  const server = createHubServer({ session, token });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(parsed.port, parsed.host, () => resolve());
  }).catch((error: unknown) => {
    const code = (error as NodeJS.ErrnoException).code;
    console.error(code === "EADDRINUSE"
      ? `A porta ${parsed.port} já está em uso. Escolha outra com --port.`
      : `Não foi possível abrir o servidor: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });

  local.audit.record("serve_start", { host: parsed.host, port: parsed.port, permissions: parsed.permissions });

  const shownHost = parsed.host.includes(":") ? `[${parsed.host}]` : parsed.host;
  console.log(`AI Hub ${appVersion()} · página web do agente`);
  console.log(`Projeto: ${local.workspace.root}`);
  console.log(`Endereço: http://${shownHost}:${parsed.port}`);
  console.log(`Token de login: ${token}`);
  console.log(`(guardado em ${tokenPath()}; --new-token troca)`);
  console.log(`Permissões: ${parsed.permissions}`);

  if (!LOCAL_HOSTS.has(parsed.host)) {
    console.log(
      `\nAtenção: escutando em ${parsed.host}, sem HTTPS. Qualquer aparelho que alcance esse endereço vê a página de login. ` +
      "Prefira o padrão (127.0.0.1) com o Tailscale Serve ou o Cloudflare Tunnel na frente."
    );
  }

  if (parsed.permissions === "livre") {
    console.log("\nAtenção: modo livre na web. Quem entrar com o token controla esta máquina sem aprovações.");
  }

  console.log("\nCtrl+C encerra.");

  await new Promise<void>(resolve => {
    const stop = (): void => {
      session.cancel();
      server.close();
      server.closeAllConnections();
      resolve();
    };

    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });

  await mcp?.closeAll();
  await browserManager.close();
  local.audit.record("serve_end", {});
  return 0;
}
