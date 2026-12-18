// Asks Elucidator, through pc.donald.cool, whether it's on. Only public numbers come back:
// uptime, CPU and memory load. Everything else needs the console password.
const PULSE = "https://pc.donald.cool/api/pulse";
const state = document.getElementById("pulse-state");
const line = document.getElementById("pulse");

function since(s) {
    const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
    return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

async function pulse() {
    try {
        const r = await fetch(PULSE, { cache: "no-store", signal: AbortSignal.timeout(6000) });
        if (!r.ok) throw new Error(r.status);
        const p = await r.json();
        state.textContent = "online";
        state.className = "green";
        line.textContent = `up ${since(p.uptime || 0)}, cpu ${Math.round(p.cpu || 0)}%, memory ${Math.round(p.mem || 0)}%`;
    } catch {
        state.textContent = "offline";
        state.className = "red";
        line.textContent = "donald's home PC. it's asleep, off, or busy right now.";
    }
}

pulse();
setInterval(pulse, 15000);
