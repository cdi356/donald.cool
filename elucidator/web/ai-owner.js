"use strict";
// The parts of the AI page only donald gets: repos from his Developer folder, edits to them, projects,
// web search, and his chats saved on the PC so every device shows the same ones.

let projects = [], repos = [], webReady = false, wired = false;
const LOOK = "elu-ai-look", WEB = "elu-ai-web", PROJECT = "elu-ai-project";
const byId = (id) => document.getElementById(id);

const projectNow = () => (owner && projects.find((p) => p.id === localStorage.getItem(PROJECT))) || null;
const looking = (c = chat) => !!(owner && c?.repo && can[modelPick.value]?.tools && localStorage.getItem(LOOK) !== "0");
const webOn = () => !!(owner && webReady && can[modelPick.value]?.tools && localStorage.getItem(WEB) === "1");

async function getJson(path) {
    const r = await fetch(path, { cache: "no-store" });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(d.error || `the PC said ${r.status}.`), { status: r.status });
    return d;
}

async function sendJson(path, data) {
    const r = await post(path, data);
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(d.error || `the PC said ${r.status}.`), { status: r.status });
    return d;
}

const plainly = (e) => (e instanceof TypeError ? "the PC isn't answering. try again." : e.message);

function setUpOwner(d) {
    projects = d.projects || [];
    repos = d.repos || [];
    webReady = !!d.web;
    if (!wired) wire();
    wired = true;
    document.querySelectorAll(".owner-only").forEach((e) => { e.hidden = false; });
    byId("repo-field").hidden = !repos.length;
    showProjects();
    showRepo();
}

function wire() {
    byId("repo").addEventListener("change", (e) => {
        chat.repo = e.target.value || undefined;
        if (chats.includes(chat)) save(chat);
        showRepo();
        showMeter();
    });
    byId("repo-files").addEventListener("click", (e) => { e.preventDefault(); openFiles(); });
    byId("look").addEventListener("click", () => flip(LOOK, looking()));
    byId("web").addEventListener("click", () => flip(WEB, webOn()));
    byId("project").addEventListener("change", (e) => {
        localStorage.setItem(PROJECT, e.target.value);
        showProjects();
        const next = listed()[0];
        if (inProject(chat) && chats.includes(chat)) listChats();
        else next ? pick(next) : newChat();
    });
    byId("project-new").addEventListener("click", () => openProject(null));
    byId("project-edit").addEventListener("click", () => openProject(projectNow()));
    byId("project-close").addEventListener("click", () => byId("project-box").close());
    byId("project-form").addEventListener("submit", saveProject);
    byId("project-delete").addEventListener("click", deleteProject);
    byId("files-close").addEventListener("click", () => byId("files-box").close());
    byId("files-find").addEventListener("input", showFiles);
    byId("files-add").addEventListener("click", addPicked);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) sync().then(resume); });
    setInterval(() => { if (!document.hidden) sync(); }, 60 * 1000);
}

function flip(key, on) {
    localStorage.setItem(key, on ? "0" : "1");
    showSwitches();
    showMeter();
}

function showSwitches() {
    const tools = owner && can[modelPick.value]?.tools;
    for (const [id, label, there, on] of [["look", "find files", tools && chat?.repo, looking()], ["web", "web", tools && webReady, webOn()]]) {
        const b = byId(id);
        b.hidden = !there;
        b.textContent = `${label}: ${on ? "on" : "off"}`;
        b.classList.toggle("on", on);
        b.setAttribute("aria-pressed", on);
    }
}

function options(select, list, none, now) {
    select.replaceChildren(el("option", { value: "" }, none), ...list.map(([value, text]) => el("option", { value }, text)));
    select.value = list.some(([v]) => v === now) ? now : "";
}

// ---------- the repo this chat is about, and picking files from it

function showRepo() {
    showSwitches();
    if (!owner) return;
    options(byId("repo"), repos.map((r) => [r, r]), "none", chat?.repo);
    byId("repo-files").hidden = !repos.includes(chat?.repo);
}

let tree = [], picked = new Set(), openFolders = new Set(), treeOf = "";

async function openFiles() {
    const repo = chat.repo;
    if (repo !== treeOf) openFolders = new Set();
    treeOf = repo;
    picked = new Set();
    tree = [];
    byId("files-name").textContent = repo;
    byId("files-find").value = "";
    byId("files-list").replaceChildren(el("p", { class: "dim" }, "looking…"));
    byId("files-box").showModal();
    try {
        const { files } = await getJson(`/api/repo/files?repo=${encodeURIComponent(repo)}`);
        if (treeOf !== repo) return;
        tree = files;
        showFiles();
    } catch (e) {
        byId("files-list").replaceChildren(el("p", { class: "red" }, plainly(e)));
    }
}

