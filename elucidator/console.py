#!/usr/bin/env python3
"""Elucidator console: a password-locked dashboard, file browser and share links for the home PC.

    py console.py                    start the console on 127.0.0.1:8470 (Cloudflare Tunnel publishes it)
    py console.py password           set or change the password (signs every browser out)
    py console.py share PATH...      make a share link for a file or folder on this PC
                  [--hours 72] [--max 0] [--note TEXT] [--copy]
    py console.py logout-all         sign every browser out

Standard library only, plus psutil for the hardware numbers (pip install psutil).
Settings live in config.json next to this file; links and the activity log live in data/.
"""

import argparse
import base64
import getpass
import hashlib
import hmac
import json
import os
import platform
import re
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from collections import defaultdict, deque
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import aifiles
import aireplies
import airepos
import aistore
import aitools

try:
    import psutil
except ImportError:
    psutil = None

HERE = Path(__file__).resolve().parent
WEB = HERE / "web"
DATA = HERE / "data"
CONFIG_PATH = HERE / "config.json"
SHARES_PATH = DATA / "shares.json"
INVITES_PATH = DATA / "invites.json"
AI_INVITES_PATH = DATA / "ai-invites.json"
AI_FILES_PATH = DATA / "ai-files.json"
AI_CHATS_DIR = DATA / "ai-chats"
AI_PROJECTS_PATH = DATA / "ai-projects.json"
AI_UNDO_DIR = DATA / "ai-undo"
ACTIVITY_PATH = DATA / "activity.jsonl"
SOTD_PATH = DATA / "sotd.json"
LOCAL_KEY_PATH = DATA / "local.key"

COOKIE = "elu"
PLAY_COOKIE = "elu_play"
AI_COOKIE = "elu_ai"
AI_MAX_BODY = 32 * 1024 * 1024  # a long chat with its whole history, pictures and files included
AI_GUEST_BODY = 4 * 1024 * 1024  # friends get less room
AI_GUEST_TOKENS = 4096  # longest reply a friend gets: room for a whole file, but nobody waits forever behind a runaway one
PLAY_PASS = "/__elu/pass"  # the one path the console keeps for itself on the game's address
PBKDF2_ITERS = 600_000
TOKEN_RE = r"[A-Za-z0-9_-]{8,32}"
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)  # keep pythonw from flashing consoles
WINDOWS = sys.platform == "win32"

DEFAULTS = {
    "name": "ELUCIDATOR",
    "host": "127.0.0.1",
    "port": 8470,
    "public_url": "https://pc.donald.cool",
    "pulse_origins": ["https://donald.cool", "https://www.donald.cool"],
    "public_pulse": True,
    "public_detail": True,
    "play_host": "play.donald.cool",
    "play_target": "127.0.0.1:8480",
    "sim_dir": "",  # the-simulation folder; blank means next to this repo, e.g. C:/the-simulation
    "sim_idle_minutes": 30,  # the sim turns itself off after this long with nobody playing (0 = never)
    "ai_host": "ai.donald.cool",
    "ollama_url": "http://127.0.0.1:11434",  # Ollama on this PC; it stays private, the console talks to it
    "ai_model": "",  # model the chat page starts on; blank means the first one Ollama lists
    "ai_system": "",  # optional system prompt for every new chat
    "ai_files": True,  # the AI can make files for you: saved in "ai files" in the shared folder
    "ai_repos": "",  # the folder your code repos are in, for the AI page; blank means Developer in your user folder, "off" hides it
    "ai_context": 8192,  # the model's memory in tokens, used only when Ollama doesn't say
    "ollama_key": "",  # a key from ollama.com lets the AI search the web; blank = no web search
    "ai_guests": True,  # friends with an invite can chat; page 480 switches this
    "ai_guest_model": "",  # the one model friends get; blank means ai_preload, then ai_model, then the first
    "ai_preload": "",  # model to keep loaded while nobody is at the PC, so chats answer at once; blank = off
    "ai_preload_idle": 10,  # minutes without mouse or keyboard input before it loads
    "ollama_autostart": True,  # start Ollama with the console, and again if it stops
    "afk_close": [],  # apps the desk helper closes while you're away: "discord", "firefox" (see afk.py)
    "afk_close_minutes": 10,  # minutes without mouse or keyboard input before it does
    "afk_reopen": True,  # open them again when you're back
    "ai_ram_buffer": 2,  # GB of RAM kept free while you're at the PC: below it, the AI model is unloaded; 0 = off
    "roots": {},
    "session_days": 30,
    "password_hash": "",
    "secret": "",
}

STATIC_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
}

AUDIO_TYPES = {
    ".wav": "audio/wav", ".mp3": "audio/mpeg", ".flac": "audio/flac", ".ogg": "audio/ogg", ".opus": "audio/ogg",
    ".m4a": "audio/mp4", ".aac": "audio/aac", ".aif": "audio/aiff", ".aiff": "audio/aiff",
}

CSP = ("default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; "
       "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
# A web page the AI made, shown beside the chat. "sandbox" gives it an address of its own that can't reach the chat,
# the console or any login, and it can't send anything out. Scripts from the usual code libraries' hosts still load.
PREVIEW_HOSTS = "https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com"
PREVIEW_CSP = (f"sandbox allow-scripts allow-pointer-lock; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob: {PREVIEW_HOSTS}; "
               f"style-src 'unsafe-inline' data: {PREVIEW_HOSTS}; font-src data: {PREVIEW_HOSTS}; img-src data: blob:; media-src data: blob:; "
               "worker-src blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'")
CONSOLE_CSP = CSP + "; frame-src https://open.spotify.com"  # page 485 previews the song of the day


# ---------------------------------------------------------------- files on disk

def load_json(path, default):
    try:
        return json.loads(path.read_text("utf-8-sig"))  # -sig: PowerShell 5 writes a BOM
    except FileNotFoundError:
        return default


def save_json(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(obj, indent=2), "utf-8")
    os.replace(tmp, path)


def load_config():
    cfg = dict(DEFAULTS)
    cfg.update(load_json(CONFIG_PATH, {}))
    if not cfg["secret"]:
        cfg["secret"] = secrets.token_hex(32)
        save_json(CONFIG_PATH, cfg)
    return cfg


def local_key():
    """A key on disk that lets `console.py share` talk to the running server."""
    try:
        return LOCAL_KEY_PATH.read_text().strip()
    except FileNotFoundError:
        DATA.mkdir(parents=True, exist_ok=True)
        key = secrets.token_hex(32)
        LOCAL_KEY_PATH.write_text(key)
        return key


# ---------------------------------------------------------------- passwords and sessions

def hash_password(password):
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF2_ITERS)
    return f"pbkdf2_sha256${PBKDF2_ITERS}${salt.hex()}${dk.hex()}"


def check_password(password, stored):
    try:
        _, iters, salt, want = stored.split("$")
        dk = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), int(iters))
    except ValueError:
        return False
    return hmac.compare_digest(dk.hex(), want)


def sign(secret, text):
    return hmac.new(secret.encode(), text.encode(), "sha256").hexdigest()


def make_session(cfg):
    exp = int(time.time()) + int(cfg["session_days"]) * 86400
    return f"{exp}.{sign(cfg['secret'], f'session|{exp}')}", exp


def valid_session(cfg, value):
    exp, _, sig = (value or "").partition(".")
    if not exp.isdigit() or int(exp) < time.time():
        return False
    return hmac.compare_digest(sig, sign(cfg["secret"], f"session|{exp}"))


class Limiter:
    """Five wrong passwords from one address locks that address out for 15 minutes."""

    def __init__(self, tries=5, window=900):
        self.tries, self.window = tries, window
        self.fails = defaultdict(list)
        self.lock = threading.Lock()

    def _recent(self, ip):
        cutoff = time.time() - self.window
        self.fails[ip] = [t for t in self.fails[ip] if t > cutoff]
        return self.fails[ip]

    def blocked(self, ip):
        with self.lock:
            return len(self._recent(ip)) >= self.tries

    def fail(self, ip):
        with self.lock:
            self._recent(ip).append(time.time())

    def clear(self, ip):
        with self.lock:
            self.fails.pop(ip, None)


# ---------------------------------------------------------------- activity log and share links

class Activity:
    def __init__(self):
        self.lock = threading.Lock()
        self.items = deque(maxlen=300)
        try:
            for line in ACTIVITY_PATH.read_text("utf-8").splitlines()[-300:]:
                self.items.append(json.loads(line))
        except (FileNotFoundError, ValueError):
            pass

    def add(self, kind, **info):
        entry = {"t": round(time.time()), "kind": kind, **info}
        with self.lock:
            self.items.append(entry)
            DATA.mkdir(parents=True, exist_ok=True)
            if ACTIVITY_PATH.exists() and ACTIVITY_PATH.stat().st_size > 5_000_000:
                os.replace(ACTIVITY_PATH, ACTIVITY_PATH.with_suffix(".old.jsonl"))
            with ACTIVITY_PATH.open("a", encoding="utf-8") as f:
                f.write(json.dumps(entry) + "\n")

    def recent(self, n=100):
        with self.lock:
            return list(self.items)[-n:][::-1]


class Shares:
    def __init__(self):
        self.lock = threading.Lock()
        self.items = load_json(SHARES_PATH, {})

    def _save(self):
        save_json(SHARES_PATH, self.items)

    def create(self, path, hours=72, max_downloads=0, note=""):
        path = Path(path).resolve()
        if not path.exists():
            raise FileNotFoundError(str(path))
        now = time.time()
        item = {
            "path": str(path),
            "name": path.name or str(path),
            "dir": path.is_dir(),
            "created": round(now),
            "expires": round(now + float(hours) * 3600) if hours else None,
            "max": max(0, int(max_downloads or 0)),
            "downloads": 0,
            "note": str(note or "")[:200],
        }
        with self.lock:
            token = secrets.token_urlsafe(9)
            self.items[token] = item
            self._prune()
            self._save()
        return token, item

    def create_pack(self, paths, name, hours=72, max_downloads=0, note=""):
        """One link for several files (a beat pack): each can be played and downloaded, or all as a zip."""
        paths = [str(Path(p).resolve()) for p in paths if Path(p).is_file()][:200]
        if not paths:
            raise FileNotFoundError("no files")
        now = time.time()
        item = {
            "path": paths[0], "pack": paths,
            "name": str(name or "").strip()[:80] or f"{len(paths)} files",
            "dir": False,
            "created": round(now),
            "expires": round(now + float(hours) * 3600) if hours else None,
            "max": max(0, int(max_downloads or 0)),
            "downloads": 0,
            "note": str(note or "")[:200],
        }
        with self.lock:
            token = secrets.token_urlsafe(9)
            self.items[token] = item
            self._prune()
            self._save()
        return token, item

    def _prune(self):
        """Forget links that ended more than 30 days ago."""
        cutoff = time.time() - 30 * 86400
        for token in [t for t, s in self.items.items() if s["expires"] and s["expires"] < cutoff]:
            del self.items[token]

    @staticmethod
    def problem(item):
        if item["expires"] and item["expires"] < time.time():
            return "expired"
        if item["max"] and item["downloads"] >= item["max"]:
            return "used up"
        if not any(Path(p).exists() for p in item.get("pack") or [item["path"]]):
            return "file gone"
        return None

    def get(self, token):
        with self.lock:
            item = self.items.get(token)
            return dict(item) if item else None

    def count(self, token):
        with self.lock:
            if token in self.items:
                self.items[token]["downloads"] += 1
                self._save()

    def revoke(self, token):
        with self.lock:
            item = self.items.pop(token, None)
            self._save()
            return item

    def all(self):
        with self.lock:
            return {t: dict(s) for t, s in self.items.items()}


class SongOfTheDay:
    """One Spotify song for donald.cool's front page. It's only good for the day it was set, by this PC's clock."""

    def __init__(self):
        self.lock = threading.Lock()
        self.item = load_json(SOTD_PATH, {})

    @staticmethod
    def track_id(text):
        """The track in a Spotify link, embed code or spotify:track: address, or None."""
        m = re.search(r"(?:open\.spotify\.com/(?:intl-[a-z-]+/)?(?:embed/)?track/|spotify:track:)([A-Za-z0-9]{22})(?![A-Za-z0-9])",
                      str(text))
        return m.group(1) if m else None

    def set(self, track):
        """Post a track for the rest of today, or None to take today's down."""
        with self.lock:
            self.item = {"track": track, "day": time.strftime("%Y-%m-%d")} if track else {}
            save_json(SOTD_PATH, self.item)

    def today(self):
        now = time.localtime()
        midnight = time.mktime((now.tm_year, now.tm_mon, now.tm_mday + 1, 0, 0, 0, 0, 0, -1))
        with self.lock:
            track = self.item.get("track") if self.item.get("day") == time.strftime("%Y-%m-%d", now) else None
        return {"track": track, "resets_in": max(0, round(midnight - time.time()))}


