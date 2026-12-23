"use strict";
// Turns an attached file into text the model can read: text and code, PDF and Word (.docx). It all happens in this
// browser, so a file someone sends you is never opened on the PC. Long files go in part: you choose which lines or pages.

const MAX_FILE = 40 * 1024 * 1024, MAX_TEXT = 4 * 1024 * 1024;

async function readDoc(file) {
    if (file.size > MAX_FILE) throw new Error(`${file.name} is over ${bytes(MAX_FILE)}.`);
    if (/\.pdf$/i.test(file.name) || file.type === "application/pdf") return readPdf(file);
    if (/\.docx$/i.test(file.name)) return asLines(file.name, file.size, await readWord(file));
    let text = null;
    if (file.size <= MAX_TEXT) {
        try { text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()); } catch { /* not text */ }
    }
    if (file.size > MAX_TEXT) throw new Error(`${file.name} is over ${bytes(MAX_TEXT)}. send a smaller piece of it.`);
    if (text == null || text.slice(0, 4096).includes("\0")) {
        throw new Error(`can't read ${file.name}. text, code, pictures, PDF and Word (.docx) files work.` + (/\.doc$/i.test(file.name) ? " save it as .docx first." : ""));
    }
    return asLines(file.name, file.size, text);
}

function asLines(name, size, text) {
    return { kind: "file", name, size, units: text.replace(/\r\n/g, "\n").split("\n"), unit: "line" };
}

let pdfjs = null;
async function readPdf(file) {
    try {
        pdfjs ??= await import("/__elu/static/pdf.min.mjs");
        pdfjs.GlobalWorkerOptions.workerSrc = "/__elu/static/pdf.worker.min.mjs";
    } catch {
        pdfjs = null;
        throw new Error("couldn't load the PDF reader. try again.");
    }
    const task = pdfjs.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false, useWasm: false, disableFontFace: true });
    let doc;
    try {
        doc = await task.promise;
    } catch (e) {
        throw new Error(e?.name === "PasswordException" ? `${file.name} has a password. save a copy without one first.` : `couldn't open ${file.name}. it may be damaged.`);
    }
    const pages = [];
    try {
        for (let n = 1; n <= Math.min(doc.numPages, 500); n++) {
            const { items } = await (await doc.getPage(n)).getTextContent();
            pages.push(`[page ${n}]\n` + items.map((i) => i.str + (i.hasEOL ? "\n" : "")).join("").trim());
        }
    } finally {
        task.destroy();
    }
    if (!pages.some((p) => p.replace(/^\[page \d+\]\s*/, "").length > 10)) {
        throw new Error(`${file.name} has no text in it, likely because it's a scan. send pictures of the pages to a model marked [sees].`);
    }
    return { kind: "file", name: file.name, size: file.size, units: pages, unit: "page" };
}

// A .docx is a zip with the text in word/document.xml
async function readWord(file) {
    const bad = () => new Error(`couldn't open ${file.name}. it may be damaged, or not really a Word file.`);
    let xml;
    try {
        const buf = await file.arrayBuffer(), v = new DataView(buf);
        let end = buf.byteLength - 22;
        while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
        let at = v.getUint32(end + 16, true);
        for (let n = v.getUint16(end + 10, true); n > 0 && xml == null; n--) {
            const len = v.getUint16(at + 28, true), name = new TextDecoder().decode(new Uint8Array(buf, at + 46, len));
            if (name === "word/document.xml") {
                const head = v.getUint32(at + 42, true), size = v.getUint32(at + 20, true);
                const from = head + 30 + v.getUint16(head + 26, true) + v.getUint16(head + 28, true);
                const data = new Blob([new Uint8Array(buf, from, size)]);
                xml = await inflate(v.getUint16(at + 10, true) ? data.stream().pipeThrough(new DecompressionStream("deflate-raw")) : data.stream());
            }
            at += 46 + len + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
        }
    } catch {
        throw bad();
    }
    const doc = xml && new DOMParser().parseFromString(xml, "application/xml");
    if (!doc || doc.querySelector("parsererror")) throw bad();
    const words = (p) => [...p.getElementsByTagName("*")].map((e) => (
        e.localName === "t" && e.prefix === "w" ? e.textContent : e.localName === "tab" && e.parentNode.localName === "r" ? "\t" : e.localName === "br" ? "\n" : "")).join("");
    const out = [];
    const walk = (node) => {
        for (const e of node.children) {
            if (e.localName === "p") {
                const style = e.getElementsByTagName("w:pStyle")[0]?.getAttribute("w:val") || "", head = style.match(/^Heading([1-6])$/i);
                out.push((head ? "#".repeat(head[1]) + " " : e.getElementsByTagName("w:numPr").length ? "- " : "") + words(e));
            } else if (e.localName === "tr") {
                out.push([...e.children].filter((c) => c.localName === "tc")
                    .map((c) => [...c.getElementsByTagName("w:p")].map(words).join(" ")).join(" | "));
            } else walk(e);
        }
    };
    walk(doc.documentElement);
    const text = out.join("\n").trim();
    if (!text) throw new Error(`${file.name} has no text in it.`);
    return text;
}

// Unpacks, but gives up on a file that swells past what a real document could be
async function inflate(stream) {
    const reader = stream.getReader(), dec = new TextDecoder();
    let text = "";
    for (;;) {
        const { value, done } = await reader.read();
        if (done) return text + dec.decode();
        text += dec.decode(value, { stream: true });
        if (text.length > 80 * 1024 * 1024) throw new Error("too big");
    }
}

// ---------- which part of a long file goes along

const slice = (f) => (f.units ? f.units.slice(f.from - 1, f.to).join("\n") : f.text);
const whole = (f) => !f.units || f.from === 1 && f.to === f.units.length;
const part = (f) => (whole(f) ? f.name : `${f.name} (${f.unit}s ${f.from}-${f.to} of ${f.units.length})`);

// Start with as much as comfortably fits next to what's already waiting
function fitted(f) {
    const room = Math.max(1500, memory() * .55 / tokens(1) - standing() - draft());
    let used = 0, to = 0;
    while (to < f.units.length && (used += f.units[to].length + 1) <= room) to++;
    f.from = 1;
    f.to = Math.max(1, to);
    if (whole(f) && f.unit === "line") {   // all of it, nothing to choose
        f.text = f.units.join("\n");
        delete f.units;
    } else if (!whole(f)) {
        notice.textContent = `${f.name} is long, so ${f.unit}s 1-${f.to} of ${f.units.length} will go. change the numbers to send another part.`;
    }
    return f;
}

function rangePick(f) {
    const box = (key, label) => {
        const input = el("input", { type: "number", min: 1, max: f.units.length, "aria-label": `${label} ${f.unit}`, inputmode: "numeric" });
        input.value = f[key];
        input.addEventListener("change", () => {
            const n = Math.min(f.units.length, Math.max(1, Math.round(+input.value) || 1));
            f[key] = n;
            if (key === "from" && f.to < n) f.to = n;
            if (key === "to" && f.from > n) f.from = n;
            showTray();
        });
        return input;
    };
    return el("span", { class: "range" }, `${f.unit}s `, box("from", "first"), "-", box("to", "last"), ` of ${f.units.length}`);
}
