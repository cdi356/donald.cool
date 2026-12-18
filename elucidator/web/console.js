"use strict";
// The console: one page per teletext number, picked by the URL's #hash.

const notice = document.getElementById("notice");
const pageInput = document.getElementById("page");
const sections = [...document.querySelectorAll("main > section")];
const $ = (id) => document.getElementById(id);
let me = { roots: [], public_url: "" };
let current = "400";
let timer = null;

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

function bar(pct, width = 15) {
    const p = Math.max(0, Math.min(100, pct || 0));
    const full = Math.round(p / 100 * width);
    return el("span", { class: "bar " + level(p) }, "█".repeat(full), el("span", { class: "dim" }, "░".repeat(width - full)));
}

const SPARK = "▁▂▃▄▅▆▇█";

// Squeeze a series into `width` characters, keeping each slice's peak.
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
    return el("span", { class: "spark" }, values.map((v) => SPARK[Math.min(7, Math.round(v / top * 7))]).join(""));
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
    const lines = [
        el("p", { class: "cyan" }, s.os),
        el("p", { class: "row" }, el("span", { class: "grow" }, s.cpu_name)),
        el("p", { class: "dim" }, `${s.cores} cores, ${s.threads} threads${s.freq ? ", " + (s.freq / 1000).toFixed(2) + " GHz" : ""}`),
        el("p", { class: "gap" }),
        row("CPU", bar(s.cpu), ` ${Math.round(s.cpu)}%`),
        row("", spark(col(1), 34, 100)),
        row("core", el("span", { class: "spark" }, s.per_core.slice(0, 34).map((c) => SPARK[Math.min(7, Math.round(c / 100 * 7))]).join(""))),
        row("RAM", bar(s.mem.pct), ` ${bytes(s.mem.used)}/${bytes(s.mem.total)}`),
        row("", spark(col(2), 34, 100)),
    ];
    for (const g of s.gpus || []) {
        lines.push(
            row("GPU", el("span", { class: "grow" }, g.name)),
            row("", bar(g.util), ` ${g.util ?? "?"}%`),
            row("", el("span", { class: g.temp >= 80 ? "red" : "white" }, `${g.temp ?? "?"}°C`),
                `vram ${bytes((g.mem_used || 0) * 1048576)}/${bytes((g.mem_total || 0) * 1048576)}`,
                g.power != null ? `${Math.round(g.power)}W` : ""),
        );
    }
    lines.push(
        row("NET", el("span", { class: "green" }, "↓" + rate(s.rx)), el("span", { class: "magenta" }, "↑" + rate(s.tx))),
        row("", spark(h.map((x) => (x[3] || 0) + (x[4] || 0)))),
    );
    if (s.dr != null) lines.push(row("DISK", `read ${rate(s.dr)}`, `write ${rate(s.dw)}`));
    fill("system", lines);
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

// ---------- 420 files

const files = { root: null, path: "", sharing: null };

const EXPIRY = [["1 hour", 1], ["1 day", 24], ["3 days", 72], ["1 week", 168], ["30 days", 720], ["never", 0]];
const LIMIT = [["no limit", 0], ["1 download", 1], ["3 downloads", 3], ["10 downloads", 10]];

function options(list, chosen) {
    return list.map(([label, value]) => el("option", { value, selected: value === chosen }, label));
}