function fileRow([path, size], name) {
    const box = el("input", { type: "checkbox", checked: picked.has(path), onchange: (e) => {
        e.target.checked ? picked.add(path) : picked.delete(path);
        showPicked();
    } });
    return el("label", { class: "pick" }, box, el("span", { class: "name" }, name), el("span", { class: "dim" }, bytes(size)));
}

function showFiles() {
    const words = byId("files-find").value.toLowerCase().split(/\s+/).filter(Boolean);
    const list = byId("files-list");
    if (words.length) {
        const hits = tree.filter(([p]) => words.every((w) => p.toLowerCase().includes(w)));
        list.replaceChildren(...hits.slice(0, 200).map((f) => fileRow(f, f[0])),
            hits.length > 200 ? el("p", { class: "dim" }, `and ${hits.length - 200} more. type more of the name.`) : hits.length ? "" : el("p", { class: "dim" }, "no files with that."));
    } else {
        list.replaceChildren(...(tree.length ? folder("") : [el("p", { class: "dim" }, "no text files in here.")]));
    }
    showPicked();
}

// Folders first, filled in when they're opened
function folder(at) {
    const dirs = new Set(), files = [];
    for (const f of tree) {
        if (!f[0].startsWith(at)) continue;
        const rest = f[0].slice(at.length), cut = rest.indexOf("/");
        cut < 0 ? files.push(fileRow(f, rest)) : dirs.add(rest.slice(0, cut));
    }
    return [...[...dirs].map((d) => {
        const here = `${at}${d}/`, box = el("div");
        const node = el("details", { open: openFolders.has(here), ontoggle: () => {
            node.open ? openFolders.add(here) : openFolders.delete(here);
            if (node.open && !box.childElementCount) box.append(...folder(here));
        } }, el("summary", {}, `${d}/`), box);
        return node;
    }), ...files];
}

function showPicked() {
    const size = tree.filter(([p]) => picked.has(p)).reduce((n, f) => n + f[1], 0), full = Math.round(tokens(size) / memory() * 100);
    byId("files-add").disabled = !picked.size;
    byId("files-sum").textContent = !picked.size ? "tick the files the AI should read"
        : `${picked.size} file${picked.size > 1 ? "s" : ""}, ${full}% of its memory` + (full > 55 ? ". only the first part will go; you can choose which" : "");
}

async function addPicked() {
    const repo = treeOf, names = tree.map(([p]) => p).filter((p) => picked.has(p));
    byId("files-box").close();
    for (const name of names) {
        try {
            const { path, text } = await getJson(`/api/repo/file?repo=${encodeURIComponent(repo)}&path=${encodeURIComponent(name)}`);
            pending.push(fitted(asLines(path, new Blob([text]).size, text)));
        } catch (e) {
            notice.textContent = `${name}: ${plainly(e)}`;
        }
    }
    showTray();
    prompt.focus();
}

// ---------- changes the AI suggests. Nothing is written until you press apply

function blocksOf(text) {
    const out = [];
    const re = /^[ \t]*<{5,9} ?(?:FIND|SEARCH)[^\n]*\n([^]*?)^[ \t]*={5,9}[ \t]*\n([^]*?)^[ \t]*>{5,9} ?(?:REPLACE)?[^\n]*$/gm;
    for (const m of text.matchAll(re)) out.push([m[1].replace(/\n$/, ""), m[2].replace(/\n$/, "")]);
    return out;
}

