"use strict";
// ai.donald.cool: chat with the models Ollama runs on Elucidator.
// Chats are kept in this browser only (IndexedDB); the PC keeps nothing.

const $ = (id) => document.getElementById(id);
const log = $("log"), prompt = $("prompt"), send = $("send"), notice = $("notice");
const modelPick = $("model"), state = $("state"), side = $("side"), shade = $("shade"), menu = $("menu");
const tray = $("tray"), picker = $("files"), form = $("ask"), titleBox = $("title");

const OLD_STORE = "elu-ai-chats", CURRENT = "elu-ai-current", LAST_MODEL = "elu-ai-model";
const DAY = 86400000, ARCHIVE_AFTER = 7 * DAY;
const MAX_TEXT_FILE = 512 * 1024, MAX_PIC_SIDE = 1536;

let chats = [];
let chat = null;          // the chat on screen
let running = null;       // AbortController while a reply streams in
let pending = [];         // pictures and files waiting to go with the next message
let makesFiles = false;   // the PC saves files the model writes
const vision = {};        // model name -> can it see pictures
const touch = matchMedia("(pointer: coarse)").matches;
const wide = matchMedia("(min-width: 1100px)");

// ---------- keeping chats: IndexedDB holds pictures that localStorage has no room for

function db() {
    return new Promise((ok, fail) => {
        const req = indexedDB.open("elu-ai", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("kv");
        req.onsuccess = () => ok(req.result);
        req.onerror = () => fail(req.error);
    });
}

async function load() {
    try {
        const d = await db();
        const got = await new Promise((ok, fail) => {
            const r = d.transaction("kv").objectStore("kv").get("chats");
            r.onsuccess = () => ok(r.result);
            r.onerror = () => fail(r.error);
        });
        if (got) return got;
    } catch { /* private mode or blocked: fall through */ }
    try {   // chats saved before pictures came along
        const old = JSON.parse(localStorage.getItem(OLD_STORE)) || [];
        old.forEach((c) => { c.created ??= c.updated; });
        return old;
    } catch { return []; }
}

let saving = Promise.resolve();
function save() {
    store();
    listChats();
}

function store() {
    chats.sort((a, b) => b.updated - a.updated);
    if (chat) localStorage.setItem(CURRENT, chat.id);
    const copy = chats.map(({ id, title, titled, model, messages, created, updated }) =>
        ({ id, title, titled, model, created, updated, messages: messages.map(({ live, showThought, shown, ...m }) => m) }));
    saving = saving.then(async () => {
        try {
            const d = await db();
            await new Promise((ok, fail) => {
                const t = d.transaction("kv", "readwrite");
                t.objectStore("kv").put(copy, "chats");
                t.oncomplete = ok;
                t.onerror = () => fail(t.error);
            });
            localStorage.removeItem(OLD_STORE);
        } catch {
            notice.textContent = "couldn't save chats in this browser.";
        }
    });
}

function newChat() {
    if (running) return;
    chat = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), title: "", titled: false,
        model: modelPick.value, messages: [], created: Date.now(), updated: Date.now() };
    showChat();
    closeSide();
    prompt.focus();
}

// ---------- the chat list on the left

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
function when(t) {
    const d = new Date(t), today = new Date();
    const days = Math.round((new Date(today.toDateString()) - new Date(d.toDateString())) / DAY);
    if (days <= 0) return "today";
    if (days === 1) return "yesterday";
    return `${MONTHS[d.getMonth()]} ${d.getDate()}` + (d.getFullYear() !== today.getFullYear() ? ` ${d.getFullYear()}` : "");
}

function title(c) {
    return c.title || "new chat";
}

function item(c) {
    return el("div", { class: "chat" + (c === chat ? " on" : "") },
        el("button", { class: "open", type: "button", "aria-current": c === chat ? "true" : "false", onclick: () => pick(c) },
            el("span", { class: "t" }, title(c)),
            el("span", { class: "d" }, when(c.updated))),
        chats.includes(c)   // a new chat with nothing in it has nothing to delete
            ? el("button", { class: "link", type: "button", "aria-label": `rename ${title(c)}`, onclick: () => rename(c) }, "rename")
            : null,
        chats.includes(c)
            ? el("button", { class: "link red", type: "button", "aria-label": `delete ${title(c)}`, onclick: () => remove(c) }, "delete")
            : null);
}

