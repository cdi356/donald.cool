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
| 470 ai chat | opens **ai.donald.cool**, the chat with the models Ollama runs on the PC |
| 480 ai invites | make or end links that let friends use the AI chat, and pause it for all of them |
| 485 song of the day | post, change or take down the song on donald.cool's front page |
| 490 settings | log out, or log out every browser |

**On a computer**, page 400 is the whole console at once: system, the sim, storage, files, share links, activity,
processes and AI invites, each in its own panel. Every page is listed down the left side. Click a panel's number to
open it full size. **◄ back to console** at the top of each page, or Esc, goes back. On a phone it's one page at a time.

**Share links** look like `https://pc.donald.cool/s/Ab3dE...`. Whoever gets one can download that one file
(or folder, as a .zip) without the password. A link can end after a set time or number of downloads.
Downloads can be resumed.

**donald.cool** itself stays on GitHub Pages. Its front page is a live board for the PC: it asks
`pc.donald.cool/api/pulse` every few seconds and shows CPU, cores, RAM, GPU, network, drive space and
uptime, with headlines written from the numbers. When the PC is off, the board says so.
That feed never includes drive names,
files, programs or IP addresses. To share only uptime, CPU % and memory %, set `"public_detail": false`
in config.json. `"public_pulse": false` turns the feed off entirely.

**Song of the day:** paste a Spotify song link on page 485 and it plays at the bottom of donald.cool's left
column within a minute. It clears itself at 00:00 by the PC's clock. With no song posted, or with the PC off,
the front page shows the "no sotd yet" line from `index.html` instead. The song is kept in `data/sotd.json`.

Besides links and invites, the feed and the song are all the console shares without the password.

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
- **share** (next to your picks) makes one link for all of them, a beat pack. Whoever opens it sees every
  file with a ▶ to play it in the browser, a ↓ to download just that one, and **download all (.zip)**.
  Playing doesn't count toward the download limit; each download does. A link to a single audio file
  gets a play button too.
- Plays WAV, MP3, FLAC, OGG and M4A everywhere. AIFF only plays in Safari, but **save** and picks still work.

## The sim is locked too (page 460)

play.donald.cool goes through the console, which decides who you are and signs you in to the sim for you,
so nobody ever types the sim's own join codes:

| who | how they get in | what they get |
|-----|-----------------|---------------|
| you, on the laptop | page 460 → **open the sim console**, or go to play.donald.cool while logged in | the sim's laptop console (`/monitor`): spawn, events, watch. Only your login opens it. |
| a friend | an **invite** code from page 460, e.g. `ABCD` | the VR game only: no sim console, no stats, no files |

Codes are 4 letters (no I or O), made to be typed on a VR keyboard. Type one into the **play the sim** window on
**donald.cool** to join from there. Or, in the headset, go to
**play.donald.cool** and type the code, or type **play.donald.cool/join/ABCD** in the address bar.
Capitals don't matter. Ten wrong codes from one address locks that address out for 15 minutes, and
60 wrong codes from everyone together pauses code entry for 15 minutes.

- Invites last 3 hours to a week; **end now** locks that friend out straight away.
- To get into VR yourself, make yourself an invite like anyone else.

**Switching it on and off:** page 460 has the sim's power switch. It shows ON or OFF, who's playing,
and **switch on**, **switch off** and **restart** buttons. Switching off with people inside asks first.
The sim stays off until you switch it on, after a reboot too, so nobody can get in while you're away.
You don't need `host.py` any more: the console runs the sim's server itself and logs it to `data\sim.log`.

**Setup:** the sim has to sit next to this repo (`C:\the-simulation` beside `C:\donald.cool`), or set
`"sim_dir"` in config.json. Change the address or port with `play_host` and `play_target`.

## AI chat (ai.donald.cool)

A chat page for the models **Ollama** runs on Elucidator. It's locked: you get in with the
console password, and friends get in with an invite you make on page 480.

- **Open it:** page 470 on the console (or type 470), or go to ai.donald.cool and tap **console login**.
  The pass lasts 30 days in that browser.
- **Models:** the page lists every model you've pulled, with `*` next to ones already loaded on the GPU.
  Pull more in PowerShell with `ollama pull <name>` and reload the page. Set the one it starts on with
  `"ai_model"` in config.json (blank means the first in the list, or the last one you picked in that browser).
- **Your chats** are the same on every device you log in on: each browser keeps them, and the PC keeps a copy in
  `data/ai-chats/` (plain text, not encrypted). If two devices changed the same chat while apart, both versions are kept.
  Deleting a chat deletes it everywhere. **Friends' chats stay in their own browser.**
