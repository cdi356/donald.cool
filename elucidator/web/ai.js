"use strict";
// ai.donald.cool: chat with the models Ollama runs on Elucidator.
// Chats are kept in this browser only (localStorage); the PC keeps nothing.

const $ = (id) => document.getElementById(id);
const log = $("log"), prompt = $("prompt"), send = $("send"), notice = $("notice");
const modelPick = $("model"), chatPick = $("chats"), state = $("state");

const STORE = "elu-ai-chats", CURRENT = "elu-ai-current", LAST_MODEL = "elu-ai-model";
let chats = load();
let chat = null;          // the chat on screen
let running = null;       // AbortController while a reply streams in
const touch = matchMedia("(pointer: coarse)").matches;

function load() {
    try { return JSON.parse(localStorage.getItem(STORE)) || []; } catch { return []; }
}

function save() {
    chats.sort((a, b) => b.updated - a.updated);
    try {
        localStorage.setItem(STORE, JSON.stringify(chats));
    } catch {
        // full: drop the oldest chats until it fits
        while (chats.length > 1) {
            chats.pop();
            try { localStorage.setItem(STORE, JSON.stringify(chats)); break; } catch { /* keep dropping */ }
        }
    }
    if (chat) localStorage.setItem(CURRENT, chat.id);
}

function newChat() {
    if (running) return;
    chat = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), title: "", model: modelPick.value, messages: [], updated: Date.now() };
    showChat();
    prompt.focus();
}

function title(c) {
    return c.title || "new chat";
}

function listChats() {
    chatPick.replaceChildren(...[...(chat && !chats.includes(chat) ? [chat] : []), ...chats].map((c) =>
        el("option", { value: c.id, selected: c === chat }, title(c))));
}

// ---------- a light markdown: code blocks, `code`, **bold** and # headings, built without innerHTML

function inline(text) {
    const out = [];
    const re = /`([^`\n]+)`|\*\*([^*\n]+)\*\*/g;
    let at = 0, m;
    while ((m = re.exec(text))) {
        if (m.index > at) out.push(text.slice(at, m.index));
        out.push(m[1] != null ? el("code", {}, m[1]) : el("strong", {}, m[2]));
        at = re.lastIndex;
    }
    out.push(text.slice(at));
    return out;
}

function rich(text) {
    const out = [];
    const parts = text.split(/^```[^\n]*\n?/m);  // even: prose, odd: code (an unclosed block runs to the end)
    parts.forEach((part, i) => {
        if (i % 2) return out.push(el("pre", {}, el("code", {}, part.replace(/\n$/, ""))));
        if (i > 0) part = part.replace(/^\n/, "");                       // the line break after a code block
        if (i < parts.length - 1) part = part.replace(/\n+$/, "");    // and the ones before the next
        for (const [n, line] of part.split("\n").entries()) {
            if (n) out.push("\n");
            const h = line.match(/^#{1,6}\s+(.*)$/);
            out.push(h ? el("span", { class: "h" }, inline(h[1])) : inline(line));
        }
    });
    return out;
}

// Some models put their reasoning inside <think> tags in the reply itself
function split(m) {
    let thinking = m.thinking || "", content = m.content || "";
    const t = content.match(/^\s*<think>([\s\S]*?)(<\/think>|$)/);
    if (t) {
        thinking += t[1];
        content = content.slice(t[0].length).replace(/^\s+/, "");
    }
    return { thinking, content };
}

function bubble(m) {
    const who = m.role === "user" ? "you" : (m.model || "elucidator");
    const { thinking, content } = m.role === "user" ? { thinking: "", content: m.content } : split(m);
    const box = el("div", { class: `msg ${m.role}${m.error ? " error" : ""}` },
        el("p", { class: "who" }, who),
        thinking ? el("details", { open: m.live && !content }, el("summary", {}, m.live && !content ? "thinking…" : "thought"),
            el("div", {}, thinking.trim())) : null,
        el("div", { class: "body" }, m.error || (m.role === "user" ? content : rich(content)),
            m.live && !m.error ? el("span", { class: "blink" }, "█") : null),
        m.meta ? el("p", { class: "meta" }, m.meta) : null,
        m.role === "assistant" && !m.live && content
            ? el("p", { class: "meta" }, el("button", { class: "link", type: "button", onclick: () => copyText(content, notice) }, "copy"))
            : null);
    return box;
}

function nearBottom() {
    return window.innerHeight + window.scrollY >= document.body.scrollHeight - 80;
}

function showChat() {
    listChats();
    if (chat.model && [...modelPick.options].some((o) => o.value === chat.model)) modelPick.value = chat.model;
    log.replaceChildren(...chat.messages.filter((m) => m.role !== "system").map(bubble));
    if (!chat.messages.length) {
        log.append(el("p", { class: "dim wrap" },
            "ask anything. it runs on donald's PC, so the first reply can take a moment while the model loads."));
    }
    window.scrollTo(0, document.body.scrollHeight);
}

// ---------- talking to the PC

