// The song of the day, at the bottom of the left column. It's set on page 485 of the console.
// The PC decides when the day ends (its own midnight), so everyone sees the same song.
// If the PC is off, the "no sotd yet" line in index.html stays up.
"use strict";

(() => {
    const SOTD = "https://pc.donald.cool/api/sotd";
    const box = document.getElementById("sotd");
    const blank = [...box.childNodes];
    let showing = null;  // the Spotify track id on the page
    let ends = 0;        // when that song's day is over

    function show(track) {
        if (track === showing) return;  // leave the player alone: someone may be listening
        showing = track;
        if (!track) return box.replaceChildren(...blank);
        const player = document.createElement("iframe");
        player.className = "embed";
        player.title = "song of the day on spotify";
        player.height = 152;
        player.allow = "autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture";
        player.src = `https://open.spotify.com/embed/track/${track}?utm_source=generator&theme=0`;
        box.replaceChildren(player);
    }

    async function check() {
        let wait = 60000;
        try {
            const r = await fetch(SOTD, { cache: "no-store", signal: AbortSignal.timeout(6000) });
            if (!r.ok) throw new Error(r.status);
            const d = await r.json();
            show(/^[A-Za-z0-9]{22}$/.test(d.track || "") ? d.track : null);
            const left = d.resets_in * 1000 + 1000;
            ends = Date.now() + left;
            wait = Math.min(wait, left);
        } catch {
            // the PC isn't answering: keep today's song, but not past midnight
            if (Date.now() >= ends) show(null);
        }
        setTimeout(check, wait);
    }

    check();
})();
