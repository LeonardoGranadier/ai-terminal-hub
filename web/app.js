// Página do `ai-hub serve`. Todo texto que vem do servidor (resposta do modelo, diffs, nomes de
// arquivos) entra na página por textContent, nunca como HTML: um arquivo ou resposta com
// <script> aparece como texto. A política de conteúdo do servidor também bloqueia scripts inline.
"use strict";

const $ = id => document.getElementById(id);

const ui = {
  login: $("login"),
  loginForm: $("login-form"),
  token: $("token"),
  loginError: $("login-error"),
  app: $("app"),
  project: $("project"),
  status: $("status"),
  model: $("model"),
  menuButton: $("menu-button"),
  menu: $("menu"),
  newChat: $("new-chat"),
  logout: $("logout"),
  feed: $("feed"),
  composer: $("composer"),
  input: $("input"),
  send: $("send"),
  stop: $("stop"),
  skill: $("skill"),
  file: $("file"),
  mic: $("mic"),
  attachments: $("attachments")
};

let events = null;
let state = null;
// Bloco de texto do agente que está chegando, para juntar os pedaços.
let currentText = null;
const approvals = new Map();
const tools = new Map();
// Checklist e navegador da tarefa atual (um de cada por tarefa, atualizados no lugar).
let currentPlan = null;
let currentBrowser = null;
// Imagens escolhidas para a próxima mensagem: { name, data (base64) }.
let attachments = [];

function el(tag, className, text) {
  const node = document.createElement(tag);

  if (className) {
    node.className = className;
  }

  if (text !== undefined) {
    node.textContent = text;
  }

  return node;
}

async function api(path, body) {
  const options = body === undefined
    ? { credentials: "same-origin" }
    : {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-AI-Hub": "1" },
      body: JSON.stringify(body)
    };
  const response = await fetch(path, options);
  const data = await response.json().catch(() => ({}));

  if (response.status === 401 && path !== "/api/login") {
    showLogin();
  }

  if (!response.ok) {
    throw new Error(data.error || `Erro ${response.status}`);
  }

  return data;
}

// ---- Login ----

function showLogin(message = "") {
  if (events) {
    events.close();
    events = null;
  }

  ui.app.hidden = true;
  ui.login.hidden = false;
  ui.loginError.textContent = message;
  ui.token.focus();
}

ui.loginForm.addEventListener("submit", async event => {
  event.preventDefault();
  ui.loginError.textContent = "";

  try {
    await api("/api/login", { token: ui.token.value });
    ui.token.value = "";
    start();
  } catch (error) {
    ui.loginError.textContent = error.message;
  }
});

// ---- Estado e modelos ----

function renderState(next) {
  state = next;
  ui.project.textContent = next.project;
  ui.status.replaceChildren();

  const parts = [];
  if (next.running) parts.push(next.pendingApprovals > 0 ? "esperando aprovação" : "trabalhando…");
  if (next.spend) parts.push(next.spend);
  ui.status.append(parts.join(" · "));

  if (next.permissions !== "perguntar") {
    const badge = el("span", next.permissions === "livre" ? "free" : "", ` · permissões: ${next.permissions}`);
    ui.status.append(badge);
  }

  ui.send.hidden = next.running;
  ui.stop.hidden = !next.running;
  ui.model.disabled = next.running;
  ui.newChat.disabled = next.running;
  ui.model.value = `${next.provider}|${next.model}`;
  document.title = next.pendingApprovals > 0 ? "(!) AI Hub" : "AI Hub";
}

function renderModels(models) {
  ui.model.replaceChildren();

  for (const group of models) {
    const optgroup = document.createElement("optgroup");
    optgroup.label = group.provider;

    for (const model of group.models) {
      const option = el("option", "", model);
      option.value = `${group.provider}|${model}`;
      optgroup.append(option);
    }

    ui.model.append(optgroup);
  }
}