function editCard(p, m, n) {
    const cards = (m.cards ??= {}), saved = m.applied?.[n];
    const box = el("div", { class: "made edit" }), blocks = p.open ? [] : blocksOf(p.lines.join("\n"));
    const name = (path) => el("span", { class: "name" }, path);
    const show = () => {
        const c = cards[n], d = c?.d, applied = m.applied?.[n];
        const status = p.open ? (m.live ? el("span", { class: "yellow" }, "writing", el("span", { class: "blink" }, "█")) : el("span", { class: "red" }, "cut off before it was finished"))
            : !blocks.length ? el("span", { class: "red" }, "not written in a way the page can apply")
            : applied ? el("span", { class: "green" }, applied === "undone" ? "undone" : "applied")
            : c?.error ? el("span", { class: "red" }, c.error)
            : d ? [el("span", { class: "dim" }, d.new ? "new file, " : "", `+${d.added} -${d.removed}`),
                el("button", { class: "btn", type: "button", disabled: c.busy, onclick: () => apply() }, c.busy ? "saving…" : d.warn ? "apply anyway" : "apply")]
            : el("span", { class: "dim" }, "checking…");
        box.replaceChildren(...[el("div", { class: "made-row" }, name(d?.path || p.edit), status,
            applied && applied !== "undone" ? act("undo", undo) : null,
            c?.error && !applied ? act("check again", () => { delete cards[n]; check(); }) : null),
            d?.warn && !applied ? el("p", { class: "warn" }, `careful: ${d.warn}.`) : null,
            d ? diffView(d.diff) : el("details", {}, el("summary", {}, "look inside"), el("pre", {}, el("code", {}, p.lines.join("\n"))))].filter(Boolean));
    };
    const check = async () => {
        cards[n] = {};
        show();
        try {
            cards[n] = { d: await sendJson("/api/repo/edit", { repo: m.repo, path: p.edit, blocks }) };
        } catch (e) {
            cards[n] = { error: plainly(e) };
        }
        show();
    };
    const keep = (value) => {
        (m.applied ??= {})[n] = value;
        const c = chats.find((x) => x.messages.includes(m));
        if (c) save(c);
        // Other changes to the same file were worked out before this one went in
        for (const k of Object.keys(cards)) if (+k !== n && !m.applied[k]) delete cards[k];
        const y = window.scrollY;
        if (!running) draw();
        window.scrollTo(0, y);
    };
    const apply = async () => {
        const c = cards[n];
        if (c.busy) return;
        c.busy = true;
        show();
        try {
            const d = await sendJson("/api/repo/edit", { repo: m.repo, path: p.edit, blocks, sha: c.d.sha, apply: true, warned: !!c.d.warn });
            c.busy = false;
            keep(d.undo);
        } catch (e) {
            cards[n] = { error: plainly(e) };
        }
        show();
    };
    const undo = async () => {
        try {
            await sendJson("/api/repo/undo", { undo: m.applied[n] });
            keep("undone");
        } catch (e) {
            notice.textContent = plainly(e);
        }
        show();
    };
    if (blocks.length && !cards[n] && !saved && !m.live) check();
    else if (cards[n] && !cards[n].d && !cards[n].error && !saved) check();   // drawn again while it was still checking
    else show();
    return box;
}

function diffView(rows) {
    const width = String(Math.max(...rows.map((r) => r[1]))).length;
    return el("pre", { class: "diff" }, rows.map(([kind, line, text]) => (kind === "…" ? el("span", { class: "gap" }, "⋯\n")
        : el("span", { class: kind === "+" ? "add" : kind === "-" ? "cut" : null }, `${String(line).padStart(width)} ${kind === "=" ? " " : kind} ${text}\n`))));
}

// ---------- projects: chats that share instructions and a repo

function showProjects() {
    options(byId("project"), projects.map((p) => [p.id, p.name]), "all chats", projectNow()?.id);
    byId("project-edit").hidden = !projectNow();
}

let editingProject = null;
function openProject(p) {
    editingProject = p;
    byId("project-title").textContent = p ? "edit project" : "new project";
    byId("project-name").value = p?.name || "";
    byId("project-text").value = p?.instructions || "";
    options(byId("project-repo"), repos.map((r) => [r, r]), "none", p?.repo);
    byId("project-delete").hidden = !p;
    byId("project-box").showModal();
}

async function saveProject(e) {
    e.preventDefault();
    const isNew = !editingProject;
    try {
        const p = await sendJson("/api/projects", { id: editingProject?.id, name: byId("project-name").value,
            instructions: byId("project-text").value, repo: byId("project-repo").value });
        projects = [...projects.filter((x) => x.id !== p.id), p].sort((a, b) => a.name.localeCompare(b.name));
        localStorage.setItem(PROJECT, p.id);
        byId("project-box").close();
        showProjects();
        isNew ? newChat() : showMeter();
        notice.textContent = "";
    } catch (err) {
        byId("project-title").textContent = plainly(err);
    }
}

async function deleteProject() {
    const p = editingProject;
    if (!p || !confirm(`delete the project "${p.name}"? its chats stay.`)) return;
    try {
        await sendJson("/api/projects/delete", { id: p.id });
    } catch (err) {
        return void (byId("project-title").textContent = plainly(err));
    }
    projects = projects.filter((x) => x.id !== p.id);
    byId("project-box").close();
    showProjects();
    listChats();
    showMeter();
}

// ---------- the same chats on every device. The PC keeps a copy of each chat with a number that goes up on every save.
// If two devices changed the same chat, both versions are kept.

