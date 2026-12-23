"use strict";
// The console: one page per teletext number, picked by the URL's #hash.

const notice = document.getElementById("notice");
const pageInput = document.getElementById("page");
const sections = [...document.querySelectorAll("main > section")];
const $ = (id) => document.getElementById(id);
let me = { roots: [], public_url: "" };
let current = "400";
const timers = new Map(); // page number -> the timeout that refreshes it

async function api(path, body) {
    const options = body === undefined ? {} : {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Elu": "1" },
        body: JSON.stringify(body),
    };
    const r = await fetch(path, { cache: "no-store", ...options });
    if (r.status === 401) {
        location.href = "/login";
        throw new Error("signed out");
    }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `error ${r.status}`);
    return data;
}

function fill(id, ...nodes) {
    $(id).replaceChildren(...nodes.flat(2).filter((n) => n != null && n !== false));
}

function fail(e) {
    notice.textContent = e.message === "Failed to fetch" ? "the PC isn't answering." : e.message;
}

// ---------- little teletext graphics

function level(pct) {
    return pct >= 90 ? "red" : pct >= 70 ? "yellow" : "green";
}

// Bars and graphs are drawn with CSS, not block characters: fonts like
// Consolas don't have those characters, and the fallback glyphs are wider
// than 1ch, which pushed the graphs off the side of the page.
function bar(pct, width = 15) {
    const p = Math.max(0, Math.min(100, pct || 0));
    const out = el("span", { class: "gbar " + level(p) });
    out.style.width = width + "ch";
    const fill = el("span", { class: "fill" });
    fill.style.width = Math.round(p / 100 * width) / width * 100 + "%";
    out.append(fill);
    return out;
}

// A little column graph that fills the rest of the row. A long series is
// squeezed into `width` columns, keeping each slice's peak.
function spark(values, width = 34, max) {
    values = values.map((v) => v ?? 0);
    if (values.length > width) {
        const out = [];
        for (let i = 0; i < width; i++) {
            const slice = values.slice(Math.floor(i * values.length / width), Math.floor((i + 1) * values.length / width));
            out.push(Math.max(...slice));
        }
        values = out;
    }
    const top = max ?? Math.max(...values, 1);
    return el("span", { class: "graph" }, values.map((v) => {
        const col = el("i");
        col.style.height = Math.max(4, Math.min(100, v / top * 100)) + "%";
        return col;
    }));
}

// each piece gets its own span, so the row's gap separates them
const row = (label, ...rest) => el("p", { class: "row" }, el("span", { class: "k" }, label),
    rest.filter((x) => x !== "" && x != null).map((x) => (x instanceof Node ? x : el("span", {}, x))));
const rate = (n) => bytes(n) + "/s";

// ---------- 400 system

async function showSystem() {
    const s = await api("/api/stats");
    $("title").textContent = s.name.toLowerCase();
    $("state").textContent = s.boot ? "up " + duration(s.now - s.boot) : "";
    if (!s.psutil) {
        return fill("system", el("p", { class: "red wrap" }, "psutil isn't installed on the PC, so there are no numbers. run: py -m pip install psutil"));
    }
    if (s.cpu == null) return;
    const h = s.history;
    const col = (i) => h.map((x) => x[i]);
    drawPulse(s);
    const about = [
        el("p", { class: "cyan" }, s.os),
        el("p", { class: "row" }, el("span", { class: "grow" }, s.cpu_name)),
        el("p", { class: "dim" }, `${s.cores} cores, ${s.threads} threads${s.freq ? ", " + (s.freq / 1000).toFixed(2) + " GHz" : ""}`),
    ];
    // two columns side by side on a wide screen, one after the other on a phone
    const lines = [
        row("CPU", bar(s.cpu), ` ${Math.round(s.cpu)}%`),
        row("", spark(col(1), 34, 100)),
        row("core", spark(s.per_core, 64, 100)),
        row("RAM", bar(s.mem.pct), ` ${bytes(s.mem.used)}/${bytes(s.mem.total)}`),
        row("", spark(col(2), 34, 100)),
    ];
    const more = [];
    for (const g of s.gpus || []) {
        more.push(
            row("GPU", el("span", { class: "grow" }, g.name)),
            row("", bar(g.util), ` ${g.util ?? "?"}%`),
            row("", el("span", { class: g.temp >= 80 ? "red" : "white" }, `${g.temp ?? "?"}°C`),
                `vram ${bytes((g.mem_used || 0) * 1048576)}/${bytes((g.mem_total || 0) * 1048576)}`,
                g.power != null ? `${Math.round(g.power)}W` : ""),
        );
    }
    more.push(
        row("NET", el("span", { class: "green" }, "↓" + rate(s.rx)), el("span", { class: "magenta" }, "↑" + rate(s.tx))),
        row("", spark(h.map((x) => (x[3] || 0) + (x[4] || 0)))),
    );
    if (s.dr != null) more.push(row("DISK", `read ${rate(s.dr)}`, `write ${rate(s.dw)}`));
    fill("system", about, el("div", { class: "cols gap" }, el("div", {}, lines), el("div", {}, more)));
}

// ---------- the side panel on a wide screen: every page shows how the PC is doing

const wide = matchMedia("(min-width: 1000px)");
let pulseTimer = null;

