"use strict";
// ai.donald.cool: chat with the models Ollama runs on Elucidator.
// Chats are kept in this browser (IndexedDB). Donald's are also saved on the PC, so his devices match (ai-owner.js);
// friends' chats stay in their browser. Replies are written on the PC even when this page is gone, and picked up later.

const $ = (id) => document.getElementById(id);
const log = $("log"), prompt = $("prompt"), send = $("send"), notice = $("notice");
const modelPick = $("model"), state = $("state"), side = $("side"), shade = $("shade"), menu = $("menu");
const tray = $("tray"), picker = $("files"), form = $("ask"), titleBox = $("title");

const OLD_STORE = "elu-ai-chats", CURRENT = "elu-ai-current", LAST_MODEL = "elu-ai-model";
const DAY = 86400000, ARCHIVE_AFTER = 7 * DAY;
const MAX_PIC_SIDE = 1536;

let chats = [];
let chat = null;          // the chat on screen
let running = null;       // { chat, reply, ctl } while the reply on screen streams in
let pending = [];         // pictures and files waiting to go with the next message
let makesFiles = false;   // the PC saves files the model writes
let owner = false;        // donald, not a friend
let extra = 0;            // characters of standing instructions the PC adds to every chat
const can = {};           // model name -> { vision, tools, context }
let loadedModels = [];
const touch = matchMedia("(pointer: coarse)").matches;
const wide = matchMedia("(min-width: 1100px)");
const newId = (n = 24) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => (b % 36).toString(36)).join("");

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
function save(c) {
    if (c) changed(c);
    store();
    listChats();
}

// This chat is different now: the copy on the PC needs it too
function changed(c) {
    c.edits = (c.edits || 0) + 1;
    c.dirty = true;
    pushSoon();
}

// What's kept of a chat: everything but the parts that only matter while it's on screen
function kept(c) {
    const { id, title, titled, model, messages, created, updated, pinned, project, repo, skip } = c;
    return { id, title, titled, model, created, updated, pinned, project, repo, skip,
        messages: messages.map(({ live, showThought, shown, cards, editing, ...m }) => m) };
}

