"use strict";
// Markdown for the AI's replies: headings, lists, tables, quotes, links and colored code. Everything is built
// with el(), never innerHTML, so nothing a model writes can turn into markup. Pictures in replies stay links.

const LINK = /^https?:\/\//i;

function inline(text) {
    const out = [];
    const re = /(`+)([^]*?[^`])\1(?!`)|\*\*(?=\S)([^]*?\S)\*\*|(?<![\w*])\*(?=[^\s*])([^*\n]*[^\s*])\*(?![\w*])|~~(?=\S)([^~]+)~~|\[([^\]\n]+)\]\((<?)([^\s()]+(?:\([^\s()]*\)[^\s()]*)*)>?(?:\s+"[^"]*")?\)|(https?:\/\/[^\s<>"'`]+)/g;
    let at = 0, m;
    while ((m = re.exec(text))) {
        if (m.index > at) out.push(text.slice(at, m.index));
        at = re.lastIndex;
        if (m[1]) out.push(el("code", {}, m[2].replace(/^ (.*) $/, "$1")));
        else if (m[3]) out.push(el("strong", {}, inline(m[3])));
        else if (m[4]) out.push(el("em", {}, inline(m[4])));
        else if (m[5]) out.push(el("s", {}, m[5]));
        else if (m[6]) out.push(LINK.test(m[8]) ? link(m[8], m[6]) : m[0]);
        else {
            let url = m[9].replace(/[.,;:!?*]+$/, "");
            if (url.endsWith(")") && !url.includes("(")) url = url.slice(0, -1);
            at = m.index + url.length;
            re.lastIndex = at;
            out.push(link(url, url));
        }
    }
    if (at < text.length) out.push(text.slice(at));
    return out;
}

function link(url, text) {
    return el("a", { href: url, target: "_blank", rel: "noopener noreferrer nofollow" }, text);
}

const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const FENCE = /^(\s*)(`{3,}|~{3,})\s*([^`]*)$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const TABLE_LINE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

const cells = (line) => line.trim().replace(/^\||(?<!\\)\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));