function remove(c) {
    if (running && c === chat) return void (notice.textContent = "stop the reply first, then delete the chat.");
    if (!chats.includes(c) || !confirm(`delete "${title(c)}"?`)) return;
    chats = chats.filter((x) => x !== c);
    if (c !== chat) return save();   // the chat on screen stays
    chat = chats[0] || null;
    save();
    chat ? showChat() : newChat();
}

// ---------- the chat's title, in the bar at the top: click it and type. Enter or clicking away keeps it, Escape doesn't

let editing = null;   // { chat, was } while the title has the cursor

function showTitle() {
    if (editing?.chat === chat) return;   // don't pull the text out from under someone typing
    if (editing) titleBox.blur();         // another chat came up: keep what was typed for the last one
    titleBox.value = chat?.title || "";
}

function rename(c) {
    if (running && c !== chat) return void (notice.textContent = "stop the reply first, then rename the other chat.");
    if (c !== chat) pick(c);
    closeSide();
    titleBox.focus();
    titleBox.select();
}

titleBox.addEventListener("focus", () => { editing = { chat, was: titleBox.value }; });
titleBox.addEventListener("blur", () => {
    if (!editing) return;
    const { chat: c, was } = editing;
    editing = null;
    const text = titleBox.value.trim().replace(/\s+/g, " ");
    if (text && text !== was) {
        c.title = text;
        c.titled = true;   // the model leaves a name you picked alone
        store();
        nameFolder(c);
        // Only the words change in the list: rebuilding it here would swallow the click that took the cursor away
        const row = side.querySelector(".chat.on");
        if (row) {
            row.querySelector(".t").textContent = text;
            row.querySelectorAll(".link").forEach((b) => b.setAttribute("aria-label", `${b.textContent} ${text}`));
        }
    }
    titleBox.value = c.title;
    titleBox.scrollLeft = 0;
});
titleBox.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Escape") titleBox.value = editing?.was ?? "";
    if (e.key === "Enter" || e.key === "Escape") titleBox.blur();
});

function listChats() {
    showTitle();
    const cut = Date.now() - ARCHIVE_AFTER;
    const all = [...(chat && !chats.includes(chat) ? [chat] : []), ...chats];
    const recent = all.filter((c) => c.updated >= cut || c === chat && !chats.includes(c));
    const old = all.filter((c) => !recent.includes(c));
    $("recent").replaceChildren(...recent.map(item));
    $("archived").replaceChildren(...old.map(item));
    $("archive").hidden = !old.length;
    $("archive-count").textContent = old.length ? `(${old.length})` : "";
}

function pick(c) {
    if (running) return;
    chat = c;
    localStorage.setItem(CURRENT, chat.id);
    showChat();
    closeSide();
}

function openSide() {
    if (wide.matches) return;
    side.classList.add("open");
    shade.hidden = false;
    menu.setAttribute("aria-expanded", "true");
}

function closeSide() {
    side.classList.remove("open");
    side.style.transform = "";
    shade.hidden = true;
    menu.setAttribute("aria-expanded", "false");
}

menu.addEventListener("click", () => (side.classList.contains("open") ? closeSide() : openSide()));
shade.addEventListener("click", closeSide);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSide(); });

// Swipe right anywhere to open the list, left to close it. Code blocks and text boxes keep their own swipes.
let swipe = null;
document.addEventListener("touchstart", (e) => {
    if (wide.matches || e.touches.length !== 1 || e.target.closest("pre, textarea, select, input, .msg .pics")) return;
    const t = e.touches[0];
    swipe = { x: t.clientX, y: t.clientY, open: side.classList.contains("open"), dx: 0, decided: false, horizontal: false };
}, { passive: true });
document.addEventListener("touchmove", (e) => {
    if (!swipe) return;
    const t = e.touches[0];
    const dx = t.clientX - swipe.x, dy = t.clientY - swipe.y;
    if (!swipe.decided && Math.hypot(dx, dy) > 10) {
        swipe.decided = true;
        swipe.horizontal = Math.abs(dx) > Math.abs(dy) * 1.5 && (swipe.open ? dx < 0 : dx > 0);
    }
    if (!swipe.horizontal) return;
    swipe.dx = dx;
    const w = side.offsetWidth;
    const shift = swipe.open ? Math.min(0, dx) : Math.min(0, dx - w);
    side.classList.add("dragging");
    side.style.transform = `translateX(${shift}px)`;
}, { passive: true });
document.addEventListener("touchend", () => {
    if (!swipe) return;
    side.classList.remove("dragging");
    side.style.transform = "";
    if (swipe.horizontal) {
        const far = Math.abs(swipe.dx) > side.offsetWidth / 4;
        if (swipe.open) far ? closeSide() : openSide();
        else far ? openSide() : closeSide();
    }
    swipe = null;
});
wide.addEventListener("change", closeSide);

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

