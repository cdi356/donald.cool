"use strict";
// ai.donald.cool: chat with the models Ollama runs on Elucidator. Chats are saved on the PC.

const $ = (id) => document.getElementById(id);
const log = $("log"), notice = $("notice"), modelSelect = $("model"), prompt = $("prompt"), sendBtn = $("send");

let chat = blankChat();
let busy = null;      // the AbortController of the reply being written
let installed = [];

function blankChat() {
    return { id: null, title: "", model: localStorage.getItem("ai-model") || "", system: "", messages: [] };
}

function say(text) { notice.textContent = text || ""; }

async function api(path, body) {
    const r = await fetch(path, body === undefined ? {} : {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Elu": "1" },
        body: JSON.stringify(body),
    });
    if (r.status === 401) { location.href = "/"; throw new Error("log in first"); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `the PC said ${r.status}`);
    return data;
}

// Read a server-sent event stream from a POST, calling onEvent with each JSON object.
async function stream(path, body, signal, onEvent) {
    const r = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Elu": "1" },
        body: JSON.stringify(body),
        signal,
    });
    if (r.status === 401) { location.href = "/"; return; }
    if (!r.ok) {
        const data = await r.json().catch(() => ({}));
        throw new Error(data.error || `the PC said ${r.status}`);
    }
    const reader = r.body.getReader(), decoder = new TextDecoder();
    let buf = "";
    for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let cut;
        while ((cut = buf.indexOf("\n\n")) >= 0) {
            const line = buf.slice(0, cut).replace(/^data: ?/, "");
            buf = buf.slice(cut + 2);
            if (!line) continue;
            const event = JSON.parse(line);
            if (event.error) throw new Error("ollama: " + event.error);
            onEvent(event);
        }
    }
}

// ---------------------------------------------------------------- drawing messages

// Split <think>…</think> out of a reply, for models that put their thinking in the text.
function splitThinking(m) {
    let thinking = m.thinking || "", content = m.content || "";
    const open = content.indexOf("<think>");
    if (open >= 0 && !content.slice(0, open).trim()) {
        const close = content.indexOf("</think>", open);
        thinking += close >= 0 ? content.slice(open + 7, close) : content.slice(open + 7);
        content = close >= 0 ? content.slice(close + 8) : "";
    }
    return { thinking: thinking.trim(), content: content.replace(/^\s+/, "") };
}

