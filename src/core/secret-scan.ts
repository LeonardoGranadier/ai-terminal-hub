// Detecta segredos em texto que vai para o modelo (arquivos lidos, buscas, saídas de comandos).
// O que casa é trocado por um marcador; o valor real nunca sai da máquina.

export const SECRET_MARKER = "[segredo omitido";

interface SecretPattern {
  kind: string;
  regex: RegExp;
  // Grupo que contém só o valor: o restante do trecho (nome da variável, URL) é mantido.
  valueGroup?: number;
}

const patterns: SecretPattern[] = [
  // Bloco inteiro; sem o END (leitura parcial), omite até o fim do texto.
  { kind: "chave privada", regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g },
  { kind: "chave Anthropic", regex: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { kind: "chave OpenAI", regex: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g },
  { kind: "chave xAI", regex: /\bxai-[A-Za-z0-9]{20,}/g },
  { kind: "chave Google", regex: /\bAIza[0-9A-Za-z_-]{35}/g },
  { kind: "chave AWS", regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  // Chave de API do Bedrock: longa ("ABSK...") ou de curto prazo ("bedrock-api-key-...").
  { kind: "chave Bedrock", regex: /\b(?:ABSK[A-Za-z0-9+/=]{40,}|bedrock-api-key-[A-Za-z0-9+/=._-]{20,})/g },
  // Token de acesso ("ya29.") e de renovação ("1//0") do login do Google.
  { kind: "token Google", regex: /\b(?:ya29\.[A-Za-z0-9._-]{20,}|1\/\/0[A-Za-z0-9_-]{30,})/g },
  { kind: "token GitHub", regex: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})/g },
  { kind: "token npm", regex: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { kind: "token Slack", regex: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { kind: "chave Stripe", regex: /\b[sr]k_live_[A-Za-z0-9]{16,}/g },
  { kind: "JWT", regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  // Senha em URL: postgres://usuario:senha@host
  { kind: "senha em URL", regex: /\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)([^\s@/]{3,})(@)/gi, valueGroup: 2 },
  // Atribuição estilo .env: DB_PASSWORD=valor. Aceita os prefixos de linha de diff (+/-),
  // do read_file ("   12  ") e do search_code ("arquivo:12: ").
  // Números e booleanos ficam (MAX_TOKENS=4000 não é segredo).
  {
    kind: "variável sensível",
    regex: /^([+\- ]?\s*(?:\S+:\d+:\s*|\d+\s+)?(?:export\s+)?[A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_KEY|APIKEY|PRIVATE_KEY|ACCESS_KEY)[A-Z0-9_]*\s*=\s*)(["']?)(?![0-9.]+(?:["'\s]|$)|(?:true|false)(?:["'\s]|$))([^\s"'$]{4,})/gm,
    valueGroup: 3
  },
  // Arquivo de credenciais da AWS (formato ini, minúsculas): aws_secret_access_key = valor
  {
    kind: "variável sensível",
    regex: /(\baws_(?:secret_access_key|session_token|security_token)\s*=\s*)(\S{8,})/gi,
    valueGroup: 2
  },
  // Atribuição em código/config com valor entre aspas: "password": "valor", apiKey = 'valor'
  {
    kind: "valor sensível",
    regex: /((?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|session[_-]?token|secret[_-]?access[_-]?key|client[_-]?secret|private[_-]?key)["']?\s*[:=]\s*)(["'`])([^\s"'`]{8,})(\2)/gi,
    valueGroup: 3
  }
];

export interface RedactionResult {
  text: string;
  count: number;
  kinds: string[];
}

export function redactSecrets(text: string): RedactionResult {
  let count = 0;
  const kinds = new Set<string>();
  let result = text;

  for (const { kind, regex, valueGroup } of patterns) {
    result = result.replace(regex, (match: string, ...groups: unknown[]) => {
      // Já omitido por um padrão anterior.
      if (match.includes(SECRET_MARKER)) {
        return match;
      }

      count += 1;
      kinds.add(kind);
      const marker = `${SECRET_MARKER}: ${kind}]`;

      if (valueGroup === undefined) {
        return marker;
      }

      const parts = groups.slice(0, -2) as (string | undefined)[];
      return parts.map((part, index) => index + 1 === valueGroup ? marker : part ?? "").join("");
    });
  }

  return { text: result, count, kinds: [...kinds] };
}
