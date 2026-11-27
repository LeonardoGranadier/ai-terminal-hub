import { getPolicy } from "../config/policy.js";
import { readBooleanPref, writeBooleanPref } from "../config/preferences.js";
import { stripInvisible } from "./safe-text.js";
import { redactSecrets } from "./secret-scan.js";

// Avisos pelo Telegram: quando uma tarefa longa termina ou o agente fica esperando uma
// aprovação. É só de ida — a CLI nunca lê mensagens do Telegram, então ninguém aprova nada
// por lá. A mensagem leva só um resumo (nome do projeto, caminho do arquivo, comando curto),
// nunca código nem saída de comandos, e passa pelo filtro de segredos antes de sair.

export interface TelegramConfig {
  token: string;
  chatId: string;
}

const DEFAULT_MIN_SECONDS = 60;
const SEND_TIMEOUT_MS = 10_000;
// O Telegram aceita até 4096 caracteres; o aviso é curto de propósito.
const MAX_MESSAGE_CHARS = 1000;

// Bot e conversa de destino, de TELEGRAM_BOT_TOKEN e TELEGRAM_CHAT_ID; null sem os dois.
export function telegramConfig(env: NodeJS.ProcessEnv = process.env): TelegramConfig | null {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = env.TELEGRAM_CHAT_ID?.trim();
  return token && chatId ? { token, chatId } : null;
}

// Só avisa tarefas (e aprovações paradas) que passam deste tempo: perto do terminal, ninguém
// quer o celular apitando a cada pedido. AI_HUB_NOTIFY_MIN_SECONDS, padrão 60; 0 avisa sempre.
export function notifyMinSeconds(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.AI_HUB_NOTIFY_MIN_SECONDS?.trim();

  if (!raw) {
    return DEFAULT_MIN_SECONDS;
  }

  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_MIN_SECONDS;
}

export type NotifyState = "on" | "off" | "unconfigured" | "policy";

// Escolha feita nesta sessão com /notify; tem prioridade sobre o arquivo de preferências.
let session: boolean | null = null;

// Desligado pela política vence tudo; sem bot configurado não há o que ligar; senão vale a
// escolha da sessão, depois a guardada, e por padrão fica ligado (configurar o bot já é o pedido).
export function notifyState(env: NodeJS.ProcessEnv = process.env): NotifyState {
  if (!getPolicy().notifications) {
    return "policy";
  }

  if (!telegramConfig(env)) {
    return "unconfigured";
  }

  return (session ?? readBooleanPref("notify") ?? true) ? "on" : "off";
}

// Liga/desliga e guarda entre sessões. Devolve false se a política não permite avisos.
export function setNotify(on: boolean): boolean {
  if (!getPolicy().notifications) {
    return false;
  }

  session = on;
  writeBooleanPref("notify", on);
  return true;
}

// Texto seguro para o aviso: segredos reconhecidos omitidos, sem caracteres invisíveis ou de
// controle (exceto quebra de linha) e com tamanho limitado.
export function noticeText(text: string, max = MAX_MESSAGE_CHARS): string {
  const clean = stripInvisible(redactSecrets(text).text)
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "")
    .trim();

  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export type SendResult = { ok: true } | { ok: false; error: string };

// Envia o aviso. Nunca lança: o aviso é auxiliar e não pode derrubar a tarefa. O token vai só
// no endereço da API do Telegram e é apagado de qualquer mensagem de erro.
export async function sendTelegram(
  text: string,
  config: TelegramConfig,
  fetchImpl: typeof fetch = fetch
): Promise<SendResult> {
  const hide = (message: string): string => noticeText(message.split(config.token).join("<token>"), 200);

  try {
    const response = await fetchImpl(`https://api.telegram.org/bot${config.token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // Texto puro (sem parse_mode): nomes de arquivos com * ou _ não viram formatação.
      body: JSON.stringify({ chat_id: config.chatId, text: noticeText(text), disable_web_page_preview: true }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS)
    });

    if (response.ok) {
      return { ok: true };
    }

    let description = `HTTP ${response.status}`;

    try {
      const data = await response.json() as { description?: unknown };

      if (typeof data.description === "string") {
        description = data.description;
      }
    } catch {
      // Corpo que não é JSON: fica o código HTTP.
    }

    return { ok: false, error: hide(describeTelegramError(response.status, description)) };
  } catch (error) {
    const message = error instanceof Error
      ? error.name === "TimeoutError" ? "o Telegram não respondeu em 10 s" : error.message
      : String(error);
    return { ok: false, error: hide(message) };
  }
}

function describeTelegramError(status: number, description: string): string {
  if (status === 401 || status === 404) {
    return `token do bot inválido (${description}). Confira TELEGRAM_BOT_TOKEN.`;
  }

  if (/chat not found/i.test(description)) {
    return `conversa não encontrada (${description}). Confira TELEGRAM_CHAT_ID e mande uma mensagem ao bot primeiro.`;
  }

  if (status === 403) {
    return `o bot não pode escrever nessa conversa (${description}). Mande /start ao bot.`;
  }

  return description;
}

// "45 s", "4 min 12 s", "1 h 03 min".
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;

  if (hours > 0) {
    return `${hours} h ${String(minutes).padStart(2, "0")} min`;
  }

  return minutes > 0 ? `${minutes} min ${String(seconds).padStart(2, "0")} s` : `${seconds} s`;
}