// Plain text, with ``` code blocks set apart so they scroll instead of wrapping.
function body(text) {
    const out = el("div", { class: "msg-body" });
    const parts = text.split(/```/);
    parts.forEach((part, i) => {
        if (i % 2 === 0) {
            if (part) out.append(el("p", {}, part));
        } else {
            const nl = part.indexOf("\n");
            const lang = nl > 0 ? part.slice(0, nl).trim() : "";
            const code = nl >= 0 ? part.slice(nl + 1) : part;
            out.append(el("pre", { "data-lang": lang || null }, el("code", {}, code.replace(/\n$/, ""))));
        }
    });
    return out;
}

function drawMessage(m, i) {
    const mine = m.role === "user";
    const { thinking, content } = mine ? { thinking: "", content: m.content } : splitThinking(m);
    const tools = el("span", { class: "msg-tools" },
        el("button", { class: "link", type: "button", onclick: () => copyText(content, notice) }, "copy"));
    if (!mine && i === chat.messages.length - 1) {
        tools.append(" ", el("button", { class: "link", type: "button", onclick: retry }, "retry"));
    }
    const who = mine ? "you" : (m.model || chat.model || "model");
    const node = el("article", { class: "msg " + (mine ? "mine" : "theirs") },
        el("div", { class: "msg-who row" }, el("span", { class: "grow" }, who), tools),
        thinking ? el("details", { class: "thinking" }, el("summary", {}, "thinking"), el("p", {}, thinking)) : null,
        body(content || (m.pending ? "" : " ")),
        m.stats ? el("p", { class: "hint dim" }, m.stats) : null);
    if (m.pending) node.append(el("span", { class: "blink cyan" }, "█"));
    return node;
}

function draw() {
    log.replaceChildren(...chat.messages.map(drawMessage));
    if (!chat.messages.length) {
        log.append(el("p", { class: "dim gap wrap" },
            installed.length ? "pick a model and say something. chats save on the PC." : ""));
    }
    $("chat-title").textContent = chat.title || "new chat";
    $("system").value = chat.system || "";
}

function redrawLast() {
    const last = chat.messages.length - 1;
    const old = log.lastElementChild;
    const fresh = drawMessage(chat.messages[last], last);
    if (old && old.tagName === "ARTICLE") old.replaceWith(fresh); else log.append(fresh);
}

function nearBottom() {
    return window.innerHeight + window.scrollY >= document.body.scrollHeight - 120;
}

// ---------------------------------------------------------------- talking

function setBusy(on) {
    sendBtn.textContent = on ? "stop" : "send";
    sendBtn.classList.toggle("red", on);
    $("state").textContent = on ? "writing" : (installed.length ? "ready" : "…");
    $("state").className = on ? "blink" : "";
}

async function reply() {
    const model = modelSelect.value, current = chat;
    if (!model) { say("no model yet. get one on the models page."); return; }
    chat.model = model;
    const temperature = $("temperature").value;
    const m = { role: "assistant", content: "", thinking: "", model, pending: true };
    chat.messages.push(m);
    draw();
    window.scrollTo(0, document.body.scrollHeight);
    busy = new AbortController();
    setBusy(true);
    say("");
    try {
        await stream("/api/ai/chat", {
            model,
            system: chat.system,
            temperature: temperature === "" ? undefined : Number(temperature),
            messages: chat.messages.slice(0, -1).map(({ role, content }) => ({ role, content })),
        }, busy.signal, (e) => {
            if (e.message) {
                m.content += e.message.content || "";
                m.thinking += e.message.thinking || "";
            }
            if (e.done && e.eval_count && e.eval_duration) {
                m.stats = `${e.eval_count} tokens · ${(e.eval_count / (e.eval_duration / 1e9)).toFixed(1)}/s`;
            }
            const stick = nearBottom();
            redrawLast();
            if (stick) window.scrollTo(0, document.body.scrollHeight);
        });
    } catch (err) {
        if (err.name === "AbortError") {
            m.stats = "stopped";
        } else {
            say(err.message);
            if (!m.content && !m.thinking) chat.messages.pop();
        }
    } finally {
        delete m.pending;
        if (!m.thinking) delete m.thinking;
        busy = null;
        setBusy(false);
        if (chat === current) draw();
        await save(current);
    }
}

async function send() {
    const text = prompt.value.trim();
    if (!text) return;
    if (!modelSelect.value) { say("no model yet. get one on the models page."); return; }
    prompt.value = "";
    growPrompt();
    chat.messages.push({ role: "user", content: text });
    if (!chat.title) chat.title = text.replace(/\s+/g, " ").slice(0, 60);
    await reply();
}

async function retry() {
    if (busy) return;
    if (chat.messages.at(-1)?.role === "assistant") chat.messages.pop();
    if (chat.messages.at(-1)?.role === "user") await reply();
}

async function save(c = chat) {
    if (!c.messages.length) return;
    try {
        const saved = await api("/api/ai/chats", {
            id: c.id, title: c.title, model: c.model, system: c.system,
            messages: c.messages.map(({ pending, ...m }) => m),
        });
        if (!c.id && c === chat) history.replaceState(null, "", "#" + saved.id);
        c.id = saved.id;
    } catch (err) {
        say("couldn't save the chat: " + err.message);
    }
}

// ---------------------------------------------------------------- pages

function show(which) {
    $("chat-page").hidden = which !== "chat";
    $("chats-page").hidden = which !== "chats";
    $("models-page").hidden = which !== "models";
    $("composer").hidden = which !== "chat";
    $("page").value = { chat: 500, chats: 510, models: 520 }[which];
    if (which === "chats") loadChats();
    if (which === "models") loadModels();
}

async function openChat(id) {
    try {
        const c = await api("/api/ai/chats/" + encodeURIComponent(id));
        chat = { ...blankChat(), ...c };
        if (chat.model && installed.some((m) => m.name === chat.model)) modelSelect.value = chat.model;
        $("temperature").value = "";
        show("chat");
        draw();
        window.scrollTo(0, document.body.scrollHeight);
    } catch (err) {
        say(err.message);
        newChat();
    }
}

function newChat() {
    if (busy) busy.abort();
    chat = blankChat();
    history.replaceState(null, "", location.pathname);
    $("temperature").value = "";
    $("settings").open = false;
    show("chat");
    draw();
    prompt.focus();
}

async function loadChats() {
    const box = $("chats");
    try {
        const rows = await api("/api/ai/chats");
        if (!rows.length) { box.replaceChildren(el("p", { class: "dim" }, "no saved chats yet.")); return; }
        box.replaceChildren(...rows.map((c) => el("div", { class: "file" },
            el("button", { class: "link name", type: "button", onclick: () => { if (c.id === chat.id) show("chat"); else location.hash = c.id; } }, c.title || "untitled"),
            el("span", { class: "dim" }, stamp(c.updated)),
            el("button", { class: "link red", type: "button", "aria-label": "delete " + (c.title || "chat"), onclick: async () => {
                if (!confirm(`delete "${c.title || "this chat"}"?`)) return;
                await api("/api/ai/chats/delete", { id: c.id }).catch((e) => say(e.message));
                if (chat.id === c.id) chat = blankChat();
                loadChats();
            } }, "×"))));
    } catch (err) {
        box.replaceChildren(el("p", { class: "red" }, err.message));
    }
}

let modelTimer = null;
async function loadModels() {
    clearTimeout(modelTimer);
    let data;
    try {
        data = await api("/api/ai/models");
    } catch (err) {
        say(err.message);
        return;
    }
    installed = data.models;
    const box = $("models");
    if (!data.running) {
        const text = data.starting ? "ollama is starting on the PC…" : "ollama isn't installed on the PC.";
        $("state").textContent = data.starting ? "starting" : "no ollama";
        box.replaceChildren(el("p", { class: "yellow wrap" }, text));
        if (data.starting) modelTimer = setTimeout(loadModels, 3000);
    } else if (!installed.length) {
        box.replaceChildren(el("p", { class: "dim wrap" }, "no models yet. get one below."));
    } else {
        box.replaceChildren(...installed.map((m) => el("div", { class: "file" },
            el("span", { class: "name" }, m.name),
            el("span", { class: "dim" }, m.params || ""),
            el("span", { class: "size" }, bytes(m.size)),
            el("button", { class: "link red", type: "button", "aria-label": "delete " + m.name, onclick: async () => {
                if (!confirm(`delete ${m.name} from the PC? you can download it again later.`)) return;
                try { await api("/api/ai/delete", { model: m.name }); say("deleted " + m.name); } catch (e) { say(e.message); }
                loadModels();
            } }, "×"))));
    }
    const want = chat.model || modelSelect.value || localStorage.getItem("ai-model");
    modelSelect.replaceChildren(...(installed.length ? installed.map((m) => el("option", { value: m.name }, m.name))
        : [el("option", { value: "" }, data.running ? "no models yet" : "ollama is off")]));
    if (installed.some((m) => m.name === want)) modelSelect.value = want;
    if (!busy) setBusy(false);
    if (!chat.messages.length) draw();
}

$("pull").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("pull-name").value.trim();
    const state = $("pull-state");
    if (!name) return;
    state.className = "hint yellow";
    state.textContent = "asking the PC…";
    try {
        await stream("/api/ai/pull", { model: name }, undefined, (ev) => {
            const pct = ev.total ? ` ${Math.floor((ev.completed || 0) / ev.total * 100)}% of ${bytes(ev.total)}` : "";
            state.textContent = (ev.status || "") + pct;
        });
        state.className = "hint green";
        state.textContent = `got ${name}.`;
        $("pull-name").value = "";
        localStorage.setItem("ai-model", name);
        chat.model = chat.model || name;
    } catch (err) {
        state.className = "hint red wrap";
        state.textContent = err.message;
    }
    loadModels();
});

// ---------------------------------------------------------------- wiring

function growPrompt() {
    prompt.style.height = "auto";
    prompt.style.height = Math.min(prompt.scrollHeight, window.innerHeight * 0.4) + "px";
}

$("composer").addEventListener("submit", (e) => {
    e.preventDefault();
    if (busy) busy.abort(); else send();
});
prompt.addEventListener("input", growPrompt);
prompt.addEventListener("keydown", (e) => {
    // Enter sends on a keyboard; on a phone, Enter makes a new line and the button sends
    const touch = matchMedia("(pointer: coarse)").matches;
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && (!touch || e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        if (!busy) send();
    }
});
modelSelect.addEventListener("change", () => {
    localStorage.setItem("ai-model", modelSelect.value);
    chat.model = modelSelect.value;
});
$("system").addEventListener("change", () => {
    chat.system = $("system").value;
    save();
});
$("key-new").addEventListener("click", (e) => { e.preventDefault(); newChat(); });
$("key-chats").addEventListener("click", (e) => { e.preventDefault(); show("chats"); });
$("key-models").addEventListener("click", (e) => { e.preventDefault(); show("models"); });
$("title").addEventListener("click", (e) => { e.preventDefault(); show("chat"); });

function fromHash() {
    const id = location.hash.slice(1);
    if (id && id !== chat.id && /^[A-Za-z0-9_-]{8,32}$/.test(id)) openChat(id);
}
addEventListener("hashchange", fromHash);

startClock();
loadModels().then(() => { fromHash(); draw(); });