// Splits a reply into prose and the files the model wrote: <file name="game.py"> ... </file>.
// aifiles.py on the PC finds files by the same rules, so the nth file here is the nth one it saved.
function pieces(content) {
    const out = [];
    let prose = [], file = null;
    const flush = () => {
        const text = prose.join("\n").replace(/^\n+|\n+$/g, "");
        if (text) out.push({ text });
        prose = [];
    };
    for (let line of content.split("\n")) {
        if (!file) {
            const m = line.match(/^\s*<file\s+name=(["'])(.{1,200}?)\1\s*>([^]*)$/);
            if (!m) { prose.push(line); continue; }
            flush();
            file = { file: m[2], lines: [], open: true };
            out.push(file);
            line = m[3];
            if (!line.trim()) continue;
        }
        const body = line.trimEnd(), last = body.endsWith("</file>");
        if (last) line = body.slice(0, -"</file>".length);
        if (line || !last) file.lines.push(line);
        if (last) {
            file.open = false;
            file = null;
        }
    }
    flush();
    return out;
}

// One file in a reply: its name, a download button, and what's in it folded underneath
function attachment(p, made, m, n) {
    let text = p.lines.join("\n");
    const fenced = text.match(/^\s*```[^\n`]*\n([^]*?)\n?```\s*$/);   // the PC takes these off too
    if (fenced && !/^```/m.test(fenced[1])) text = fenced[1];
    const status = made?.id ? el("a", { class: "btn", href: `/files/${made.id}`, download: made.name }, "download")
        : made?.error ? el("span", { class: "red" }, `not saved: ${made.error}`)
        : p.open && m.live ? el("span", { class: "yellow" }, "writing", el("span", { class: "blink" }, "█"))
        : el("span", { class: "red" }, p.open ? "cut off before it was finished, so it wasn't saved" : "not saved");
    const shown = (m.shown ??= {});
    return el("div", { class: "made" },
        el("div", { class: "made-row" },
            el("span", { class: "name" }, made?.name || p.file),
            el("span", { class: "dim" }, bytes(made?.size ?? new Blob([text]).size)),
            status),
        el("details", { open: shown[n], ontoggle: (e) => { shown[n] = e.target.open; } },
            el("summary", {}, "look inside"),
            el("pre", {}, el("code", {}, text)),
            el("button", { class: "link", type: "button", onclick: () => copyText(text, notice) }, "copy this file")));
}

function replyBody(m, content) {
    let n = 0;
    return pieces(content).map((p) => (p.text != null ? el("div", { class: "prose" }, rich(p.text)) : attachment(p, m.made?.[n], m, n++)));
}

function fileChip(f, remove) {
    return el("span", { class: "chip" },
        f.kind === "image" ? el("img", { src: f.url, alt: "" }) : null,
        el("span", { class: "name" }, f.name),
        f.kind === "file" ? el("span", { class: "dim" }, bytes(f.size)) : null,
        remove ? el("button", { class: "link", type: "button", "aria-label": `remove ${f.name}`, onclick: remove }, "×") : null);
}

function bubble(m) {
    const who = m.role === "user" ? "you" : (m.model || "elucidator");
    const { thinking, content } = m.role === "user" ? { thinking: "", content: m.content } : split(m);
    const ids = (m.made || []).filter((f) => f.id).map((f) => f.id);
    const box = el("div", { class: `msg ${m.role}${m.error ? " error" : ""}` },
        el("p", { class: "who" }, who),
        m.images?.length ? el("div", { class: "pics" }, m.images.map((b) => el("img", { src: `data:image/jpeg;base64,${b}`, alt: "picture you sent" }))) : null,
        m.files?.length ? el("div", { class: "tray" }, m.files.map((f) => fileChip({ kind: "file", ...f }))) : null,
        thinking ? el("details", { open: m.showThought, ontoggle: (e) => { m.showThought = e.target.open; } }, el("summary", {}, (m.live && !content ? "thinking… " : "thought ") +
            `(${thinking.trim().split(/\s+/).length} words, tap to read)`),
            el("div", {}, thinking.trim())) : null,
        content || m.error || m.role !== "user" ? el("div", { class: "body" }, m.error || (m.role === "user" ? content : m.makes ? replyBody(m, content) : rich(content)),
            m.live && !m.error ? el("span", { class: "blink" }, "█") : null) : null,
        ids.length > 1 && !m.live ? el("p", {}, el("a", { class: "btn", href: `/files.zip?ids=${ids.join(",")}`, download: "" }, "download all (.zip)")) : null,
        m.meta ? el("p", { class: "meta" }, m.meta) : null,
        m.role === "assistant" && !m.live && content
            ? el("p", { class: "meta" }, el("button", { class: "link", type: "button", onclick: () => copyText(content, notice) }, "copy"))
            : null,
        m.role === "assistant" && !m.live && m.error && chat?.messages.at(-1) === m
            ? el("p", { class: "meta" }, el("button", { class: "link", type: "button", onclick: retry }, "retry"))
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
            "ask anything, or tap + to add pictures and files. it runs on donald's PC, so the first reply can take a few minutes while the model loads."));
    }
    window.scrollTo(0, document.body.scrollHeight);
}

