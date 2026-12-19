# elucidator console

A password-locked console for Elucidator (the home PC), served at **pc.donald.cool**.

| page | what |
|------|------|
| 400 system | OS, CPU, RAM, GPU (NVIDIA), network, disk activity, last 6 minutes as sparklines |
| 410 storage | every drive: space used and free, label, and Windows' health verdict for each physical disk |
| 420 files | browse the shared folders, preview audio, save files to this device, make share links |
| 430 links | every share link: downloads, time left, copy, delete |
| 440 activity | logins, wrong passwords, downloads and links made, with IP and country |
| 450 processes | busiest and biggest programs |
| 460 the sim | open the sim, and make or end invite links for friends |
| 490 settings | log out, or log out every browser |

**Share links** look like `https://pc.donald.cool/s/Ab3dE...`. Whoever gets one can download that one file
(or folder, as a .zip) without the password. A link can end after a set time or number of downloads.
Downloads can be resumed.

**donald.cool** itself stays on GitHub Pages. Its front page is a live board for the PC: it asks
`pc.donald.cool/api/pulse` every few seconds and shows CPU, cores, RAM, GPU, network, drive space and
uptime, with headlines written from the numbers. When the PC is off, the board says so.
That feed is the only thing the console shares without the password, and it never includes drive names,
files, programs or IP addresses. To share only uptime, CPU % and memory %, set `"public_detail": false`
in config.json. `"public_pulse": false` turns the feed off entirely.

## Sample previewer (page 420)

Add your samples folder as a root (setup.ps1 asks for it, or add `"samples": "D:/Samples"` under `"roots"`).
Then from any browser:

- **Tap a sound** to hear it. The player sits at the bottom and keeps going while you switch pages.
  The waveform is drawn in teletext blocks; tap it to jump.
- **Keyboard:** ↑ ↓ (or j k) next/previous sound, space play/stop, ← → skip 2 seconds, p pick.
  With **auto** on, moving plays the next sound right away, like a sampler browser.
- **loop** repeats the current sound.
- **+ / pick** marks sounds as you go. Picks are remembered in that browser. **get .zip** downloads
  them all as one zip, flat, named like `picks-20261219-0130.zip`. **save** downloads only the current sound.
- **Search** looks for file names anywhere under the folder: `kick 808` finds names with both words.
- Plays WAV, MP3, FLAC, OGG and M4A everywhere. AIFF only plays in Safari, but **save** and picks still work.

## The sim is locked too (page 460)

play.donald.cool goes through the console. Whoever's logged in to the console gets straight in.
Anyone else gets a page asking for an invite code (with a "donald? log in" link for you).
To play with a friend, make an **invite** on page 460. It gets a code of two words and a number, like
**`frog-lamp-42`**, made to be typed on a VR keyboard. They either:

- go to **play.donald.cool** and type the code, or
- type **play.donald.cool/join/frog-lamp-42** straight into the address bar.

Capitals, spaces or dashes don't matter. They get the sim and nothing else: no password, no stats, no files.
An invite lasts 3 hours to a week, and **end now** locks them out straight away.
Ten wrong codes from one address locks it out for 15 minutes.
The game itself still runs as before (`py host.py --url https://play.donald.cool` on port 8480), and the
console passes pages and WebSockets through to it. Change the address or port with `play_host` and
`play_target` in config.json.

## How it fits together

```
browser ──https──> Cloudflare ──tunnel──> cloudflared ──> 127.0.0.1:8470  console.py
                                                    (pc. and play.donald.cool)  │
                                                         play, once let in  └──> 127.0.0.1:8480  game (host.py)
```

The console only listens on 127.0.0.1, so nothing on your network can reach it directly and no router ports are opened.
Cloudflare handles HTTPS.

## Setting it up on Elucidator

You need about 20 minutes. donald.cool must show **Active** in Cloudflare before step 4 will work.
Steps 1–3 work either way.

1. **Git.** Open PowerShell as administrator and run
   `winget install -e --id Git.Git`, then close and reopen PowerShell (as administrator again).
2. **Get the code.**
   ```
   git clone https://github.com/cdi356/donald.cool C:\donald.cool
   cd C:\donald.cool\elucidator
   ```
   (Until this branch is merged into main, add `-b main-eqrfex` after `clone`.)
3. **Run the setup.**
   ```
   powershell -ExecutionPolicy Bypass -File .\setup.ps1
   ```
   It installs Python and psutil, asks which folder to share, sets the password, starts the console at
   boot, turns off sleep, and adds **Send to → donald.cool link** to the right-click menu.
   If it installs Python, it asks you to reopen PowerShell and run it again.
   When it's done, open http://127.0.0.1:8470 on Elucidator and log in.
4. **The tunnel.** In Cloudflare: Zero Trust → Networks → Tunnels → Create a tunnel → Cloudflared →
   name it `elucidator` → Windows. Copy the `cloudflared.exe service install …` command and run it in the
   administrator PowerShell. **It contains a secret token: don't paste it anywhere else, including chat.**
   Then add a public hostname: subdomain `pc`, domain `donald.cool`, service HTTP, URL `127.0.0.1:8470`.
   For the game, add another: subdomain `play`, URL `127.0.0.1:8470`. That's the **console's** port, not
   the game's: the console checks who's asking, then passes them through to the game on 8480.
5. **Check it.** On your phone with Wi-Fi off, open https://pc.donald.cool, log in, make a link to
   something in the Share folder, and open the link in a private tab.

## Day to day

- **Share a file from the PC:** right-click it → Send to → donald.cool link. The link is copied.
  Or: `py console.py share "D:\clips\thing.mp4" --hours 24 --max 3 --copy`
- **Share from your phone:** log in, page 420, tap **link** next to a file.
- **Get a file onto the laptop:** page 420, **link** → **save to this device**, or pick several and **get .zip**.
- **Add your samples folder later:** add `"samples": "D:/Samples"` under `"roots"` in `config.json`.
- **Change the password:** `py console.py password` (signs every browser out).
- **Lost your phone:** page 490 → log out every browser, or `py console.py logout-all`.
- **Add a shared folder:** add it under `"roots"` in `config.json`. The console picks up the change without a restart.
  Use forward slashes: `"games": "D:/Games"`.
- **Logs:** `data\console.log`. **Links and history:** `data\shares.json`, `data\activity.jsonl`.
- **Update:** `cd C:\donald.cool; git pull`, then in Task Scheduler end and run "Elucidator Console"
  (or just restart the PC).

## Security notes

- Passwords are stored as a PBKDF2 hash (600k rounds). Five wrong guesses from one IP locks that IP out for 15 minutes.
- Sessions are signed cookies (HttpOnly, Secure, 30 days). Changing the password or "log out every browser" voids them all.
- File browsing and links made from the website only reach the folders listed in `roots`. Links made on the PC itself
  (Send to, or `console.py share`) can point anywhere, since you're at the machine.
- config.json, data/ and the tunnel token are never committed. This code is public on GitHub, which is fine:
  nothing in it is secret.
- Optional extra layer: a free Cloudflare rate-limiting rule on `pc.donald.cool/api/login`.

## Files

```
console.py          the server, stdlib + psutil
setup.ps1           one-time Windows setup
config.example.json what config.json looks like
web/                the pages (teletext style, no frameworks)
IDEAS.md            what to build next
```
