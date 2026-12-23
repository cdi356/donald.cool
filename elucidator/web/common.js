"use strict";
// Helpers shared by the console, login and share pages.

// Build elements without innerHTML, so file names can never inject markup.
function el(tag, props, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
        if (v == null || v === false) continue;
        if (k === "class") node.className = v;
        else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
        else node.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat(Infinity)) {
        if (kid != null && kid !== false) node.append(kid instanceof Node ? kid : String(kid));
    }
    return node;
}

function bytes(n) {
    if (n == null) return "?";
    const units = ["B", "K", "M", "G", "T"];
    let i = 0;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    return (n >= 10 || i === 0 ? Math.round(n) : n.toFixed(1)) + units[i];
}

function duration(s) {
    s = Math.max(0, Math.round(s));
    const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
    if (d) return `${d}d ${String(h).padStart(2, "0")}h`;
    if (h) return `${h}h ${String(m).padStart(2, "0")}m`;
    return m ? `${m}m` : `${s}s`;
}

function stamp(t) {
    const d = new Date(t * 1000);
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// always Donald's time, like donald.cool: EST, or EDT in summer
const eastern = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short",
});

function startClock() {
    const clock = document.getElementById("clock");
    const tick = () => { clock.textContent = eastern.format(new Date()); };
    tick();
    setInterval(tick, 1000);
}

async function copyText(text, notice) {
    try {
        await navigator.clipboard.writeText(text);
        notice.textContent = "copied.";
    } catch {
        notice.textContent = "couldn't copy. hold on the link to copy it.";
    }
}