# Invite codes are 4 letters, easy to type on a VR keyboard. No I or O, which look like 1 and 0.
CODE_LETTERS = "abcdefghjklmnpqrstuvwxyz"


def new_code(taken, length=4):
    rng = secrets.SystemRandom()
    while True:
        code = "".join(rng.choice(CODE_LETTERS) for _ in range(length))
        if code not in taken:
            return code


def normalize_code(text):
    """'ABCD', 'abcd' and 'a b c d' are all the same code."""
    return re.sub(r"[^a-z0-9]", "", urllib.parse.unquote_plus(str(text)).lower())


_sim_cache = {"path": None, "mtime": None, "access": None}


def sim_folder(cfg):
    return Path(cfg.get("sim_dir") or HERE.parent.parent / "the-simulation")


def ollama_error(msg, model=""):
    """Turn Ollama's error into a sentence the chat page can show."""
    low = str(msg).lower()
    if any(k in low for k in ("out of memory", "out-of-memory", "unable to allocate", "failed to allocate",
                              "requires more system memory")):
        return (f"{model or 'this model'} is too big for the PC's memory (RAM plus the GPU's), "
                "so it can't load. pick a smaller model, or a smaller quant of this one.")
    if "not found" in low and "model" in low:
        return f"{model or 'that model'} isn't on the PC any more. reload the page to see the models it has."
    return f"Ollama: {msg}"


def sim_access(cfg):
    """The sim's own codes (runtime/server.json), so the console can sign people in to the sim for them."""
    folder = sim_folder(cfg)
    path = folder / "runtime" / "server.json"
    try:
        mtime = path.stat().st_mtime
    except OSError:
        return None
    if _sim_cache["path"] != path or _sim_cache["mtime"] != mtime:
        access = load_json(path, {})
        _sim_cache.update(path=path, mtime=mtime,
                          access=access if all(access.get(k) for k in ("player", "operator", "secret")) else None)
    return _sim_cache["access"]


def sim_cookie(access, role):
    """The cookie the sim itself hands out after its own code page (see netplay.token)."""
    tok = hmac.new(access["secret"].encode(), f"{role}:{access[role]}".encode(), "sha256").hexdigest()
    return f"sim={role}.{tok}"


class SimRunner:
    """Starts and stops the sim's server (serve.py --online) on the PC. It's off until donald switches it on,
    including after a reboot, so nobody can join while he isn't around to start it."""

    def __init__(self):
        self.lock = threading.Lock()
        self.proc = None
        self.since = None
        self.log = None

    @staticmethod
    def port(cfg):
        return int(str(cfg["play_target"]).rpartition(":")[2])

    @staticmethod
    def answering(cfg):
        try:
            socket.create_connection(("127.0.0.1", SimRunner.port(cfg)), timeout=0.5).close()
            return True
        except OSError:
            return False

    def status(self, cfg):
        with self.lock:
            mine = self.proc is not None and self.proc.poll() is None
            if self.proc is not None and not mine:
                self.proc, self.since = None, None  # it stopped or crashed
        up = self.answering(cfg)
        folder = sim_folder(cfg)
        if up and not mine and self.leftover() is not None:
            mine = True  # started by this console before it restarted: still ours to stop
        return {"running": up, "managed": mine, "since": self.since if self.proc else load_json(DATA / "sim.json", {}).get("since"),
                "starting": mine and not up, "found": (folder / "serve.py").exists(), "folder": str(folder)}

    def start(self, cfg):
        folder = sim_folder(cfg)
        if not (folder / "serve.py").exists():
            raise FileNotFoundError(f"can't find the sim at {folder}")
        with self.lock:
            if self.proc is not None and self.proc.poll() is None:
                return
            if self.answering(cfg):
                raise RuntimeError("something else is already using the sim's port (a host.py window?)")
            DATA.mkdir(parents=True, exist_ok=True)
            self.log = open(DATA / "sim.log", "a", encoding="utf-8")
            self.log.write(f"\n--- started {time.strftime('%Y-%m-%d %H:%M:%S')}\n")
            self.log.flush()
            idle = float(cfg.get("sim_idle_minutes", 30) or 0)   # the sim switches itself off after this long with nobody playing
            self.proc = subprocess.Popen([sys.executable, "serve.py", str(self.port(cfg)), "--online", f"--idle={idle:g}"], cwd=folder,
                                         stdout=self.log, stderr=subprocess.STDOUT, creationflags=NO_WINDOW)
            self.since = time.time()
            save_json(DATA / "sim.json", {"pid": self.proc.pid, "since": self.since})

    @staticmethod
    def leftover():
        """A sim this console started before it restarted, still running."""
        info = load_json(DATA / "sim.json", {})
        if not psutil or not info.get("pid"):
            return None
        try:
            p = psutil.Process(info["pid"])
            return p if "serve.py" in " ".join(p.cmdline()) else None
        except (psutil.Error, OSError):
            return None

    def stop(self):
        with self.lock:
            proc, self.proc, self.since = self.proc, None, None
        if proc and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
        elif (old := self.leftover()) is not None:
            old.terminate()
            try:
                old.wait(timeout=10)
            except psutil.Error:
                old.kill()
        (DATA / "sim.json").unlink(missing_ok=True)
        if self.log:
            self.log.close()
            self.log = None

    def players(self, cfg):
        """Who's in the world, asked of the sim as its operator."""
        access = sim_access(cfg)
        if not access or not self.answering(cfg):
            return []
        req = urllib.request.Request(f"http://127.0.0.1:{self.port(cfg)}/players",
                                     headers={"Cookie": sim_cookie(access, "operator")})
        try:
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            return json.loads(opener.open(req, timeout=2).read())
        except (OSError, ValueError):
            return []


class Invites:
    """Codes that let a friend into one thing, the sim or the AI chat, until they end. The two keep
    separate files, so a code for one never opens the other. hours=0 lasts until it's ended by hand."""

    def __init__(self, path, length=4):
        self.path, self.length = path, length
        self.lock = threading.Lock()
        self.items = load_json(path, {})

    @staticmethod
    def live(item):
        return not item["expires"] or item["expires"] > time.time()

    def create(self, hours, note=""):
        now = time.time()
        item = {"created": round(now), "expires": round(now + float(hours) * 3600) if hours else 0,
                "note": str(note or "")[:100], "uses": 0}
        with self.lock:
            token = new_code(self.items, self.length)
            self.items[token] = item
            cutoff = now - 7 * 86400  # forget invites a week after they end
            self.items = {t: i for t, i in self.items.items() if not i["expires"] or i["expires"] > cutoff}
            save_json(self.path, self.items)
        return token, item

    def valid(self, token):
        with self.lock:
            item = self.items.get(token)
            return dict(item) if item and self.live(item) else None

    def used(self, token):
        with self.lock:
            if token in self.items:
                self.items[token]["uses"] += 1
                self.items[token]["last"] = round(time.time())
                save_json(self.path, self.items)

    def revoke(self, token):
        with self.lock:
            item = self.items.pop(token, None)
            save_json(self.path, self.items)
            return item

    def all(self):
        with self.lock:
            return {t: dict(i) for t, i in self.items.items()}


# ---------------------------------------------------------------- what the machine is

def cpu_name():
    if WINDOWS:
        try:
            import winreg
            key = winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0")
            return winreg.QueryValueEx(key, "ProcessorNameString")[0].strip()
        except OSError:
            pass
    try:
        for line in Path("/proc/cpuinfo").read_text().splitlines():
            if line.startswith("model name"):
                return line.split(":", 1)[1].strip()
    except OSError:
        pass
    return platform.processor() or platform.machine()


def os_name():
    if WINDOWS:
        build = int(platform.version().split(".")[-1] or 0)
        name = "Windows 11" if build >= 22000 else f"Windows {platform.release()}"
        edition = {"Professional": "Pro", "Core": "Home"}.get(platform.win32_edition() or "", platform.win32_edition() or "")
        try:
            import winreg
            key = winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows NT\CurrentVersion")
            release = winreg.QueryValueEx(key, "DisplayVersion")[0]
        except OSError:
            release = ""
        return " ".join(x for x in (name, edition, release) if x)
    if sys.platform == "darwin":
        return "macOS " + platform.mac_ver()[0]
    try:
        return platform.freedesktop_os_release().get("PRETTY_NAME", "Linux")
    except OSError:
        return platform.system()


def volume_label(mount):
    if not WINDOWS:
        return ""
    try:
        import ctypes
        buf = ctypes.create_unicode_buffer(261)
        if ctypes.windll.kernel32.GetVolumeInformationW(mount, buf, 261, None, None, None, None, 0):
            return buf.value
    except Exception:
        pass
    return ""


def run_quiet(cmd, timeout=10):
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout,
                          creationflags=NO_WINDOW).stdout


def number(text):
    try:
        return float(text)
    except (TypeError, ValueError):
        return None


def query_gpus():
    exe = shutil.which("nvidia-smi")
    if not exe:
        return None
    fields = "name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,fan.speed"
    out = run_quiet([exe, f"--query-gpu={fields}", "--format=csv,noheader,nounits"], timeout=5)
    gpus = []
    for line in out.strip().splitlines():
        p = [x.strip() for x in line.split(",")]
        if len(p) >= 7:
            gpus.append({"name": p[0].replace("NVIDIA GeForce ", ""), "util": number(p[1]),
                         "mem_used": number(p[2]), "mem_total": number(p[3]),  # MiB
                         "temp": number(p[4]), "power": number(p[5]), "fan": number(p[6])})
    return gpus


def query_disk_health():
    """Physical drives and what Windows thinks of their health."""
    if not WINDOWS:
        return []
    script = ("Get-PhysicalDisk | Select-Object FriendlyName, Size, "
              "@{n='Media';e={\"$($_.MediaType)\"}}, @{n='Health';e={\"$($_.HealthStatus)\"}}, "
              "@{n='Bus';e={\"$($_.BusType)\"}} | ConvertTo-Json -Compress")
    out = run_quiet(["powershell", "-NoProfile", "-NonInteractive", "-Command", script], timeout=30)
    data = json.loads(out or "[]")
    if isinstance(data, dict):
        data = [data]
    media = {"0": "?", "3": "HDD", "4": "SSD", "5": "SCM"}
    health = {"0": "Healthy", "1": "Warning", "2": "Unhealthy", "5": "Unknown"}
    return [{"name": d.get("FriendlyName"), "size": d.get("Size"),
             "media": media.get(str(d.get("Media")), d.get("Media")),
             "health": health.get(str(d.get("Health")), d.get("Health")),
             "bus": d.get("Bus")} for d in data]