// ---------- pictures and files

function showTray() {
    tray.hidden = !pending.length;
    tray.replaceChildren(...pending.map((f) => fileChip(f, () => {
        pending = pending.filter((p) => p !== f);
        showTray();
    })));
}

async function shrink(file) {
    // Pictures go as JPEG no bigger than MAX_PIC_SIDE, which is plenty for a model and keeps chats small
    const img = await createImageBitmap(file);
    const k = Math.min(1, MAX_PIC_SIDE / Math.max(img.width, img.height));
    const canvas = el("canvas", { width: Math.round(img.width * k), height: Math.round(img.height * k) });
    const g = canvas.getContext("2d");
    g.fillStyle = "#fff";
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(img, 0, 0, canvas.width, canvas.height);
    img.close?.();
    const url = canvas.toDataURL("image/jpeg", 0.85);
    return { kind: "image", name: file.name || "picture", url, data: url.slice(url.indexOf(",") + 1) };
}

async function readText(file) {
    if (file.size > MAX_TEXT_FILE) throw new Error(`${file.name} is over ${bytes(MAX_TEXT_FILE)}. send a smaller piece of it.`);
    const buf = await file.arrayBuffer();
    let text;
    try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
    } catch {
        text = null;
    }
    if (text == null || /\u0000/.test(text.slice(0, 4096))) {
        throw new Error(`can't read ${file.name}. text, code and pictures work; PDFs and Word files don't yet.`);
    }
    return { kind: "file", name: file.name, size: file.size, text };
}

async function addFiles(list) {
    for (const file of list) {
        try {
            pending.push(file.type.startsWith("image/") ? await shrink(file) : await readText(file));
        } catch (e) {
            notice.textContent = e.message || `couldn't open ${file.name}.`;
        }
    }
    showTray();
    prompt.focus();
}

$("attach").addEventListener("click", () => picker.click());
picker.addEventListener("change", () => {
    addFiles([...picker.files]);
    picker.value = "";
});
prompt.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) {
        e.preventDefault();
        addFiles(files);
    }
});
document.addEventListener("dragover", (e) => {
    if (![...e.dataTransfer.types].includes("Files")) return;
    e.preventDefault();
    form.classList.add("drop");
});
document.addEventListener("dragleave", (e) => { if (!e.relatedTarget) form.classList.remove("drop"); });
document.addEventListener("drop", (e) => {
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    form.classList.remove("drop");
    addFiles([...e.dataTransfer.files]);
});