function markdown(text) {
    const lines = text.split("\n"), out = [];
    let i = 0;
    const starts = (n) => {
        const s = lines[n];
        return !s.trim() || FENCE.test(s) || /^\s{0,3}#{1,6}\s/.test(s) || /^\s*>/.test(s) || ITEM.test(s) || RULE.test(s) ||
            (s.includes("|") && lines[n + 1]?.includes("-") && TABLE_LINE.test(lines[n + 1]));
    };
    while (i < lines.length) {
        const line = lines[i];
        let m;
        if (!line.trim()) { i++; continue; }
        if ((m = line.match(FENCE))) {
            const body = [], close = new RegExp(`^\\s*${m[2][0]}{${m[2].length},}\\s*$`);
            for (i++; i < lines.length && !close.test(lines[i]); i++) {
                body.push(m[1] && lines[i].startsWith(m[1]) ? lines[i].slice(m[1].length) : lines[i]);
            }
            i++;
            out.push(codeBlock(body.join("\n"), m[3].trim().split(/\s+/)[0]));
        } else if (RULE.test(line)) {
            out.push(el("hr"));
            i++;
        } else if ((m = line.match(/^\s{0,3}#{1,6}\s+(.*?)\s*#*$/))) {
            out.push(el("p", { class: "h" }, inline(m[1])));
            i++;
        } else if (/^\s*>/.test(line)) {
            const body = [];
            for (; i < lines.length && /^\s*>/.test(lines[i]); i++) body.push(lines[i].replace(/^\s*> ?/, ""));
            out.push(el("blockquote", {}, markdown(body.join("\n"))));
        } else if (line.includes("|") && lines[i + 1]?.includes("-") && TABLE_LINE.test(lines[i + 1])) {
            const head = cells(line), side = cells(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? "mid" : /-:$/.test(c) ? "end" : null));
            const rows = [];
            for (i += 2; i < lines.length && lines[i].includes("|") && lines[i].trim(); i++) rows.push(cells(lines[i]));
            out.push(el("div", { class: "table" }, el("table", {},
                el("thead", {}, el("tr", {}, head.map((c, n) => el("th", { class: side[n] }, inline(c))))),
                el("tbody", {}, rows.map((r) => el("tr", {}, head.map((_, n) => el("td", { class: side[n] }, inline(r[n] || "")))))))));
        } else if (ITEM.test(line)) {
            i = list(lines, i, out);
        } else {
            const body = [line];
            for (i++; i < lines.length && !starts(i); i++) body.push(lines[i]);
            out.push(el("p", {}, inline(body.join("\n"))));
        }
    }
    return out;
}

// One list. Anything indented under an item belongs to it, so lists inside lists and code inside items work.
function list(lines, i, out) {
    const first = lines[i].match(ITEM), depth = first[1].length, numbered = /\d/.test(first[2]);
    const items = [];
    while (i < lines.length) {
        const m = lines[i].match(ITEM);
        if (!m || m[1].length < depth || m[1].length > depth + 1 || /\d/.test(m[2]) !== numbered) break;
        const body = [m[3]], inside = m[1].length + 2;
        for (i++; i < lines.length; i++) {
            const pad = lines[i].match(/^\s*/)[0].length;
            if (!lines[i].trim()) {
                const next = lines.slice(i + 1).find((x) => x.trim());
                if (next == null || next.match(/^\s*/)[0].length < inside) break;
            } else if (pad < inside && (ITEM.test(lines[i]) || FENCE.test(lines[i]) || /^\s*(#{1,6}\s|>)/.test(lines[i]) || RULE.test(lines[i]))) break;
            body.push(lines[i].slice(Math.min(pad, m[1].length + m[2].length + 1)));
        }
        items.push(body);
        let next = i;
        while (next < lines.length && !lines[next].trim()) next++;   // a blank line between items doesn't end the list
        const more = lines[next]?.match(ITEM);
        if (next > i && more && more[1].length >= depth && more[1].length <= depth + 1 && /\d/.test(more[2]) === numbered) i = next;
    }
    out.push(el(numbered ? "ol" : "ul", numbered ? { start: parseInt(first[2], 10) } : {}, items.map((body) => {
        const box = body[0].match(/^\[([ xX])\]\s+(.*)$/);
        if (box) body[0] = (box[1] === " " ? "☐ " : "☑ ") + box[2];
        return el("li", {}, markdown(body.join("\n")));
    })));
    return i;
}

function codeBlock(text, lang) {
    return el("div", { class: "code" },
        el("div", { class: "code-top" }, el("span", {}, lang || "code"),
            el("button", { class: "link", type: "button", onclick: () => copyText(text, document.getElementById("notice")) }, "copy")),
        el("pre", {}, el("code", {}, highlight(text, lang))));
}

// ---------- colors for code: comments, strings, numbers and the words most languages share

const HASH = /^(py|python|sh|bash|shell|zsh|rb|ruby|yaml|yml|toml|ini|conf|r|perl|pl|make|makefile|dockerfile|docker|ps1|powershell|gd|gdscript|ex|elixir|nim)$/;
const DASHES = /^(sql|lua|hs|haskell|elm|ada)$/;
const MARKUP = /^(html|htm|xml|svg|vue|svelte)$/;
const PLAINTEXT = /^(|text|txt|plain|plaintext|output|console|log|md|markdown|csv|diff|patch)$/;
const WORDS = new Set(("abstract and as assert async await base begin bool boolean break byte case catch char class const constexpr continue " +
    "crate debugger declare def default defer del delete do done double elif else elseif end enum esac except export extends extern false False fi " +
    "final finally float fn for foreach from func function global go goto if impl implements import in include instanceof int interface internal " +
    "is lambda let local long loop match mod module mut namespace new nil none None nonlocal not null nullptr operator or out override " +
    "package param pass private protected pub public raise readonly ref require return select self Self short signed sizeof static string struct super " +
    "switch template then this throw throws trait true True try type typedef typeof undefined union unless unsafe unsigned until use using var virtual " +
    "void volatile when where while with yield " +
    "SELECT FROM WHERE INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE JOIN LEFT INNER ON GROUP BY ORDER LIMIT AND OR NOT NULL PRIMARY KEY").split(" "));

function highlight(text, lang) {
    lang = (lang || "").toLowerCase().replace(/^\{?\.?/, "");
    if (/^(diff|patch)$/.test(lang)) {
        return text.split("\n").flatMap((l, n) => [n ? "\n" : "", /^[+-]/.test(l) ? el("i", { class: l[0] === "+" ? "add" : "cut" }, l) : l]);
    }
    if (PLAINTEXT.test(lang) || text.length > 60000) return [text];
    const comment = MARKUP.test(lang) ? "<!--[^]*?(?:-->|$)" : HASH.test(lang) ? "(?<![\\w$&])#[^\\n]*" : DASHES.test(lang) ? "--[^\\n]*|\\/\\*[^]*?(?:\\*\\/|$)"
        : lang === "css" ? "\\/\\*[^]*?(?:\\*\\/|$)" : "(?<!:)\\/\\/[^\\n]*|\\/\\*[^]*?(?:\\*\\/|$)";
    const string = (/^(py|python)$/.test(lang) ? "\"\"\"[^]*?(?:\"\"\"|$)|'''[^]*?(?:'''|$)|" : "") +
        "\"(?:\\\\[^]|[^\"\\\\\\n])*\"|'(?:\\\\[^]|[^'\\\\\\n])*'" + (/^(js|ts|jsx|tsx|javascript|typescript|mjs|go|sh|bash)$/.test(lang) ? "|`(?:\\\\[^]|[^`\\\\])*`" : "");
    const re = new RegExp(`(${comment})|(${string})|(${MARKUP.test(lang) ? "<\\/?[\\w:-]+|\\/?>" : "(?!)"})|(\\b(?:0x[\\da-fA-F_]+|\\d[\\d_]*(?:\\.\\d+)?)\\b)|([A-Za-z_$][\\w$]*)`, "g");
    const out = [];
    let at = 0, m;
    while ((m = re.exec(text))) {
        const kind = m[1] ? "note" : m[2] ? "str" : m[3] ? "word" : m[4] ? "num"
            : WORDS.has(m[5]) && !MARKUP.test(lang) && lang !== "css" ? "word" : text[re.lastIndex] === "(" ? "call" : null;
        if (!kind) continue;
        if (m.index > at) out.push(text.slice(at, m.index));
        out.push(el("i", { class: kind }, m[0]));
        at = re.lastIndex;
    }
    out.push(text.slice(at));
    return out;
}
