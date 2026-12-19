# what else the console could do

Roughly in the order I'd build them. ★ = small job on top of what's already there.

## next up

1. **★ Power buttons** (page 460): lock, sleep, restart, shut down, each with a confirm.
   Shutting down from your phone is handy. The catch: nothing can turn the PC back *on*
   remotely unless another always-on device (router, Pi) sends Wake-on-LAN.
2. **★ Game server control** (page 500): start and stop `host.py` for play.donald.cool, see who's
   connected, copy the join link. Then a friend can play when you're not at the PC.
3. **Drop box links**: the opposite of a share link. Send someone a link and they *upload* files
   into a folder on Elucidator. Needs chunked uploads, because Cloudflare caps a single request at 100 MB.
4. **★ Alerts to your phone** through a Discord webhook or ntfy.sh: disk over 90%, GPU over 85°C,
   a login from a new country, the PC came back after a crash or power cut.
5. **★ Two-factor login**: TOTP codes from an authenticator app, built from the standard library alone.

## nice to have

- **★ Play on share links**: the console's audio player works only when logged in. The public share page
  could play audio and video too, so a friend can hear a beat before downloading it.
- **Sample tags and favourites** kept on the PC, plus BPM and key read from file names
  (`dark pad 90bpm Cmin.wav`), with a filter.
- **Drag to the DAW**: on the laptop, a small helper that saves picks straight into the DAW's sample folder.
- **★ QR code** for any share link, so a phone in the room can grab a file.
- **★ Clipboard bridge**: send text or a URL from your phone to the PC's clipboard, and back.
- **Long-term history** in SQLite: a week of CPU, GPU and temperatures, plus an uptime and power-on log.
- **Now playing** on the public front page: the game or app in the foreground, or Spotify's current track.
- **★ Windows Update status**: pending updates, last reboot, and whether a restart is waiting.
- **Crash log**: count blue screens and unexpected shutdowns from the event log.
- **Download queue**: paste a URL on your phone and Elucidator downloads it into Share.
- **Run a saved command**: a short whitelist of scripts (clear temp, restart a service, back up saves) as buttons.
- **Backup check**: when your saves or projects folder was last copied somewhere else.

## bigger

- **desk.donald.cool, the actual desktop**: in-browser remote control is risky and slow. Better:
  Sunshine + Moonlight (made for games, very low latency) or RustDesk, with the console linking to it.
  Windows Home can't be an RDP host, so check the edition first.
- **Cloudflare Access** on pc.donald.cool as a second lock (email code or Google login), with a bypass
  for `/s/*` and `/api/pulse` so share links and the front-page light keep working.
- **A real custom offline page** when the PC is off, instead of Cloudflare's error.
  The donald.cool front page already handles this, since it's on GitHub Pages.