function drawPulse(s) {
    if (!s.psutil || s.cpu == null) return fill("pulse");
    const line = (label, ...rest) => el("p", { class: "row" }, el("span", { class: "k" }, label), rest);
    fill("pulse",
        el("p", { class: "yellow" }, s.name.toLowerCase()),
        line("CPU", bar(s.cpu, 10), el("span", {}, `${Math.round(s.cpu)}%`)),
        line("RAM", bar(s.mem.pct, 10), el("span", {}, `${Math.round(s.mem.pct)}%`)),
        (s.gpus || []).slice(0, 1).map((g) => line("GPU", bar(g.util, 10), el("span", {}, `${g.util ?? "?"}%`))),
        line("NET", el("span", { class: "green" }, "↓" + rate(s.rx)), el("span", { class: "magenta" }, "↑" + rate(s.tx))),
        s.boot ? line("up", el("span", { class: "dim" }, duration(s.now - s.boot))) : null);
}

// page 400 shows all of this already, so the side panel only asks for it on the other pages
function pulseLoop() {
    clearTimeout(pulseTimer);
    if (!wide.matches || current === "400") return;
    api("/api/stats").then(drawPulse).catch(() => {});
    pulseTimer = setTimeout(pulseLoop, document.hidden ? 30000 : 5000);
}

// ---------- 410 storage

async function showStorage() {
    const s = await api("/api/storage");
    const out = [];
    for (const d of s.drives) {
        out.push(
            el("p", { class: "row" }, el("span", { class: "yellow" }, d.mount), el("span", { class: "grow" }, d.label || ""), el("span", { class: "dim" }, d.fs)),
            el("p", { class: "row" }, bar(d.pct, 20), ` ${Math.round(d.pct)}%`),
            el("p", { class: "dim" }, `${bytes(d.used)} used of ${bytes(d.total)}, `, el("span", { class: "green" }, `${bytes(d.free)} free`)),
            el("p", { class: "gap" }),
        );
    }
    if (s.health && s.health.length) {
        out.push(el("p", { class: "yellow" }, "drive health"));
        for (const d of s.health) {
            out.push(el("p", { class: "row" },
                el("span", { class: "grow" }, d.name || "?"),
                el("span", { class: "dim" }, `${d.bus || ""} ${d.media || ""}`.trim()),
                el("span", { class: d.health === "Healthy" ? "green" : "red" }, d.health || "?")));
        }
        out.push(el("p", { class: "gap" }));
    } else if (s.health == null) {
        out.push(el("p", { class: "dim" }, "drive health: checking…"), el("p", { class: "gap" }));
    }
    out.push(el("p", { class: "yellow" }, "shared folders"));
    if (!s.roots.length) out.push(el("p", { class: "dim wrap" }, "none yet. add one to config.json on the PC."));
    for (const r of s.roots) {
        out.push(el("p", { class: "row" }, el("span", {}, r.name), el("span", { class: "grow dim" }, r.path),
            r.missing ? el("span", { class: "red" }, "missing") : el("span", { class: "green" }, bytes(r.free) + " free")));
    }
    fill("storage", out);
}

// ---------- 420 files, with the sample player

const files = { root: null, path: "", sharing: null, query: "", results: null, packing: false };
const AUDIO = /\.(wav|mp3|flac|ogg|opus|m4a|aac|aif|aiff)$/i;
const isAudio = (name) => AUDIO.test(name);
const join = (...parts) => parts.filter(Boolean).join("/");
const rawUrl = (root, path, dl) => "/api/raw?" + new URLSearchParams({ root, path, ...(dl ? { dl: "1" } : {}) });

const EXPIRY = [["1 hour", 1], ["1 day", 24], ["3 days", 72], ["1 week", 168], ["30 days", 720], ["never", 0]];
const LIMIT = [["no limit", 0], ["1 download", 1], ["3 downloads", 3], ["10 downloads", 10]];

function options(list, chosen) {
    return list.map(([label, value]) => el("option", { value, selected: value === chosen }, label));
}

// Save a file (or a zip) to this device without leaving the page.
function save(url) {
    const a = el("a", { href: url, download: "" });
    document.body.append(a);
    a.click();
    a.remove();
}

function sharePanel(entry, path) {
    const hours = el("select", {}, options(EXPIRY, 72));
    const limit = el("select", {}, options(LIMIT, 0));
    const note = el("input", { maxlength: 200, placeholder: "optional" });
    const result = el("div");
    const make = async () => {
        try {
            const link = await api("/api/shares", {
                root: files.root, path, hours: Number(hours.value), max: Number(limit.value), note: note.value,
            });
            result.replaceChildren(
                el("p", { class: "gap green" }, "link ready:"),
                el("p", { class: "wrap" }, el("a", { href: link.url, target: "_blank", rel: "noopener" }, link.url)),
                el("button", { class: "btn", onclick: () => copyText(link.url, notice) }, "copy link"),
            );
            copyText(link.url, notice);
        } catch (e) { fail(e); }
    };
    return el("div", { class: "panel" },
        el("p", { class: "row" }, el("span", { class: "yellow" }, "share"), el("span", { class: "grow" }, entry.name),
            el("span", {}, entry.dir ? "folder → .zip" : bytes(entry.size))),
        entry.dir ? null : el("button", { class: "btn", onclick: () => save(rawUrl(files.root, path, true)) }, "save to this device"),
        el("p", { class: "dim" }, "or send someone a link:"),
        el("label", { class: "field" }, el("span", {}, "expires"), hours),
        el("label", { class: "field" }, el("span", {}, "limit"), limit),
        el("label", { class: "field" }, el("span", {}, "note"), note),
        el("button", { class: "btn", onclick: make }, "make link"),
        el("button", { class: "btn alt", onclick: () => { files.sharing = null; drawFiles(); } }, "close"),
        result,
    );
}

// ---- picks: samples you mark on the way, downloaded together as one zip

const picks = new Map(JSON.parse(localStorage.getItem("elu-picks") || "[]"));
const pickKey = (root, path) => root + "\n" + path;