// What the model reads: files go into the message as text after what you typed
function forModel(m) {
    if (m.role === "assistant") return { role: "assistant", content: split(m).content };
    let content = m.content;
    for (const f of m.files || []) content += `\n\n--- file: ${f.name} ---\n${f.text}\n--- end of ${f.name} ---`;
    return m.images?.length ? { role: m.role, content, images: m.images } : { role: m.role, content };
}

// ---------- talking to the PC

async function models() {
    try {
        const r = await fetch("/api/models", { cache: "no-store" });
        if (r.status === 401) return void (location.href = "/");
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || "the PC isn't answering.");
        makesFiles = !!d.files;
        if (d.guest) {   // a friend: no links to the console, and speed first
            document.querySelectorAll(".owner").forEach((a) => { a.hidden = true; });
            $("home").href = "https://donald.cool";
            thinkBtn.hidden = true;
        }
        if (!d.models.length) {
            state.textContent = "no models";
            state.className = "red";
            notice.textContent = "no models on the PC yet. in PowerShell: ollama pull <model>";
            return;
        }
        const keep = modelPick.value || localStorage.getItem(LAST_MODEL);
        for (const m of d.models) vision[m.name] = !!m.vision;
        modelPick.replaceChildren(...d.models.map((m) => el("option", { value: m.name },
            m.name + (m.params ? ` ${m.params}` : "") + (m.vision ? " [sees]" : "") + (d.loaded.includes(m.name) ? " *" : ""))));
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

// Reads one streamed reply from the console. onPart gets each piece; returns Ollama's last line.
async function stream(body, signal, onPart) {
    const r = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Elu": "1" },
        body: JSON.stringify(body),
        signal,
    });
    if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        if (r.status === 401) location.href = "/";
        throw new Error(d.error || `the PC said ${r.status}.`);
    }
    const reader = r.body.getReader(), dec = new TextDecoder();
    let buf = "", last = null;
    for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let cut;
        while ((cut = buf.indexOf("\n\n")) >= 0) {
            const line = buf.slice(0, cut);
            buf = buf.slice(cut + 2);
            if (line.startsWith(": queued")) onPart(null, "queued");     // a friend waiting for someone else's reply
            if (line.startsWith(": loading")) onPart(null, "loading");   // big models take minutes from disk
            if (!line.startsWith("data: ")) continue;
            const d = JSON.parse(line.slice(6));
            if (d.error) throw new Error(d.error);  // the console has already worded it
            onPart(d);
            if (d.done) last = d;
        }
    }
    return last;
}

// After the first answer, the model names the chat in a few words
async function nameChat(c) {
    const first = c.messages.find((m) => m.role === "user");
    const answer = c.messages.find((m) => m.role === "assistant" && !m.error);
    if (!first || !answer || c.titled) return;
    c.titled = true;
    const before = c.title;
    const ask = "Write a title of 2 to 5 words that sums up this chat. Reply with the title only, no quotes.\n\n" +
        `User: ${(first.content || (first.files || []).map((f) => f.name).join(", ") || "a picture").slice(0, 1500)}\n\n` +
        `Assistant: ${split(answer).content.slice(0, 1500)}`;
    let text = "";
    try {
        await stream({ model: c.model, think: false, naming: true, messages: [{ role: "user", content: ask }] }, undefined,
            (d) => { text += d?.message?.content || ""; });
    } catch {
        return;
    }
    text = split({ content: text }).content.split("\n").find((l) => l.trim()) || "";
    text = text.replace(/^(title:\s*)/i, "").replace(/^["'*#\s]+|["'*.\s]+$/g, "").slice(0, 48);
    if (text && c.title === before) {   // unless you renamed it meanwhile
        c.title = text;
        save();
        nameFolder(c);
    }
}

// Files the AI made are kept on the PC in a folder named after the chat, so tell it the new name
function nameFolder(c) {
    if (!c.messages.some((m) => m.made?.length)) return;
    fetch("/api/chat-name", { method: "POST", headers: { "Content-Type": "application/json", "X-Elu": "1" },
        body: JSON.stringify({ chat: { id: c.id, title: c.title } }) }).catch(() => { /* the folder keeps its old name */ });
}

const wait = (ms, signal) => new Promise((ok, fail) => {
    const t = setTimeout(ok, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); fail(new DOMException("stopped", "AbortError")); }, { once: true });
});

