// Page numbers. Add a page here, then link to it from the list in index.html and music.html.
const pages = {
    100: "index.html",
    // hidden for now:
    // 101: "about.html",
    // 102: "message.html",
    200: "music.html",
    400: "https://pc.donald.cool",
    500: "https://play.donald.cool"
};

const input = document.getElementById("page");
const notice = document.getElementById("notice");
const clock = document.getElementById("clock");
const current = input.defaultValue;
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
let rolling = null;

// always Donald's time, wherever the visitor is: EST, or EDT in summer
const eastern = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short",
});

function tick() {
    clock.textContent = eastern.format(new Date());
}

function reset() {
    clearInterval(rolling);
    rolling = null;
    input.value = current;
}

function open(number) {
    input.blur();

    if (!Object.hasOwn(pages, number)) {
        notice.textContent = `page ${number} not found. try 100.`;
        reset();
        return;
    }

    if (reduceMotion.matches) {
        location.href = pages[number];
        return;
    }

    // count up to the page, like a TV waiting for it to come round
    let n = Number(number) - 8;
    rolling = setInterval(() => {
        input.value = n;
        if (n === Number(number)) {
            clearInterval(rolling);
            location.href = pages[number];
        }
        n++;
    }, 45);
}

input.addEventListener("focus", () => input.select());
input.addEventListener("blur", () => {
    if (!rolling) input.value = current;
});
input.addEventListener("input", () => {
    input.value = input.value.replace(/\D/g, "");
    notice.textContent = "";
    if (input.value.length === 3) open(input.value);
});

// typing a digit anywhere starts a page number
document.addEventListener("keydown", e => {
    if (e.target.tagName === "INPUT" || e.ctrlKey || e.metaKey || e.altKey || rolling) return;
    if (!/^[0-9]$/.test(e.key)) return;
    e.preventDefault();
    input.focus();
    input.value = e.key;
    notice.textContent = "";
});

// the back button can restore a half-finished count
window.addEventListener("pageshow", reset);

tick();
setInterval(tick, 1000);
