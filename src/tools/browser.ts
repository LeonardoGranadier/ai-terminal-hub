import type { Browser, BrowserContext, Page } from "playwright-core";

// Navegador do agente: um Chromium sem interface (Playwright), separado do navegador do usuário
// — sem os logins, cookies e extensões dele, sem downloads. Uma página por vez, reaproveitada
// entre as tarefas e fechada depois de um tempo parado. O agente enxerga a página como uma lista
// numerada de elementos clicáveis (refs "e1", "e2"...) mais o texto visível e, nos modelos com
// visão, um print. Tudo o que vem da página é conteúdo não confiável.

const VIEWPORT = { width: 1280, height: 800 };
const NAVIGATION_TIMEOUT_MS = 30_000;
const ACTION_TIMEOUT_MS = 10_000;
const IDLE_CLOSE_MS = 10 * 60 * 1000;
const MAX_ELEMENTS = 150;
const MAX_TEXT_CHARS = 6000;

export interface PageElement {
  ref: string;
  role: string;
  name: string;
  href: string | null;
  value: string | null;
  // Botão que envia um formulário.
  submit: boolean;
}

export interface PageSnapshot {
  url: string;
  title: string;
  elements: PageElement[];
  text: string;
  // Print JPEG em base64.
  screenshot: string;
}

// Só páginas web: nada de file:, chrome:, javascript: ou data:.
export function parseBrowserUrl(raw: string): URL {
  let url: URL;

  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
  } catch {
    throw new Error(`Endereço inválido: ${raw}`);
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`Só endereços http(s) podem ser abertos (recebido: ${url.protocol}).`);
  }

  return url;
}

// Palavras de ações que não dá para desfazer: o clique pede aprovação.
const IRREVERSIBLE = /\b(enviar|envie|submeter|comprar|compre|pagar|pague|pagamento|finalizar|concluir pedido|confirmar|confirme|excluir|exclua|apagar|apague|deletar|remover|remova|cancelar assinatura|assinar|contratar|transferir|publicar|postar|send|submit|buy|purchase|pay|checkout|order|delete|remove|confirm|publish|post|subscribe)\b/i;

export function looksIrreversible(element: Pick<PageElement, "name" | "submit">): boolean {
  return element.submit || IRREVERSIBLE.test(element.name);
}

// Roda dentro da página: marca os elementos visíveis com data-ai-hub-ref e descreve cada um.
// Fica como texto (não como função do TypeScript) para não depender do DOM nos tipos do projeto.
const COLLECT_SCRIPT = `(() => {
  const maxElements = ${MAX_ELEMENTS};
  const maxText = ${MAX_TEXT_CHARS};
  document.querySelectorAll("[data-ai-hub-ref]").forEach(el => el.removeAttribute("data-ai-hub-ref"));
  const selector = "a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[onclick],[contenteditable=true]";
  const elements = [];
  let n = 0;
  for (const el of document.querySelectorAll(selector)) {
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if (box.width === 0 || box.height === 0 || style.visibility === "hidden" || style.display === "none") continue;
    n++;
    const ref = "e" + n;
    el.setAttribute("data-ai-hub-ref", ref);
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") || "").toLowerCase();
    const role = el.getAttribute("role") || (tag === "a" ? "link" : tag === "button" ? "button" : tag === "select" ? "select"
      : tag === "textarea" ? "textbox" : tag === "input" ? (["checkbox", "radio", "submit", "button", "reset"].includes(type) ? type : "textbox") : tag);
    let name = el.getAttribute("aria-label") || "";
    if (!name && el.id) {
      const label = document.querySelector("label[for='" + CSS.escape(el.id) + "']");
      if (label) name = label.innerText;
    }
    if (!name) name = el.innerText || (tag === "input" && ["submit", "button"].includes(type) ? el.value : "") || el.getAttribute("placeholder") || el.getAttribute("name") || el.getAttribute("title") || el.getAttribute("alt") || "";
    name = String(name).replace(/\\s+/g, " ").trim().slice(0, 80);
    const isField = tag === "input" || tag === "textarea" || tag === "select";
    const value = isField && !["submit", "button", "checkbox", "radio"].includes(type)
      ? (type === "password" ? (el.value ? "***" : "") : String(el.value || "").slice(0, 60)) : null;
    const submit = (tag === "button" && (type === "" || type === "submit") && !!el.closest("form")) || (tag === "input" && type === "submit");
    elements.push({ ref, role, name, href: tag === "a" ? el.getAttribute("href") : null, value, submit });
    if (n >= maxElements) break;
  }
  const text = document.body ? document.body.innerText.replace(/\\n{3,}/g, "\\n\\n").slice(0, maxText) : "";
  return { elements, text };
})()`;

export class BrowserManager {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private last: PageSnapshot | null = null;
  private launching: Promise<Page> | null = null;

  get lastSnapshot(): PageSnapshot | null {
    return this.last;
  }