// Phones drop a request that waits minutes, so a cold model is loaded first: ask the PC to start loading it,
// then check every few seconds until it's in memory. Checks that fail while the phone sleeps are just retried.
async function warmUp(model, signal, onWait) {
    const loadedNow = async () => {
        const r = await fetch("/api/models", { cache: "no-store", signal });
        if (r.status === 401) location.href = "/";
        const d = await r.json();
        if (r.status === 403) throw Object.assign(new Error(d.error), { closed: true });   // paused for friends
        return (d.loaded || []).includes(model);
    };
    try {
        if (await loadedNow()) return;
    } catch (e) {
        if (e.name === "AbortError" || e.closed) throw e;
    }
    const post = () => fetch("/api/warm", { method: "POST", headers: { "Content-Type": "application/json", "X-Elu": "1" },
        body: JSON.stringify({ model }), signal });
    await post();
    const started = Date.now();
    let lastPost = Date.now();
    while (Date.now() - started < 20 * 60 * 1000) {
        onWait(Math.round((Date.now() - started) / 1000));
        await wait(4000, signal);
        try {
            if (await loadedNow()) return;
            if (Date.now() - lastPost > 60 * 1000) {   // in case the PC restarted Ollama meanwhile
                lastPost = Date.now();
                await post();
            }
        } catch (e) {
            if (e.name === "AbortError" || e.closed) throw e;   // otherwise the phone was asleep or offline: keep waiting
        }
    }
    throw new Error("the model didn't finish loading in 20 minutes. try again, or pick a smaller model.");
}

function friendly(e) {
    if (/^(Failed to fetch|Load failed|NetworkError)/i.test(e.message || "")) {
        return "lost the connection to the PC (a phone going to sleep does this). tap retry.";
    }
    return e.message;
}

// ---------- the browser tab: what the AI is doing goes in its title, and a notification says when a reply is
// done while you're in another tab or window

const TAB = document.title;
let toast = null;   // the notification on screen, if any
const away = () => document.hidden || !document.hasFocus();

function tab(text) {
    document.title = text || TAB;
}

// Browsers only ask while you're clicking or typing, so this runs as a message is sent. They ask once and remember.
// Phones can't show notifications from a plain page, so don't bother them.
function askToNotify() {
    if (touch || !("Notification" in window) || Notification.permission !== "default") return;
    Notification.requestPermission()?.catch?.(() => { /* the title still says it */ });
}

function finished(c, failed) {
    if (!away()) return tab();
    tab(failed ? "✗ failed" : "✓ done");   // stays until you're back
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    try {
        toast = new Notification(failed ? "the reply failed" : "done", { body: title(c), icon: "/__elu/static/favicon.png" });
        toast.onclick = () => { window.focus(); toast?.close(); };
    } catch { /* this browser won't show one: the title still says it */ }
}

function back() {
    if (away()) return;
    toast?.close();
    toast = null;
    if (!running) tab();
}
window.addEventListener("focus", back);
document.addEventListener("visibilitychange", back);

async function ask(text) {
    if (!modelPick.value) return void (notice.textContent = "no model to talk to yet.");
    const pics = pending.filter((f) => f.kind === "image"), files = pending.filter((f) => f.kind === "file");
    notice.textContent = "";
    pending = [];
    showTray();
    chat.model = modelPick.value;
    if (!chat.title) chat.title = (text || files[0]?.name || "picture").replace(/\s+/g, " ").slice(0, 40);
    const mine = { role: "user", content: text };
    if (pics.length) mine.images = pics.map((p) => p.data);
    if (files.length) mine.files = files.map(({ name, size, text: t }) => ({ name, size, text: t }));
    chat.messages.push(mine);
    if (!chats.includes(chat)) chats.push(chat);
    await answer();
}

// Retry: drop the failed reply and ask again with the same history
function retry() {
    if (running || chat.messages.at(-1)?.role !== "assistant") return;
    chat.messages.pop();
    answer();
}

