# Handoff: donald.cool + the Elucidator console

Last updated 2026-12-19. Read this first when picking the project back up.

## What this is

- **donald.cool** is a GitHub Pages (Jekyll) site with a teletext/Ceefax look: 40-character width, page numbers, four colour keys at the bottom.
  - The homepage (`index.html` + `board.js`) shows Elucidator's live stats, read from `https://pc.donald.cool/api/pulse`.
  - The old content lives on its own pages: `music.html` (one Spotify embed of "changed pov" plus links) and `about.html`.
  - `_config.yml` excludes `elucidator/`, so nothing in that folder is published.
- **Elucidator** is donald's home Windows PC. It runs `elucidator/console.py`: a password-locked console reached at **pc.donald.cool** through a Cloudflare Tunnel.
- **play.donald.cool** is the sim (a private repo, `cdi356/the-simulation`), locked behind the same console. The sim's code has never been changed from here.

## How it runs

- `console.py` uses only the Python standard library, plus psutil if it's installed. It listens on 127.0.0.1:8470 and is never exposed directly.
- A named Cloudflare Tunnel (the cloudflared Windows service) points pc.donald.cool and play.donald.cool at 127.0.0.1:8470.
- `setup.ps1` sets up Windows:
  - the "Elucidator Console" scheduled task (S4U, runs at boot)
  - power settings
  - the Send To shortcut
  - cloudflared
- Elucidator serves the console from its own clone of this repo, in the Developer folder. **After any merge to main, run `git checkout main` then `git pull` in that folder on the PC**, then reload pc.donald.cool. The homepage updates on its own once Pages deploys.
- `config.json` (made from `config.example.json`) and `data/` live only on the PC and are git-ignored.

## Console pages

| Page | What's there |
|---|---|
| 400 | Index; system diagnostics: CPU, cores, RAM, NET, GPU (from nvidia-smi), drives and disk health |
| 420 | Files and the sample/audio previewer: browse, play, waveform, share |
| 460 | The sim: start/stop, invites, operator monitor |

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

1. **ai.donald.cool**: a chat page behind the console password, for talking to donald's local **abliterated model**. He doesn't want API keys.
   - Blocked on one answer: what runs the model on Elucidator? Ollama (API on 127.0.0.1:11434), LM Studio (OpenAI-compatible API on :1234), llama.cpp server, or something else?
   - Plan:
     - Add an `ai.donald.cool` route in the tunnel to 127.0.0.1:8470, the same way as play.
     - Have console.py check the login cookie and proxy (streaming) to the local model API.
     - Build a teletext-style chat page in `elucidator/web` that can pick among the installed models.
   - Talking to Claude from that page would need an Anthropic API key, so without keys it's local models only.
2. Should friend invites to the sim be removed entirely? donald said "i don't want friends to be able to join it." It's off by default for now; ask him.
3. Optional hardening, still undecided: a site-wide login limit and TOTP two-factor.
4. More ideas are in `elucidator/IDEAS.md`. Setup and day-to-day use are in `elucidator/README.md`.