function sharePanel(entry) {
    const hours = el("select", {}, options(EXPIRY, 72));
    const limit = el("select", {}, options(LIMIT, 0));
    const note = el("input", { maxlength: 200, placeholder: "optional" });
    const result = el("div");
    const make = async () => {
        try {
            const link = await api("/api/shares", {
                root: files.root, path: [files.path, entry.name].filter(Boolean).join("/"),
                hours: Number(hours.value), max: Number(limit.value), note: note.value,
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
        el("label", { class: "field" }, el("span", {}, "expires"), hours),
        el("label", { class: "field" }, el("span", {}, "limit"), limit),
        el("label", { class: "field" }, el("span", {}, "note"), note),
        el("button", { class: "btn", onclick: make }, "make link"),
        el("button", { class: "btn alt", onclick: () => { files.sharing = null; showFiles(); } }, "close"),
        result,
    );
}

async function showFiles() {
    const q = new URLSearchParams({ root: files.root || "", path: files.path });
    const d = await api("/api/files?" + q);
    if (!d.roots.length) {
        return fill("files", el("p", { class: "wrap" }, "no shared folders yet. on the PC, add one under \"roots\" in elucidator/config.json."));
    }
    files.root = d.root;
    files.path = d.path;
    const go = (root, path) => () => { files.root = root; files.path = path; files.sharing = null; showFiles().catch(fail); };

    const tabs = d.roots.length < 2 ? null : el("div", { class: "tabs" }, d.roots.map((r) =>
        el("button", { "aria-pressed": String(r === d.root), onclick: go(r, "") }, r)));

    const parts = d.path ? d.path.split("/") : [];
    const crumbs = el("p", { class: "wrap" },
        el("button", { class: "link", onclick: go(d.root, "") }, d.root),
        parts.map((p, i) => ["/", el("button", { class: "link", onclick: go(d.root, parts.slice(0, i + 1).join("/")) }, p)]));

    const list = [];
    if (parts.length) list.push(el("p", { class: "file" }, el("button", { class: "link name", onclick: go(d.root, parts.slice(0, -1).join("/")) }, "../")));
    for (const e of d.entries) {
        const open = e.dir ? go(d.root, [d.path, e.name].filter(Boolean).join("/")) : () => { files.sharing = e.name; showFiles().catch(fail); };
        list.push(el("p", { class: "file" },
            el("button", { class: "link name " + (e.dir ? "yellow" : ""), onclick: open, title: e.name }, e.name + (e.dir ? "/" : "")),
            el("span", { class: "size" }, e.dir ? "" : bytes(e.size)),
            el("button", { class: "link", onclick: () => { files.sharing = e.name; showFiles().catch(fail); }, "aria-label": "share " + e.name }, "link")));
        if (files.sharing === e.name) list.push(sharePanel(e));
    }
    if (!d.entries.length) list.push(el("p", { class: "dim" }, "empty folder. drop files here on the PC."));
    fill("files", tabs, crumbs, el("p", { class: "gap" }), list);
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
            el("p", { class: "row" }, el("span", { class: "grow " + (s.problem ? "dim" : "") }, s.name + (s.dir ? "/" : ""))),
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
    "link-made": ["link made", "yellow"], "link-revoked": ["link deleted", "yellow"], "logout-all": ["signed all out", "magenta"],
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
    fill("procs", el("p", { class: "yellow" }, "busiest"), table(p.cpu, "cpu"),
        el("p", { class: "yellow gap" }, "biggest"), table(p.mem, "mem"));
}

// ---------- pages

const PAGES = {
    400: [showSystem, 2000], 410: [showStorage, 30000], 420: [showFiles, 0], 430: [showLinks, 0],
    440: [showActivity, 15000], 450: [showProcs, 3000], 490: [null, 0],
};

function open(number) {
    if (!PAGES[number]) {
        notice.textContent = `page ${number} not found. try 400.`;
        pageInput.value = current;
        return;
    }
    current = number;
    pageInput.value = number;
    notice.textContent = "";
    for (const s of sections) s.hidden = s.dataset.page !== number;
    clearTimeout(timer);
    const [show, every] = PAGES[number];
    if (!show) return;
    const loop = async () => {
        try { await show(); } catch (e) { fail(e); }
        if (every && current === number) timer = setTimeout(loop, document.hidden ? every * 5 : every);
    };
    loop();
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
    if (e.target !== document.body || e.ctrlKey || e.metaKey || e.altKey || !/^[0-9]$/.test(e.key)) return;
    e.preventDefault();
    pageInput.focus();
    pageInput.value = e.key;
});
window.addEventListener("hashchange", fromHash);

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
