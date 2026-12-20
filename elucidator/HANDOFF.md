# Handoff: donald.cool + the Elucidator console

Last updated 2026-12-20. Read this first when picking the project back up.

## What this is

- **donald.cool** is a GitHub Pages (Jekyll) site with a teletext/Ceefax look: 40-character width, page numbers, four colour keys at the bottom.
  - The homepage (`index.html` + `board.js`) shows Elucidator's live stats, read from `https://pc.donald.cool/api/pulse`.
  - The old content lives on its own pages: `music.html` (one Spotify embed of "changed pov" plus links) and `about.html`.
  - `_config.yml` excludes `elucidator/`, so nothing in that folder is published.
- **Elucidator** is donald's home Windows PC. It runs `elucidator/console.py`: a password-locked console reached at **pc.donald.cool** through a Cloudflare Tunnel.
- **ai.donald.cool** is a chat page for the models Ollama runs on Elucidator, behind the same password. See "AI chat" in `README.md`.
- **play.donald.cool** is the sim (a private repo, `cdi356/the-simulation`), locked behind the same console. The sim's code has never been changed from here.

## How it runs

- `console.py` uses only the Python standard library, plus psutil if it's installed. It listens on 127.0.0.1:8470 and is never exposed directly.
- A named Cloudflare Tunnel (the cloudflared Windows service) points pc.donald.cool, play.donald.cool and ai.donald.cool at 127.0.0.1:8470. The console tells them apart by the Host header.
- ai.donald.cool: `console.py` proxies to Ollama at 127.0.0.1:11434 and streams replies as server-sent events (Cloudflare doesn't buffer those). It starts `ollama serve` itself if Ollama isn't running. A login on pc.donald.cool carries over through `/ai-pass`, a 2-minute signed ticket. Chats are saved in `data/chats/`.
- `setup.ps1` sets up Windows:
  - the "Elucidator Console" scheduled task (S4U, runs at boot)
  - power settings
  - the Send To shortcut
  - cloudflared
- Elucidator serves the console from its own clone of this repo, in the Developer folder. **After any merge to main, run `git checkout main` then `git pull` in that folder on the PC.** Changes in `web/` show up on reload. Changes to `console.py` also need the "Elucidator Console" task ended and run again in Task Scheduler, or a restart. The homepage updates on its own once Pages deploys.
- `config.json` (made from `config.example.json`) and `data/` live only on the PC and are git-ignored.

## Console pages

| Page | What's there |
|---|---|
| 400 | Index; system diagnostics: CPU, cores, RAM, NET, GPU (from nvidia-smi), drives and disk health |
| 420 | Files and the sample/audio previewer: browse, play, waveform, share |
| 460 | The sim: start/stop, invites, operator monitor |
| 500 | Link to ai.donald.cool (510 saved chats, 520 models) |

- The keys read **home · system · files · sim**. "home" goes to donald.cool. Page 400 also has a "donald.cool home" entry.
- **Share links** look like `/s/<token>`. They support Range requests, stream folders as zip, and include **beat packs** (beat share).
- **The sim:**
  - It's off by default and is started and stopped from the console (SimRunner).
  - Invites are 4-letter codes from `abcdefghjklmnpqrstuvwxyz`, so they're typable in VR. An invite gives a friend the VR game only.
  - donald gets the laptop operator console (`/monitor`) through the console login. He has no personal VR code; he asked for that to be removed.

## Security (keep all of this)

- Login:
  - Passwords are hashed with PBKDF2-SHA256, 600k rounds.
  - The session is an HMAC-signed `elu` cookie: HttpOnly, Secure, SameSite=Lax, 30 days.
  - Each IP gets 5 tries per 15 minutes, with a 1-second delay.
- POST requests need an `X-Elu` header.
- The CSP is strict: `default-src 'self'`, `style-src 'self'`. Inline `style=""` attributes are blocked, so set styles from JS (`el.style.x = …`) or in CSS files.
- Login `next=` refuses anything that isn't a same-site path, including backslashes (open-redirect fix).
- **Never paste these into chat:** the tunnel token, the console password, any key. **Never commit:** `config.json`, `data/`, the tunnel token.
- Drop-box style upload links were rejected on purpose, because uploads are a virus risk.

## Gotchas learned the hard way

- Windows' Consolas has no `▁▂▃…█` block characters. The browser falls back to a wider font and the graphs overflow, so graphs and bars are drawn with CSS (`.gbar`, `.graph` in `console.css` and `style.css`). `SPARK` characters are still used only for the sample waveform.
- `el()` in `common.js` flattens children to any depth. The stats key for cores is `per_core`.
- Not checked on the real PC yet: GPU readout, disk health, drive labels, clipboard.

## Git

- Work goes on branch `main-eqrfex`. Merge it into `main` only when donald asks; he has asked before, and the latest work is merged (afe119a).
- No pull requests unless asked. PR #1 (sim lock) is merged.

## Open items

1. **ai.donald.cool** is built, using Ollama, and tested against a stand-in Ollama, not the real one. On Elucidator, donald still needs to:
   - install Ollama and pull his abliterated model (from the models page, or `ollama pull hf.co/...`)
   - add the `ai` public hostname in the Cloudflare tunnel
   - pull main and restart the console task.

   It's local models only: talking to Claude from that page would need an Anthropic API key, which donald doesn't want.
2. Should friend invites to the sim be removed entirely? donald said "i don't want friends to be able to join it." It's off by default for now; ask him.
3. Optional hardening, still undecided: a site-wide login limit and TOTP two-factor.
4. More ideas are in `elucidator/IDEAS.md`. Setup and day-to-day use are in `elucidator/README.md`.