async function answer() {
    const reply = { role: "assistant", model: chat.model, content: "", thinking: "", live: true, makes: makesFiles };
    chat.messages.push(reply);
    chat.updated = Date.now();
    save();
    showChat();

    askToNotify();
    toast?.close();
    tab("thinking…");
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
    let started = performance.now();
    try {
        await warmUp(chat.model, running.signal, (secs) => {
            state.textContent = "loading model";
            tab("loading model…");
            reply.meta = `loading the model into memory, ${duration(secs)} so far. it takes about 5 minutes; ` +
                "you can lock your phone and come back.";
            redraw();
        });
        reply.meta = "";
        tab("thinking…");
        started = performance.now();
        const history = chat.messages.slice(0, -1).filter((m) => !m.error).map(forModel);
        const d = await stream({ model: chat.model, messages: history, think: thinkOn(), chat: { id: chat.id, title: title(chat) } }, running.signal, (d, loading) => {
            if (loading) {
                state.textContent = loading === "queued" ? "waiting your turn" : "loading model";
                return tab(`${state.textContent}…`);
            }
            if (d.file) {
                (reply.made ??= []).push(d.file);
                return redraw();
            }
            reply.content += d.message?.content || "";
            reply.thinking += d.message?.thinking || "";
            if (reply.content || reply.thinking) state.textContent = "talking";
            tab(split(reply).content ? "typing…" : "thinking…");
            redraw();
        });
        if (d) {
            const secs = (d.eval_duration || 0) / 1e9;
            reply.meta = `${d.eval_count || 0} tokens` + (secs ? `, ${(d.eval_count / secs).toFixed(1)}/s` : "") +
                `, ${((performance.now() - started) / 1000).toFixed(1)}s` +
                (d.done_reason === "length" ? (pieces(split(reply).content).at(-1)?.open ? ". it hit the length limit: ask for a shorter file, or split it up"
                    : ". it hit the length limit: say \"go on\" for more") : "");
        }
    } catch (e) {
        if (e.name === "AbortError") reply.meta = "stopped.";
        else {
            reply.meta = "";
            reply.error = friendly(e);
        }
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
        reply.meta === "stopped." ? tab() : finished(chat, !!reply.error);
    }
    if (!reply.error && !chat.titled) nameChat(chat);
}

// ---------- controls

form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (running) return running.abort();
    const text = prompt.value.trim();
    if (!text && !pending.length) return;
    if (pending.some((f) => f.kind === "image") && !vision[modelPick.value]) {
        return void (notice.textContent = `${modelPick.value} can't see pictures. pick a model marked [sees], or remove the picture.`);
    }
    prompt.value = "";
    grow();
    ask(text);
});
prompt.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !touch && !e.isComposing) {
        e.preventDefault();
        form.requestSubmit();
    }
});
function grow() {
    prompt.style.height = "auto";
    prompt.style.height = prompt.scrollHeight + "px";
}
prompt.addEventListener("input", grow);

$("new").addEventListener("click", newChat);
$("new-key").addEventListener("click", (e) => { e.preventDefault(); newChat(); });
$("del").addEventListener("click", () => remove(chat));
// Speed first: thinking is off unless you switch it on (a thought adds 20-50 s on this PC); it stays folded
const THINK = "elu-ai-think";
const thinkOn = () => localStorage.getItem(THINK) === "1";
const thinkBtn = $("think");
function showThink() {
    thinkBtn.textContent = `think: ${thinkOn() ? "on" : "off"}`;
    thinkBtn.classList.toggle("on", thinkOn());
    thinkBtn.setAttribute("aria-pressed", thinkOn());
}
thinkBtn.addEventListener("click", () => {
    localStorage.setItem(THINK, thinkOn() ? "0" : "1");
    showThink();
});
showThink();

modelPick.addEventListener("change", () => {
    localStorage.setItem(LAST_MODEL, modelPick.value);
    if (chat) chat.model = modelPick.value;
});

startClock();
setInterval(listChats, 60 * 1000);   // "today" turns into "yesterday", and old chats slide into the archive
(async () => {
    chats = await load();
    chat = chats.find((c) => c.id === localStorage.getItem(CURRENT)) || null;
    await models();
    chat ? showChat() : newChat();
})();