const GONE = "elu-ai-gone";   // chats deleted here that the PC hasn't heard about yet
const gone = () => { try { return JSON.parse(localStorage.getItem(GONE)) || []; } catch { return []; } };
let pushTimer = 0, syncing = null;

function pushSoon() {
    if (!owner) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(sync, 1500);
}

function forget(c) {
    if (!owner || !c.rev) return;
    localStorage.setItem(GONE, JSON.stringify([...gone(), c.id]));
    pushSoon();
}

const sameTalk = (a, b) => JSON.stringify(a.messages.map((m) => [m.role, m.content])) === JSON.stringify(b.messages.map((m) => [m.role, m.content]));

function sync() {
    if (!owner) return Promise.resolve();
    return (syncing ??= doSync().catch(() => { /* offline: next time */ }).finally(() => { syncing = null; }));
}

async function doSync() {
    for (const id of gone()) {
        await sendJson(`/api/chats/${id}/delete`, {});
        localStorage.setItem(GONE, JSON.stringify(gone().filter((x) => x !== id)));
    }
    const { chats: there } = await getJson("/api/chats");
    let news = false;
    for (const c of [...chats]) {
        const t = there[c.id];
        if (t?.deleted && !c.dirty && c.rev && running?.chat !== c) {
            chats = chats.filter((x) => x !== c);
            if (chat === c) chat = null;
            news = true;
        } else if (!t || t.deleted) {   // the PC doesn't have it, or it was deleted elsewhere but changed here since
            c.rev = t?.rev || 0;
            c.dirty = true;
        }
    }
    for (const [id, t] of Object.entries(there)) {
        if (t.deleted || gone().includes(id)) continue;
        const c = chats.find((x) => x.id === id);
        if (c && (c.dirty || c.rev >= t.rev || running?.chat === c)) continue;
        news = await take(id) || news;
    }
    for (const c of chats.filter((x) => x.dirty)) news = await push(c) || news;
    if (news) refresh();
    store();
}

function refresh() {
    if (!chat) {
        chat = listed()[0] || null;
        return chat ? showChat() : newChat();
    }
    listChats();
    if (!running && !chat.messages.some((m) => m.editing)) {
        const y = window.scrollY;
        showRepo();
        draw();
        window.scrollTo(0, y);
    }
}

// Bring in the PC's copy of a chat
async function take(id) {
    let got;
    try {
        got = await getJson(`/api/chats/${id}`);
    } catch (e) {
        if (e.status === 404) return false;
        throw e;
    }
    const c = chats.find((x) => x.id === id);
    if (c && (c.dirty || running?.chat === c)) return false;   // changed while we were asking
    if (gone().includes(id)) return false;
    if (c) {
        for (const k of Object.keys(kept(c))) delete c[k];
        Object.assign(c, got.chat, { rev: got.rev });
    } else chats.push({ ...got.chat, rev: got.rev });
    return true;
}

async function push(c) {
    const edits = c.edits, mine = kept(c);
    try {
        const { rev } = await sendJson(`/api/chats/${c.id}`, { rev: c.rev || 0, chat: mine });
        c.rev = rev;
        if (c.edits === edits) c.dirty = false;
        return false;
    } catch (e) {
        if (e.status === 413 || e.status === 500 || e.status === 507) {
            notice.textContent = `couldn't save "${title(c)}" on the PC: ${e.message}`;
            return false;
        }
        if (e.status !== 409) throw e;
    }
    if (running?.chat === c) return false;   // sort it out once the reply is in
    const { chat: theirs, rev } = await getJson(`/api/chats/${c.id}`);
    if (!sameTalk(theirs, mine)) {   // both changed: this device's version becomes a chat of its own
        const copy = { ...JSON.parse(JSON.stringify(mine)), id: Date.now().toString(36) + newId(4), title: `${title(c)} (other copy)`, titled: true, dirty: true };
        chats.push(copy);
        pushSoon();
    }
    for (const k of Object.keys(mine)) delete c[k];
    Object.assign(c, theirs, { rev, dirty: false });
    return true;
}

// The PC no longer has a reply this chat was waiting for. Another device may have saved the chat with it already.
async function fetchDone(c) {
    if (!owner) return false;
    try {
        const { chat: theirs, rev } = await getJson(`/api/chats/${c.id}`);
        const m = theirs.messages.at(-1);
        if (rev <= (c.rev || 0) || m?.role === "assistant" && m.job) return false;
        for (const k of Object.keys(kept(c))) delete c[k];
        Object.assign(c, theirs, { rev, dirty: false });
    } catch {
        return false;
    }
    if (running?.chat === c) leave();
    store();
    if (chat === c) showChat();
    return true;
}
