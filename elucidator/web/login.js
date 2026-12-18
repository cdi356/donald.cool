"use strict";

const form = document.getElementById("login");
const password = document.getElementById("password");
const notice = document.getElementById("notice");

form.addEventListener("submit", async (e) => {
    e.preventDefault();
    notice.textContent = "checking…";
    try {
        const r = await fetch("/api/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ password: password.value }),
        });
        const data = await r.json().catch(() => ({}));
        if (r.ok) {
            location.href = "/";
            return;
        }
        notice.textContent = data.error || "that didn't work.";
        password.select();
    } catch {
        notice.textContent = "the PC isn't answering.";
    }
});

startClock();
