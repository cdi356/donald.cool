#!/usr/bin/env python3
"""Elucidator desk helper: runs in your own Windows session, beside the console.

The console runs in Windows' background session (so it works before anyone signs in), and from there it
can't see the mouse and keyboard or open tray apps. This helper starts when you sign in and, every 15
seconds:
  - writes how long it's been since your last mouse or keyboard input to data/desk.json, so the console
    knows when you're at the PC (to preload the AI model while you're away and free the RAM when you're back)
  - starts Ollama's tray app if Ollama has stopped (when "ollama_autostart" is on)
  - closes Discord and Firefox while you're away, and opens them again when you're back ("afk_close", see afk.py)

Started by the "Elucidator Desk" scheduled task (setup.ps1 makes it). Run it by hand with:  pyw desk.py
"""
import json
import os
import sys
import time
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import console  # noqa: E402  (shares config, paths and the Ollama starter)
import afk  # noqa: E402

DESK = console.DATA / "desk.json"


def main():
    console.DATA.mkdir(parents=True, exist_ok=True)
    if sys.stderr is None:  # started by pythonw: send messages to a log file
        sys.stdout = sys.stderr = open(console.DATA / "desk.log", "a", buffering=1, encoding="utf-8")
    print(f"{time.strftime('%Y-%m-%d %H:%M:%S')} desk helper started (pid {os.getpid()})")
    app = types.SimpleNamespace(cfg=console.load_config())
    keeper = console.OllamaKeeper(app, from_desk=True)
    closer = afk.AfkCloser()
    while True:
        try:
            app.cfg = console.load_config()
            idle = console.input_idle_seconds()
            if idle is not None:
                tmp = DESK.with_suffix(".tmp")
                tmp.write_text(json.dumps({"idle": idle, "at": time.time(), "pid": os.getpid()}))
                os.replace(tmp, DESK)
            keeper.tick()
            closer.tick(app.cfg, idle)
        except Exception as e:  # keep going whatever happens
            print(f"desk helper: {e!r}")
        time.sleep(15)


if __name__ == "__main__":
    main()