ui.model.addEventListener("change", async () => {
  const [provider, model] = ui.model.value.split("|");

  try {
    await api("/api/model", { provider, model });
  } catch (error) {
    addError(error.message);
    if (state) ui.model.value = `${state.provider}|${state.model}`;
  }
});

function renderSkills(skills) {
  ui.skill.replaceChildren(el("option", "", "Skill: nenhuma"));
  ui.skill.firstChild.value = "";

  for (const skill of skills) {
    const option = el("option", "", skill.label);
    option.value = skill.id;
    ui.skill.append(option);
  }
}

// ---- Feed ----

function nearBottom() {
  return ui.feed.scrollHeight - ui.feed.scrollTop - ui.feed.clientHeight < 120;
}

function append(node) {
  const stick = nearBottom();
  ui.feed.append(node);
  if (stick) ui.feed.scrollTop = ui.feed.scrollHeight;
}

// Texto do modelo: parágrafos e blocos de código (```), sem interpretar HTML nem Markdown inline.
function renderText(container, text) {
  container.replaceChildren();
  const parts = text.split(/```/);

  parts.forEach((part, index) => {
    if (index % 2 === 1) {
      // Primeira linha do bloco é a linguagem.
      const body = part.replace(/^[^\n]*\n/, "");
      container.append(el("pre", "", body.replace(/\n$/, "")));
      return;
    }

    for (const paragraph of part.split(/\n{2,}/)) {
      if (paragraph.trim()) {
        container.append(el("p", "", paragraph.trim()));
      }
    }
  });
}

function addText(chunk) {
  if (!currentText) {
    currentText = { node: el("div", "msg agent"), text: "" };
    append(currentText.node);
  }

  const stick = nearBottom();
  currentText.text += chunk;
  renderText(currentText.node, currentText.text);
  if (stick) ui.feed.scrollTop = ui.feed.scrollHeight;
}

function endText() {
  currentText = null;
}

function addError(message) {
  endText();
  append(el("div", "err", message));
}

function renderTool(event) {
  let node = tools.get(event.id);

  if (!node) {
    endText();
    node = el("div", "tool");
    tools.set(event.id, node);
    append(node);
  }

  node.className = `tool ${event.status}`;
  node.replaceChildren(event.label);

  if (event.detail) {
    node.append(el("span", "detail", event.detail));
  }
}

function diffBody(kind, body) {
  const pre = el("pre");

  if (kind !== "file") {
    pre.textContent = body;
    return pre;
  }

  for (const line of body.split("\n")) {
    const cls = line.startsWith("@@") ? "line-hunk"
      : line.startsWith("+") && !line.startsWith("+++") ? "line-add"
        : line.startsWith("-") && !line.startsWith("---") ? "line-del" : "";
    pre.append(el("span", cls, `${line}\n`));
  }

  return pre;
}

const RESULT_LABELS = { approve: "✓ Aprovado", deny: "✗ Negado", cancel: "■ Tarefa cancelada" };

function renderApproval(event) {
  endText();
  const card = el("div", "approval");
  card.append(el("h3", "", event.title));

  if (event.details.length > 0) {
    const list = el("ul", "details");
    for (const detail of event.details) list.append(el("li", "", detail));
    card.append(list);
  }

  card.append(diffBody(event.kind, event.body));

  const buttons = el("div", "buttons");
  const choices = [["approve", "Aprovar", ""], ["deny", "Negar", "secondary"], ["cancel", "Cancelar tarefa", "danger"]];

  for (const [decision, label, cls] of choices) {
    const button = el("button", cls, label);
    button.type = "button";
    button.addEventListener("click", async () => {
      buttons.querySelectorAll("button").forEach(item => { item.disabled = true; });

      try {
        await api("/api/approval", { id: event.id, decision });
      } catch (error) {
        buttons.querySelectorAll("button").forEach(item => { item.disabled = false; });
        addError(error.message);
      }
    });
    buttons.append(button);
  }

  card.append(buttons);
  approvals.set(event.id, card);
  append(card);

  if (document.hidden && navigator.vibrate) {
    navigator.vibrate([150, 80, 150]);
  }
}

function resolveApprovalCard(event) {
  const card = approvals.get(event.id);

  if (!card) {
    return;
  }

  card.classList.add("answered");
  card.querySelector(".buttons")?.remove();
  card.append(el("div", "result", RESULT_LABELS[event.decision] || event.decision));
}

function formatUsd(value) {
  return `US$ ${value.toFixed(value < 0.1 ? 4 : 2)}`;
}

function renderDone(event) {
  endText();
  const files = event.changedFiles.length;
  const parts = [
    event.stopReason === "done" ? "✓ Concluído" : event.stopReason === "cancelled" ? "■ Cancelado" : "⚠ Parado",
    files === 0 ? "nenhum arquivo alterado" : `${files} arquivo(s): ${event.changedFiles.join(", ")}`
  ];

  if (event.costUsd) parts.push(`custo estimado ${formatUsd(event.costUsd)}`);
  append(el("div", event.stopReason === "done" ? "done" : "done warn", parts.join(" · ")));
}

function renderPlan(steps) {
  endText();

  if (!currentPlan) {
    currentPlan = el("div", "plan");
    append(currentPlan);
  }

  const list = el("ol");

  for (const step of steps) {
    list.append(el("li", step.status, step.text));
  }

  currentPlan.replaceChildren(el("h3", "", "Plano"), list);
}

// O que o navegador do agente está vendo agora. Tocar no print abre em tamanho real.
function renderBrowser(event) {
  endText();

  if (!currentBrowser) {
    currentBrowser = el("div", "browser");
    append(currentBrowser);
  }

  const head = el("div", "browser-head");
  head.append(el("strong", "", event.title || "(sem título)"), el("span", "", event.url));
  const image = el("img");
  image.alt = `Print de ${event.url}`;
  image.src = `data:image/jpeg;base64,${event.image}`;
  image.addEventListener("click", () => currentBrowser?.classList.toggle("zoom"));
  currentBrowser.replaceChildren(head, image);
}

function renderUser(event) {
  endText();
  currentPlan = null;
  currentBrowser = null;
  const bubble = el("div", "msg user");
  const meta = [];

  if (event.skill) meta.push(`Skill: ${event.skill}`);
  if (event.images?.length) meta.push(`📎 ${event.images.join(", ")}`);
  if (meta.length > 0) bubble.append(el("span", "meta", meta.join(" · ")));

  bubble.append(event.text);
  append(bubble);
}

function handle(event) {
  switch (event.type) {
    case "reset":
      ui.feed.replaceChildren();
      approvals.clear();
      tools.clear();
      currentPlan = null;
      currentBrowser = null;
      endText();
      break;
    case "state":
      renderState(event.state);
      break;
    case "user":
      renderUser(event);
      break;
    case "plan":
      renderPlan(event.steps);
      break;
    case "browser":
      renderBrowser(event);
      break;
    case "text":
      addText(event.text);
      break;
    case "tool":
      renderTool(event);
      break;
    case "approval":
      renderApproval(event);
      break;
    case "approval_result":
      resolveApprovalCard(event);
      break;
    case "done":
      renderDone(event);
      break;
    case "error":
      addError(event.message);
      break;
    case "notice":
      endText();
      append(el("div", "notice", event.message));
      break;
  }
}

// ---- Conexão ----

function connect() {
  if (events) events.close();
  events = new EventSource("/api/events");
  events.onmessage = message => handle(JSON.parse(message.data));
  // O EventSource reconecta sozinho; se a sessão caiu, o /api/state manda para o login.
  events.onerror = () => {
    api("/api/state").catch(() => {});
  };
}

async function start() {
  try {
    const data = await api("/api/state");
    ui.login.hidden = true;
    ui.app.hidden = false;
    renderModels(data.models);
    renderSkills(data.skills || []);
    renderState(data.state);
    connect();
    ui.input.focus();
  } catch (error) {
    if (ui.app.hidden) showLogin(error.message === "Faça login." ? "" : error.message);
  }
}

// ---- Envio ----

function autosize() {
  ui.input.style.height = "auto";
  ui.input.style.height = `${Math.min(ui.input.scrollHeight, window.innerHeight * 0.4)}px`;
}

ui.input.addEventListener("input", autosize);

// No computador, Enter envia e Shift+Enter quebra a linha; no celular, Enter quebra a linha.
ui.input.addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.shiftKey && window.matchMedia("(pointer: fine)").matches) {
    event.preventDefault();
    ui.composer.requestSubmit();
  }
});

ui.composer.addEventListener("submit", async event => {
  event.preventDefault();
  const text = ui.input.value.trim();

  if (!text || state?.running) {
    return;
  }

  ui.send.disabled = true;

  try {
    await api("/api/message", { text, skill: ui.skill.value || undefined, images: attachments });
    ui.input.value = "";
    ui.skill.value = "";
    attachments = [];
    renderAttachments();
    autosize();
  } catch (error) {
    addError(error.message);
  } finally {
    ui.send.disabled = false;
  }
});

ui.stop.addEventListener("click", () => api("/api/cancel", {}).catch(error => addError(error.message)));

// ---- Anexos ----

function renderAttachments() {
  ui.attachments.replaceChildren();
  ui.attachments.hidden = attachments.length === 0;

  attachments.forEach((item, index) => {
    const chip = el("span", "attachment");
    chip.append(el("span", "", `📎 ${item.name}`));
    const remove = el("button", "", "✕");
    remove.type = "button";
    remove.setAttribute("aria-label", `Remover ${item.name}`);
    remove.addEventListener("click", () => {
      attachments.splice(index, 1);
      renderAttachments();
    });
    chip.append(remove);
    ui.attachments.append(chip);
  });
}

function readAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(new Error(`Não foi possível ler ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

ui.file.addEventListener("change", async () => {
  for (const file of ui.file.files) {
    if (attachments.length >= 5) {
      addError("No máximo 5 imagens por mensagem.");
      break;
    }

    try {
      attachments.push({ name: file.name || "imagem", data: await readAsBase64(file) });
    } catch (error) {
      addError(error.message);
    }
  }

  ui.file.value = "";
  renderAttachments();
});

// ---- Microfone ----
// Ditado do próprio navegador (no Chrome, o áudio vai para o reconhecimento de voz do Google).
// Sem suporte, o botão fica escondido: o microfone do teclado do celular continua funcionando.

const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let listening = null;

if (Recognition) {
  ui.mic.hidden = false;
  ui.mic.addEventListener("click", () => {
    if (listening) {
      listening.stop();
      return;
    }

    const recognition = new Recognition();
    const before = ui.input.value.trim();
    recognition.lang = "pt-BR";
    recognition.interimResults = true;
    recognition.continuous = true;

    recognition.onresult = event => {
      let spoken = "";
      for (const result of event.results) spoken += result[0].transcript;
      ui.input.value = [before, spoken.trim()].filter(Boolean).join(" ");
      autosize();
    };

    recognition.onend = () => {
      listening = null;
      ui.mic.classList.remove("listening");
    };

    recognition.onerror = event => {
      if (event.error !== "aborted" && event.error !== "no-speech") {
        addError(event.error === "not-allowed" ? "O navegador não deu acesso ao microfone." : `Microfone: ${event.error}`);
      }
    };

    listening = recognition;
    ui.mic.classList.add("listening");
    recognition.start();
  });
}

// ---- Menu ----

ui.menuButton.addEventListener("click", () => {
  ui.menu.hidden = !ui.menu.hidden;
  ui.menuButton.setAttribute("aria-expanded", String(!ui.menu.hidden));
});

ui.newChat.addEventListener("click", async () => {
  ui.menu.hidden = true;
  try {
    await api("/api/new", {});
  } catch (error) {
    addError(error.message);
  }
});

ui.logout.addEventListener("click", async () => {
  ui.menu.hidden = true;
  await api("/api/logout", {}).catch(() => {});
  showLogin();
});

start();