- They're listed on the left (on a phone, swipe right or tap ☰). After the first answer the model names each chat.
  To rename one, click its title in the blue bar and type, or use **rename**. **pin** keeps a chat on top.
  **search chats** looks through names, messages and attached file names. Chats left alone for 7 days move into **archive**.
  Enter sends, Shift+Enter makes a new line (on a phone, use the send button).
- **Replies finish without you.** Close the page or let the phone sleep: the PC keeps writing, and the reply is there when
  you're back, on any device. It waits in the PC's memory for a day, so restarting the console loses one that hasn't been
  picked up. You can start another chat meanwhile. **stop** ends a reply and tells Ollama to stop too.
- **Send while it's still replying.** Your message waits in line and goes out when the reply finishes. **send now** doesn't wait: the
  reply stops where it is and keeps what's written, your message is answered, and the AI is asked to finish the rest. After **stop**
  or an error, waiting messages stay put until you press **send now**.
- **edit** under a message you sent changes it and asks again; what came after it is replaced. **another answer** asks the
  same thing again and keeps every version: ◄ and ► switch between them.
- **The memory meter** over the message box shows how much of the model's memory the chat fills, and roughly how long a long
  message takes to read. When a chat outgrows the memory, the oldest messages are left out, and the meter says so.
- **The browser tab** says `thinking…` or `typing…` while a reply is on its way. If you're in another tab or window when
  it finishes, the title says `✓ done` and the browser shows a notification; click it to come back. The browser asks
  if that's OK the first time you send a message. Phones only get the title.
- **Attach** with **+**, by pasting, or by dragging onto the page: text, code, PDF and Word (.docx) files, and pictures.
  They're opened in your browser, not on the PC. When a file is too long for the model's memory, choose which lines or
  pages go. Scanned PDFs have no text to read. Pictures only work with models that can see (marked `[sees]`); a model
  downloaded as a .gguf needs its `mmproj` file imported alongside it for that.
- Models that think out loud (qwen3, deepseek-r1 and similar) show their reasoning folded under **thought**.
- `"ai_system"` in config.json adds a system prompt to every chat, e.g. `"keep answers short"`.
- **Ready when you're away:** set `"ai_preload"` to a model name. After `"ai_preload_idle"` minutes (10) with
  no mouse or keyboard input, the console loads it and keeps it, so a chat from your phone answers at once.
  It holds off while the GPU is busy (a game on a controller), and 10 minutes after you're back at the PC
  it lets the model go again, unless you've been chatting. The console log notes each load and release.
- **RAM buffer:** while you're at the PC, if free RAM drops under `"ai_ram_buffer"` GB (2), any loaded model
  is unloaded straight away so the PC stays quick (`0` turns this off). It waits if a chat is mid-reply.
- **Closing apps while you're away:** list them in `"afk_close"` (`["discord", "firefox"]`) and, after
  `"afk_close_minutes"` (10) without mouse or keyboard input, the desk helper ends them to free RAM for the model,
  then opens them again once you're back (`"afk_reopen": false` to skip that). Not during a call (mic or camera
  in use), a Firefox download, or, for Firefox, while something keeps the screen on. Firefox reopens every window
  from its recovery file, which needs "Open previous windows and tabs" on. Details in `afk.py`; the log is `data/desk.log`.
- **The desk helper** (`desk.py`, the "Elucidator Desk" task, started when you sign in) is how the console
  knows you're at the PC: the console runs in Windows' background session, which can't see your mouse and
  keyboard. It writes `data/desk.json` every 15 seconds. Without it, the console treats the PC as unattended.