class Monitor(threading.Thread):
    """Samples the machine every 2 seconds and keeps the last 6 minutes."""

    def __init__(self):
        super().__init__(daemon=True)
        self.lock = threading.Lock()
        self.history = deque(maxlen=180)
        self.latest = {}
        self.gpus = None
        self.health = None
        self.procs = {"cpu": [], "mem": []}
        self.want_procs = 0
        self._proc_cache = {}
        self._drives, self._drives_at = [], 0
        self.info = {"os": os_name(), "cpu_name": cpu_name(), "psutil": psutil is not None}
        if psutil:
            self.info.update(cores=psutil.cpu_count(logical=False), threads=psutil.cpu_count(),
                             boot=psutil.boot_time())

    def run(self):
        if not psutil:
            return
        psutil.cpu_percent(percpu=True)
        net, disk, last = psutil.net_io_counters(), self._disk_io(), time.time()
        tick = 0
        while True:
            time.sleep(2)
            tick += 1
            try:
                now = time.time()
                dt = max(now - last, 0.1)
                cores = psutil.cpu_percent(percpu=True)
                mem = psutil.virtual_memory()
                swap = psutil.swap_memory()
                net2, disk2 = psutil.net_io_counters(), self._disk_io()
                freq = psutil.cpu_freq()
                if tick % 2 == 1 and self.gpus is not False:
                    gpus = query_gpus()
                    self.gpus = gpus if gpus is not None else False  # False: no NVIDIA card, stop asking
                sample = {
                    "t": round(now),
                    "cpu": round(sum(cores) / len(cores), 1),
                    "per_core": cores,
                    "freq": round(freq.current) if freq else None,
                    "mem": {"used": mem.total - mem.available, "total": mem.total, "pct": mem.percent},
                    "swap": {"used": swap.used, "total": swap.total},
                    "rx": max(0, (net2.bytes_recv - net.bytes_recv) / dt),
                    "tx": max(0, (net2.bytes_sent - net.bytes_sent) / dt),
                    "dr": max(0, (disk2[0] - disk[0]) / dt) if disk and disk2 else None,
                    "dw": max(0, (disk2[1] - disk[1]) / dt) if disk and disk2 else None,
                    "gpus": self.gpus or [],
                }
                net, disk, last = net2, disk2, now
                with self.lock:
                    self.latest = sample
                    g = sample["gpus"][0]["util"] if sample["gpus"] else None
                    self.history.append([sample["t"], sample["cpu"], sample["mem"]["pct"],
                                         round(sample["rx"]), round(sample["tx"]), g])
                if self.want_procs > now:
                    self._sample_procs()
                if tick % 300 == 1:  # drive health every 10 minutes
                    try:
                        self.health = query_disk_health()
                    except Exception:
                        self.health = []
            except Exception as e:
                print("monitor:", repr(e), file=sys.stderr)

    @staticmethod
    def _disk_io():
        try:
            d = psutil.disk_io_counters()
            return (d.read_bytes, d.write_bytes) if d else None
        except Exception:
            return None

    def _sample_procs(self):
        threads = psutil.cpu_count() or 1
        rows, seen = [], set()
        for p in psutil.process_iter(["name", "memory_info"]):
            seen.add(p.pid)
            if p.pid == 0 or p.info["name"] in ("System Idle Process", "Idle"):
                continue
            cached = self._proc_cache.setdefault(p.pid, p)
            try:
                cpu = cached.cpu_percent(None) / threads
            except (psutil.Error, OSError):
                continue
            rss = p.info["memory_info"].rss if p.info["memory_info"] else 0
            rows.append({"name": p.info["name"] or "?", "pid": p.pid, "cpu": round(cpu, 1), "mem": rss})
        for pid in set(self._proc_cache) - seen:
            del self._proc_cache[pid]
        with self.lock:
            self.procs = {"cpu": sorted(rows, key=lambda r: -r["cpu"])[:12],
                          "mem": sorted(rows, key=lambda r: -r["mem"])[:12]}

    def stats(self):
        with self.lock:
            return {**self.info, **self.latest, "now": time.time(), "history": list(self.history)}

    def processes(self):
        self.want_procs = time.time() + 30
        with self.lock:
            return dict(self.procs)

    def drives(self):
        """Local drives and their space, refreshed at most every 30 seconds."""
        if self._drives_at > time.time() - 30:
            return self._drives
        drives, seen = [], set()
        if psutil:
            for p in psutil.disk_partitions(all=False):
                if ("cdrom" in p.opts or "remote" in p.opts or not p.fstype or p.device in seen
                        or p.fstype in ("squashfs", "tmpfs", "overlay")):
                    continue
                seen.add(p.device)
                try:
                    u = psutil.disk_usage(p.mountpoint)
                except OSError:
                    continue
                drives.append({"mount": p.mountpoint, "fs": p.fstype, "label": volume_label(p.mountpoint),
                               "total": u.total, "used": u.used, "free": u.free, "pct": u.percent})
        self._drives, self._drives_at = drives, time.time()
        return drives

    def storage(self, roots):
        drives = self.drives()
        shared = []
        for name, path in roots.items():
            try:
                u = shutil.disk_usage(path)
                shared.append({"name": name, "path": path, "free": u.free, "total": u.total})
            except OSError:
                shared.append({"name": name, "path": path, "missing": True})
        return {"drives": drives, "health": self.health, "roots": shared}

    def pulse(self, detail=True):
        """What anyone can see on donald.cool. Hardware and load only: no drive names,
        files, programs or addresses."""
        with self.lock:
            latest, history = self.latest, list(self.history)
        boot = self.info.get("boot")
        basic = {"online": True, "os": self.info["os"],
                 "uptime": round(time.time() - boot) if boot else None,
                 "cpu": latest.get("cpu"), "mem": latest.get("mem", {}).get("pct")}
        if not detail:
            return basic
        gpus = [{k: g.get(k) for k in ("name", "util", "temp", "mem_used", "mem_total", "power")}
                for g in latest.get("gpus", [])]
        return {**basic,
                "cpu_name": self.info["cpu_name"], "cores": self.info.get("cores"), "threads": self.info.get("threads"),
                "per_core": latest.get("per_core", []), "freq": latest.get("freq"),
                "mem_used": latest.get("mem", {}).get("used"), "mem_total": latest.get("mem", {}).get("total"),
                "gpus": gpus, "rx": latest.get("rx"), "tx": latest.get("tx"),
                "drives": [{k: d[k] for k in ("mount", "total", "used", "pct")} for d in self.drives()],
                "history": history}


# ---------------------------------------------------------------- the web server

def input_idle_seconds():
    """Seconds since the last mouse or keyboard input in this process's own Windows session, or None.
    In the background session (session 0), where the console runs, this never sees you: use idle_seconds()."""
    if not WINDOWS:
        return None
    import ctypes
    from ctypes import wintypes

    class LASTINPUTINFO(ctypes.Structure):
        _fields_ = [("cbSize", wintypes.UINT), ("dwTime", wintypes.DWORD)]

    info = LASTINPUTINFO(ctypes.sizeof(LASTINPUTINFO), 0)
    if not ctypes.windll.user32.GetLastInputInfo(ctypes.byref(info)):
        return None
    return ((ctypes.windll.kernel32.GetTickCount() - info.dwTime) & 0xFFFFFFFF) / 1000


def own_session():
    """This process's Windows session: 0 is the background session, where nobody's mouse and keyboard are."""
    if not WINDOWS:
        return None
    import ctypes
    sid = ctypes.c_ulong()
    if ctypes.windll.kernel32.ProcessIdToSessionId(os.getpid(), ctypes.byref(sid)):
        return sid.value
    return None


DESK_PATH = DATA / "desk.json"
NOBODY = 10 ** 9  # "idle" when nobody is signed in at all


def desk_report(max_age=90):
    """What the desk helper (desk.py, in your own session) last wrote, if it's recent."""
    d = load_json(DESK_PATH, {})
    if isinstance(d.get("at"), (int, float)) and 0 <= time.time() - d["at"] < max_age:
        return d
    return None


def idle_seconds():
    """Seconds since someone last used the mouse or keyboard at the PC, from the desk helper.
    Without a recent report: in a desktop session, ask Windows directly; in the background session,
    nobody is signed in (the helper starts at sign-in), so the PC counts as unattended."""
    d = desk_report()
    if d is not None and isinstance(d.get("idle"), (int, float)):
        return d["idle"] + (time.time() - d["at"])
    if own_session() not in (0, None):
        return input_idle_seconds()
    return NOBODY if WINDOWS else None


def available_ram():
    """Bytes of RAM free for programs to use right now, or None."""
    return psutil.virtual_memory().available if psutil else None