async function models() {
    try {
        const r = await fetch("/api/models", { cache: "no-store" });
        if (r.status === 401) return void (location.href = "/");
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || "the PC isn't answering.");
        if (!d.models.length) {
            state.textContent = "no models";
            state.className = "red";
            notice.textContent = "no models on the PC yet. in PowerShell: ollama pull <model>";
            return;
        }
        const keep = modelPick.value || localStorage.getItem(LAST_MODEL);
        modelPick.replaceChildren(...d.models.map((m) => el("option", { value: m.name },
            m.name + (m.params ? ` ${m.params}` : "") + (d.loaded.includes(m.name) ? " *" : ""))));
        const names = d.models.map((m) => m.name);
        modelPick.value = chat?.model && names.includes(chat.model) ? chat.model : names.includes(keep) ? keep : d.default;
        state.textContent = d.loaded.includes(modelPick.value) ? "warm" : "ready";
        state.className = "green";
    } catch (e) {
        state.textContent = "offline";
        state.className = "red";
        notice.textContent = e.message === "Failed to fetch" ? "the PC isn't answering." : e.message;
    }
}

async function ask(text) {
    if (!modelPick.value) return void (notice.textContent = "no model to talk to yet.");
    notice.textContent = "";
    chat.model = modelPick.value;
    if (!chat.title) chat.title = text.replace(/\s+/g, " ").slice(0, 40);
    chat.messages.push({ role: "user", content: text });
    const reply = { role: "assistant", model: chat.model, content: "", thinking: "", live: true };
    chat.messages.push(reply);
    chat.updated = Date.now();
    if (!chats.includes(chat)) chats.push(chat);
    save();
    showChat();

    running = new AbortController();
    send.textContent = "stop";
    state.textContent = "thinking";
    state.className = "yellow";
    let node = log.lastElementChild, queued = false;
    const redraw = () => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => {
            queued = false;
            const stick = nearBottom();
            const fresh = bubble(reply);
            node.replaceWith(fresh);
            node = fresh;
            if (stick) window.scrollTo(0, document.body.scrollHeight);
        });
    };
    const started = performance.now();
    try {
        const history = chat.messages.slice(0, -1).filter((m) => !m.error)
            .map((m) => ({ role: m.role, content: m.role === "assistant" ? split(m).content : m.content }));
        const r = await fetch("/api/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Elu": "1" },
            body: JSON.stringify({ model: chat.model, messages: history }),
            signal: running.signal,
        });
        if (!r.ok) {
            const d = await r.json().catch(() => ({}));
            if (r.status === 401) location.href = "/";
            throw new Error(d.error || `the PC said ${r.status}.`);
        }
        const reader = r.body.getReader(), dec = new TextDecoder();
        let buf = "";
        for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            let cut;
            while ((cut = buf.indexOf("\n\n")) >= 0) {
                const line = buf.slice(0, cut);
                buf = buf.slice(cut + 2);
                if (line.startsWith(": loading")) state.textContent = "loading model";  // big models take minutes from disk
                if (!line.startsWith("data: ")) continue;
                const d = JSON.parse(line.slice(6));
                if (d.error) throw new Error(d.error);  // the console has already worded it
                if (d.message) {
                    reply.content += d.message.content || "";
                    reply.thinking += d.message.thinking || "";
                    if (reply.content || reply.thinking) state.textContent = "talking";
                }
                if (d.done) {
                    const secs = (d.eval_duration || 0) / 1e9;
                    reply.meta = `${d.eval_count || 0} tokens` + (secs ? `, ${(d.eval_count / secs).toFixed(1)}/s` : "") +
                        `, ${((performance.now() - started) / 1000).toFixed(1)}s`;
                }
                redraw();
            }
        }
    } catch (e) {
        if (e.name === "AbortError") reply.meta = "stopped.";
        else reply.error = e.message === "Failed to fetch" ? "the PC isn't answering." : e.message;
    } finally {
        reply.live = false;
        running = null;
        send.textContent = "send";
        if (!reply.content && !reply.error && !reply.thinking) reply.error = reply.meta === "stopped." ? "stopped." : "no reply.";
        chat.updated = Date.now();
        save();
        showChat();
        state.textContent = "warm";
        state.className = "green";
    }
}

// ---------- controls

$("ask").addEventListener("submit", (e) => {
    e.preventDefault();
    if (running) return running.abort();
    const text = prompt.value.trim();
    if (!text) return;
    prompt.value = "";
    grow();
    ask(text);
});
prompt.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !touch && !e.isComposing) {
        e.preventDefault();
        $("ask").requestSubmit();
    }
});
function grow() {
    prompt.style.height = "auto";
    prompt.style.height = prompt.scrollHeight + "px";
}
prompt.addEventListener("input", grow);

$("new").addEventListener("click", newChat);
$("new-key").addEventListener("click", (e) => { e.preventDefault(); newChat(); });
$("del").addEventListener("click", () => {
    if (running || !chat.messages.length || !confirm("delete this chat?")) return;
    chats = chats.filter((c) => c !== chat);
    save();
    chat = chats[0] || null;
    chat ? showChat() : newChat();
});
chatPick.addEventListener("change", () => {
    if (running) return listChats();
    chat = chats.find((c) => c.id === chatPick.value) || chat;
    save();
    showChat();
});
modelPick.addEventListener("change", () => {
    localStorage.setItem(LAST_MODEL, modelPick.value);
    if (chat) chat.model = modelPick.value;
});

startClock();
chat = chats.find((c) => c.id === localStorage.getItem(CURRENT)) || null;
models().then(() => (chat ? showChat() : newChat()));