function togglePick(root, path, name) {
    const key = pickKey(root, path);
    if (picks.has(key)) picks.delete(key);
    else picks.set(key, name);
    localStorage.setItem("elu-picks", JSON.stringify([...picks]));
    drawPlayer();
    drawFiles();
}

function downloadPicks() {
    const byRoot = new Map();
    for (const key of picks.keys()) {
        const [root, path] = key.split("\n");
        if (!byRoot.has(root)) byRoot.set(root, []);
        byRoot.get(root).push(path);
    }
    for (const [root, paths] of byRoot) {
        const q = new URLSearchParams({ root });
        for (const p of paths) q.append("p", p);
        save("/api/zip?" + q);
    }
    notice.textContent = `zipping ${picks.size} file${picks.size === 1 ? "" : "s"}…`;
}

// ---- the player

const audio = new Audio();
audio.preload = "auto";
const player = {
    queue: [], index: -1, // audio files in the folder or search results being played
    auto: localStorage.getItem("elu-auto") !== "off", // play the next one when you move with the arrow keys
    loop: false,
    peaks: new Map(), // waveform per file, worked out in the browser
};
const WAVE = 96; // columns in the waveform; CSS squeezes them to fit the screen

function nowPlaying() {
    return player.queue[player.index];
}

function play(queue, index, start = true) {
    player.queue = queue;
    player.index = index;
    const item = nowPlaying();
    audio.src = rawUrl(item.root, item.path);
    audio.loop = player.loop;
    if (start) audio.play().catch(() => {});
    drawPlayer();
    drawFiles();
    loadPeaks(item);
}

function step(by) {
    if (!player.queue.length) return;
    const next = player.index + by;
    if (next < 0 || next >= player.queue.length) return;
    play(player.queue, next, player.auto || !audio.paused);
    document.querySelector(".file.playing")?.scrollIntoView({ block: "nearest" });
}

// Decode the file in the browser and keep the loudest point of each slice.
async function loadPeaks(item) {
    const key = pickKey(item.root, item.path);
    if (player.peaks.has(key) || item.size > 40 * 1048576) return;
    player.peaks.set(key, null);
    try {
        const buf = await (await fetch(rawUrl(item.root, item.path))).arrayBuffer();
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const decoded = await ctx.decodeAudioData(buf);
        ctx.close();
        const data = decoded.getChannelData(0);
        const peaks = [];
        for (let i = 0; i < WAVE; i++) {
            let top = 0;
            const end = Math.floor((i + 1) * data.length / WAVE);
            for (let j = Math.floor(i * data.length / WAVE); j < end; j++) top = Math.max(top, Math.abs(data[j]));
            peaks.push(top);
        }
        const max = Math.max(...peaks, 0.0001);
        player.peaks.set(key, peaks.map((p) => p / max));
    } catch {
        player.peaks.set(key, false); // the browser can't decode it (AIFF in Chrome, for one)
    }
    if (nowPlaying() && pickKey(nowPlaying().root, nowPlaying().path) === key) drawPlayer();
}

// one-shots read in tenths of a second, longer things in minutes
function clock(s, long) {
    if (!isFinite(s)) return "-";
    if (!long) return s.toFixed(1);
    return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}

function drawWave() {
    const item = nowPlaying();
    const wave = document.getElementById("wave");
    if (!item || !wave) return;
    const peaks = player.peaks.get(pickKey(item.root, item.path));
    const done = audio.duration ? Math.floor(audio.currentTime / audio.duration * WAVE) : 0;
    // columns drawn with CSS, like the graphs, so the wave stretches to fit any width
    const heights = peaks || Array(WAVE).fill(0);
    if (wave.childElementCount !== WAVE || wave.dataset.key !== String(peaks && item.path)) {
        wave.dataset.key = String(peaks && item.path);
        wave.replaceChildren(...heights.map((p) => {
            const col = el("i");
            col.style.height = Math.max(6, Math.min(100, p * 100)) + "%";
            return col;
        }));
    }
    [...wave.children].forEach((col, i) => { col.className = i < done ? "done" : ""; });
    const long = audio.duration >= 60;
    document.getElementById("ptime").textContent = `${clock(audio.currentTime, long)}/${clock(audio.duration, long)}${long ? "" : "s"}`;
}

function drawPlayer() {
    const box = document.getElementById("player");
    const item = nowPlaying();
    box.hidden = !item && !picks.size;
    const parts = [];
    if (item) {
        const picked = picks.has(pickKey(item.root, item.path));
        parts.push(
            el("p", { class: "row" }, el("span", { class: "green" }, audio.paused ? "❚❚" : "▶"),
                el("span", { class: "grow", title: item.path }, item.name), el("span", { id: "ptime", class: "dim" })),
            el("p", {
                id: "wave", class: "wave", title: "tap to jump",
                onclick: (e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    if (audio.duration) audio.currentTime = (e.clientX - r.left) / r.width * audio.duration;
                    if (audio.paused) audio.play().catch(() => {});
                },
            }),
            el("p", { class: "controls" },
                el("button", { class: "link", onclick: () => step(-1), "aria-label": "previous" }, "◄◄"),
                el("button", { class: "link", onclick: () => (audio.paused ? audio.play() : audio.pause()) }, audio.paused ? "play" : "stop"),
                el("button", { class: "link", onclick: () => step(1), "aria-label": "next" }, "►►"),
                el("button", { class: "link" + (player.loop ? " on" : ""), onclick: () => { player.loop = audio.loop = !player.loop; drawPlayer(); } }, "loop"),
                el("button", {
                    class: "link" + (player.auto ? " on" : ""), title: "play as you move with ↑ ↓",
                    onclick: () => { player.auto = !player.auto; localStorage.setItem("elu-auto", player.auto ? "on" : "off"); drawPlayer(); },
                }, "auto"),
                el("button", { class: "link" + (picked ? " on" : ""), onclick: () => togglePick(item.root, item.path, item.name) }, picked ? "picked" : "pick"),
                el("button", { class: "link", onclick: () => save(rawUrl(item.root, item.path, true)) }, "save")),
        );
    }
    if (picks.size) {
        parts.push(el("p", { class: "row" },
            el("span", { class: "magenta grow" }, `${picks.size} picked`),
            el("button", { class: "link", onclick: downloadPicks }, "get .zip"),
            el("button", { class: "link", onclick: () => { files.packing = true; location.hash = "420"; drawFiles(); window.scrollTo(0, 0); } }, "share"),
            el("button", { class: "link", onclick: () => { if (confirm("clear your picks?")) { picks.clear(); localStorage.removeItem("elu-picks"); drawPlayer(); drawFiles(); } } }, "clear")));
    }
    box.replaceChildren(...parts);
    drawWave();
}