class OllamaKeeper(threading.Thread):
    """Starts Ollama along with the console, and starts it again if it stops, so the AI page always has it.

    Only when ollama_url points at this PC. While you're signed in, the desk helper (desk.py) does this
    from your own session with Ollama's tray app, which the background session can't open. When nobody is
    signed in, the console starts `ollama serve` itself. Either way OLLAMA_MODELS comes from your Windows
    user settings, so the models are found."""

    def __init__(self, app, from_desk=False):
        super().__init__(daemon=True)
        self.app = app
        self.from_desk = from_desk
        self.started_at = 0
        self.down_since = None

    def answering(self):
        url = str(self.app.cfg["ollama_url"]).rstrip("/") + "/api/version"
        try:
            with urllib.request.urlopen(url, timeout=3) as r:
                r.read()
            return True
        except OSError:
            return False

    def running(self):
        if not psutil:
            return False
        for p in psutil.process_iter(["name"]):
            if (p.info.get("name") or "").lower() in ("ollama.exe", "ollama app.exe", "ollama"):
                return True
        return False

    def launch(self):
        env = dict(os.environ)
        if WINDOWS:
            try:
                import winreg
                with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as key:
                    env["OLLAMA_MODELS"] = winreg.QueryValueEx(key, "OLLAMA_MODELS")[0]
            except OSError:
                pass
        folder = Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Ollama"
        if WINDOWS and self.from_desk and (folder / "ollama app.exe").exists():
            cmd = [str(folder / "ollama app.exe")]   # the tray app, in your session
        elif WINDOWS and (folder / "ollama.exe").exists():
            cmd = [str(folder / "ollama.exe"), "serve"]
        elif shutil.which("ollama"):
            cmd = [shutil.which("ollama"), "serve"]
        else:
            print("ollama isn't installed, so the AI page has nothing to talk to")
            return
        flags = NO_WINDOW | getattr(subprocess, "DETACHED_PROCESS", 0)
        opts = dict(env=env, cwd=str(folder) if folder.exists() else None,
                    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            # Leave the scheduled task's job, so restarting the console doesn't take Ollama down with it
            subprocess.Popen(cmd, creationflags=flags | getattr(subprocess, "CREATE_BREAKAWAY_FROM_JOB", 0), **opts)
        except OSError:
            subprocess.Popen(cmd, creationflags=flags, **opts)
        print(f"{time.strftime('%Y-%m-%d %H:%M:%S')} started Ollama ({Path(cmd[0]).name})")

    def tick(self):
        cfg = self.app.cfg
        host = urllib.parse.urlparse(str(cfg["ollama_url"])).hostname or ""
        if not cfg.get("ollama_autostart", True) or host not in ("127.0.0.1", "localhost", "::1"):
            return
        if not self.from_desk and desk_report() is not None:
            return  # someone is signed in: the desk helper looks after Ollama from their session
        now = time.time()
        if self.answering():
            self.down_since = None
            return
        self.down_since = self.down_since or now
        if now - self.started_at < 120:
            return  # we just started it: give it a moment
        if self.running() and now - self.down_since < 180:
            return  # it's there and probably still starting up (at sign-in, say)
        self.started_at = now
        self.launch()

    def run(self):
        while True:
            try:
                self.tick()
            except Exception as e:  # keep the console up whatever happens here
                print(f"ollama keeper: {e!r}")
            time.sleep(60)


class Preloader(threading.Thread):
    """Keeps the AI model loaded while nobody is at the PC, so a chat from the phone answers at once,
    and gives the memory back when you are.

    A big model takes minutes to load from disk. When there has been no mouse or keyboard input for
    ai_preload_idle minutes (and the GPU isn't busy, e.g. with a game on a controller), this loads
    "ai_preload" and tells Ollama to keep it. Once someone is back at the PC it's unloaded at once (after
    any reply being written), and loads again when donald uses the AI page (/api/warm). And while someone
    is at the PC, if free RAM drops under ai_ram_buffer GB, any loaded model is unloaded so the PC stays
    quick, unless the AI page asked for it in the last 10 minutes."""

    def __init__(self, app):
        super().__init__(daemon=True)
        self.app = app
        self.pinned = None      # the model we asked Ollama to keep
        self.loading = False
        self.load_conn = None   # the preloader's own load in flight, so cancel() can hang up on it
        self.cancelled = False

    def ollama(self, payload, timeout, path="/api/generate"):
        url = str(self.app.cfg["ollama_url"]).rstrip("/") + path
        data = json.dumps(payload).encode() if payload is not None else None
        req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.read()

    def load(self, model):
        """Loads the model and pins it. Runs in its own thread; cancel() stops it partway if someone sits down."""
        import http.client
        url = urllib.parse.urlsplit(str(self.app.cfg["ollama_url"]))
        conn = http.client.HTTPConnection(url.hostname, url.port or 80, timeout=900)
        self.load_conn, self.cancelled = conn, False
        try:
            conn.request("POST", url.path.rstrip("/") + "/api/generate", json.dumps({"model": model, "keep_alive": -1}),
                         {"Content-Type": "application/json"})
            r = conn.getresponse()
            r.read()
            if r.status != 200:
                raise OSError(f"Ollama answered {r.status}")
            if self.cancelled:
                raise OSError("cancelled")
            if self.pinned != model:
                print(f"{time.strftime('%Y-%m-%d %H:%M:%S')} preloaded {model}: nobody at the PC")
            self.pinned = model
        except (OSError, http.client.HTTPException) as e:
            if self.cancelled:
                self.release(model, "stopped preloading")
            else:
                print(f"{time.strftime('%Y-%m-%d %H:%M:%S')} couldn't preload {model}: {e}")
        finally:
            conn.close()
            self.load_conn = None
            self.loading = False

    def cancel(self):
        """Someone is back at the PC mid-load: hang up on Ollama, which drops a load nobody is waiting for."""
        conn = getattr(self, "load_conn", None)
        if conn is None or self.cancelled:
            return
        self.cancelled = True
        try:
            conn.sock and conn.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass

    def release(self, model, why):
        """Back at the PC: unload, unless a reply is being written or the AI page asked for it."""
        if self.app.ai_replies.busy() or time.time() - getattr(self.app, "ai_wanted", 0) < 600:
            return
        try:
            self.ollama({"model": model, "keep_alive": 0}, timeout=60)
            print(f"{time.strftime('%Y-%m-%d %H:%M:%S')} back at the PC: {why} {model}")
        except OSError:
            pass

    def loaded(self):
        try:
            return [m.get("name") for m in json.loads(self.ollama(None, 5, "/api/ps")).get("models") or []]
        except (OSError, ValueError):
            return []

    def make_room(self):
        """At the PC and short of RAM: unload whatever model is loaded, now."""
        buffer = float(self.app.cfg.get("ai_ram_buffer", 2) or 0) * 1024 ** 3
        free = available_ram()
        if not buffer or free is None or free >= buffer:
            return
        if self.app.ai_replies.busy() or time.time() - getattr(self.app, "ai_last_chat", 0) < 120:
            return  # mid-chat: let it finish
        if time.time() - getattr(self.app, "ai_wanted", 0) < 600:
            return  # you opened the AI page: it's loading for you
        for name in self.loaded():
            try:
                self.ollama({"model": name, "keep_alive": 0}, timeout=30)
                print(f"{time.strftime('%Y-%m-%d %H:%M:%S')} {free / 1024 ** 3:.1f} GB free with you at the PC: unloaded {name}")
            except OSError:
                pass
        self.pinned = None

    def sim_on(self):
        """The sim is running: it gets the RAM. Stop any preload and unload the AI once no reply is being written.
        New chats are refused until the sim is off (see Handler.ai_paused)."""
        self.cancel()
        if self.app.ai_replies.busy():
            return
        for name in self.loaded():
            try:
                self.ollama({"model": name, "keep_alive": 0}, timeout=60)
                print(f"{time.strftime('%Y-%m-%d %H:%M:%S')} the sim is on: unloaded {name}")
            except OSError:
                pass
        self.pinned = None

    def tick(self):
        cfg = self.app.cfg
        model = str(cfg.get("ai_preload") or "")
        if SimRunner.answering(cfg):
            return self.sim_on()
        idle = idle_seconds()
        if idle is None:
            return
        if idle < 300:
            self.make_room()
        away = model and idle >= float(cfg.get("ai_preload_idle") or 10) * 60
        if away:
            gpus = query_gpus() or []
            if any((g.get("util") or 0) > 40 for g in gpus):
                return  # something is using the GPU, likely a game: leave the memory alone
            if not self.loading:
                # Loads the model if it isn't, and renews "keep it" after each chat (a chat sets 5 minutes)
                self.loading = True
                threading.Thread(target=self.load, args=(model,), daemon=True).start()
        elif self.loading and idle < 60:
            self.cancel()   # the preloader's own load; a load the AI page asked for (/api/warm) isn't touched
        elif self.pinned and idle < 60:
            if self.app.ai_replies.busy():
                return  # a reply is being written: let it finish first
            try:
                self.ollama({"model": self.pinned, "keep_alive": 0}, timeout=30)
                print(f"{time.strftime('%Y-%m-%d %H:%M:%S')} back at the PC: unloaded {self.pinned}")
                self.pinned = None
            except OSError:
                pass

    def run(self):
        while True:
            time.sleep(30)
            try:
                self.tick()
            except Exception as e:  # keep the console up whatever happens here
                print(f"preloader: {e!r}")


class App:
    def __init__(self):
        DATA.mkdir(parents=True, exist_ok=True)
        self._cfg, self._mtime = None, None
        self.shares = Shares()
        self.invites = Invites(INVITES_PATH)
        self.ai_invites = Invites(AI_INVITES_PATH, length=8)  # these can last forever, so longer than the sim's
        self.ai_files = aifiles.AiFiles(AI_FILES_PATH, load_json, save_json)
        self.ai_replies = aireplies.Replies()
        self.ai_repos = airepos.Repos(lambda: self.cfg, [CONFIG_PATH, DATA], AI_UNDO_DIR)
        self.ai_chats = aistore.Chats(AI_CHATS_DIR, load_json, save_json)
        self.ai_projects = aistore.Projects(AI_PROJECTS_PATH, load_json, save_json)
        self.ai_code_flood = Limiter(tries=300)  # wrong ai codes from everyone together
        self.ai_turn = threading.Lock()  # friends' chats take turns, one reply at a time
        self.ai_owner_chats = 0          # donald's replies in progress; friends wait for these too
        self.ai_count = threading.Lock()
        self.sotd = SongOfTheDay()
        self.sim = SimRunner()
        self.activity = Activity()
        self.limiter = Limiter()
        self.code_limiter = Limiter(tries=10)  # wrong invite codes, per address
        self.code_flood = Limiter(tries=60)    # wrong invite codes from everyone together: pauses code entry
        self.monitor = Monitor()
        self.local_key = local_key()

    @property
    def cfg(self):
        """Re-read config.json when it changes, so a new password or folder needs no restart."""
        mtime = CONFIG_PATH.stat().st_mtime if CONFIG_PATH.exists() else 0
        if mtime != self._mtime:
            self._cfg = load_config()
            self._mtime = CONFIG_PATH.stat().st_mtime if CONFIG_PATH.exists() else 0
        return self._cfg

    def resolve(self, root, rel):
        """A path inside one of the shared folders, or PermissionError."""
        roots = self.cfg["roots"]
        if root not in roots:
            raise PermissionError("unknown folder")
        base = Path(roots[root]).resolve()
        target = (base / str(rel or "").lstrip("/\\")).resolve()
        if target != base and base not in target.parents:
            raise PermissionError("outside the shared folder")
        return base, target


def flat_entries(paths):
    """Files for a flat zip, with clashing names numbered: kick.wav, kick (2).wav."""
    entries, used = [], set()
    for path in paths:
        path = Path(path)
        if not path.is_file():
            continue
        name, n = path.name, 2
        while name.lower() in used:
            name = f"{path.stem} ({n}){path.suffix}"
            n += 1
        used.add(name.lower())
        entries.append((path, name))
    return entries


def folder_entries(path):
    """Every file under a folder, named relative to the folder's parent."""
    for folder, _, names in os.walk(path):
        for name in names:
            full = Path(folder) / name
            yield full, full.relative_to(path.parent).as_posix()


class ZipStream:
    """Lets zipfile write straight into the HTTP response."""

    def __init__(self, out):
        self.out = out

    def write(self, b):
        self.out.write(b)
        return len(b)

    def flush(self):
        self.out.flush()


class Handler(BaseHTTPRequestHandler):
    server_version = "elucidator"
    sys_version = ""

    def log_message(self, fmt, *args):
        pass

    @property
    def app(self):
        return self.server.app

    # -- who is asking

    def client_ip(self):
        return self.headers.get("CF-Connecting-IP") or self.client_address[0]

    def where(self):
        return {"ip": self.client_ip(), "country": self.headers.get("CF-IPCountry", "")}

    def authed(self):
        key = self.headers.get("X-Elu-Key")
        if key and hmac.compare_digest(key, self.app.local_key):
            return "local"
        try:
            jar = SimpleCookie(self.headers.get("Cookie", ""))
        except CookieError:
            return None
        return "cookie" if COOKIE in jar and valid_session(self.app.cfg, jar[COOKIE].value) else None

    # -- answering

    def head(self, status, ctype, length=None, extra=None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        if length is not None:
            self.send_header("Content-Length", str(length))
        extra = dict(extra or {})
        self.send_header("Cache-Control", extra.pop("Cache-Control", "no-store"))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", extra.pop("X-Frame-Options", "DENY"))
        self.send_header("Content-Security-Policy", extra.pop("Content-Security-Policy", CSP))
        for k, v in extra.items():
            self.send_header(k, v)
        self.end_headers()

    def send(self, status, body=b"", ctype="text/plain; charset=utf-8", extra=None):
        self.head(status, ctype, len(body), extra)
        if self.command != "HEAD":
            self.wfile.write(body)

    def json(self, obj, status=200, extra=None):
        self.send(status, json.dumps(obj).encode(), "application/json", extra)

    def redirect(self, where):
        self.send(303, extra={"Location": where})

    def static(self, name, extra=None):
        path = (WEB / name).resolve()
        if path.parent != WEB.resolve() or not path.is_file() or path.suffix not in STATIC_TYPES:
            return self.send(404, b"not found")
        if path.suffix == ".mjs":  # the PDF reader: big, and it doesn't change
            extra = {"Cache-Control": "private, max-age=604800", **(extra or {})}
        self.send(200, path.read_bytes(), STATIC_TYPES[path.suffix], extra)

    def body(self, limit=65536):
        n = int(self.headers.get("Content-Length") or 0)
        if n > limit:
            raise ValueError("too big")
        return json.loads(self.rfile.read(n) or b"{}")

    # -- routing

    def do_GET(self):
        self.dispatch()

    def do_HEAD(self):
        self.dispatch()

    def do_POST(self):
        self.dispatch()

    def dispatch(self):
        try:
            self.route()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass
        except Exception as e:
            print("error:", self.command, self.path, repr(e), file=sys.stderr)
            try:
                self.json({"error": "something broke on the PC"}, 500)
            except Exception:
                pass

    def route(self):
        url = urllib.parse.urlsplit(self.path)
        path, query = url.path, dict(urllib.parse.parse_qsl(url.query))
        get, post = self.command in ("GET", "HEAD"), self.command == "POST"

        # play.donald.cool comes through here too: check the visitor, then hand over to the game
        host = (self.headers.get("Host") or "").split(":")[0].lower()
        if host and host == str(self.app.cfg.get("play_host") or "").lower():
            return self.play_gate(path, query)
        if path == "/play-pass" and get:
            return self.play_pass()
        # ai.donald.cool: the chat page for the models Ollama runs on this PC, for the owner and invited friends
        if host and host == str(self.app.cfg.get("ai_host") or "").lower():
            return self.ai_gate(path, query)
        if path == "/ai-pass" and get:
            return self.ai_pass()

        # anyone
        if path == "/api/pulse" and get:
            return self.pulse()
        if path == "/api/sotd" and get:
            return self.public_json(self.app.sotd.today())
        if path.startswith("/static/") and get:
            return self.static(path[len("/static/"):])
        if path in ("/favicon.ico", "/favicon.png") and get:
            return self.static("favicon.png")
        if path == "/robots.txt" and get:
            return self.send(200, b"User-agent: *\nDisallow: /\n")
        m = re.fullmatch(rf"/s/({TOKEN_RE})(/dl)?", path)
        if m and get:
            return self.download(m.group(1)) if m.group(2) else self.static("share.html")
        m = re.fullmatch(rf"/s/({TOKEN_RE})/t/(\d+)(/dl)?", path)
        if m and get:  # one track of a link: played on the page, or downloaded on its own
            return self.track(m.group(1), int(m.group(2)), bool(m.group(3)))
        m = re.fullmatch(rf"/api/s/({TOKEN_RE})", path)
        if m and get:
            return self.share_info(m.group(1))
        if path == "/login" and get:
            nxt = query.get("next", "/")
            safe = nxt if nxt.startswith("/") and not nxt.startswith("//") and "\\" not in nxt else "/"
            return self.redirect(safe) if self.authed() == "cookie" else self.static("login.html")
        if path == "/api/login" and post:
            return self.login()

        # owner only
        who = self.authed()
        if path == "/" and get:
            if not who:
                return self.redirect("/login")
            return self.static("console.html", {"Content-Security-Policy": CONSOLE_CSP})
        if not path.startswith("/api/"):
            return self.send(404, b"not found")
        if not who:
            return self.json({"error": "log in first"}, 401)
        if post and who == "cookie" and self.headers.get("X-Elu") != "1":
            return self.json({"error": "bad request"}, 403)  # blocks forms posted from other sites

        cfg, mon = self.app.cfg, self.app.monitor
        if get and path == "/api/me":
            return self.json({"name": cfg["name"], "public_url": cfg["public_url"], "roots": list(cfg["roots"]),
                              "play_url": f"https://{cfg['play_host']}" if cfg.get("play_host") else None})
        if get and path == "/api/stats":
            return self.json({"name": cfg["name"], **mon.stats()})
        if get and path == "/api/storage":
            return self.json(mon.storage(cfg["roots"]))
        if get and path == "/api/procs":
            return self.json(mon.processes())
        if get and path == "/api/files":
            return self.files(query.get("root", ""), query.get("path", ""))
        if get and path == "/api/shares":
            return self.list_shares()
        if get and path == "/api/raw":
            return self.raw(query.get("root", ""), query.get("path", ""), query.get("dl") == "1")
        if get and path == "/api/zip":
            picked = [v for k, v in urllib.parse.parse_qsl(url.query) if k == "p"]
            return self.zip_picks(query.get("root", ""), picked)
        if get and path == "/api/search":
            return self.search(query.get("root", ""), query.get("q", ""), query.get("audio") == "1")
        if get and path == "/api/activity":
            return self.json(self.app.activity.recent())
        if post and path == "/api/shares":
            return self.create_share(who)
        if get and path == "/api/sim":
            return self.json({**self.app.sim.status(cfg), "players": self.app.sim.players(cfg)})
        if post and path == "/api/sim":
            action = str(self.body().get("action", ""))
            try:
                if action in ("stop", "restart"):
                    self.app.sim.stop()
                    if action == "stop":
                        self.app.activity.add("sim-stopped", **self.where())
                if action in ("start", "restart"):
                    self.app.sim.start(cfg)
                    self.app.activity.add("sim-started", **self.where())
            except (OSError, RuntimeError) as e:
                return self.json({"error": str(e)}, 409)
            return self.json(self.app.sim.status(cfg))
        if get and path == "/api/invites":
            return self.list_invites()
        if post and path == "/api/invites":
            data = self.body()
            try:
                token, item = self.app.invites.create(float(data.get("hours", 24)) or 24, data.get("note", ""))
            except (TypeError, ValueError):
                return self.json({"error": "bad settings"}, 400)
            self.app.activity.add("invite-made", name=item["note"] or "sim invite", **self.where())
            return self.json({"token": token, "code": token, "host": self.app.cfg["play_host"], "url": self.invite_url(token), **item})
        if post and path == "/api/invites/revoke":
            item = self.app.invites.revoke(str(self.body().get("token", "")))
            if item:
                self.app.activity.add("invite-revoked", name=item["note"] or "sim invite", **self.where())
            return self.json({"ok": bool(item)})
        if get and path == "/api/ai-invites":
            return self.list_ai_invites()
        if post and path == "/api/ai-invites":
            data = self.body()
            try:
                hours = float(data.get("hours", 168))
                if not 0 <= hours <= 24 * 366:
                    raise ValueError("hours")
            except (TypeError, ValueError):
                return self.json({"error": "bad settings"}, 400)
            token, item = self.app.ai_invites.create(hours, data.get("note", ""))
            self.app.activity.add("ai-invite-made", name=item["note"] or "ai invite", **self.where())
            return self.json({"token": token, "code": self.ai_code(token), "url": self.ai_invite_url(token), **item})
        if post and path == "/api/ai-invites/revoke":
            item = self.app.ai_invites.revoke(str(self.body().get("token", "")))
            if item:
                self.app.activity.add("ai-invite-revoked", name=item["note"] or "ai invite", **self.where())
            return self.json({"ok": bool(item)})
        if post and path == "/api/ai-guests":
            on = self.body().get("on")
            if not isinstance(on, bool):
                return self.json({"error": "bad settings"}, 400)
            cfg = load_config()
            cfg["ai_guests"] = on
            save_json(CONFIG_PATH, cfg)
            self.app.activity.add("ai-guests-on" if on else "ai-guests-off", **self.where())
            return self.json({"on": on})
        if post and path == "/api/sotd":
            link = str(self.body().get("link") or "").strip()
            track = self.app.sotd.track_id(link)
            if link and not track:
                return self.json({"error": "that's not a spotify song link. use share > copy song link."}, 400)
            self.app.sotd.set(track)
            self.app.activity.add("sotd-set" if track else "sotd-cleared", **self.where())
            return self.json(self.app.sotd.today())
        if post and path == "/api/shares/revoke":
            token = str(self.body().get("token", ""))
            item = self.app.shares.revoke(token)
            if item:
                self.app.activity.add("link-revoked", name=item["name"], **self.where())
            return self.json({"ok": bool(item)})
        if post and path == "/api/logout":
            return self.json({"ok": True}, extra={"Set-Cookie": f"{COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax"})
        if post and path == "/api/logout-all":
            cfg = load_config()
            cfg["secret"] = secrets.token_hex(32)
            save_json(CONFIG_PATH, cfg)
            self.app.activity.add("logout-all", **self.where())
            return self.json({"ok": True})
        return self.json({"error": "not found"}, 404)

    # -- public

    def public_json(self, obj):
        """Answer donald.cool's front page, which is on another address."""
        extra = {"Vary": "Origin"}
        origin = self.headers.get("Origin")
        if origin in self.app.cfg["pulse_origins"]:
            extra["Access-Control-Allow-Origin"] = origin
        self.json(obj, extra=extra)

    def pulse(self):
        cfg = self.app.cfg
        if not cfg["public_pulse"]:
            return self.json({"error": "off"}, 404)
        self.public_json({"name": cfg["name"], **self.app.monitor.pulse(cfg.get("public_detail", True))})

    def login(self):
        app, cfg, ip = self.app, self.app.cfg, self.client_ip()
        if app.limiter.blocked(ip):
            return self.json({"error": "too many tries. wait 15 minutes."}, 429)
        if not cfg["password_hash"]:
            return self.json({"error": "no password yet. run: py console.py password"}, 503)
        password = str(self.body().get("password", ""))
        if not check_password(password, cfg["password_hash"]):
            app.limiter.fail(ip)
            app.activity.add("login-failed", **self.where())
            time.sleep(1)
            return self.json({"error": "wrong password"}, 401)
        app.limiter.clear(ip)
        app.activity.add("login", **self.where())
        value, exp = make_session(cfg)
        cookie = f"{COOKIE}={value}; Path=/; Max-Age={exp - int(time.time())}; HttpOnly; Secure; SameSite=Lax"
        self.json({"ok": True}, extra={"Set-Cookie": cookie})

    def share_info(self, token):
        item = self.app.shares.get(token)
        if not item:
            return self.json({"error": "no such link"}, 404)
        problem = Shares.problem(item)
        if problem:
            return self.json({"error": problem}, 410)
        info = {"name": item["name"], "dir": item["dir"], "expires": item["expires"], "note": item["note"],
                "left": item["max"] - item["downloads"] if item["max"] else None, "from": self.app.cfg["name"]}
        if item.get("pack"):
            info["tracks"] = []
            for i, p in enumerate(item["pack"]):
                p = Path(p)
                if p.is_file():
                    info["tracks"].append({"i": i, "name": p.name, "size": p.stat().st_size,
                                           "audio": p.suffix.lower() in AUDIO_TYPES})
            info["size"] = sum(t["size"] for t in info["tracks"])
        elif not item["dir"]:
            path = Path(item["path"])
            info["size"] = path.stat().st_size
            info["audio"] = path.suffix.lower() in AUDIO_TYPES
        self.json(info)

    def track(self, token, i, download):
        item = self.app.shares.get(token)
        problem = Shares.problem(item) if item else "no such link"
        if problem:
            return self.send(410 if item else 404, f"this link doesn't work any more ({problem}).".encode())
        files = item.get("pack") or ([] if item["dir"] else [item["path"]])
        if i >= len(files) or not Path(files[i]).is_file():
            return self.send(404, b"not found")
        path = Path(files[i])
        if download:
            def counted():
                self.app.shares.count(token)
                self.app.activity.add("download", name=f"{path.name} ({item['name']})", **self.where())
            return self.send_file(path, path.name, counted)
        kind = AUDIO_TYPES.get(path.suffix.lower())
        if not kind:
            return self.send(404, b"not playable")
        self.send_file(path, path.name, inline_type=kind)  # previews don't count as downloads

    def download(self, token):
        item = self.app.shares.get(token)
        problem = Shares.problem(item) if item else "no such link"
        if problem:
            return self.send(410 if item else 404, f"this link doesn't work any more ({problem}).".encode())
        path = Path(item["path"])

        def counted():
            self.app.shares.count(token)
            self.app.activity.add("download", name=item["name"] + (".zip" if item["dir"] or item.get("pack") else ""), **self.where())

        if item.get("pack"):
            return self.send_zip(item["name"] + ".zip", flat_entries(item["pack"]), counted)
        if item["dir"]:
            return self.send_zip(item["name"] + ".zip", folder_entries(path), counted)
        return self.send_file(path, item["name"], counted)

    @staticmethod
    def disposition(name):
        plain = re.sub(r'[^A-Za-z0-9._ ()-]', "_", name) or "download"
        return f"attachment; filename=\"{plain}\"; filename*=UTF-8''{urllib.parse.quote(name)}"

    def send_file(self, path, name, on_start=None, inline_type=None):
        """Stream a file, with Range support so downloads resume and audio can seek.
        inline_type: play it in the browser as this type instead of downloading it."""
        size = path.stat().st_size
        start, end, status = 0, size - 1, 200
        m = re.fullmatch(r"bytes=(\d*)-(\d*)", (self.headers.get("Range") or "").strip())
        if m and (m.group(1) or m.group(2)):
            if m.group(1):
                start = int(m.group(1))
                end = min(int(m.group(2)), size - 1) if m.group(2) else size - 1
            else:
                start = max(0, size - int(m.group(2)))
            if start > end or start >= size:
                return self.send(416, extra={"Content-Range": f"bytes */{size}"})
            status = 206
        extra = {"Accept-Ranges": "bytes"}
        if inline_type:
            extra["Cache-Control"] = "private, max-age=3600"  # so the waveform fetch reuses the audio's bytes
        else:
            extra["Content-Disposition"] = self.disposition(name)
        if status == 206:
            extra["Content-Range"] = f"bytes {start}-{end}/{size}"
        self.head(status, inline_type or "application/octet-stream", end - start + 1, extra)
        if self.command == "HEAD":
            return
        if start == 0 and on_start:  # a resumed download isn't a new one
            on_start()
        with path.open("rb") as f:
            f.seek(start)
            left = end - start + 1
            while left > 0:
                chunk = f.read(min(1 << 20, left))
                if not chunk:
                    break
                self.wfile.write(chunk)
                left -= len(chunk)

    def send_zip(self, zip_name, entries, on_start=None):
        """Stream a .zip built on the fly from (file, name inside the zip) pairs."""
        self.close_connection = True
        self.head(200, "application/zip", None, {"Content-Disposition": self.disposition(zip_name), "Connection": "close"})
        if self.command == "HEAD":
            return
        if on_start:
            on_start()
        with zipfile.ZipFile(ZipStream(self.wfile), "w", zipfile.ZIP_STORED, allowZip64=True) as z:
            for full, arcname in entries:
                try:
                    z.write(full, arcname)
                except OSError:
                    continue  # locked or vanished file: skip it, keep the rest

    # -- the sim, behind the same lock

    def invite_url(self, token):
        return f"https://{self.app.cfg['play_host']}/join/{token}"

    def play_role(self):
        """Who's at the sim: 'operator' (donald, logged in), 'player' (a friend with an invite), or None."""
        try:
            jar = SimpleCookie(self.headers.get("Cookie", ""))
        except CookieError:
            return None
        if PLAY_COOKIE not in jar:
            return None
        kind, _, rest = jar[PLAY_COOKIE].value.partition(".")
        if kind == "own":
            exp, _, sig = rest.partition(".")
            ok = exp.isdigit() and int(exp) > time.time() and hmac.compare_digest(sig, sign(self.app.cfg["secret"], f"play|{exp}"))
            return "operator" if ok else None
        if kind == "inv":
            return "player" if self.app.invites.valid(rest) else None
        return None

    def play_pass(self):
        """On pc.donald.cool: if you're logged in, hand you a short-lived pass for the sim."""
        cfg = self.app.cfg
        if self.authed() != "cookie":
            return self.redirect("/login?next=/play-pass")
        exp = int(time.time()) + 120
        ticket = f"{exp}.{sign(cfg['secret'], f'pass|{exp}')}"
        self.redirect(f"https://{cfg['play_host']}{PLAY_PASS}?pass={ticket}")

    def play_gate(self, path, query):
        cfg = self.app.cfg
        get = self.command in ("GET", "HEAD")
        if path.startswith("/__elu/static/") and get:  # the code page's own files, out of the game's way
            return self.static(path[len("/__elu/static/"):])
        if path == PLAY_PASS and get:
            if query.get("invite"):
                return self.use_invite(query["invite"])
            ticket = query.get("pass", "")
            exp, _, sig = ticket.partition(".")
            if not (exp.isdigit() and int(exp) > time.time() and hmac.compare_digest(sig, sign(cfg["secret"], f"pass|{exp}"))):
                return self.redirect("/?bad=1")
            days = int(time.time()) + int(cfg["session_days"]) * 86400
            return self.let_in(f"own.{days}.{sign(cfg['secret'], f'play|{days}')}", days - int(time.time()))
        if path == "/__elu/join" and get:
            return self.use_invite(query.get("code", ""))
        m = re.fullmatch(r"/join/([^/]{4,20})/?", path)
        role = self.play_role()
        if m and get and (not role or self.app.invites.valid(normalize_code(m.group(1)))):
            return self.use_invite(m.group(1))
        if role == "operator" and get and path == "/" and not query:
            return self.redirect("/monitor")  # donald on the laptop gets the sim console
        if role:
            return self.proxy(cfg["play_target"], role)
        if get and "upgrade" not in (self.headers.get("Connection") or "").lower():
            if path != "/":
                return self.redirect("/")
            return self.static("join.html")  # type an invite code, or log in if you're donald
        return self.send(401, b"locked")

    def let_in(self, cookie, age):
        self.send(303, extra={"Location": "/", "Set-Cookie":
                              f"{PLAY_COOKIE}={cookie}; Path=/; Max-Age={age}; HttpOnly; Secure; SameSite=Lax"})

    def use_invite(self, raw):
        ip = self.client_ip()
        if self.app.code_limiter.blocked(ip) or self.app.code_flood.blocked("all"):
            return self.redirect("/?wait=1")
        token = normalize_code(raw)
        item = self.app.invites.valid(token) if token else None
        if not item:
            self.app.code_limiter.fail(ip)
            self.app.code_flood.fail("all")
            time.sleep(0.5)
            return self.redirect("/?bad=1")
        self.app.code_limiter.clear(ip)
        self.app.invites.used(token)
        self.app.activity.add("invite-used", name=item["note"] or token, **self.where())
        self.let_in(f"inv.{token}", item["expires"] - int(time.time()))

    def proxy(self, target, role=None):
        """Pass the request to the game and pipe bytes both ways. Works for pages and WebSockets alike."""
        host, _, port = target.rpartition(":")
        try:
            up = socket.create_connection((host, int(port)), timeout=10)
        except OSError:
            return self.send(503, b"the sim is switched off right now.")
        up.settimeout(None)
        upgrade = "upgrade" in (self.headers.get("Connection") or "").lower()
        lines = [f"{self.command} {self.path} HTTP/1.1"]
        for k, v in self.headers.items():
            low = k.lower()
            if low in ("connection", "keep-alive", "proxy-connection") and not upgrade:
                continue
            if low == "cookie":  # the game never sees the console's cookies, and only the console says who you are
                v = "; ".join(c.strip() for c in v.split(";") if not c.strip().startswith((COOKIE + "=", PLAY_COOKIE + "=", "sim=")))
                if not v:
                    continue
            lines.append(f"{k}: {v}")
        access = sim_access(self.app.cfg) if role else None
        if access:  # sign them in to the sim as player or operator, so nobody types the sim's own codes
            kept = [i for i, l in enumerate(lines) if l.lower().startswith("cookie:")]
            if kept:
                lines[kept[0]] += "; " + sim_cookie(access, role)
            else:
                lines.append("Cookie: " + sim_cookie(access, role))
        if not upgrade:
            lines.append("Connection: close")
        up.sendall(("\r\n".join(lines) + "\r\n\r\n").encode("latin-1"))
        self.close_connection = True

        def upstream():  # browser -> game (request body, WebSocket frames)
            try:
                while True:
                    data = self.rfile.read1(65536)
                    if not data:
                        break
                    up.sendall(data)
            except OSError:
                pass
            finally:
                try:
                    up.shutdown(socket.SHUT_WR)
                except OSError:
                    pass

        threading.Thread(target=upstream, daemon=True).start()
        try:
            while True:  # game -> browser
                data = up.recv(65536)
                if not data:
                    break
                self.connection.sendall(data)
        except OSError:
            pass
        finally:
            up.close()
            try:
                self.connection.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

    # -- ai.donald.cool

    def ai_role(self):
        """Who's at the chat page: ("owner", None), ("guest", their invite), or (None, None)."""
        try:
            jar = SimpleCookie(self.headers.get("Cookie", ""))
        except CookieError:
            return None, None
        if AI_COOKIE not in jar:
            return None, None
        kind, _, rest = jar[AI_COOKIE].value.partition(".")
        if kind == "inv":
            return ("guest", rest) if self.app.ai_invites.valid(rest) else (None, None)
        ok = kind.isdigit() and int(kind) > time.time() and hmac.compare_digest(rest, sign(self.app.cfg["secret"], f"ai|{kind}"))
        return ("owner", None) if ok else (None, None)

    @staticmethod
    def ai_code(token):
        """The code as people read and type it: ABCD-EFGH. The dash and capitals are optional."""
        return f"{token[:4]}-{token[4:]}".upper()

    def ai_invite_url(self, token):
        return f"https://{self.app.cfg['ai_host']}/join/{token}"

    def ai_join(self, raw, role):
        """A friend typed their code or opened their link: this browser gets into the chat, and only the chat."""
        if role == "owner":
            return self.redirect("/")  # donald trying the link out keeps his own pass
        ip = self.client_ip()
        if self.app.code_limiter.blocked(ip) or self.app.ai_code_flood.blocked("all"):
            return self.redirect("/?wait=1")
        token = normalize_code(raw)
        item = self.app.ai_invites.valid(token)
        if not item:
            self.app.code_limiter.fail(ip)
            self.app.ai_code_flood.fail("all")
            return self.redirect("/?bad=1")
        self.app.code_limiter.clear(ip)
        age = item["expires"] - int(time.time()) if item["expires"] else 365 * 86400
        self.send(303, extra={"Location": "/", "Set-Cookie":
                              f"{AI_COOKIE}=inv.{token}; Path=/; Max-Age={age}; HttpOnly; Secure; SameSite=Lax"})

    def ai_guest_ok(self, token):
        """Checked again while a friend waits and while a reply streams, so ending an invite or pausing is instant."""
        return bool(self.app.cfg["ai_guests"] and self.app.ai_invites.valid(token))

    def ai_guest_model(self, names):
        """The one model friends chat with. Swapping big models takes minutes, so they don't get to pick."""
        cfg = self.app.cfg
        for want in (cfg.get("ai_guest_model"), cfg.get("ai_preload"), cfg.get("ai_model")):
            for n in names:
                if want and (n == want or n == f"{want}:latest" or n.split(":")[0] == want):
                    return n
        return names[0] if names else ""

    def ai_only_model(self):
        """The friends' model, asked of Ollama now. OSError or ValueError when it isn't answering."""
        with self.ollama("/api/tags") as r:
            return self.ai_guest_model(sorted(m["name"] for m in json.load(r).get("models") or [] if m.get("name")))

    def ai_pass(self):
        """On pc.donald.cool: if you're logged in, hand you a short-lived pass for the chat page."""
        cfg = self.app.cfg
        if self.authed() != "cookie":
            return self.redirect("/login?next=/ai-pass")
        exp = int(time.time()) + 120
        self.app.activity.add("ai-opened", **self.where())
        self.redirect(f"https://{cfg['ai_host']}{PLAY_PASS}?pass={exp}.{sign(cfg['secret'], f'aipass|{exp}')}")

    def ai_gate(self, path, query):
        cfg = self.app.cfg
        get, post = self.command in ("GET", "HEAD"), self.command == "POST"
        if path.startswith("/__elu/static/") and get:
            return self.static(path[len("/__elu/static/"):])
        if path in ("/favicon.ico", "/favicon.png") and get:
            return self.static("favicon.png")
        if path == "/robots.txt" and get:
            return self.send(200, b"User-agent: *\nDisallow: /\n")
        if path == PLAY_PASS and get:
            exp, _, sig = query.get("pass", "").partition(".")
            if not (exp.isdigit() and int(exp) > time.time() and hmac.compare_digest(sig, sign(cfg["secret"], f"aipass|{exp}"))):
                return self.redirect("/")
            days = int(time.time()) + int(cfg["session_days"]) * 86400
            cookie = f"{days}.{sign(cfg['secret'], f'ai|{days}')}"
            return self.send(303, extra={"Location": "/", "Set-Cookie":
                                         f"{AI_COOKIE}={cookie}; Path=/; Max-Age={days - int(time.time())}; HttpOnly; Secure; SameSite=Lax"})
        role, guest = self.ai_role()
        m = re.fullmatch(r"/join/([^/]{4,40})/?", path)
        if m and get:
            return self.ai_join(m.group(1), role)
        if path == "/join" and get:  # the code box on the locked page
            return self.ai_join(query.get("code", ""), role)
        if not role:
            if get and path == "/":
                return self.static("ai-locked.html")
            if get and not path.startswith(("/api/", "/files")):  # a download must fail, not save the login page
                return self.redirect("/")
            return self.json({"error": "log in first"}, 401)
        if get and path == "/":
            return self.static("ai.html")
        if post and self.headers.get("X-Elu") != "1":
            return self.json({"error": "bad request"}, 403)  # blocks forms posted from other sites
        if guest and path != "/api/logout" and not cfg["ai_guests"]:
            return self.json({"error": "donald has paused the chat for friends. try again later."}, 403)
        if get and path == "/api/models":
            return self.ai_models(guest)
        if post and path == "/api/chat":
            return self.ai_chat(guest)
        if get and path == "/api/reply":
            return self.ai_reply(query, guest)
        if post and path in ("/api/stop", "/api/got"):
            return self.ai_reply_note(path, guest)
        m = re.fullmatch(r"/files/([A-Za-z0-9_-]{16})", path)
        if m and get:
            return self.ai_file(m.group(1), guest)
        m = re.fullmatch(r"/preview/([A-Za-z0-9_-]{16})", path)
        if m and get:
            return self.ai_preview(m.group(1), query.get("with", ""), guest)
        if get and path == "/files.zip":
            return self.ai_files_zip(query.get("ids", ""), guest)
        if post and path == "/api/chat-name":
            return self.ai_chat_name(guest)
        if post and path == "/api/logout":
            return self.json({"ok": True}, extra={"Set-Cookie": f"{AI_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax"})
        if not guest:  # donald only from here on
            return self.ai_owner(path, query, get, post)
        return self.json({"error": "not found"}, 404)

    def ai_warm(self, model):
        """donald is using the AI page: start loading the model now, so it's ready by the time he sends.
        The page only asks once someone actually clicks or types in it, so a tab Firefox restores doesn't."""
        app = self.app
        try:
            with self.ollama("/api/tags") as r:
                names = [m.get("name") for m in json.load(r).get("models") or []]
        except (OSError, ValueError):
            return self.json({"error": "Ollama isn't answering on the PC."}, 503)
        if model not in names:
            return self.json({"error": "no such model"}, 400)
        if self.ai_paused():
            return self.json({"error": self.SIM_PAUSE}, 503)
        app.ai_wanted = time.time()   # holds off the RAM buffer while it loads and you type
        warming = app.__dict__.setdefault("ai_warming", {})
        if time.time() - warming.get(model, 0) > 900:   # one load at a time per model
            warming[model] = time.time()

            def go():
                try:
                    with self.ollama("/api/generate", {"model": model, "keep_alive": "10m"}, timeout=900) as r:
                        r.read()
                except OSError:
                    pass
                finally:
                    warming.pop(model, None)
            threading.Thread(target=go, daemon=True).start()
        self.json({"ok": True})

    def ai_owner(self, path, query, get, post):
        """Repos, edits, projects and saved chats. Friends never get this far."""
        app = self.app
        try:
            if get and path == "/api/repo/files":
                return self.json({"files": list(app.ai_repos.files(query.get("repo", "")).items())})
            if get and path == "/api/repo/file":
                rel, text = app.ai_repos.read(query.get("repo", ""), query.get("path", ""))
                return self.json({"path": rel, "text": text})
            if post and path == "/api/repo/edit":
                d = self.body(4 * 1024 * 1024)
                blocks = [(str(find), str(put)) for find, put in d["blocks"]]
                out = app.ai_repos.edit(str(d["repo"]), str(d["path"]), blocks, d.get("sha"), d.get("apply") is True)
                if d.get("apply") is True:
                    app.activity.add("ai-edit", name=f"{d['repo']}/{out['path']}", **self.where())
                return self.json(out)
            if post and path == "/api/repo/undo":
                was = app.ai_repos.undo(self.body().get("undo", ""))
                app.activity.add("ai-undo", name=f"{was['repo']}/{was['path']}", **self.where())
                return self.json({"ok": True})
            if post and path == "/api/warm":
                return self.ai_warm(str(self.body().get("model") or ""))
            if get and path == "/api/projects":
                return self.json({"projects": app.ai_projects.all()})
            if post and path == "/api/projects":
                return self.json(app.ai_projects.put(self.body()))
            if post and path == "/api/projects/delete":
                app.ai_projects.delete(str(self.body().get("id", "")))
                return self.json({"ok": True})
            if get and path == "/api/chats":
                return self.json({"chats": app.ai_chats.all()})
            m = re.fullmatch(r"/api/chats/([a-z0-9]{6,32})(/delete)?", path)
            if m and get and not m.group(2):
                found = app.ai_chats.get(m.group(1))
                return self.json(found or {"error": "that chat isn't on the PC."}, 200 if found else 404)
            if m and post and m.group(2):
                app.ai_chats.delete(m.group(1))
                return self.json({"ok": True})
            if m and post:
                d = self.body(AI_MAX_BODY)
                chat = d["chat"]
                if not isinstance(chat, dict) or chat.get("id") != m.group(1) or not isinstance(chat.get("messages"), list):
                    return self.json({"error": "bad request"}, 400)
                rev = app.ai_chats.put(m.group(1), int(d.get("rev") or 0), chat)
                return self.json({"rev": rev} if rev else {"error": "changed on another device"}, 200 if rev else 409)
        except airepos.Problem as e:
            return self.json({"error": f"{e}."}, 409)
        except aistore.Full:
            return self.json({"error": "the PC's drive is nearly full."}, 507)
        except (ValueError, TypeError, KeyError, AttributeError) as e:
            return self.json({"error": str(e) if path == "/api/projects" else "bad request"}, 400)
        return self.json({"error": "not found"}, 404)

    def ollama(self, path, payload=None, timeout=10):
        url = str(self.app.cfg["ollama_url"]).rstrip("/") + path
        data = json.dumps(payload).encode() if payload is not None else None
        req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"})
        return urllib.request.urlopen(req, timeout=timeout)

    def ai_models(self, guest=None):
        cfg = self.app.cfg
        try:
            with self.ollama("/api/tags") as r:
                tags = json.load(r).get("models") or []
            try:
                with self.ollama("/api/ps", timeout=3) as r:
                    running = json.load(r).get("models") or []
            except (OSError, ValueError):
                running = []
            loaded = [m.get("name") for m in running]
            loaded_ctx = {m.get("name"): m.get("context_length") for m in running}
        except (OSError, ValueError):
            return self.json({"error": "Ollama isn't answering on the PC. Start Ollama, then try again."}, 503)
        models = [{"name": m.get("name"), "size": m.get("size"),
                   "params": (m.get("details") or {}).get("parameter_size", ""),
                   "family": (m.get("details") or {}).get("family", ""),
                   **self.ai_facts(m.get("name"), loaded_ctx.get(m.get("name")))} for m in tags if m.get("name")]
        models.sort(key=lambda m: m["name"])
        if guest:
            only = self.ai_guest_model([m["name"] for m in models])
            models = [m for m in models if m["name"] == only]
            loaded = [n for n in loaded if n == only]
        names = [m["name"] for m in models]
        want = str(cfg.get("ai_model") or "")
        default = want if want in names else next((n for n in names if n.split(":")[0] == want), names[0] if names else "")
        self.json({"name": cfg["name"], "models": models, "default": default, "loaded": loaded,
                   "system": bool(cfg.get("ai_system")), "guest": bool(guest), "paused": self.ai_paused(),
                   "files": bool(self.app.ai_files.base(cfg)),
                   "extra": len(str(cfg.get("ai_system") or "")) + (len(aifiles.HOWTO) if self.app.ai_files.base(cfg) else 0),
                   **({} if guest else {"repos": self.app.ai_repos.names(), "web": bool(cfg.get("ollama_key")),
                                        "projects": self.app.ai_projects.all()})})

    def ai_facts(self, name, context=None):
        """What a model can do (see pictures, use tools) and how much it can hold in memory, in tokens.
        Asked of Ollama once per model and remembered. The size it's loaded with, if it is, beats the rest."""
        seen = self.app.__dict__.setdefault("ai_known", {})
        if name not in seen:
            try:
                with self.ollama("/api/show", {"model": name}, timeout=5) as r:
                    d = json.load(r)
                can = d.get("capabilities") or []
                m = re.search(r"^num_ctx\s+(\d+)", str(d.get("parameters") or ""), re.M)
                seen[name] = {"vision": "vision" in can, "tools": "tools" in can, "context": int(m.group(1)) if m else 0}
            except (OSError, ValueError):
                return {"vision": False, "tools": False, "context": context or int(self.app.cfg["ai_context"])}
        if context:
            seen[name]["context"] = context
        return {**seen[name], "context": seen[name]["context"] or int(self.app.cfg["ai_context"])}

    SIM_PAUSE = "the AI is off while the sim is running, so the sim gets the PC's memory. it's back once the sim is switched off."

    def ai_paused(self):
        return self.SIM_PAUSE if SimRunner.answering(self.app.cfg) else ""

    def ai_chat(self, guest=None):
        """Start a reply, then follow it. It carries on if the page goes away: see aireplies.py."""
        app, cfg = self.app, self.app.cfg
        if self.ai_paused():
            return self.json({"error": self.SIM_PAUSE}, 503)
        if not guest:
            app.ai_last_chat = time.time()  # the preloader keeps the model while donald's chats come in
        n = int(self.headers.get("Content-Length") or 0)
        if n > (AI_GUEST_BODY if guest else AI_MAX_BODY):
            return self.json({"error": "that's too much to send at once. try smaller files, or start a new chat."}, 413)
        try:
            data = json.loads(self.rfile.read(n) or b"{}")
            model = str(data.get("model") or "")
            key = str(data.get("reply") or secrets.token_hex(12))
            messages = []
            for m in data.get("messages") or []:
                msg = {"role": str(m["role"]), "content": str(m["content"])}
                images = m.get("images") or []
                if not isinstance(images, list) or not all(isinstance(i, str) and re.fullmatch(r"[A-Za-z0-9+/=]+", i) for i in images):
                    raise ValueError("images must be base64 text")
                if images:
                    msg["images"] = images
                messages.append(msg)
        except (ValueError, TypeError, KeyError, AttributeError):
            return self.json({"error": "bad request"}, 400)
        if not model or not messages or any(m["role"] not in ("user", "assistant", "system") for m in messages) \
                or not re.fullmatch(r"[a-z0-9]{16,32}", key):
            return self.json({"error": "bad request"}, 400)
        going = app.ai_replies.find(guest, key)
        if going:  # the page asked again because the first answer never reached it
            return self.ai_follow(going, guest)
        naming = bool(data.get("naming"))
        system = [str(cfg.get("ai_system") or "")]
        files = tools = None
        chat = aifiles.chat_info(data, guest)
        if chat and app.ai_files.base(cfg):
            system.append(aifiles.HOWTO)
            if not naming:
                friend = app.ai_invites.valid(guest) if guest else None
                whose, where = f" ({friend['note'] or 'a friend'})" if friend else "", self.where()
                saved = lambda f: app.activity.add("ai-file", name=f["name"] + whose, **where)
                files = aifiles.Collector(app.ai_files, cfg, chat, saved)
        if not guest:
            project = app.ai_projects.get(str(data.get("project") or ""))
            if project and project["instructions"]:
                system.append(project["instructions"])
            repo = str(data.get("repo") or "")
            repo = repo if repo in app.ai_repos.names() else ""
            can = self.ai_facts(model)["tools"]
            look, web = repo if data.get("look") and can else "", str(cfg.get("ollama_key") or "") if data.get("web") and can else ""
            if repo:
                system.append(airepos.HOWTO.format(repo=repo))
            if look:
                system.append(airepos.LOOK)
            if web:
                system.append(aitools.WEB_HOWTO)
            if look or web:
                typed = "\n".join(str(m.get("typed") or "") for m in data["messages"] if m["role"] == "user")
                tools = aitools.Tools(app.ai_repos, look, web, typed)
        system = "\n\n".join(x for x in system if x)
        if system and messages[0]["role"] != "system":
            messages.insert(0, {"role": "system", "content": system})
        payload = {"model": model, "messages": messages, "stream": True}
        if isinstance(data.get("think"), bool):
            payload["think"] = data["think"]
        if tools:
            payload["tools"] = tools.specs
        if guest:
            try:
                payload["model"] = self.ai_only_model()
            except (OSError, ValueError):
                return self.json({"error": "Ollama isn't answering on the PC."}, 503)
            payload["think"] = False
            payload["options"] = {"num_predict": AI_GUEST_TOKENS}
        if naming:
            payload["options"] = {"num_predict": 60 if payload.get("think") is not True else 1500}
        reply = app.ai_replies.start(guest, key, lambda r: self.ai_work(r, payload, guest, files, None if naming else tools))
        if not reply:
            return self.json({"error": "you already have a few replies on the way. wait for one to finish."}, 429)
        if guest and not naming:  # the page also asks for a title after a first reply; that isn't a message
            item = app.ai_invites.valid(guest)
            if item and not item["uses"]:
                app.activity.add("ai-invite-used", name=item["note"] or "ai invite", **self.where())
            app.ai_invites.used(guest)
        self.ai_follow(reply, guest)

    def ai_reply(self, query, guest=None):
        """Pick a reply back up, from its beginning. With peek, only say whether it's finished."""
        reply = self.app.ai_replies.find(guest, query.get("id", ""))
        if not reply:
            return self.json({"error": "the PC doesn't have that reply any more."}, 404)
        if query.get("peek"):
            return self.json({"done": reply.done})
        self.ai_follow(reply, guest)

    def ai_reply_note(self, path, guest=None):
        """The page says stop, or that it has the whole reply saved."""
        try:
            reply = self.app.ai_replies.find(guest, str(self.body().get("id", "")))
        except (ValueError, AttributeError):
            return self.json({"error": "bad request"}, 400)
        if reply and path == "/api/stop":
            reply.stop()
        elif reply:
            reply.got = time.time()
        self.json({"ok": True})

    def ai_follow(self, reply, guest=None):
        # Server-sent events, so Cloudflare passes each piece along as it comes instead of holding the reply.
        # Something goes out at least every 10 seconds, since Cloudflare drops a request that's silent for 100.
        self.head(200, "text/event-stream; charset=utf-8", extra={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
        self.close_connection = True
        for news in reply.follow():
            if isinstance(news, str):
                self.wfile.write(f": {news}\n\n".encode())
            else:
                self.wfile.write(b"".join(b"data: " + json.dumps(e).encode() + b"\n\n" for e in news))
            self.wfile.flush()

    # The rest runs in the reply's own thread, after the request that started it may be long gone,
    # so it must not touch the connection.

    def ai_work(self, reply, payload, guest=None, files=None, tools=None):
        app = self.app
        if guest:
            self.ai_wait_turn(reply, guest)
            try:
                return self.ai_write(reply, payload, guest, files)
            finally:
                app.ai_turn.release()
        with app.ai_count:
            app.ai_owner_chats += 1
        try:
            self.ai_write(reply, payload, None, files, tools)
        finally:
            with app.ai_count:
                app.ai_owner_chats -= 1
            app.ai_last_chat = time.time()

    def ai_wait_turn(self, reply, guest):
        """Hold a friend's chat until no other friend's reply, and none of donald's, is running."""
        while True:
            if reply.stopped:
                raise aireplies.Stopped
            if not self.ai_guest_ok(guest):
                raise aireplies.Stopped("this chat was closed by donald.")
            if self.app.ai_owner_chats:
                time.sleep(1)
            elif self.app.ai_turn.acquire(timeout=1):
                return

    def ai_watch_load(self, reply, model):
        """While nothing has come back yet, tell the page whether the model is loading or reading.
        Also ends a friend's reply if their invite ends before the first word."""
        while not reply.done and reply.status in ("loading", "reading"):
            if reply.by and not self.ai_guest_ok(reply.by):
                return reply.hang_up()
            try:
                with self.ollama("/api/ps", timeout=3) as r:
                    names = [m.get("name") for m in json.load(r).get("models") or []]
                if reply.status in ("loading", "reading"):
                    reply.say("reading" if model in names else "loading")
            except (OSError, ValueError):
                pass
            time.sleep(3)

    def ai_write(self, reply, payload, guest=None, files=None, tools=None):
        """Ask Ollama and pass the answer on. When the model uses a tool, do that and ask again."""
        model, tries, rounds, written = payload["model"], 0, 0, 0
        reply.say("loading")
        threading.Thread(target=self.ai_watch_load, args=(reply, model), daemon=True).start()
        while True:
            said, thought, calls, last = "", "", [], None
            try:
                for d in aireplies.ask_ollama(reply, str(self.app.cfg["ollama_url"]), payload):
                    if guest and not self.ai_guest_ok(guest):
                        raise aireplies.Stopped("this chat was closed by donald.")
                    if d.get("error"):
                        return reply.emit({"error": ollama_error(str(d["error"]), model)})
                    msg = d.get("message") or {}
                    calls += msg.get("tool_calls") or []
                    said += msg.get("content") or ""
                    thought += msg.get("thinking") or ""
                    if msg.get("content") or msg.get("thinking"):
                        reply.say("writing")
                        reply.emit({"message": {k: msg[k] for k in ("content", "thinking") if msg.get(k)}})
                    if files:  # files go out before the line that says done
                        for f in files.feed(msg.get("content") or "", bool(d.get("done")) and not calls):
                            reply.emit({"file": f})
                    if d.get("done"):
                        last = d
            except OSError as e:
                if guest and not self.ai_guest_ok(guest):
                    raise aireplies.Stopped("this chat was closed by donald.") from None
                if said or thought or tries >= 3:
                    print(f"ai reply: {e!r}")
                    return reply.emit({"error": "Ollama stopped partway. tap retry." if said or thought
                                       else "Ollama isn't answering on the PC. Start Ollama, then try again."})
                tries += 1  # it may be starting up, or was just restarted
                for _ in range(10):
                    if reply.stopped:
                        raise aireplies.Stopped from None
                    time.sleep(.5)
                continue
            written += last.get("eval_count") or 0
            if not calls or not tools:
                keep = ("done", "done_reason", "eval_count", "eval_duration", "prompt_eval_count", "prompt_eval_duration")
                return reply.emit({**{k: last[k] for k in keep if k in last}, "written": written, "rounds": rounds})
            if said and not said.endswith("\n"):
                reply.emit({"message": {"content": "\n\n"}})
                if files:
                    files.feed("\n\n")
            used = (last.get("prompt_eval_count") or 0) + (last.get("eval_count") or 0)
            room = (self.ai_facts(model)["context"] - used - aitools.RESERVE) * 3  # tokens to characters, on the safe side
            payload["messages"].append({"role": "assistant", "content": said, "tool_calls": calls, **({"thinking": thought} if thought else {})})
            for call in calls[:6]:
                if reply.stopped:
                    raise aireplies.Stopped
                fn = call.get("function") or {}
                name = str(fn.get("name") or "")
                reply.say("looking")
                text, note = tools.run(name, fn.get("arguments"), room)
                room -= len(text)
                payload["messages"].append({"role": "tool", "tool_name": name, "content": text})
                if note:
                    reply.emit({"step": note})
            rounds += 1
            if rounds >= aitools.MAX_ROUNDS or room < 1000:
                payload.pop("tools", None)  # time to answer
                tools = None
            reply.say("reading")

    def ai_preview(self, key, others, guest=None):
        """A web page the AI made, shown in a sealed frame. Styles and scripts it wrote alongside are put inline."""
        app = self.app
        found = app.ai_files.find(app.cfg, key, guest)
        if not found or not found[1].lower().endswith((".html", ".htm", ".svg")):
            return self.send(404, b"that page isn't on the PC any more.")
        page = found[0].read_text("utf-8", "replace")
        if found[1].lower().endswith(".svg"):
            page = f'<!DOCTYPE html><body style="margin:0;background:#fff">{page}'
        beside = {}
        for k in others.split(",")[:aifiles.MAX_FILES]:
            f = app.ai_files.find(app.cfg, k, guest) if k else None
            if f and f[1].lower().endswith((".css", ".js")):
                beside[f[1].lower()] = f[0]

        def inline(m):
            name = re.split(r"[/\\]", m.group(2).split("?")[0])[-1].lower()
            if name not in beside or "://" in m.group(2):
                return m.group(0)
            kind = "text/css" if name.endswith(".css") else "text/javascript"
            data = base64.b64encode(beside[name].read_bytes()).decode()
            return m.group(0).replace(m.group(2), f"data:{kind};charset=utf-8;base64,{data}", 1)

        page = re.sub(r"""<link\b[^>]*?\bhref=(["'])(.*?)\1[^>]*>""", inline, page, flags=re.I | re.S)
        page = re.sub(r"""<script\b[^>]*?\bsrc=(["'])(.*?)\1[^>]*>\s*</script\s*>""", inline, page, flags=re.I | re.S)
        self.send(200, page.encode("utf-8", "replace"), "text/html; charset=utf-8",
                  {"Content-Security-Policy": PREVIEW_CSP, "X-Frame-Options": "SAMEORIGIN"})

    def ai_file(self, key, guest=None):
        """A file the AI made, always as a download: it never opens as a page on this address."""
        found = self.app.ai_files.find(self.app.cfg, key, guest)
        if not found:
            return self.send(404, b"that file isn't on the PC any more.")
        self.send_file(*found)

    def ai_files_zip(self, ids, guest=None):
        """Every file from one reply, under their own names."""
        found = [f for f in (self.app.ai_files.find(self.app.cfg, k, guest) for k in ids.split(",")[:aifiles.MAX_FILES]) if f]
        if not found:
            return self.send(404, b"those files aren't on the PC any more.")
        entries, used = [], set()
        for path, name in found:
            stem, dot, ext = name.rpartition(".")
            arc, n = name, 2
            while arc.lower() in used:
                arc, n = (f"{stem} ({n}).{ext}" if stem else f"{name} ({n})"), n + 1
            used.add(arc.lower())
            entries.append((path, arc))
        self.send_zip(f"{found[0][0].parent.name}.zip", entries)

    def ai_chat_name(self, guest=None):
        """The chat got a name, or a new one: its folder of files is renamed to match."""
        try:
            chat = aifiles.chat_info(self.body(), guest)
        except ValueError:
            chat = None
        if not chat:
            return self.json({"error": "bad request"}, 400)
        self.app.ai_files.rename(self.app.cfg, chat)
        self.json({"ok": True})

    def list_ai_invites(self):
        rows = [{"token": t, "code": self.ai_code(t), "url": self.ai_invite_url(t), "live": Invites.live(i), **i}
                for t, i in self.app.ai_invites.all().items()]
        rows.sort(key=lambda r: -r["created"])
        self.json({"invites": rows, "on": bool(self.app.cfg["ai_guests"])})

    def list_invites(self):
        rows = [{"token": t, "code": t, "url": self.invite_url(t), "live": Invites.live(i), **i}
                for t, i in self.app.invites.all().items()]
        rows.sort(key=lambda r: -r["created"])
        self.json({"invites": rows, "host": self.app.cfg["play_host"], "sim_linked": sim_access(self.app.cfg) is not None})

    # -- owner

    def files(self, root, rel):
        roots = self.app.cfg["roots"]
        if not roots:
            return self.json({"roots": [], "entries": []})
        root = root if root in roots else next(iter(roots))
        try:
            base, target = self.app.resolve(root, rel)
        except PermissionError as e:
            return self.json({"error": str(e)}, 403)
        if not target.is_dir():
            return self.json({"error": "not a folder"}, 404)
        entries = []
        with os.scandir(target) as it:
            for entry in it:
                try:
                    st = entry.stat()
                    is_dir = entry.is_dir()
                except OSError:
                    continue
                entries.append({"name": entry.name, "dir": is_dir,
                                "size": None if is_dir else st.st_size, "mtime": round(st.st_mtime)})
                if len(entries) >= 2000:
                    break
        entries.sort(key=lambda e: (not e["dir"], e["name"].lower()))
        here = target.relative_to(base).as_posix()
        self.json({"roots": list(roots), "root": root, "path": "" if here == "." else here, "entries": entries})

    def raw(self, root, rel, download):
        """The owner's own copy of a file: played in the page, or saved to this device."""
        try:
            _, path = self.app.resolve(root, rel)
        except PermissionError as e:
            return self.json({"error": str(e)}, 403)
        if not path.is_file():
            return self.json({"error": "file not found"}, 404)
        if download:
            log = lambda: self.app.activity.add("fetched", name=path.name, **self.where())
            return self.send_file(path, path.name, log)
        return self.send_file(path, path.name, inline_type=AUDIO_TYPES.get(path.suffix.lower()) or "application/octet-stream")

    def zip_picks(self, root, rels):
        """Several picked files as one .zip, flat, with clashing names numbered."""
        paths = []
        for rel in rels[:500]:
            try:
                paths.append(self.app.resolve(root, rel)[1])
            except PermissionError:
                continue
        entries = flat_entries(paths)
        if not entries:
            return self.json({"error": "nothing to zip"}, 404)
        log = lambda: self.app.activity.add("fetched", name=f"{len(entries)} files as .zip", **self.where())
        self.send_zip(f"picks-{time.strftime('%Y%m%d-%H%M')}.zip", entries, log)

    def search(self, root, q, audio_only):
        """Find files by name anywhere under a shared folder. Stops at 300 hits or 4 seconds."""
        words = q.lower().split()
        if not words:
            return self.json({"results": []})
        try:
            base, _ = self.app.resolve(root, "")
        except PermissionError as e:
            return self.json({"error": str(e)}, 403)
        results, deadline, done = [], time.time() + 4, True
        for folder, dirs, names in os.walk(base):
            dirs.sort(key=str.lower)
            for name in sorted(names, key=str.lower):
                low = name.lower()
                if audio_only and Path(low).suffix not in AUDIO_TYPES:
                    continue
                if all(w in low for w in words):
                    full = Path(folder) / name
                    try:
                        size = full.stat().st_size
                    except OSError:
                        continue
                    results.append({"name": name, "size": size, "path": full.relative_to(base).as_posix()})
            if len(results) >= 300 or time.time() > deadline:
                done = False
                break
        self.json({"root": root, "results": results[:300], "complete": done})

    def create_share(self, who):
        data = self.body()
        try:
            if isinstance(data.get("items"), list):  # a pack: several picked files behind one link
                paths = [self.app.resolve(str(it.get("root", "")), str(it.get("path", "")))[1]
                         for it in data["items"][:200] if isinstance(it, dict)]
                token, item = self.app.shares.create_pack(paths, data.get("name", ""), data.get("hours", 72),
                                                          data.get("max", 0), data.get("note", ""))
            else:
                if who == "local" and data.get("abs"):
                    path = Path(data["abs"])  # from `console.py share` on the PC itself: any file it can read
                else:
                    _, path = self.app.resolve(str(data.get("root", "")), str(data.get("path", "")))
                token, item = self.app.shares.create(path, data.get("hours", 72), data.get("max", 0), data.get("note", ""))
        except PermissionError as e:
            return self.json({"error": str(e)}, 403)
        except FileNotFoundError:
            return self.json({"error": "file not found"}, 404)
        except (TypeError, ValueError):
            return self.json({"error": "bad settings"}, 400)
        self.app.activity.add("link-made", name=item["name"], **self.where())
        item = {k: v for k, v in item.items() if k not in ("path", "pack")} | {"count": len(item.get("pack") or [1])}
        self.json({"token": token, "url": f"{self.app.cfg['public_url']}/s/{token}", **item})

    def list_shares(self):
        base = self.app.cfg["public_url"]
        rows = []
        for token, item in self.app.shares.all().items():
            problem = Shares.problem(item)
            item.pop("path")  # the page only needs the name
            item["count"] = len(item.pop("pack", None) or [])
            rows.append({"token": token, "url": f"{base}/s/{token}", "problem": problem, **item})
        rows.sort(key=lambda r: -r["created"])
        self.json(rows)


# ---------------------------------------------------------------- command line

def serve():
    app = App()
    cfg = app.cfg
    if sys.stderr is None:  # started by pythonw: send messages to a log file
        sys.stdout = sys.stderr = open(DATA / "console.log", "a", buffering=1, encoding="utf-8")
    app.monitor.start()
    OllamaKeeper(app).start()
    Preloader(app).start()
    server = ThreadingHTTPServer((cfg["host"], int(cfg["port"])), Handler)
    server.daemon_threads = True
    server.app = app
    print(f"{time.strftime('%Y-%m-%d %H:%M:%S')} console on http://{cfg['host']}:{cfg['port']} "
          f"(public: {cfg['public_url']})")
    if not cfg["password_hash"]:
        print("no password set yet: run  py console.py password")
    if psutil is None:
        print("psutil is missing, so hardware numbers are off: py -m pip install psutil")
    server.serve_forever()


def set_password():
    while True:
        pw = getpass.getpass("new console password (12+ characters): ")
        if len(pw) < 12:
            print("too short. a few random words works well.")
            continue
        if pw != getpass.getpass("again: "):
            print("those didn't match.")
            continue
        break
    cfg = load_config()
    cfg["password_hash"] = hash_password(pw)
    cfg["secret"] = secrets.token_hex(32)
    save_json(CONFIG_PATH, cfg)
    print("password saved. every browser has been signed out.")


def logout_all():
    cfg = load_config()
    cfg["secret"] = secrets.token_hex(32)
    save_json(CONFIG_PATH, cfg)
    print("every browser has been signed out.")


def make_link(args):
    cfg = load_config()
    urls = []
    for raw in args.paths:
        path = Path(raw).resolve()
        if not path.exists():
            print(f"not found: {raw}")
            continue
        body = json.dumps({"abs": str(path), "hours": args.hours, "max": args.max, "note": args.note}).encode()
        request = urllib.request.Request(f"http://127.0.0.1:{cfg['port']}/api/shares", data=body, method="POST",
                                         headers={"Content-Type": "application/json", "X-Elu-Key": local_key()})
        try:  # through the running console, so it stays the only writer of shares.json
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            url = json.loads(opener.open(request, timeout=10).read())["url"]
        except OSError:  # console not running: write the link directly
            token, _ = Shares().create(path, args.hours, args.max, args.note)
            url = f"{cfg['public_url']}/s/{token}"
        print(f"{path.name}\n  {url}")
        urls.append(url)
    if args.copy and urls and WINDOWS:
        subprocess.run("clip", input="\n".join(urls), text=True, creationflags=NO_WINDOW)
        print("copied to the clipboard.")


def main():
    parser = argparse.ArgumentParser(description="Elucidator console")
    sub = parser.add_subparsers(dest="cmd")
    sub.add_parser("serve")
    sub.add_parser("password")
    sub.add_parser("logout-all")
    share = sub.add_parser("share")
    share.add_argument("paths", nargs="+")
    share.add_argument("--hours", type=float, default=72, help="0 = never expires")
    share.add_argument("--max", type=int, default=0, help="most downloads, 0 = no limit")
    share.add_argument("--note", default="")
    share.add_argument("--copy", action="store_true", help="copy the link to the clipboard")
    args = parser.parse_args()
    if args.cmd == "password":
        set_password()
    elif args.cmd == "logout-all":
        logout_all()
    elif args.cmd == "share":
        make_link(args)
    else:
        serve()


if __name__ == "__main__":
    main()
