"""Closes apps that hog memory while you're away from the PC, and opens them again when you're back.

Run by the desk helper (desk.py), in your own Windows session. Config:
    "afk_close": ["discord", "firefox"]   apps to close; [] turns this off
    "afk_close_minutes": 10               minutes without mouse or keyboard input first
    "afk_reopen": true                    open them again when you're back

It leaves everything alone when:
  - Firefox only: some app is keeping the screen on, as a playing video does. Windows doesn't say which app,
    so a VR link or a game holding the screen on keeps Firefox open too
  - the app is using your microphone or camera (a Discord call, a video call in Firefox)
  - Firefox has a download going (a .part file in your Downloads folder changed in the last 2 minutes)

Both are simply ended. Discord keeps nothing on the PC. Firefox writes every window and tab to its recovery file
every 15 seconds, and after 10 minutes with nobody at the PC nothing has changed since, so when it's opened again it
brings back every window just as it was. (Closing its windows one by one would lose all but the last, and the
sign-out message Windows sends at log off saved an empty session in testing.)
"""

import ctypes
import os
import subprocess
import sys
import time
from ctypes import wintypes
from pathlib import Path

try:
    import psutil
except ImportError:
    psutil = None

WINDOWS = sys.platform == "win32"
APPS = {
    "discord": ("discord.exe", "discordcanary.exe", "discordptb.exe"),
    "firefox": ("firefox.exe",),
}
ES_DISPLAY_REQUIRED = 0x00000002


def log(text):
    print(f"{time.strftime('%Y-%m-%d %H:%M:%S')} {text}", flush=True)


def screen_kept_on():
    """True while some app asks Windows to keep the screen on: video playing, a presentation, a call."""
    if not WINDOWS:
        return False
    state = wintypes.ULONG()
    # SystemExecutionState (16): the power requests of every app, together
    if ctypes.windll.powrprof.CallNtPowerInformation(16, None, 0, ctypes.byref(state), ctypes.sizeof(state)) != 0:
        return False
    return bool(state.value & ES_DISPLAY_REQUIRED)


def using_mic_or_camera(exe):
    """True if this program has the microphone or camera open right now, as Windows' privacy settings record it."""
    if not WINDOWS or not exe:
        return False
    import winreg
    key = exe.replace("\\", "#")
    for what in ("microphone", "webcam"):
        path = rf"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\{what}\NonPackaged\{key}"
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, path) as k:
                if winreg.QueryValueEx(k, "LastUsedTimeStop")[0] == 0 and winreg.QueryValueEx(k, "LastUsedTimeStart")[0]:
                    return True
        except OSError:
            continue
    return False


def downloading(within=120):
    """True if a Firefox download in the Downloads folder changed in the last couple of minutes."""
    folder = Path(os.environ.get("USERPROFILE", "")) / "Downloads"
    try:
        return any(time.time() - p.stat().st_mtime < within for p in folder.glob("*.part"))
    except OSError:
        return False


def windows_of(pids):
    """The visible top-level windows of these processes."""
    found = []
    if not WINDOWS:
        return found
    user32 = ctypes.windll.user32
    proc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def each(hwnd, _):
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if pid.value in pids and user32.IsWindowVisible(hwnd):
            found.append(hwnd)
        return True
    user32.EnumWindows(proc(each), 0)
    return found


class AfkCloser:
    def __init__(self):
        self.closed = {}        # app -> the exe it ran from, to open it again
        self.tried = {}         # app -> when we last tried, so a refused close isn't retried every 15 seconds

    @staticmethod
    def running(app):
        if not psutil:
            return []
        names = APPS.get(app, ())
        out = []
        for p in psutil.process_iter(["name", "exe"]):
            if (p.info.get("name") or "").lower() in names:
                out.append(p)
        return out

    def tick(self, cfg, idle):
        apps = [a for a in (cfg.get("afk_close") or []) if a in APPS]
        if idle is None or not apps:
            return
        away = idle >= float(cfg.get("afk_close_minutes") or 10) * 60
        if not away:
            if idle < 60 and self.closed:
                if cfg.get("afk_reopen", True):
                    for app, exe in self.closed.items():
                        self.reopen(app, exe)
                self.closed, self.tried = {}, {}
            return
        for app in apps:
            if app in self.closed or time.time() - self.tried.get(app, 0) < 1800:
                continue
            procs = self.running(app)
            if not procs:
                continue
            exe = next((p.info.get("exe") for p in procs if p.info.get("exe")), "")
            if any(using_mic_or_camera(p.info.get("exe")) for p in procs):
                continue
            if app == "firefox" and downloading():
                continue
            if app == "firefox" and screen_kept_on():
                # maybe a video: Windows doesn't say which app asked, so say so once in the log
                if not self.tried.get("screen-noted"):
                    self.tried["screen-noted"] = 1
                    log("away from the PC: something is keeping the screen on (a video?), so Firefox stays open")
                continue
            self.tried[app] = time.time()
            if self.close(app, procs):
                self.closed[app] = exe

    def close(self, app, procs):
        for p in procs:
            try:
                p.terminate()
            except (psutil.Error, OSError):
                pass
        gone, alive = psutil.wait_procs(procs, timeout=60)
        if alive:
            log(f"away from the PC: {app} didn't close, so it's left open")
            return False
        log(f"away from the PC: closed {app} to free memory")
        return True

    @staticmethod
    def reopen(app, exe):
        try:
            if app == "discord":
                folder = Path(exe).parent.parent  # ...\DiscordCanary\app-1.0.1441\DiscordCanary.exe
                update = folder / "Update.exe"
                cmd = [str(update), "--processStart", Path(exe).name] if update.exists() else [exe]
            else:
                cmd = [exe]
            subprocess.Popen(cmd, cwd=str(Path(cmd[0]).parent), close_fds=True,
                             creationflags=getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_BREAKAWAY_FROM_JOB", 0))
            log(f"back at the PC: opened {app} again")
        except OSError as e:
            log(f"back at the PC: couldn't open {app} again: {e}")
