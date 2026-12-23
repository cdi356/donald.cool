// The front page's live board: Elucidator's stats, read from pc.donald.cool every few seconds.
// The PC only shares hardware and load here. Drive names, files and programs stay behind the console password.
"use strict";

const PULSE = "https://pc.donald.cool/api/pulse";
const live = document.getElementById("live");
const board = document.getElementById("board");
const headlines = document.getElementById("headlines");
const simNote = document.getElementById("sim-note");
const simHint = simNote.textContent;
let failures = 0;

function el(tag, cls, ...kids) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    n.append(...kids.flat().filter((k) => k != null && k !== false && k !== ""));
    return n;
}

function bytes(n) {
    if (n == null) return "?";
    const units = ["B", "K", "M", "G", "T"];
    let i = 0;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    return (n >= 10 || i === 0 ? Math.round(n) : n.toFixed(1)) + units[i];
}

function since(s) {
    const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
    return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

const level = (p) => (p >= 90 ? "red" : p >= 70 ? "yellow" : "green");

// Bars and graphs are drawn with CSS, not block characters: fonts like
// Consolas don't have those characters, and the fallback glyphs are wider
// than 1ch, which pushed the graphs off the side of the page.
function bar(pct, width = 15) {
    const p = Math.max(0, Math.min(100, pct || 0));
    const out = el("span", "gbar " + level(p));
    out.style.width = width + "ch";
    const fill = el("span", "fill");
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
            out.push(Math.max(...values.slice(Math.floor(i * values.length / width), Math.floor((i + 1) * values.length / width))));
        }
        values = out;
    }
    const top = max ?? Math.max(...values, 1);
    return el("span", "graph", values.map((v) => {
        const col = el("i");
        col.style.height = Math.max(4, Math.min(100, v / top * 100)) + "%";
        return col;
    }));
}

const row = (label, ...rest) => el("p", "row", el("span", "k", label),
    rest.filter((x) => x != null && x !== "").map((x) => (x instanceof Node ? x : el("span", "", x))));

// ---- headlines, written from the numbers like a teletext news index

function writeHeadlines(p) {
    const lines = [];
    const days = Math.floor((p.uptime || 0) / 86400);
    if (days >= 2) lines.push(`up ${days} days straight`);
    else if ((p.uptime || 0) < 1800) lines.push(`freshly booted: up ${since(p.uptime || 0)}`);
    else lines.push(`up ${since(p.uptime)} and counting`);

    const gpu = (p.gpus || [])[0];
    const cpu = Math.round(p.cpu || 0);
    if (gpu && gpu.util >= 60) lines.push(`gpu at ${Math.round(gpu.util)}%: something's being played or rendered`);
    else if (cpu >= 85) lines.push(`cpu flat out at ${cpu}%`);
    else if (cpu >= 50) lines.push(`cpu working hard at ${cpu}%`);
    else if (cpu >= 15) lines.push(`cpu ticking over at ${cpu}%`);
    else lines.push(`cpu napping at ${cpu}%`);

    if (gpu && gpu.temp != null) {
        const t = Math.round(gpu.temp);
        lines.push(t >= 80 ? `gpu running hot: ${t}°c` : t >= 60 ? `gpu warm at ${t}°c` : `gpu cool at ${t}°c`);
    }

    const down = p.rx || 0, up = p.tx || 0;
    const full = (p.drives || []).filter((d) => d.pct >= 90).sort((a, b) => b.pct - a.pct)[0];
    if (down > 5 * 1048576) lines.push(`downloading at ${bytes(down)}/s`);
    else if (up > 2 * 1048576) lines.push(`sending files at ${bytes(up)}/s`);
    else if (full) lines.push(`${full.mount.replace(/\\$/, "")} nearly full: ${Math.round(full.pct)}%`);
    else if (p.drives && p.drives.length) {
        lines.push(`${bytes(p.drives.reduce((n, d) => n + d.total - d.used, 0))} of storage free`);
    } else if (p.mem >= 80) lines.push(`memory tight at ${Math.round(p.mem)}%`);

    headlines.replaceChildren(...lines.slice(0, 4).map((t) => el("li", "", t)));
}

// ---- the board

function draw(p) {
    const h = p.history || [];
    const col = (i) => h.map((x) => x[i]);
    // each group is a block: one under the other on a phone, side by side on a wide screen
    const groups = [[
        el("p", "cyan", p.os || ""),
        el("p", "row", el("span", "grow", p.cpu_name || "")),
        p.cores ? el("p", "dim", `${p.cores} cores, ${p.threads} threads${p.freq ? `, ${(p.freq / 1000).toFixed(2)} GHz` : ""}`) : null,
    ], [
        row("CPU", bar(p.cpu), `${Math.round(p.cpu || 0)}%`),
        h.length ? row("", spark(col(1), 34, 100)) : null,
        p.per_core && p.per_core.length ? row("core", spark(p.per_core, 64, 100)) : null,
        row("RAM", bar(p.mem), p.mem_total ? `${bytes(p.mem_used)}/${bytes(p.mem_total)}` : `${Math.round(p.mem || 0)}%`),
        h.length ? row("", spark(col(2), 34, 100)) : null,
    ]];
    const more = [];
    for (const g of p.gpus || []) {
        more.push(el("div", more.length ? "gap" : "",
            row("GPU", el("span", "grow", g.name)),
            row("", bar(g.util), `${g.util ?? "?"}%`, el("span", g.temp >= 80 ? "red" : "white", `${g.temp ?? "?"}°C`)),
            row("", el("span", "dim", `vram ${bytes((g.mem_used || 0) * 1048576)}/${bytes((g.mem_total || 0) * 1048576)}`),
                g.power != null ? el("span", "dim", `${Math.round(g.power)}W`) : null)));
    }
    if (p.rx != null) {
        more.push(el("div", more.length ? "gap" : "",
            row("NET", el("span", "green", "↓" + bytes(p.rx) + "/s"), el("span", "magenta", "↑" + bytes(p.tx) + "/s")),
            h.length ? row("", spark(h.map((x) => (x[3] || 0) + (x[4] || 0)))) : null));
    }
    if (more.length) groups.push(more);
    if (p.drives && p.drives.length) {
        groups.push(p.drives.map((d) =>
            row(d.mount.replace(/\\$/, "").slice(0, 4), bar(d.pct, 15), `${Math.round(d.pct)}% of ${bytes(d.total)}`)));
    }
    board.className = "board";
    board.replaceChildren(...groups.map((g) => el("div", "group", g)));
}

function offline() {
    live.textContent = "offline";
    live.className = "red";
    simNote.textContent = "elucidator isn't answering, so the sim may be off too.";
    headlines.replaceChildren(
        el("li", "", "elucidator is asleep, off, or busy"),
        el("li", "", "the board fills in when it's back"),
    );
    board.className = "board off";
    if (!board.childElementCount) {
        board.replaceChildren(row("CPU", bar(0), "--"), row("RAM", bar(0), "--"), row("GPU", bar(0), "--"), row("NET", "--"));
    }
}

async function tune() {
    try {
        const r = await fetch(PULSE, { cache: "no-store", signal: AbortSignal.timeout(6000) });
        if (!r.ok) throw new Error(r.status);
        const p = await r.json();
        failures = 0;
        live.textContent = "● live";
        live.className = "green blink";
        simNote.textContent = simHint;
        writeHeadlines(p);
        draw(p);
    } catch {
        // one missed beat isn't news; two in a row is
        if (++failures >= 2 || !board.childElementCount) offline();
    }
    setTimeout(tune, document.hidden ? 30000 : 3000);
}

tune();