- **Files the model makes:** ask for a script, a web page, a spreadsheet (.csv) or any other text file, and it
  comes back attached to the reply with a **download** button. Several at once also get **download all (.zip)**.
  - They're kept on the PC in the shared folder, one folder per chat, named after the chat and the day of its
    first file: `Share/ai files/snake game 2026-12-22/snake.html`. Renaming the chat renames the folder. Deleting the
    chat keeps the files. A new version of a file gets a number, `snake (2).html`; nothing is overwritten.
  - "The shared folder" is the root called `share`, or the first one in `roots`. `"ai_files": false` turns this off.
  - Friends can make files too, under the same rules. Theirs go in `Share/ai files/friends/`, up to 200 per invite. A friend
    can only download files from their own chats, and ending or pausing their invite stops that too. The activity
    page shows each file and whose invite made it.
  - The console never runs or opens these files. It only saves text, refuses programs, installers, shortcuts and
    similar types, and keeps names inside the chat's folder. Anything Windows could run on a double-click
    (`.bat`, `.ps1`, `.js`, `.py`, and any type it doesn't know) has `.txt` added on the PC, so it opens in
    Notepad. The download has the real name.
  - It can't tell whether a script does what the model says. Read one before you run it.
- **Preview:** a web page the AI made has a **preview** button that runs it beside the chat. It's sealed off: it can't reach
  the chat, your login, the console or your files, and it can't send anything out.
- **Repos (only you):** pick one under **repo**. The list is the folders in `Developer` in your user folder; set another with
  `"ai_repos"`, or `"off"` to hide it.
  - **files** opens the repo so you can tick what the AI should read with your next message.
  - **find files: on** lets the AI search the repo and open files itself. It's slower, and only shows for models that can use tools.
  - When it suggests a change you see the red and green lines. Nothing is saved until you press **apply**, and only if the file
    hasn't changed since. **undo** puts the old version back, as long as the file hasn't changed again.
  - Files git ignores are never shown to it, nor `.env` files, keys, the console's `config.json` or its `data` folder.
  - Scripts that run when you open them (`.bat`, `.cmd`, `.ps1`, `.reg` and similar), files that can run by themselves, and this
    console's own code show a warning, and the button says **apply anyway**. Programs, installers and shortcuts are refused,
    same as in the AI's downloads.
  - It never runs anything. Read a change before you apply it, above all to a program that starts by itself, like this console.
- **Projects (only you):** a project has its own instructions and repo. Pick one on the left to see only its chats; new chats join it.
- **Web search (only you)** is off until you add a key: make a free account at ollama.com, create a key under Settings → Keys, and put
  it in `config.json` as `"ollama_key": "..."`. Then switch on **web**. What the AI searches for, and the pages it opens, go
  through Ollama's online service. It can only open pages from its own searches or links you typed.
- **Friends:** page 480 makes an invite that lasts a day, a week, a month, or until you end it. Send the link, or
  the code (like `ABCD-EFGH`) to type at ai.donald.cool; capitals and the dash don't matter. It opens the chat
  and nothing else. Make one per friend: anyone who has it can use it. **end now** locks that
  friend out straight away, even mid-reply, and **pause friends** stops them all but keeps their invites.
  Changing the password doesn't end invites.
  - Friends get one model, `"ai_guest_model"` (blank means `ai_preload`, then `ai_model`), with thinking off
    and replies up to 4096 tokens. `"ai_system"` applies to them too, so don't put secrets in it.
  - They take turns, one reply at a time, and wait while one of yours is running.
  - A friend's message loads the model if it isn't loaded, even while you're using the PC. Pause them
    before a game.
  - They don't get repos, projects or web search.
  - Their chats are saved in their own browser. You see how many messages each invite sent, not what they say.
- Ollama stays private: it listens on 127.0.0.1:11434 (its default), and only the console talks to it.
  Don't set `OLLAMA_HOST=0.0.0.0`. If Ollama runs somewhere else, set `"ollama_url"`.
- **Ollama starts with the console**, and is started again within a couple of minutes if it stops: by the
  desk helper (Ollama's tray app) while you're signed in, or by the console (`ollama serve`) when nobody is. Turn that off with `"ollama_autostart": false`. If the page says **offline** for longer than
  that, open Ollama from the Start menu (it sits in the tray) and check the console log.

## How it fits together

```
browser ──https──> Cloudflare ──tunnel──> cloudflared ──> 127.0.0.1:8470  console.py
                                             (pc., play. and ai.donald.cool)  │
                                                         play, once let in  ├──> 127.0.0.1:8480  the sim (serve.py, switched on from page 460)
                                                         ai, once let in    └──> 127.0.0.1:11434 Ollama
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
   For the AI chat, add one more: subdomain `ai`, URL `127.0.0.1:8470` (the console again, not Ollama's port).
5. **The sim.** In PowerShell:
   ```
   git clone https://github.com/cdi356/the-simulation C:\the-simulation
   ```
   Git asks you to sign in to GitHub, since the repo is private. That's all: switch it on from page 460.
6. **Check it.** On your phone with Wi-Fi off, open https://pc.donald.cool, log in, make a link to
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
aifiles.py          finds, checks and saves the files the AI chat makes
aireplies.py        AI replies that carry on when the page is closed
airepos.py          the Developer folder for the AI chat: reading, searching, edits you approve
aitools.py          what the AI can do by itself: look through a repo, search the web
aistore.py          your AI chats and projects, kept on the PC
setup.ps1           one-time Windows setup
config.example.json what config.json looks like
web/                the pages (teletext style, no frameworks)
IDEAS.md            what to build next
```