function store() {
    chats.sort((a, b) => b.updated - a.updated);
    if (chat) localStorage.setItem(CURRENT, chat.id);
    const copy = chats.map((c) => ({ ...kept(c), rev: c.rev, dirty: c.dirty, queue: c.queue?.length ? c.queue : undefined }));   // the line stays on this device, or two would send it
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
    leave();
    const p = projectNow();
    chat = { id: Date.now().toString(36) + newId(4), title: "", titled: false,
        model: modelPick.value, messages: [], created: Date.now(), updated: Date.now(), project: p?.id, repo: p?.repo || undefined };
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

const waiting = (c) => { const m = c.messages.at(-1); return m?.role === "assistant" && m.job ? m : null; };

function item(c, found) {
    return el("div", { class: "chat" + (c === chat ? " on" : "") },
        el("button", { class: "open", type: "button", "aria-current": c === chat ? "true" : "false", onclick: () => pick(c) },
            el("span", { class: "t" }, c.pinned ? "★ " : "", title(c)),
            typeof found === "string" ? el("span", { class: "d found" }, found) : null,
            el("span", { class: "d" }, waiting(c) ? "writing…" : when(c.updated))),
        ...(chats.includes(c)   // a new chat with nothing in it has nothing to delete
            ? [el("button", { class: "link", type: "button", "aria-label": `${c.pinned ? "unpin" : "pin"} ${title(c)}`, onclick: () => pin(c) }, c.pinned ? "unpin" : "pin"),
                el("button", { class: "link", type: "button", "aria-label": `rename ${title(c)}`, onclick: () => rename(c) }, "rename"),
                el("button", { class: "link red", type: "button", "aria-label": `delete ${title(c)}`, onclick: () => remove(c) }, "delete")]
            : []));
}

function pin(c) {
    c.pinned = !c.pinned;
    save(c);
}

function remove(c) {
    if (!chats.includes(c) || !confirm(`delete "${title(c)}"?`)) return;
    if (running?.chat === c) leave();
    if (waiting(c)) tell("/api/stop", waiting(c).job);
    chats = chats.filter((x) => x !== c);
    forget(c);
    if (c !== chat) return save();   // the chat on screen stays
    chat = null;
    const next = listed()[0];
    save();
    next ? pick(next) : newChat();
}

// ---------- the chat's title, in the bar at the top: click it and type. Enter or clicking away keeps it, Escape doesn't

let editing = null;   // { chat, was } while the title has the cursor

function showTitle() {
    if (editing?.chat === chat) return;   // don't pull the text out from under someone typing
    if (editing) titleBox.blur();         // another chat came up: keep what was typed for the last one
    titleBox.value = chat?.title || "";
}

function rename(c) {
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
        changed(c);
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

const find = $("find");
const inProject = (c) => !projectNow() || c.project === projectNow().id;
const listed = () => chats.filter(inProject).sort((a, b) => !!b.pinned - !!a.pinned || b.updated - a.updated);

// Where a search finds a chat: true for its name, or the words around the first match in what was said
function match(c, words) {
    const name = title(c).toLowerCase();
    if (words.every((w) => name.includes(w))) return true;
    for (const m of c.messages) {
        const text = [m.content || "", ...(m.files || []).map((f) => f.name)].join(" "), low = text.toLowerCase();
        if (!words.every((w) => low.includes(w) || name.includes(w))) continue;
        const at = Math.max(0, low.indexOf(words.find((w) => low.includes(w))) - 20);
        return (at ? "…" : "") + text.slice(at, at + 70).replace(/\s+/g, " ");
    }
    return false;
}

function listChats() {
    showTitle();
    const words = find.value.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length) {
        const hits = listed().map((c) => [c, match(c, words)]).filter(([, hit]) => hit);
        $("recent").replaceChildren(...(hits.length ? hits.map(([c, hit]) => item(c, hit)) : [el("p", { class: "dim hint" }, "no chats with that.")]));
        $("archive").hidden = true;
        return;
    }
    const cut = Date.now() - ARCHIVE_AFTER;
    const all = [...(chat && !chats.includes(chat) ? [chat] : []), ...listed()];
    const recent = all.filter((c) => c.pinned || c.updated >= cut || c === chat && !chats.includes(c));
    const old = all.filter((c) => !recent.includes(c));
    $("recent").replaceChildren(...recent.map((c) => item(c)));
    $("archived").replaceChildren(...old.map((c) => item(c)));
    $("archive").hidden = !old.length;
    $("archive-count").textContent = old.length ? `(${old.length})` : "";
}
find.addEventListener("input", listChats);

function pick(c) {
    if (c !== chat) leave();
    chat = c;
    localStorage.setItem(CURRENT, chat.id);
    showChat();
    closeSide();
    resume();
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

// ---------- what a message looks like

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

// Splits a reply into prose, the files the model wrote, <file name="game.py"> ... </file>, and the changes it
// suggests to a repo's files, <edit file="src/game.py"> ... </edit>.
// aifiles.py on the PC finds files by the same rules, so the nth file here is the nth one it saved.
function pieces(content, edits) {
    const out = [];
    let prose = [], file = null, end = "", wrapped = false;
    const flush = () => {
        const text = prose.join("\n").replace(/^\n+|\n+$/g, "");
        if (text) out.push({ text });
        prose = [];
    };
    for (let line of content.split("\n")) {
        if (!file) {
            const m = line.match(/^\s*<file\s+name=(["'])(.{1,200}?)\1\s*>([^]*)$/);
            const e = !m && edits && line.match(/^\s*<edit\s+file=(["'])(.{1,300}?)\1\s*>([^]*)$/);
            if (wrapped && !m && !e && line.trim()) {   // so the ``` that closes it goes too
                wrapped = false;
                if (/^\s*```\s*$/.test(line)) continue;
            }
            if (!m && !e) { prose.push(line); continue; }
            if (e && /^\s*```\w*\s*$/.test(prose.at(-1) || "")) {   // models like to wrap an edit in ```
                prose.pop();
                wrapped = true;
            }
            flush();
            file = m ? { file: m[2], lines: [], open: true } : { edit: e[2], lines: [], open: true };
            end = m ? "</file>" : "</edit>";
            out.push(file);
            line = (m || e)[3];
            if (!line.trim()) continue;
        }
        const body = line.trimEnd(), last = body.endsWith(end);
        if (last) line = body.slice(0, -end.length);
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
            made?.id && /\.(html?|svg)$/i.test(made.name)
                ? el("button", { class: "btn", type: "button", onclick: () => preview(made, m) }, "preview") : null,
            status),
        el("details", { open: shown[n], ontoggle: (e) => { shown[n] = e.target.open; } },
            el("summary", {}, "look inside"),
            el("pre", {}, el("code", {}, highlight(text, (p.file.match(/\.(\w+)$/) || [])[1]))),
            el("button", { class: "link", type: "button", onclick: () => copyText(text, notice) }, "copy this file")));
}

function replyBody(m, content) {
    let n = 0, e = 0;
    return pieces(content, m.repo).map((p) => (p.text != null ? el("div", { class: "prose" }, markdown(p.text))
        : p.edit != null ? editCard(p, m, e++) : attachment(p, m.made?.[n], m, n++)));
}

// ---------- a page the AI made, running beside the chat. The PC serves it sealed off: it can't reach the chat or your files

function preview(made, m) {
    const others = (m.made || []).filter((f) => f.id && f.id !== made.id).map((f) => f.id);
    $("preview-name").textContent = made.name;
    $("preview-frame").src = `/preview/${made.id}?with=${others.join(",")}`;
    $("preview").hidden = false;
    document.body.classList.add("previewing");
}
function closePreview() {
    $("preview").hidden = true;
    $("preview-frame").src = "about:blank";
    document.body.classList.remove("previewing");
}
$("preview-close").addEventListener("click", closePreview);
$("preview-reload").addEventListener("click", () => { $("preview-frame").src = $("preview-frame").getAttribute("src"); });

function fileChip(f, remove) {
    return el("span", { class: "chip" },
        f.kind === "image" ? el("img", { src: f.url, alt: "" }) : null,
        el("span", { class: "name", title: f.name }, f.name),
        f.kind === "file" && !f.units ? el("span", { class: "dim" }, bytes(f.size)) : null,
        f.units ? rangePick(f) : null,
        remove ? el("button", { class: "link", type: "button", "aria-label": `remove ${f.name}`, onclick: remove }, "×") : null);
}

// What the AI did before answering: files it opened, searches it made
function steps(m) {
    return m.steps?.length ? el("ul", { class: "steps" }, m.steps.map((s) => el("li", {}, s.text,
        (s.links || []).map((l, n) => [n || s.text === "opened" ? " " : ": ", link(l.url, l.title), n < s.links.length - 1 ? "," : ""])))) : null;
}

const act = (label, onclick, title) => el("button", { class: "link", type: "button", onclick, title }, label);

function bubble(m) {
    const mine = m.role === "user", last = chat?.messages.at(-1) === m;
    const who = mine ? "you" : (m.model || "elucidator");
    const { thinking, content } = mine ? { thinking: "", content: m.content } : split(m);
    const ids = (m.made || []).filter((f) => f.id).map((f) => f.id);
    if (m.editing) return editor(m);
    const body = m.error && !content ? m.error : mine ? content : replyBody(m, content);
    const does = [];
    if (mine) does.push(act("edit", () => edit(m), "change this message and ask again"));
    else if (!m.live && !m.job) {
        if (m.alts?.length) {
            does.push(el("span", { class: "alts" }, act("◄", () => swap(m, -1)), ` ${m.at + 1}/${m.alts.length + 1} `, act("►", () => swap(m, 1))));
        }
        if (content) does.push(act("copy", () => copyText(content, notice)));
        if (last) does.push(act(m.error ? "retry" : "another answer", () => again(), m.error ? "" : "ask again. this answer is kept too"));
    }
    return el("div", { class: `msg ${m.role}${m.error ? " error" : ""}` },
        el("p", { class: "who" }, who),
        m.images?.length ? el("div", { class: "pics" }, m.images.map((b) => el("img", { src: `data:image/jpeg;base64,${b}`, alt: "picture you sent" }))) : null,
        m.files?.length ? el("div", { class: "tray" }, m.files.map((f) => fileChip({ kind: "file", name: f.name, size: f.size }))) : null,
        thinking ? el("details", { open: m.showThought, ontoggle: (e) => { m.showThought = e.target.open; } }, el("summary", {}, (m.live && !content ? "thinking… " : "thought ") +
            `(${thinking.trim().split(/\s+/).length} words, tap to read)`),
            el("div", {}, thinking.trim())) : null,
        steps(m),
        content || m.error || !mine ? el("div", { class: "body" }, body,
            m.live && !m.error ? el("span", { class: "blink" }, "█") : null) : null,
        m.error && content ? el("p", { class: "red" }, m.error) : null,
        ids.length > 1 && !m.live ? el("p", {}, el("a", { class: "btn", href: `/files.zip?ids=${ids.join(",")}`, download: "" }, "download all (.zip)")) : null,
        m.meta || m.job && !m.live ? el("p", { class: "meta" }, m.meta || "still being written on the PC…") : null,
        does.length ? el("p", { class: "meta acts" }, does) : null);
}

// ---------- changing a message you sent, and other answers to the same one

function edit(m) {
    if (running) return void (notice.textContent = "stop the reply first, then edit.");
    chat.messages.forEach((x) => { delete x.editing; });
    m.editing = true;
    const y = window.scrollY;
    draw();
    window.scrollTo(0, y);
    const box = log.querySelector(".edit-box");
    box.focus({ preventScroll: true });
    box.setSelectionRange(box.value.length, box.value.length);
}

function editor(m) {
    const at = chat.messages.indexOf(m), after = chat.messages.length - at - 1;
    const box = el("textarea", { class: "edit-box", rows: Math.min(12, m.content.split("\n").length + 1), "aria-label": "Edit your message" });
    box.value = m.content;
    const cancel = () => { delete m.editing; draw(); };
    const go = () => {
        const text = box.value.trim();
        if (!text && !m.files?.length && !m.images?.length || running) return;
        const next = { ...m, content: text };
        delete next.editing;
        const before = chat.messages;
        chat.messages = [...before.slice(0, at), next];
        if (!fits()) { chat.messages = before; return; }
        chat.model = modelPick.value;
        answer();
    };
    box.addEventListener("keydown", (e) => {
        if (e.key === "Escape") cancel();
        if (e.key === "Enter" && !e.shiftKey && !touch && !e.isComposing) { e.preventDefault(); go(); }
    });
    return el("div", { class: "msg user" }, el("p", { class: "who" }, "you"), box,
        el("p", {}, el("button", { class: "btn", type: "button", onclick: go }, "send"), " ", act("cancel", cancel),
            after ? el("span", { class: "dim" }, ` replaces ${after === 1 ? "the reply" : `the ${after} messages`} after it`) : null));
}

const VERSION = ["model", "content", "thinking", "makes", "repo", "made", "steps", "meta", "error", "applied", "used", "cut"];
const version = (m) => Object.fromEntries(VERSION.filter((k) => m[k] !== undefined).map((k) => [k, m[k]]));

// Every answer to a message is kept: alts holds the others in order, and at is where the one showing belongs
function swap(m, by) {
    if (running) return;
    const all = [...m.alts.slice(0, m.at), version(m), ...m.alts.slice(m.at)];
    m.at = (m.at + by + all.length) % all.length;
    VERSION.forEach((k) => delete m[k]);
    Object.assign(m, all[m.at]);
    delete m.cards;
    delete m.shown;
    m.alts = all.filter((_, n) => n !== m.at);
    save(chat);
    const y = window.scrollY;
    draw();
    window.scrollTo(0, y);
}

// Ask the last question again. A failed reply is dropped; a good one stays as another version.
function again() {
    const old = chat.messages.at(-1);
    if (running || old?.role !== "assistant" || old.job) return;
    chat.messages.pop();
    chat.model = modelPick.value;
    const all = old.alts ? [...old.alts.slice(0, old.at), ...(old.error ? [] : [version(old)]), ...old.alts.slice(old.at)] : old.error ? [] : [version(old)];
    answer(all.length ? { alts: all, at: all.length } : {});
}

function nearBottom() {
    return window.innerHeight + window.scrollY >= document.body.scrollHeight - 80;
}

function draw() {
    log.replaceChildren(...chat.messages.filter((m) => m.role !== "system").map(bubble));
    if (!chat.messages.length) {
        log.append(el("p", { class: "dim wrap" },
            "ask anything, or tap + to add pictures and files. it runs on donald's PC, so the first reply can take a few minutes while the model loads. " +
            "you can close this page while it writes: the reply is kept for you."));
    }
    showQueue();
    showMeter();
}

function showChat() {
    listChats();
    if (chat.model && [...modelPick.options].some((o) => o.value === chat.model)) modelPick.value = chat.model;
    showRepo();
    draw();
    window.scrollTo(0, document.body.scrollHeight);
}

// ---------- pictures and files

function showTray() {
    tray.hidden = !pending.length;
    tray.replaceChildren(...pending.map((f) => fileChip(f, () => {
        pending = pending.filter((p) => p !== f);
        showTray();
    })));
    showMeter();
    showSend();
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

async function addFiles(list) {
    for (const file of list) {
        try {
            if (/\.(pdf|docx)$/i.test(file.name)) notice.textContent = `reading ${file.name}…`;
            pending.push(file.type.startsWith("image/") && file.type !== "image/svg+xml" ? await shrink(file) : fitted(await readDoc(file)));
            if (notice.textContent.startsWith("reading ")) notice.textContent = "";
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
    if (m.cutIn) content += "\n\n(I sent this while you were still working on my message before it, so your reply stops there. Answer this now, then finish what was left of the earlier one if it still makes sense.)";
    for (const f of m.files || []) content += `\n\n--- file: ${f.name} ---\n${f.text}\n--- end of ${f.name} ---`;
    return m.images?.length ? { role: m.role, content, images: m.images } : { role: m.role, content };
}

// ---------- the model's memory: how full this chat makes it, and how long the PC will need to read it

const RATIO = 3.4, SPEED = 20;   // characters in a token and tokens read a second, until this browser has seen real numbers
const learned = (() => { try { return JSON.parse(localStorage.getItem("elu-ai-learned")) || {}; } catch { return {}; } })();
const memory = () => can[modelPick.value]?.context || 8192;
const tokens = (chars) => chars / RATIO * (learned[modelPick.value]?.k || 1);

function weight(m) {
    let chars = 25 + (m.role === "assistant" ? split(m).content : m.content || "").length;
    for (const f of m.files || []) chars += f.text.length + f.name.length + 30;
    return chars + (m.images?.length || 0) * 3000;
}

// Everything that goes along with the messages: standing instructions, the project's, and what the switches add
function standing(c = chat) {
    const p = owner && projects.find((x) => x.id === c?.project);
    return extra + 60 + (p?.instructions?.length || 0) + (c?.repo ? 900 : 0) + (looking(c) ? 1500 : 0) + (webOn() ? 1000 : 0);
}

const sendable = (c) => c.messages.filter((m) => !m.error && !m.live && !m.job && (m.role === "user" || split(m).content));

// The messages that get sent. When a chat outgrows the memory the oldest go, a good few at a time: the PC remembers what
// it has already read only while the start stays the same, so dropping one each time would make every reply slow.
function fitting(c, more = 0) {
    const all = sendable(c), size = (list) => tokens(standing(c) + more + list.reduce((n, m) => n + weight(m), 0));
    let skip = Math.min(c.skip || 0, Math.max(0, all.length - 1));
    if (size(all.slice(skip)) > memory() * .85) {
        while (skip < all.length - 1 && size(all.slice(skip)) > memory() * .55) skip++;
    }
    while (skip < all.length - 1 && all[skip].role !== "user") skip++;
    return { skip, list: all.slice(skip), size: size(all.slice(skip)) };
}

const draft = () => (prompt.value.length + pending.reduce((n, f) => n + (f.kind === "image" ? 3000 : slice(f).length + f.name.length + 30), 0));

function showMeter() {
    if (!chat) return;
    const { skip, size, list } = fitting(chat, draft());
    const full = Math.min(1, size / memory());
    const read = loadedModels.includes(modelPick.value) && list.at(-1)?.used && skip === (chat.skip || 0) ? list.at(-1).used : 0;
    const secs = Math.max(0, size - read) / (learned[modelPick.value]?.speed || SPEED);
    $("meter").hidden = !chat.messages.length && !draft();
    $("meter").className = `meter ${size > memory() ? "red" : full > .7 ? "yellow" : "green"}`;
    $("meter").querySelector(".fill").style.width = `${full * 100}%`;
    $("meter-text").textContent = size > memory() ? "too much for the model's memory" :
        `memory ${Math.round(full * 100)}%` + (skip ? `, oldest ${skip} left out` : "") +
        (!running && draft() && secs > 15 ? `, about ${secs < 90 ? `${Math.round(secs / 10) * 10}s` : `${Math.round(secs / 60)}m`} to read` : "");
}

function fits(more = 0) {
    if (fitting(chat, more).size <= memory()) return true;
    notice.textContent = "that's more than the model can hold in memory. send fewer files, or a smaller part of them.";
    return false;
}

// After a reply the PC says how many tokens there really were, and how fast it read
function learn(reply, sent) {
    const d = reply.stats;
    if (!d || d.rounds || !d.prompt_eval_count) return;
    const mine = (learned[reply.model] ??= {});
    const guess = (sent.chars + (reply.content.length + reply.thinking.length)) / RATIO, real = d.prompt_eval_count + (d.eval_count || 0);
    if (real > 300 && !sent.pics) mine.k = Math.min(1.8, Math.max(.6, (mine.k || 1) * .5 + real / guess * .5));
    const secs = (d.prompt_eval_duration || 0) / 1e9, fresh = d.prompt_eval_count - sent.read;
    if (secs > 5 && fresh > 200) mine.speed = Math.min(2000, Math.max(3, (mine.speed || SPEED) * .5 + fresh / secs * .5));
    localStorage.setItem("elu-ai-learned", JSON.stringify(learned));
}

// ---------- talking to the PC

async function models() {
    try {
        const r = await fetch("/api/models", { cache: "no-store" });
        if (r.status === 401) return void (location.href = "/");
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || "the PC isn't answering.");
        makesFiles = !!d.files;
        extra = d.extra || 0;
        owner = !d.guest;
        loadedModels = d.loaded;
        if (owner) setUpOwner(d);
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
        for (const m of d.models) can[m.name] = m;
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

const post = (path, data, signal) => fetch(path, { method: "POST", headers: { "Content-Type": "application/json", "X-Elu": "1" }, body: JSON.stringify(data), signal });
const tell = (path, id) => post(path, { id }).catch(() => { /* it's only a courtesy: the PC tidies up by itself */ });

class Said extends Error {}   // the PC answered, and the answer is an error: asking again won't help

// Reads one reply from the PC. onPart gets each piece and onStatus what it's up to; returns the line that says done.
async function stream(r, onPart, onStatus) {
    if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        if (r.status === 401) location.href = "/";
        if (r.status >= 502) throw new Error("lost");   // Cloudflare can't reach the PC just now
        throw Object.assign(new Said(d.error || `the PC said ${r.status}.`), { status: r.status });
    }
    const reader = r.body.getReader(), dec = new TextDecoder();
    let buf = "";
    for (;;) {
        const { value, done } = await reader.read();
        if (done) throw new Error("lost");   // it ended without saying it was done
        buf += dec.decode(value, { stream: true });
        let cut;
        while ((cut = buf.indexOf("\n\n")) >= 0) {
            const line = buf.slice(0, cut);
            buf = buf.slice(cut + 2);
            if (line.startsWith(": ")) onStatus?.(line.slice(2));
            if (!line.startsWith("data: ")) continue;
            const d = JSON.parse(line.slice(6));
            if (d.error) throw new Said(d.error);  // the console has already worded it
            if (d.done) return d;
            onPart(d);
        }
    }
}

// After the first answer, the model names the chat in a few words
async function nameChat(c) {
    if (c.titled || !c.messages.some((m) => m.role === "assistant" && !m.error)) return;
    c.titled = true;
    const before = c.title;
    // Asked as one more message in the same chat: the PC has read the rest already, so this is quick and it stays read
    const ask = "Write a title of 2 to 5 words that sums up this chat so far. Reply with the title only: no quotes, no files, no tools.";
    let text = "";
    try {
        await stream(await post("/api/chat", { ...request(c), naming: true, messages: [...request(c).messages, { role: "user", content: ask }] }),
            (d) => { text += d.message?.content || ""; });
    } catch {
        return;
    }
    text = split({ content: text }).content.split("\n").find((l) => l.trim()) || "";
    text = text.replace(/^(title:\s*)/i, "").replace(/^["'*#\s]+|["'*.\s]+$/g, "").slice(0, 48);
    if (text && !text.startsWith("<") && c.title === before) {   // unless you renamed it meanwhile
        c.title = text;
        save(c);
        nameFolder(c);
    }
}

// Files the AI made are kept on the PC in a folder named after the chat, so tell it the new name
function nameFolder(c) {
    if (!c.messages.some((m) => m.made?.length)) return;
    post("/api/chat-name", { chat: { id: c.id, title: c.title } }).catch(() => { /* the folder keeps its old name */ });
}

// Waits a while, but not past the moment the phone wakes up or finds its connection again
const wait = (ms, signal) => new Promise((ok, fail) => {
    const over = () => {
        clearTimeout(t);
        document.removeEventListener("visibilitychange", seen);
        window.removeEventListener("online", over);
        ok();
    };
    const seen = () => { if (!document.hidden) over(); };
    const t = setTimeout(over, ms);
    document.addEventListener("visibilitychange", seen);
    window.addEventListener("online", over);
    signal?.addEventListener("abort", () => { over(); fail(new DOMException("left", "AbortError")); }, { once: true });
});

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

// The message in the box, with what's attached to it. Empties the attachments.
function compose(text) {
    const pics = pending.filter((f) => f.kind === "image"), files = pending.filter((f) => f.kind === "file");
    notice.textContent = "";
    pending = [];
    showTray();
    if (!chat.title) chat.title = (text || files[0]?.name || "picture").replace(/\s+/g, " ").slice(0, 40);
    const mine = { role: "user", content: text };
    if (pics.length) mine.images = pics.map((p) => p.data);
    if (files.length) mine.files = files.map((f) => ({ name: part(f), size: slice(f).length, text: slice(f) }));
    return mine;
}

async function ask(text) {
    const mine = compose(text);
    chat.model = modelPick.value;
    chat.messages.push(mine);
    if (!chats.includes(chat)) chats.push(chat);
    await answer();
}

// ---------- messages sent while a reply is being written wait in line under the chat. They go out one at a time as
// replies finish. "send now" doesn't wait: what's written so far stays, and the AI is told to pick the rest back up.

function showQueue() {
    const line = chat?.queue || [], busy = running?.chat === chat;
    $("queue").replaceChildren(...line.map((q) => el("div", { class: "msg user waiting" },
        el("p", { class: "who" }, "you ", el("span", { class: "dim" }, q.now ? "sending…" : busy ? "waiting for the reply to finish" : "not sent yet")),
        q.images?.length ? el("p", { class: "dim" }, `${q.images.length} picture${q.images.length > 1 ? "s" : ""}`) : null,
        q.files?.length ? el("div", { class: "tray" }, q.files.map((f) => fileChip({ kind: "file", name: f.name, size: f.size }))) : null,
        q.content ? el("div", { class: "body" }, q.content) : null,
        q.now ? null : el("p", { class: "acts" },
            el("button", { class: "btn", type: "button", onclick: () => sendNow(q), title: busy ? "don't wait for the reply. what it has written stays" : "" }, "send now"),
            act("change", () => unqueue(q, true), "put it back in the box"),
            act("remove", () => unqueue(q, false))))));
    showSend();
}

function showSend() {
    send.textContent = running?.chat !== chat || !running ? "send" : prompt.value.trim() || pending.length ? "queue" : "stop";
}

function enqueue(text) {
    (chat.queue ??= []).push(compose(text));
    store();
    showQueue();
    window.scrollTo(0, document.body.scrollHeight);
}

function unqueue(q, back) {
    if (back && (prompt.value.trim() || pending.length)) return void (notice.textContent = "send or clear what's in the box first.");
    chat.queue = chat.queue.filter((x) => x !== q);
    if (back) {
        prompt.value = q.content;
        pending = [...(q.images || []).map((data) => ({ kind: "image", name: "picture", url: `data:image/jpeg;base64,${data}`, data })),
            ...(q.files || []).map((f) => ({ kind: "file", ...f }))];
        grow();
        showTray();
        prompt.focus();
    }
    store();
    showQueue();
}

function sendNow(q) {
    q.now = true;
    if (!running) resume();   // the PC may still be writing one this page wasn't watching
    if (running) {
        stop();   // follow() sends it once the PC confirms
        store();
        showQueue();
    } else sendNext(chat, true);
}

// A reply is over: send what's next in line. After a stop or an error only a "send now" goes; the rest wait for you.
function sendNext(c, fine) {
    const q = c.queue?.find((x) => x.now) || (fine && c.queue?.[0]);
    if (!q) return false;
    c.queue = c.queue.filter((x) => x !== q);
    const { now, ...mine } = q;
    if (c.messages.at(-1)?.cut) mine.cutIn = true;
    c.messages.push(mine);
    if (!chats.includes(c)) chats.push(c);
    c === chat ? answer() : sendAway(c);
    return true;
}

// The same for a chat that isn't on screen: hand it to the PC and let gather() bring the reply in
async function sendAway(c) {
    const body = request(c), reply = newReply(c, body);
    c.messages.push(reply);
    c.updated = Date.now();
    save(c);
    try {
        const r = await post("/api/chat", { ...body, reply: reply.job });
        r.body?.cancel();   // it carries on without us
    } catch { /* gather() finds out whether it got there */ }
}

const newReply = (c, body) => ({ role: "assistant", model: c.model, content: "", thinking: "", makes: makesFiles, repo: body.repo, job: newId() });

// What the PC needs to write a reply. "typed" is only what you wrote yourself, so the AI may open links in it.
function request(c) {
    const { list, skip } = fitting(c);
    c.skip = skip || undefined;
    return { model: c.model, think: thinkOn(), chat: { id: c.id, title: title(c) },
        project: owner ? c.project : undefined, repo: owner ? c.repo : undefined, look: looking(c), web: webOn(),
        messages: list.map((m) => ({ ...forModel(m), typed: m.role === "user" ? m.content : undefined })) };
}

async function answer(versions = {}) {
    const before = fitting(chat);
    const read = loadedModels.includes(chat.model) && before.skip === (chat.skip || 0) ? before.list.findLast((m) => m.used)?.used || 0 : 0;
    const body = request(chat);
    const sent = { chars: standing() + before.list.reduce((n, m) => n + weight(m), 0), read, pics: before.list.some((m) => m.images?.length) };
    const reply = { ...newReply(chat, body), ...versions };
    chat.messages.push(reply);
    chat.updated = Date.now();
    askToNotify();
    save(chat);
    showChat();
    await follow(chat, reply, { ...body, reply: reply.job }, sent);
}

// A reply that was still being written when you left this chat, closed the page, or went to another device
function resume() {
    const reply = chat && !running && waiting(chat);
    if (reply) follow(chat, reply);
}

// Stop watching the reply on screen. The PC keeps writing it, and gather() or resume() brings it in later.
function leave() {
    if (!running) return;
    running.ctl.abort();
    running = null;
    showSend();
    state.textContent = "ready";
    state.className = "green";
    tab();
}

const clear = (reply) => Object.assign(reply, { content: "", thinking: "", made: undefined, steps: undefined });

function add(reply, d) {
    if (d.file) (reply.made ??= []).push(d.file);
    else if (d.step) (reply.steps ??= []).push(d.step);
    reply.content += d.message?.content || "";
    reply.thinking += d.message?.thinking || "";
}

function settle(c, reply, d, error, sent) {
    if (d) {
        const secs = (d.eval_duration || 0) / 1e9, stopped = d.done_reason === "stopped";
        reply.stats = d;
        reply.used = d.prompt_eval_count ? d.prompt_eval_count + (d.eval_count || 0) : undefined;
        if (d.rounds) reply.used = undefined;   // what the AI looked up isn't sent again, so it isn't in memory next time
        reply.cut = stopped && c.queue?.some((q) => q.now) || undefined;
        reply.meta = reply.cut ? (reply.content ? "cut short here by your next message." : "your next message came before this was answered.") : stopped ? "stopped." : `${d.written || d.eval_count || 0} tokens` + (secs ? `, ${(d.eval_count / secs).toFixed(1)}/s` : "") +
            (d.done_reason === "length" ? (pieces(split(reply).content, reply.repo).at(-1)?.open ? ". it hit the length limit: ask for a shorter file, or split it up"
                : ". it hit the length limit: say \"go on\" for more") : "");
        if (sent) learn(reply, sent);
        delete reply.stats;
        if (!reply.content && !reply.thinking && !reply.cut) reply.error = stopped ? "stopped." : "no reply.";
    } else {
        reply.meta = "";
        reply.error = error;
    }
    const id = reply.job;
    delete reply.job;
    delete reply.live;
    c.updated = Date.now();
    save(c);
    saving.then(() => tell("/api/got", id));   // only once it's safe in this browser
}

const SAYS = { queued: "waiting your turn", loading: "loading model", reading: "reading", looking: "looking", writing: "writing" };

async function follow(c, reply, body, sent) {
    const ctl = new AbortController(), me = running = { chat: c, reply, ctl };
    reply.live = true;
    toast?.close();
    showQueue();
    let node, queued = false, tries = 0, reached = false, status = "", since = Date.now();
    const redraw = () => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => {
            queued = false;
            if (running !== me || chat !== c) return;
            const stick = nearBottom();
            const fresh = bubble(reply);
            (node?.isConnected ? node : log.lastElementChild).replaceWith(fresh);
            node = fresh;
            if (stick) window.scrollTo(0, document.body.scrollHeight);
        });
    };
    const say = (word) => {
        if (running !== me) return;
        if (word !== status) since = Date.now();
        status = word;
        const typing = word === "writing" && split(reply).content;
        state.textContent = SAYS[word] || word;
        state.className = "yellow";
        tab(`${word === "writing" || word === "reading" ? (typing ? "typing" : "thinking") : SAYS[word] || word}…`);
        const secs = Math.round((Date.now() - since) / 1000);
        reply.meta = word === "loading" ? `loading the model into memory, ${duration(secs)} so far. it can take about 5 minutes. you can close the page and come back.`
            : word === "reading" && secs > 9 ? `reading everything, ${duration(secs)} so far. you can close the page and come back.` : "";
        redraw();
    };
    say("reading");
    let done = null, error = "";
    try {
        for (;;) {
            try {
                const again = reached || !body;   // the PC has it already: pick it back up from the start
                const r = again ? await fetch(`/api/reply?id=${reply.job}`, { cache: "no-store", signal: ctl.signal }) : await post("/api/chat", body, ctl.signal);
                if (r.ok) {
                    reached = true;
                    clear(reply);
                }
                done = await stream(r, (d) => {
                    tries = 0;
                    add(reply, d);
                    if (d.message) say("writing");
                    redraw();
                }, say);
                break;
            } catch (e) {
                if (e.name === "AbortError") throw e;
                if (e instanceof Said) {
                    if (e.status !== 404) error = e.message;
                    else if (await fetchDone(c)) return;   // another of your devices has it, and the PC has the chat
                    else error = "this reply was lost, most likely because the PC restarted.";
                    break;
                }
                say("reconnecting");
                await wait(Math.min(15000, 1000 * 2 ** tries++), ctl.signal);
            }
        }
    } catch {
        if (reply.job) {   // you went to another chat
            delete reply.live;
            reply.meta = "";
            store();
        }
        return;
    } finally {
        if (running === me) {
            running = null;
        }
    }
    settle(c, reply, done, error, sent);
    if (!loadedModels.includes(c.model) && done) loadedModels.push(c.model);
    if (chat === c) {
        const y = window.scrollY, stick = nearBottom();
        draw();
        window.scrollTo(0, stick ? document.body.scrollHeight : y);
        state.textContent = "warm";
        state.className = "green";
    }
    if (sendNext(c, !reply.error && done?.done_reason !== "stopped")) return;
    done?.done_reason === "stopped" ? tab() : finished(c, !!reply.error);
    if (!reply.error && !c.titled && done?.done_reason !== "stopped") nameChat(c);
}

// Replies in chats that aren't on screen: once the PC has finished one, bring it in
let gathering = false;
async function gather() {
    if (gathering) return;
    gathering = true;
    try {
        for (const c of chats.filter((x) => waiting(x) && x !== running?.chat)) {
            const reply = waiting(c), url = `/api/reply?id=${reply.job}`;
            const r = await fetch(`${url}&peek=1`, { cache: "no-store" });
            if (r.status !== 404 && !(r.ok && (await r.json()).done)) continue;
            if (r.status === 404 && await fetchDone(c)) continue;
            let done = null, error = "this reply was lost, most likely because the PC restarted.";
            if (r.ok) {
                clear(reply);
                try {
                    done = await stream(await fetch(url, { cache: "no-store" }), (d) => add(reply, d));
                } catch (e) {
                    if (!(e instanceof Said)) continue;
                    error = e.message;
                }
            }
            if (waiting(c) !== reply || running?.reply === reply) continue;   // you opened the chat meanwhile
            settle(c, reply, done, error);
            if (chat === c) draw();
            if (sendNext(c, !reply.error && done?.done_reason !== "stopped")) continue;
            if (done?.done_reason !== "stopped") finished(c, !!reply.error);
            if (done && !c.titled) nameChat(c);
        }
    } catch { /* offline: next time */ } finally {
        gathering = false;
    }
}

function stop() {
    if (!running) return;
    const me = running;
    tell("/api/stop", me.reply.job);   // the PC ends the reply, and that comes back as done
    state.textContent = "stopping";
    setTimeout(() => {   // unless it can't be reached
        if (running !== me) return;
        leave();
        settle(me.chat, me.reply, { done_reason: "stopped" });
        draw();
        sendNext(me.chat, false);
    }, 4000);
}

// ---------- controls

form.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = prompt.value.trim();
    if (running && !text && !pending.length) return stop();
    if (!text && !pending.length) return;
    if (!modelPick.value) return void (notice.textContent = "no model to talk to yet.");
    if (pending.some((f) => f.kind === "image") && !can[modelPick.value]?.vision) {
        return void (notice.textContent = `${modelPick.value} can't see pictures. pick a model marked [sees], or remove the picture.`);
    }
    if (!fits(draft())) return;
    prompt.value = "";
    grow();
    running || waiting(chat) ? enqueue(text) : ask(text);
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
prompt.addEventListener("input", () => { grow(); showMeter(); showSend(); });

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
    showSwitches();
    showMeter();
});

startClock();
setInterval(() => { if (!find.value) listChats(); }, 60 * 1000);   // "today" turns into "yesterday", and old chats slide into the archive
setInterval(gather, 15 * 1000);
(async () => {
    chats = await load();
    chat = chats.find((c) => c.id === localStorage.getItem(CURRENT)) || null;
    await models();
    chat ? showChat() : newChat();
    if (owner) await sync();   // before picking replies back up: another device may have finished them
    resume();
    gather();
})();