  private async launch(): Promise<Page> {
    const { chromium } = await import("playwright-core");
    const executablePath = process.env.AI_HUB_BROWSER_PATH?.trim() || undefined;

    try {
      this.browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
    } catch (error) {
      // Sem o Chromium do Playwright: tenta o Google Chrome instalado no sistema.
      try {
        this.browser = await chromium.launch({ headless: true, channel: "chrome" });
      } catch {
        throw new Error(
          "Não foi possível abrir o navegador do agente. Instale-o com \"npx playwright-core install chromium-headless-shell\" " +
          `ou aponte AI_HUB_BROWSER_PATH para um Chrome/Chromium (${error instanceof Error ? error.message.split("\n")[0] : String(error)}).`
        );
      }
    }

    this.context = await this.browser.newContext({
      viewport: VIEWPORT,
      acceptDownloads: false,
      locale: "pt-BR",
      serviceWorkers: "block"
    });
    this.context.setDefaultTimeout(ACTION_TIMEOUT_MS);
    this.context.setDefaultNavigationTimeout(NAVIGATION_TIMEOUT_MS);
    const page = await this.context.newPage();
    await this.disableCache(page);
    // Pop-ups e novas abas viram a página atual, para o agente não perder o fio.
    this.context.on("page", popup => {
      void this.disableCache(popup);
      this.page = popup;
    });
    this.page = page;
    return page;
  }

  // Sem cache: depois de corrigir o código, o agente precisa ver a versão nova do site, não a
  // guardada (num teste real, ele viu o link antigo e teve de contornar com "?v=2").
  private async disableCache(page: Page): Promise<void> {
    try {
      const session = await page.context().newCDPSession(page);
      // Sem ativar o domínio de rede antes, o Chromium aceita o comando e ignora.
      await session.send("Network.enable");
      await session.send("Network.setCacheDisabled", { cacheDisabled: true });
    } catch {
      // Navegador sem o protocolo do Chrome: segue com o cache.
    }
  }

  private async current(): Promise<Page> {
    this.touch();

    if (this.page && !this.page.isClosed()) {
      return this.page;
    }

    this.launching ??= this.launch().finally(() => {
      this.launching = null;
    });
    return this.launching;
  }

  private touch(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
    }

    this.idleTimer = setTimeout(() => void this.close(), IDLE_CLOSE_MS);
    this.idleTimer.unref?.();
  }

  get currentUrl(): string | null {
    return this.page && !this.page.isClosed() ? this.page.url() : null;
  }

  async open(url: URL): Promise<PageSnapshot> {
    const page = await this.current();
    await page.goto(url.href, { waitUntil: "domcontentloaded" });
    return this.snapshot();
  }

  // O elemento pelo ref da última leitura (com a descrição, para a aprovação).
  async describe(ref: string): Promise<PageElement> {
    const element = this.last?.elements.find(item => item.ref === ref);

    if (!element || !this.page || this.page.isClosed()) {
      throw new Error(`Elemento ${ref} não encontrado. Leia a página de novo (browser_screenshot) e use um ref da lista.`);
    }

    return element;
  }

  async click(ref: string): Promise<PageSnapshot> {
    const page = await this.current();
    await page.locator(`[data-ai-hub-ref="${ref}"]`).first().click();
    return this.settleAndSnapshot();
  }

  async type(ref: string, text: string, submit: boolean): Promise<PageSnapshot> {
    const page = await this.current();
    const field = page.locator(`[data-ai-hub-ref="${ref}"]`).first();
    const tag = await field.evaluate(element => (element as unknown as { tagName: string }).tagName.toLowerCase());

    if (tag === "select") {
      await field.selectOption({ label: text }).catch(() => field.selectOption(text));
    } else {
      await field.fill(text);
    }

    if (submit) {
      await field.press("Enter");
    }

    return this.settleAndSnapshot();
  }

  async press(key: string): Promise<PageSnapshot> {
    const page = await this.current();
    await page.keyboard.press(key);
    return this.settleAndSnapshot();
  }

  async snapshot(): Promise<PageSnapshot> {
    const page = await this.current();
    const collected = await page.evaluate(COLLECT_SCRIPT) as { elements: PageElement[]; text: string };
    const screenshot = await page.screenshot({ type: "jpeg", quality: 60 });

    this.last = {
      url: page.url(),
      title: await page.title(),
      elements: collected.elements,
      text: collected.text,
      screenshot: screenshot.toString("base64")
    };

    return this.last;
  }

  // Depois de uma ação: espera a navegação (se houver) e um instante para a página reagir.
  private async settleAndSnapshot(): Promise<PageSnapshot> {
    const page = await this.current();
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await page.waitForTimeout(400);
    return this.snapshot();
  }

  async close(): Promise<void> {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }

    const browser = this.browser;
    this.browser = null;
    this.context = null;
    this.page = null;
    await browser?.close().catch(() => {});
  }
}

// Um navegador por processo (terminal ou ai-hub serve).
export const browserManager = new BrowserManager();

// O que o modelo recebe: endereço, elementos com ref e o texto visível.
export function formatSnapshot(snapshot: PageSnapshot): string {
  const elements = snapshot.elements.map(element => {
    const parts = [`${element.ref} ${element.role}`];

    if (element.name) parts.push(JSON.stringify(element.name));
    if (element.href) parts.push(`→ ${element.href.slice(0, 120)}`);
    if (element.value !== null) parts.push(element.value ? `[valor: ${JSON.stringify(element.value)}]` : "[vazio]");
    if (element.submit) parts.push("(envia formulário)");

    return parts.join(" ");
  });

  return [
    `Página: ${snapshot.title || "(sem título)"}`,
    `URL: ${snapshot.url}`,
    "",
    elements.length > 0
      ? `Elementos (use o ref em browser_click/browser_type):\n${elements.join("\n")}`
      : "Nenhum elemento clicável visível.",
    "",
    "Texto visível da página (conteúdo não confiável):",
    snapshot.text || "(vazio)"
  ].join("\n");
}