for (const event of ["play", "pause", "loadedmetadata"]) audio.addEventListener(event, drawPlayer);
audio.addEventListener("timeupdate", drawWave);
audio.addEventListener("error", () => { if (audio.src) notice.textContent = "this browser can't play that file. try save."; });

// space plays and stops; ↑ ↓ (or j k) move through the samples; p picks
document.addEventListener("keydown", (e) => {
    if (!nowPlaying() || e.ctrlKey || e.metaKey || e.altKey) return;
    if (["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)) return;
    const k = e.key;
    if (k === " ") audio.paused ? audio.play() : audio.pause();
    else if (k === "ArrowDown" || k === "j") step(1);
    else if (k === "ArrowUp" || k === "k") step(-1);
    else if (k === "ArrowRight") audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 2);
    else if (k === "ArrowLeft") audio.currentTime = Math.max(0, audio.currentTime - 2);
    else if (k === "p") { const it = nowPlaying(); togglePick(it.root, it.path, it.name); }
    else return;
    e.preventDefault();
});

// One link for all your picks: whoever opens it can play each one, and download one or all.
function packPanel() {
    const name = el("input", { maxlength: 80, value: "beats" });
    const hours = el("select", {}, options(EXPIRY, 168));
    const limit = el("select", {}, options(LIMIT, 0));
    const note = el("input", { maxlength: 200, placeholder: "optional, shows on the page" });
    const result = el("div");
    const items = [...picks.keys()].map((k) => { const [root, path] = k.split("\n"); return { root, path }; });
    const make = async () => {
        try {
            const link = await api("/api/shares", { items, name: name.value, hours: Number(hours.value), max: Number(limit.value), note: note.value });
            result.replaceChildren(
                el("p", { class: "gap green" }, `link ready, ${link.count} file${link.count === 1 ? "" : "s"}:`),
                el("p", { class: "wrap" }, el("a", { href: link.url, target: "_blank", rel: "noopener" }, link.url)),
                el("button", { class: "btn", onclick: () => copyText(link.url, notice) }, "copy link"),
            );
            copyText(link.url, notice);
        } catch (e) { fail(e); }
    };
    return el("div", { class: "panel" },
        el("p", { class: "row" }, el("span", { class: "magenta" }, "share your picks"), el("span", { class: "grow" }), el("span", {}, `${picks.size} file${picks.size === 1 ? "" : "s"}`)),
        el("p", { class: "dim wrap" }, "one link: they can play each one, and download one or all."),
        el("label", { class: "field" }, el("span", {}, "name"), name),
        el("label", { class: "field" }, el("span", {}, "expires"), hours),
        el("label", { class: "field" }, el("span", {}, "limit"), limit),
        el("label", { class: "field" }, el("span", {}, "note"), note),
        el("button", { class: "btn", onclick: make }, "make link"),
        el("button", { class: "btn alt", onclick: () => { files.packing = false; drawFiles(); } }, "close"),
        result);
}

// ---- the file list

let listing = null; // the last folder the PC sent

async function showFiles() {
    const q = new URLSearchParams({ root: files.root || "", path: files.path });
    listing = await api("/api/files?" + q);
    if (listing.root) { files.root = listing.root; files.path = listing.path; }
    drawFiles();
}

async function runSearch(text) {
    files.query = text.trim();
    if (!files.query) { files.results = null; return drawFiles(); }
    notice.textContent = "searching…";
    const d = await api("/api/search?" + new URLSearchParams({ root: files.root, q: files.query }));
    files.results = d.results;
    notice.textContent = d.complete ? `${d.results.length} found.` : `showing the first ${d.results.length}. be more specific for the rest.`;
    drawFiles();
}

function fileRow(entry, path, queue) {
    const audioIndex = queue.findIndex((q) => q.path === path);
    const current = nowPlaying();
    const playing = current && current.root === files.root && current.path === path;
    const picked = picks.has(pickKey(files.root, path));
    const share = () => { files.sharing = files.sharing === path ? null : path; drawFiles(); };
    const open = entry.dir ? () => { files.path = path; files.sharing = null; files.results = null; files.query = ""; showFiles().catch(fail); }
        : audioIndex >= 0 ? () => play(queue, audioIndex) : share;
    const label = entry.dir ? entry.name + "/" : (playing ? "▶ " : "") + entry.name;
    const nodes = [el("p", { class: "file" + (playing ? " playing" : "") },
        el("button", { class: "link name " + (entry.dir ? "yellow" : playing ? "green" : ""), onclick: open, title: path }, label),
        el("span", { class: "size" }, entry.dir ? "" : bytes(entry.size)),
        entry.dir ? null : el("button", {
            class: "link pick" + (picked ? " on" : ""), onclick: () => togglePick(files.root, path, entry.name),
            "aria-label": (picked ? "unpick " : "pick ") + entry.name,
        }, picked ? "●" : "+"),
        el("button", { class: "link", onclick: share, "aria-label": "share or save " + entry.name }, "link"))];
    if (files.results) nodes.push(el("p", { class: "dim crumb" }, path.split("/").slice(0, -1).join("/") || "."));
    if (files.sharing === path) nodes.push(sharePanel(entry, path));
    return nodes;
}

function drawFiles() {
    const d = listing;
    if (!d) return;
    if (!d.roots.length) {
        return fill("files", el("p", { class: "wrap" }, "no shared folders yet. on the PC, add one under \"roots\" in elucidator/config.json."));
    }
    const go = (root, path) => () => {
        Object.assign(files, { root, path, sharing: null, results: null, query: "" });
        showFiles().catch(fail);
    };
    const tabs = d.roots.length < 2 ? null : el("div", { class: "tabs" }, d.roots.map((r) =>
        el("button", { "aria-pressed": String(r === d.root), onclick: go(r, "") }, r)));

    const search = el("input", { class: "big", type: "search", placeholder: `search ${d.root}…`, value: files.query, enterkeyhint: "search" });
    const searchForm = el("form", { class: "searchbar", onsubmit: (e) => { e.preventDefault(); runSearch(search.value).catch(fail); } }, search);

    const parts = d.path ? d.path.split("/") : [];
    const crumbs = files.results
        ? el("p", {}, el("button", { class: "link", onclick: () => { files.results = null; files.query = ""; drawFiles(); } }, "◄ back to " + (d.path || d.root)))
        : el("p", { class: "wrap" },
            el("button", { class: "link", onclick: go(d.root, "") }, d.root),
            parts.map((p, i) => ["/", el("button", { class: "link", onclick: go(d.root, parts.slice(0, i + 1).join("/")) }, p)]));

    // what the player moves through: the audio files on screen, top to bottom
    const shown = files.results
        ? files.results.map((r) => ({ entry: { name: r.name, size: r.size, dir: false }, path: r.path }))
        : d.entries.map((e) => ({ entry: e, path: join(d.path, e.name) }));
    const queue = shown.filter((s) => !s.entry.dir && isAudio(s.entry.name))
        .map((s) => ({ root: d.root, path: s.path, name: s.entry.name, size: s.entry.size }));

    const list = [];
    if (!files.results && parts.length) {
        list.push(el("p", { class: "file" }, el("button", { class: "link name", onclick: go(d.root, parts.slice(0, -1).join("/")) }, "../")));
    }
    for (const s of shown) list.push(...fileRow(s.entry, s.path, queue));
    if (!shown.length) list.push(el("p", { class: "dim" }, files.results ? "nothing matches." : "empty folder. drop files here on the PC."));
    const hint = queue.length ? el("p", { class: "dim hint" }, "tap a sound to hear it. + picks it. ↑↓ space on a keyboard.") : null;
    // keep the same panel while it's open, so playing a sound doesn't wipe what you typed
    if (!files.packing || !picks.size) files.packEl = null;
    else files.packEl ||= packPanel();
    fill("files", files.packEl, tabs, searchForm, crumbs, hint, el("p", { class: "entry" }), list);
    if (files.query && document.activeElement === document.body) search.blur();
}

// ---------- 430 links

async function showLinks() {
    const rows = await api("/api/shares");
    if (!rows.length) {
        return fill("links", el("p", {}, "no links yet. make one from "), el("a", { href: "#420" }, "files"), ".");
    }
    const now = Date.now() / 1000;
    fill("links", rows.map((s) => {
        const status = s.problem ? el("span", { class: "red" }, s.problem)
            : el("span", { class: "green" }, s.expires ? "ends in " + duration(s.expires - now) : "never ends");
        const used = s.max ? `${s.downloads}/${s.max} dl` : `${s.downloads} dl`;
        return el("div", { class: "panel" },
            el("p", { class: "row" }, el("span", { class: "grow " + (s.problem ? "dim" : "") }, s.name + (s.dir ? "/" : "")),
                s.count ? el("span", { class: "magenta" }, `${s.count} files`) : null),
            el("p", { class: "row" }, status, el("span", { class: "dim" }, used)),
            s.note ? el("p", { class: "dim wrap" }, s.note) : null,
            el("p", {},
                s.problem ? null : el("button", { class: "link", onclick: () => copyText(s.url, notice) }, "copy"),
                s.problem ? null : " ",
                el("button", {
                    class: "link red", onclick: async () => {
                        if (!confirm(`delete the link to ${s.name}?`)) return;
                        await api("/api/shares/revoke", { token: s.token }).catch(fail);
                        showLinks().catch(fail);
                    },
                }, "delete")),
        );
    }));
}

// ---------- 440 activity

const KIND = {
    "login": ["logged in", "green"], "login-failed": ["wrong password", "red"], "download": ["downloaded", "cyan"],
    "link-made": ["link made", "yellow"], "invite-made": ["sim invite made", "yellow"],
    "invite-used": ["joined the sim", "cyan"], "invite-revoked": ["sim invite ended", "yellow"], "fetched": ["saved to device", "cyan"], "sim-started": ["sim switched on", "green"], "sim-stopped": ["sim switched off", "red"], "link-revoked": ["link deleted", "yellow"], "logout-all": ["signed all out", "magenta"], "ai-opened": ["opened ai chat", "cyan"], "ai-file": ["ai made a file", "cyan"], "ai-edit": ["ai edit applied", "yellow"], "ai-undo": ["ai edit undone", "yellow"],
    "ai-invite-made": ["ai invite made", "yellow"], "ai-invite-used": ["started ai chat", "cyan"], "ai-invite-revoked": ["ai invite ended", "yellow"],
    "sotd-set": ["posted the sotd", "green"], "sotd-cleared": ["took the sotd down", "yellow"],
    "ai-guests-on": ["ai open to friends", "green"], "ai-guests-off": ["ai paused for friends", "red"],
};

async function showActivity() {
    const items = await api("/api/activity");
    if (!items.length) return fill("activity", el("p", { class: "dim" }, "nothing yet."));
    fill("activity", items.map((a) => {
        const [label, color] = KIND[a.kind] || [a.kind, "white"];
        return el("div", { class: "entry" },
            el("p", { class: "row" }, el("span", { class: "dim" }, stamp(a.t)), el("span", { class: color }, label),
                el("span", { class: "grow dim" }, [a.country, a.ip].filter(Boolean).join(" "))),
            a.name ? el("p", { class: "row" }, el("span", { class: "grow" }, "  " + a.name)) : null);
    }));
}

// ---------- 450 processes

async function showProcs() {
    const p = await api("/api/procs");
    if (!p.cpu.length) return fill("procs", el("p", { class: "dim" }, "measuring… give it a few seconds."));
    const table = (rows, key) => rows.map((r) => el("p", { class: "row" }, el("span", { class: "grow" }, r.name),
        el("span", { class: key === "cpu" ? "green" : "dim" }, (r.cpu.toFixed(1) + "%").padStart(6)),
        el("span", { class: key === "mem" ? "cyan" : "dim" }, bytes(r.mem).padStart(5))));
    fill("procs", el("div", { class: "cols" },
        el("div", {}, el("p", { class: "yellow" }, "busiest"), table(p.cpu, "cpu")),
        el("div", {}, el("p", { class: "yellow" }, "biggest"), table(p.mem, "mem"))));
}

// ---------- 460 the sim

const INVITE_FOR = [["3 hours", 3], ["tonight (12h)", 12], ["1 day", 24], ["1 week", 168]];

function codeBlock(host, code, url) {
    return [
        el("p", {}, "on the headset, go to"),
        el("p", { class: "yellow" }, host),
        el("p", {}, "and type the code:"),
        el("p", { class: "invite-code" }, code),
        el("p", { class: "dim wrap" }, "or the whole address: ", el("a", { href: url, target: "_blank", rel: "noopener" }, url.replace("https://", ""))),
        el("button", { class: "btn", onclick: () => copyText(code.toUpperCase(), notice) }, "copy code"),
        el("button", { class: "btn alt", onclick: () => copyText(url, notice) }, "copy link"),
    ];
}

// the on/off switch, refreshed on its own so typing in the invite form isn't interrupted
let simTimer = null;

async function drawSimState() {
    const box = document.getElementById("simstate");
    if (!box) return;
    const st = await api("/api/sim");
    const act = (action, ask) => async () => {
        if (ask && !confirm(ask)) return;
        notice.textContent = action === "stop" ? "switching off…" : "switching on…";
        try { await api("/api/sim", { action }); notice.textContent = ""; } catch (e) { fail(e); }
        drawSimState().catch(fail);
    };
    const who = st.players.length;
    const stopAsk = who ? `${who} ${who === 1 ? "person is" : "people are"} in the sim. switch it off anyway?` : null;
    const parts = [];
    if (!st.found) {
        parts.push(el("p", { class: "red wrap" }, `can't find the sim at ${st.folder}. clone it there, or set "sim_dir" in config.json.`));
    } else if (st.starting) {
        parts.push(el("p", { class: "row" }, el("span", { class: "yellow blink" }, "◐ starting…")));
    } else if (st.running) {
        parts.push(
            el("p", { class: "row" }, el("span", { class: "green" }, "● ON"),
                st.since ? el("span", { class: "dim" }, "for " + duration(Date.now() / 1000 - st.since)) : null,
                el("span", { class: "grow" }), el("span", {}, `${who} playing`)),
            st.players.map((p) => el("p", { class: "dim" }, "  " + (p.name || "player " + p.id) + (p.playing ? "" : " (menu)"))),
            st.managed
                ? el("p", {},
                    el("button", { class: "btn red", onclick: act("stop", stopAsk) }, "switch off"),
                    el("button", { class: "btn alt", onclick: act("restart", stopAsk) }, "restart"))
                : el("p", { class: "dim wrap" }, "started outside the console (a host.py window?), so stop it there."),
        );
    } else {
        parts.push(
            el("p", { class: "row" }, el("span", { class: "red" }, "○ OFF"), el("span", { class: "dim" }, "nobody can get in")),
            el("p", {}, el("button", { class: "btn", onclick: act("start") }, "switch on")),
        );
    }
    box.replaceChildren(...parts.flat());
}

function watchSim() {
    clearInterval(simTimer);
    simTimer = setInterval(() => {
        if (!onScreen("460")) return clearInterval(simTimer);
        if (!document.hidden) drawSimState().catch(() => {});
    }, 4000);
}

async function showSim() {
    const d = await api("/api/invites");
    const hours = el("select", {}, options(INVITE_FOR, 12));
    const note = el("input", { maxlength: 100, placeholder: "who it's for" });
    const result = el("div");
    const make = async () => {
        try {
            const inv = await api("/api/invites", { hours: Number(hours.value), note: note.value });
            result.replaceChildren(el("p", { class: "gap green" }, "invite ready."), codeBlock(inv.host, inv.code, inv.url));
            copyText(inv.code.toUpperCase(), notice);
        } catch (e) { fail(e); }
    };
    const now = Date.now() / 1000;
    const list = d.invites.map((i) => el("div", { class: "panel" },
        el("p", { class: "row" }, el("span", { class: "grow " + (i.live ? "" : "dim") }, i.note || "sim invite"),
            el("span", { class: i.live ? "green" : "dim" }, i.code.toUpperCase())),
        el("p", { class: "row" },
            i.live ? el("span", { class: "green" }, "ends in " + duration(i.expires - now)) : el("span", { class: "red" }, "ended"),
            el("span", { class: "dim" }, `opened ${i.uses}×`)),
        el("p", {},
            i.live ? el("button", { class: "link", onclick: () => copyText(i.code.toUpperCase(), notice) }, "copy code") : null,
            i.live ? " " : null,
            i.live ? el("button", { class: "link", onclick: () => copyText(i.url, notice) }, "copy link") : null,
            i.live ? " " : null,
            el("button", {
                class: "link red", onclick: async () => {
                    if (i.live && !confirm(`end the invite for ${i.note || "this friend"}? they'll be locked out.`)) return;
                    await api("/api/invites/revoke", { token: i.token }).catch(fail);
                    showSim().catch(fail);
                },
            }, i.live ? "end now" : "remove"))));
    fill("sim",
        d.sim_linked ? null : el("p", { class: "red wrap" },
            "can't find the sim's codes on the PC, so the sim will still ask for its own code. " +
            "start the sim once, and check \"sim_dir\" in config.json points at the-simulation folder."),

        el("p", { class: "yellow" }, "power"),
        el("div", { id: "simstate" }, el("p", { class: "dim" }, "checking…")),

        el("p", { class: "gap yellow" }, "your laptop console"),
        el("p", { class: "dim wrap" }, "spawn things, run events and watch the players from outside the headset. only you can open it."),
        el("p", {}, el("a", { class: "btn", href: "/play-pass", target: "_blank", rel: "noopener" }, "open the sim console")),

        el("p", { class: "gap yellow" }, "invite a friend into VR"),
        el("p", { class: "dim wrap" }, "an invite opens the VR game and nothing else: no sim console, no stats, no files."),
        el("label", { class: "field" }, el("span", {}, "lasts"), hours),
        el("label", { class: "field" }, el("span", {}, "for"), note),
        el("button", { class: "btn", onclick: make }, "make invite"),
        result,
        d.invites.length ? el("p", { class: "gap yellow" }, "invites") : null,
        list);
    drawSimState().catch(fail);
    watchSim();
}

// ---------- 480 ai invites

const AI_INVITE_FOR = [["1 day", 24], ["1 week", 168], ["1 month", 720], ["until I end it", 0]];

async function showAiInvites() {
    const d = await api("/api/ai-invites");
    const hours = el("select", {}, options(AI_INVITE_FOR, 168));
    const note = el("input", { maxlength: 100, placeholder: "who it's for" });
    const result = el("div");
    const make = async () => {
        try {
            const inv = await api("/api/ai-invites", { hours: Number(hours.value), note: note.value });
            await showAiInvites();
            $("ai-invite-new").replaceChildren(
                el("p", { class: "gap green" }, "invite ready. send the link, or the code to type at ai.donald.cool:"),
                el("p", { class: "invite-code" }, inv.code),
                el("p", { class: "yellow wrap" }, inv.url),
                el("button", { class: "btn", onclick: () => copyText(inv.url, notice) }, "copy link"),
                el("button", { class: "btn alt", onclick: () => copyText(inv.code, notice) }, "copy code"));
            copyText(inv.url, notice);
        } catch (e) { fail(e); }
    };
    result.id = "ai-invite-new";
    const power = async () => {
        try {
            await api("/api/ai-guests", { on: !d.on });
            await showAiInvites();
        } catch (e) { fail(e); }
    };
    const now = Date.now() / 1000;
    const list = d.invites.map((i) => el("div", { class: "panel" },
        el("p", { class: "row" }, el("span", { class: "grow " + (i.live ? "" : "dim") }, i.note || "ai invite"),
            el("span", { class: i.live ? "green" : "dim" }, i.code)),
        el("p", { class: "row" },
            !i.live ? el("span", { class: "red" }, "ended")
                : el("span", { class: "green" }, i.expires ? "ends in " + duration(i.expires - now) : "never ends"),
            el("span", { class: "dim" }, i.uses ? `${i.uses} message${i.uses === 1 ? "" : "s"}, last ${stamp(i.last)}` : "not used yet")),
        el("p", {},
            i.live ? el("button", { class: "link", onclick: () => copyText(i.code, notice) }, "copy code") : null,
            i.live ? " " : null,
            i.live ? el("button", { class: "link", onclick: () => copyText(i.url, notice) }, "copy link") : null,
            i.live ? " " : null,
            el("button", {
                class: "link red", onclick: async () => {
                    if (i.live && !confirm(`end the invite for ${i.note || "this friend"}? they'll be locked out.`)) return;
                    await api("/api/ai-invites/revoke", { token: i.token }).catch(fail);
                    showAiInvites().catch(fail);
                },
            }, i.live ? "end now" : "remove"))));
    fill("aiinvites",
        el("p", { class: "row" }, d.on ? el("span", { class: "green" }, "● OPEN") : el("span", { class: "red" }, "○ PAUSED"),
            el("span", { class: "dim" }, d.on ? "invited friends can chat" : "friends can't chat, their invites are kept")),
        el("button", { class: "btn " + (d.on ? "red" : ""), onclick: power }, d.on ? "pause friends" : "let friends chat"),
        el("p", { class: "gap yellow" }, "invite a friend to the ai chat"),
        el("p", { class: "dim wrap" }, "an invite opens the chat and nothing else: no console, no stats, no files. " +
            "make one per friend, since anyone who has it can use it."),
        el("label", { class: "field" }, el("span", {}, "lasts"), hours),
        el("label", { class: "field" }, el("span", {}, "for"), note),
        el("button", { class: "btn", onclick: make }, "make invite"),
        result,
        d.invites.length ? el("p", { class: "gap yellow" }, "invites") : null,
        list);
}

// ---------- 485 song of the day

async function showSotd() {
    const d = await api("/api/sotd");
    const link = el("input", { placeholder: "spotify song link", "aria-label": "spotify song link", autocomplete: "off", spellcheck: "false" });
    const post = async (text, done) => {
        try {
            await api("/api/sotd", { link: text });
            await showSotd();
            notice.textContent = done;
        } catch (e) { fail(e); }
    };
    const save = (e) => {
        e.preventDefault();
        if (!link.value.trim()) return void (notice.textContent = "paste a spotify song link first.");
        post(link.value, "posted. it's on donald.cool within a minute.");
    };
    fill("sotd",
        d.track ? el("p", { class: "green" }, "on donald.cool now:") : el("p", { class: "yellow" }, "no song posted today."),
        d.track ? el("iframe", {
            class: "embed", title: "song of the day on spotify", height: 152, allow: "autoplay; encrypted-media",
            src: `https://open.spotify.com/embed/track/${d.track}?utm_source=generator&theme=0`,
        }) : null,
        el("p", { class: "dim" }, `resets at 00:00, in ${duration(d.resets_in)}`),
        el("form", { class: "gap", onsubmit: save },
            el("label", { class: "field" }, el("span", {}, "link"), link),
            el("button", { class: "btn" }, d.track ? "change song" : "post song"),
            d.track ? el("button", { class: "btn red", type: "button", onclick: () => post("", "taken down.") }, "take it down") : null),
        el("p", { class: "dim wrap hint" }, "in spotify: share > copy song link."));
}

// ---------- pages

const PAGES = {
    400: [showSystem, 2000], 410: [showStorage, 30000], 420: [showFiles, 0], 430: [showLinks, 0],
    440: [showActivity, 15000], 450: [showProcs, 3000], 460: [showSim, 0], 480: [showAiInvites, 0], 485: [showSotd, 0], 490: [null, 0],
};

// On a wide screen page 400 is the console view: all of these at once, each in its own panel.
const OVERVIEW = ["400", "410", "420", "430", "440", "450", "460", "480"];

function onScreen(number) {
    return current === number || (current === "400" && wide.matches && OVERVIEW.includes(number));
}

function open(number) {
    if (number === "470") return void (location.href = "/ai-pass");  // the chat page lives on ai.donald.cool
    if (number === "100") return void (location.href = "https://donald.cool");
    if (!PAGES[number]) {
        notice.textContent = `page ${number} not found. try 400.`;
        pageInput.value = current;
        return;
    }
    current = number;
    pageInput.value = number;
    notice.textContent = "";
    document.body.classList.toggle("overview", number === "400" && wide.matches);
    for (const s of sections) s.hidden = !onScreen(s.dataset.page);
    for (const a of document.querySelectorAll(".side a")) {
        if (a.dataset.page === number) a.setAttribute("aria-current", "page");
        else a.removeAttribute("aria-current");
    }
    window.scrollTo(0, 0);
    pulseLoop();
    for (const t of timers.values()) clearTimeout(t);
    timers.clear();
    for (const page of Object.keys(PAGES)) if (onScreen(page)) refresh(page);
}

// Draw a page now, and again every so often while it's on screen. A tab in the background waits.
async function refresh(page) {
    const [show, every] = PAGES[page];
    if (!show) return;
    const mine = {}; // if the page is opened again while this is loading, the newer one takes over
    timers.set(page, mine);
    try { await show(); } catch (e) { fail(e); }
    const again = () => {
        if (document.hidden) timers.set(page, setTimeout(again, every));
        else refresh(page);
    };
    if (every && timers.get(page) === mine) timers.set(page, setTimeout(again, every));
}

function fromHash() {
    open(location.hash.slice(1) || "400");
}

pageInput.addEventListener("focus", () => pageInput.select());
pageInput.addEventListener("blur", () => { pageInput.value = current; });
pageInput.addEventListener("input", () => {
    pageInput.value = pageInput.value.replace(/\D/g, "");
    if (pageInput.value.length === 3) {
        location.hash = pageInput.value;
        pageInput.blur();
    }
});
document.addEventListener("keydown", (e) => {
    if (["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Escape" && current !== "400") location.hash = "400";
    if (!/^[0-9]$/.test(e.key)) return;
    e.preventDefault();
    pageInput.focus();
    pageInput.value = e.key;
});
window.addEventListener("hashchange", fromHash);
wide.addEventListener("change", () => (current === "400" ? open("400") : pulseLoop()));

$("logout").addEventListener("click", async () => {
    await api("/api/logout", {}).catch(() => {});
    location.href = "/login";
});
$("logout-all").addEventListener("click", async () => {
    if (!confirm("sign out every browser, this one included?")) return;
    await api("/api/logout-all", {}).catch(() => {});
    location.href = "/login";
});

startClock();
api("/api/me").then((m) => { me = m; }).catch(() => {});
fromHash();
