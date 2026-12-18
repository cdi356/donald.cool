"use strict";

const box = document.getElementById("share");
const token = location.pathname.split("/")[2] || "";

const WHY = {
    "expired": "this link has expired.",
    "used up": "this link has been used up.",
    "file gone": "the file isn't there any more.",
    "no such link": "this link doesn't exist.",
};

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
    box.replaceChildren(...[
        el("p", { class: "yellow wrap" }, s.name + (s.dir ? "/" : "")),
        el("p", {}, s.dir ? "a folder, sent as a .zip" : bytes(s.size)),
        s.note ? el("p", { class: "cyan wrap gap" }, s.note) : null,
        el("p", { class: "gap" }, el("a", { class: "btn", href: `/s/${encodeURIComponent(token)}/dl` }, "download")),
        left.length ? el("p", { class: "dim" }, left.join(", ")) : null,
        el("p", { class: "gap dim wrap" }, `sent from ${s.from.toLowerCase()}, donald's PC.`),
    ].filter(Boolean));
}

startClock();
load();
