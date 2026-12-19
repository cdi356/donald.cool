"use strict";

const box = document.getElementById("share");
const token = location.pathname.split("/")[2] || "";
const base = `/s/${encodeURIComponent(token)}`;
const audio = new Audio();
let playing = null; // index of the track playing, if any

const WHY = {
    "expired": "this link has expired.",
    "used up": "this link has been used up.",
    "file gone": "the file isn't there any more.",
    "no such link": "this link doesn't exist.",
};

function clock(s) {
    return isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}` : "-:--";
}

// a teletext progress bar under the track that's playing; tap it to jump
function progress() {
    const bar = document.querySelector(".track.playing + .seek");
    if (!bar) return;
    const width = 24;
    const done = audio.duration ? Math.round(audio.currentTime / audio.duration * width) : 0;
    bar.replaceChildren(
        el("span", { class: "yellow" }, "█".repeat(done)),
        el("span", { class: "dim" }, "░".repeat(width - done)),
        ` ${clock(audio.currentTime)}/${clock(audio.duration)}`);
}

function toggle(i, rows) {
    if (playing === i && !audio.paused) {
        audio.pause();
    } else {
        if (playing !== i) audio.src = `${base}/t/${i}`;
        playing = i;
        audio.play().catch(() => {});
    }
    draw(rows);
}

function draw(rows) {
    for (const r of rows) {
        const on = playing === r.track.i;
        r.row.classList.toggle("playing", on);
        if (r.track.audio) r.button.textContent = on && !audio.paused ? "❚❚" : "▶";
        r.seek.hidden = !on;
    }
    progress();
}

function trackList(tracks) {
    const rows = [];
    const nodes = [];
    for (const t of tracks) {
        const button = t.audio ? el("button", { class: "link play", "aria-label": "play " + t.name }, "▶") : el("span", { class: "dim play" }, "·");
        const row = el("p", { class: "file track" },
            button,
            el("span", { class: "name", title: t.name }, t.name),
            el("span", { class: "size" }, bytes(t.size)),
            el("a", { href: `${base}/t/${t.i}/dl`, download: "", "aria-label": "download " + t.name }, "↓"));
        const seek = el("p", {
            class: "seek", hidden: true, onclick: (e) => {
                const [played, rest] = e.currentTarget.querySelectorAll("span");
                if (!audio.duration || !played) return;
                const left = played.getBoundingClientRect().left;
                const width = played.offsetWidth + rest.offsetWidth;
                audio.currentTime = Math.max(0, Math.min(1, (e.clientX - left) / width)) * audio.duration;
            },
        });
        const entry = { track: t, row, button, seek };
        if (t.audio) button.addEventListener("click", () => toggle(t.i, rows));
        rows.push(entry);
        nodes.push(row, seek);
    }
    for (const event of ["play", "pause", "ended"]) audio.addEventListener(event, () => draw(rows));
    audio.addEventListener("timeupdate", progress);
    return nodes;
}

async function load() {
    let r;
    try {
        r = await fetch(`/api/s/${encodeURIComponent(token)}`, { cache: "no-store" });
    } catch {
        box.replaceChildren(el("p", { class: "red" }, "the PC isn't answering. try again later."));
        return;
    }
    const s = await r.json().catch(() => ({}));
    if (!r.ok) {
        box.replaceChildren(el("p", { class: "red" }, WHY[s.error] || "this link doesn't work."),
            el("p", { class: "gap dim" }, "ask whoever sent it for a new one."));
        return;
    }
    const left = [];
    if (s.expires) left.push("ends in " + duration(s.expires - Date.now() / 1000));
    if (s.left != null) left.push(`${s.left} download${s.left === 1 ? "" : "s"} left`);

    const parts = [el("p", { class: "yellow wrap" }, s.name + (s.dir ? "/" : ""))];
    if (s.tracks) {
        parts.push(el("p", {}, `${s.tracks.length} file${s.tracks.length === 1 ? "" : "s"}, ${bytes(s.size)}`));
        if (s.note) parts.push(el("p", { class: "cyan wrap gap" }, s.note));
        parts.push(el("p", { class: "gap" }), ...trackList(s.tracks));
        parts.push(el("p", { class: "gap" }, el("a", { class: "btn", href: `${base}/dl` }, "download all (.zip)")));
    } else {
        parts.push(el("p", {}, s.dir ? "a folder, sent as a .zip" : bytes(s.size)));
        if (s.note) parts.push(el("p", { class: "cyan wrap gap" }, s.note));
        if (s.audio) parts.push(el("p", { class: "gap" }), ...trackList([{ i: 0, name: s.name, size: s.size, audio: true }]));
        parts.push(el("p", { class: "gap" }, el("a", { class: "btn", href: `${base}/dl` }, "download")));
    }
    if (left.length) parts.push(el("p", { class: "dim" }, left.join(", ")));
    parts.push(el("p", { class: "gap dim wrap" }, `sent from ${s.from.toLowerCase()}, donald's PC.`));
    box.replaceChildren(...parts);
}

startClock();
load();
