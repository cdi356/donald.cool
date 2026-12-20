#!/usr/bin/env python3
"""Elucidator console: a password-locked dashboard, file browser and share links for the home PC.

    py console.py                    start the console on 127.0.0.1:8470 (Cloudflare Tunnel publishes it)
    py console.py password           set or change the password (signs every browser out)
    py console.py share PATH...      make a share link for a file or folder on this PC
                  [--hours 72] [--max 0] [--note TEXT] [--copy]
    py console.py logout-all         sign every browser out

ai.donald.cool (behind the same password) chats with the models Ollama runs on this PC.

Standard library only, plus psutil for the hardware numbers (pip install psutil).
Settings live in config.json next to this file; links and the activity log live in data/.
"""

import argparse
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
import urllib.parse
import urllib.error
import urllib.request
import zipfile
from collections import defaultdict, deque
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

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
ACTIVITY_PATH = DATA / "activity.jsonl"
LOCAL_KEY_PATH = DATA / "local.key"
CHATS_DIR = DATA / "chats"

COOKIE = "elu"
PLAY_COOKIE = "elu_play"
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
    "ai_host": "ai.donald.cool",
    "ollama_url": "http://127.0.0.1:11434",
    "ollama_exe": "",  # blank: find ollama.exe on its own
    "roots": {},
    "session_days": 30,
    "password_hash": "",
    "secret": "",
}

STATIC_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
}

AUDIO_TYPES = {
    ".wav": "audio/wav", ".mp3": "audio/mpeg", ".flac": "audio/flac", ".ogg": "audio/ogg", ".opus": "audio/ogg",
    ".m4a": "audio/mp4", ".aac": "audio/aac", ".aif": "audio/aiff", ".aiff": "audio/aiff",
}

CSP = ("default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; "
       "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")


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


# Invite codes are 4 letters, easy to type on a VR keyboard. No I or O, which look like 1 and 0.
CODE_LETTERS = "abcdefghjklmnpqrstuvwxyz"


def new_code(taken):
    rng = secrets.SystemRandom()
    while True:
        code = "".join(rng.choice(CODE_LETTERS) for _ in range(4))
        if code not in taken:
            return code


def normalize_code(text):
    """'ABCD', 'abcd' and 'a b c d' are all the same code."""
    return re.sub(r"[^a-z0-9]", "", urllib.parse.unquote_plus(str(text)).lower())


_sim_cache = {"path": None, "mtime": None, "access": None}


def sim_folder(cfg):
    return Path(cfg.get("sim_dir") or HERE.parent.parent / "the-simulation")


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
            self.proc = subprocess.Popen([sys.executable, "serve.py", str(self.port(cfg)), "--online"], cwd=folder,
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
    """Links that let a friend into the sim, and only the sim, until they end."""

    def __init__(self):
        self.lock = threading.Lock()
        self.items = load_json(INVITES_PATH, {})

    def create(self, hours, note=""):
        now = time.time()
        item = {"created": round(now), "expires": round(now + float(hours) * 3600), "note": str(note or "")[:100], "uses": 0}
        with self.lock:
            token = new_code(self.items)
            self.items[token] = item
            cutoff = now - 7 * 86400  # forget invites a week after they end
            self.items = {t: i for t, i in self.items.items() if i["expires"] > cutoff}
            save_json(INVITES_PATH, self.items)
        return token, item

    def valid(self, token):
        with self.lock:
            item = self.items.get(token)
            return dict(item) if item and item["expires"] > time.time() else None

    def used(self, token):
        with self.lock:
            if token in self.items:
                self.items[token]["uses"] += 1
                save_json(INVITES_PATH, self.items)

    def revoke(self, token):
        with self.lock:
            item = self.items.pop(token, None)
            save_json(INVITES_PATH, self.items)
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


# ---------------------------------------------------------------- ai.donald.cool: Ollama and saved chats

MODEL_RE = r"[A-Za-z0-9._:/@-]{1,200}"
DIRECT = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # straight to Ollama, never via a proxy


class Ollama:
    """Talks to Ollama on this PC, and starts it if it isn't running (the console starts at boot, Ollama at login)."""

    def __init__(self):
        self.lock = threading.Lock()
        self.tried = 0

    @staticmethod
    def exe(cfg):
        found = cfg.get("ollama_exe") or shutil.which("ollama")
        if not found and WINDOWS and os.environ.get("LOCALAPPDATA"):
            guess = Path(os.environ["LOCALAPPDATA"]) / "Programs" / "Ollama" / "ollama.exe"
            found = str(guess) if guess.is_file() else None
        return found

    @staticmethod
    def open(cfg, path, body=None, timeout=10, method=None):
        data = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(cfg["ollama_url"].rstrip("/") + path, data=data, method=method,
                                         headers={"Content-Type": "application/json"})
        return DIRECT.open(request, timeout=timeout)

    def start(self, cfg):
        """Start `ollama serve` in the background, at most every 30 seconds. False if there's no Ollama to start."""
        exe = self.exe(cfg)
        if not exe:
            return False
        with self.lock:
            if time.time() - self.tried < 30:
                return True
            self.tried = time.time()
            DATA.mkdir(parents=True, exist_ok=True)
            flags = NO_WINDOW | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
            try:
                with open(DATA / "ollama.log", "ab") as log:
                    subprocess.Popen([exe, "serve"], stdout=log, stderr=log, stdin=subprocess.DEVNULL,
                                     creationflags=flags, start_new_session=not WINDOWS)
            except OSError as e:
                print(f"couldn't start ollama ({exe}): {e}")
                return False
            print(f"{time.strftime('%Y-%m-%d %H:%M:%S')} started ollama: {exe}")
        return True

    def models(self, cfg):
        try:
            with self.open(cfg, "/api/tags", timeout=4) as r:
                tags = json.loads(r.read())
        except (OSError, ValueError):
            starting = self.start(cfg)
            return {"running": False, "starting": starting, "models": []}
        rows = [{"name": m.get("name"), "size": m.get("size"),
                 "params": (m.get("details") or {}).get("parameter_size", ""),
                 "quant": (m.get("details") or {}).get("quantization_level", ""),
                 "modified": m.get("modified_at", "")} for m in tags.get("models", [])]
        rows.sort(key=lambda m: m["name"] or "")
        return {"running": True, "models": rows}


class Chats:
    """Saved conversations, one JSON file each in data/chats, so they follow you from the laptop to the phone."""

    def __init__(self):
        self.lock = threading.Lock()
        CHATS_DIR.mkdir(parents=True, exist_ok=True)

    @staticmethod
    def _path(chat_id):
        if not re.fullmatch(TOKEN_RE, chat_id or ""):
            raise KeyError(chat_id)
        return CHATS_DIR / f"{chat_id}.json"

    def all(self):
        rows = []
        for f in CHATS_DIR.glob("*.json"):
            try:
                c = json.loads(f.read_text("utf-8"))
            except (OSError, ValueError):
                continue
            rows.append({"id": c["id"], "title": c.get("title", ""), "model": c.get("model", ""),
                         "updated": c.get("updated", 0), "count": len(c.get("messages", []))})
        rows.sort(key=lambda r: -r["updated"])
        return rows

    def get(self, chat_id):
        try:
            return json.loads(self._path(chat_id).read_text("utf-8"))
        except (KeyError, OSError, ValueError):
            return None

    def save(self, data):
        chat_id = str(data.get("id") or "") or secrets.token_urlsafe(9)
        path = self._path(chat_id)
        messages = []
        for m in data.get("messages") or []:
            if isinstance(m, dict) and m.get("role") in ("user", "assistant"):
                keep = {"role": m["role"], "content": str(m.get("content", ""))}
                if m.get("thinking"):
                    keep["thinking"] = str(m["thinking"])
                if m.get("model"):
                    keep["model"] = str(m["model"])[:200]
                messages.append(keep)
        chat = {"id": chat_id, "title": str(data.get("title") or "")[:80], "model": str(data.get("model") or "")[:200],
                "system": str(data.get("system") or "")[:20000], "messages": messages, "updated": int(time.time())}
        with self.lock:
            save_json(path, chat)
        return chat

    def delete(self, chat_id):
        try:
            self._path(chat_id).unlink()
            return True
        except (KeyError, OSError):
            return False


def ollama_error(e):
    try:
        return "ollama: " + json.loads(e.read()).get("error", str(e))
    except (OSError, ValueError):
        return f"ollama: {e}"


def clean_messages(raw, system=""):
    """What Ollama gets: plain role/content pairs, with the chat's system prompt first."""
    out = [{"role": "system", "content": system}] if system.strip() else []
    for m in raw or []:
        if isinstance(m, dict) and m.get("role") in ("user", "assistant") and isinstance(m.get("content"), str):
            out.append({"role": m["role"], "content": m["content"]})
    return out


# ---------------------------------------------------------------- the web server

class App:
    def __init__(self):
        DATA.mkdir(parents=True, exist_ok=True)
        self._cfg, self._mtime = None, None
        self.shares = Shares()
        self.invites = Invites()
        self.sim = SimRunner()
        self.ollama = Ollama()
        self.chats = Chats()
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
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Content-Security-Policy", CSP)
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

    def static(self, name):
        path = (WEB / name).resolve()
        if path.parent != WEB.resolve() or not path.is_file() or path.suffix not in STATIC_TYPES:
            return self.send(404, b"not found")
        self.send(200, path.read_bytes(), STATIC_TYPES[path.suffix])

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
        if path == "/ai-pass" and get:
            return self.ai_pass()
        if host and host == str(self.app.cfg.get("ai_host") or "").lower():
            return self.ai_gate(path, query)

        # anyone
        if path == "/api/pulse" and get:
            return self.pulse()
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
            return self.static("console.html") if who else self.redirect("/login")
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
        if path.startswith("/api/ai/"):
            return self.ai_api(path, get, post)
        return self.json({"error": "not found"}, 404)

    # -- ai.donald.cool

    def ai_pass(self):
        """On pc.donald.cool: if you're logged in, hand you a short-lived pass for ai.donald.cool, so one login does both."""
        cfg = self.app.cfg
        if self.authed() != "cookie":
            return self.redirect("/login?next=/ai-pass")
        exp = int(time.time()) + 120
        ticket = f"{exp}.{sign(cfg['secret'], f'aipass|{exp}')}"
        self.redirect(f"https://{cfg['ai_host']}{PLAY_PASS}?pass={ticket}")

    def ai_gate(self, path, query):
        """ai.donald.cool: the chat page and its API, and nothing else of the console's."""
        cfg = self.app.cfg
        get = self.command in ("GET", "HEAD")
        if path.startswith("/static/") and get:
            return self.static(path[len("/static/"):])
        if path in ("/favicon.ico", "/favicon.png") and get:
            return self.static("favicon.png")
        if path == "/robots.txt" and get:
            return self.send(200, b"User-agent: *\nDisallow: /\n")
        if path == PLAY_PASS and get:
            exp, _, sig = query.get("pass", "").partition(".")
            if not (exp.isdigit() and int(exp) > time.time() and hmac.compare_digest(sig, sign(cfg["secret"], f"aipass|{exp}"))):
                return self.send(403, b"that pass ran out. go to pc.donald.cool/ai-pass again.")
            value, until = make_session(cfg)
            return self.send(303, extra={"Location": "/", "Set-Cookie":
                                         f"{COOKIE}={value}; Path=/; Max-Age={until - int(time.time())}; HttpOnly; Secure; SameSite=Lax"})
        who = self.authed()
        if path == "/" and get:  # not logged in here yet: log in on pc.donald.cool, which sends you back with a pass
            return self.static("ai.html") if who else self.redirect(f"{cfg['public_url']}/ai-pass")
        if not path.startswith("/api/"):
            return self.send(404, b"not found")
        if not who:
            return self.json({"error": "log in first"}, 401)
        if self.command == "POST" and who == "cookie" and self.headers.get("X-Elu") != "1":
            return self.json({"error": "bad request"}, 403)
        if path == "/api/logout" and self.command == "POST":
            return self.json({"ok": True}, extra={"Set-Cookie": f"{COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax"})
        if path.startswith("/api/ai/"):
            return self.ai_api(path, get, self.command == "POST")
        return self.json({"error": "not found"}, 404)

    def ai_api(self, path, get, post):
        cfg, app = self.app.cfg, self.app
        if get and path == "/api/ai/models":
            return self.json({**app.ollama.models(cfg), "console": cfg["public_url"]})
        if get and path == "/api/ai/chats":
            return self.json(app.chats.all())
        m = re.fullmatch(rf"/api/ai/chats/({TOKEN_RE})", path)
        if get and m:
            chat = app.chats.get(m.group(1))
            return self.json(chat) if chat else self.json({"error": "no such chat"}, 404)
        if post and path == "/api/ai/chats":
            try:
                return self.json(app.chats.save(self.body(8 << 20)))
            except KeyError:
                return self.json({"error": "bad chat id"}, 400)
        if post and path == "/api/ai/chats/delete":
            return self.json({"ok": app.chats.delete(str(self.body().get("id", "")))})
        if post and path == "/api/ai/chat":
            return self.ai_chat(self.body(8 << 20))
        if post and path == "/api/ai/pull":
            name = str(self.body().get("model", "")).strip()
            if not re.fullmatch(MODEL_RE, name):
                return self.json({"error": "that doesn't look like a model name"}, 400)
            app.activity.add("model-pull", name=name, **self.where())
            return self.ai_stream("/api/pull", {"model": name, "stream": True})
        if post and path == "/api/ai/delete":
            name = str(self.body().get("model", ""))
            if not re.fullmatch(MODEL_RE, name):
                return self.json({"error": "bad model name"}, 400)
            try:
                with app.ollama.open(cfg, "/api/delete", {"model": name}, method="DELETE"):
                    pass
            except urllib.error.HTTPError as e:
                return self.json({"error": ollama_error(e)}, 502)
            except OSError:
                return self.json({"error": "ollama isn't running."}, 503)
            app.activity.add("model-deleted", name=name, **self.where())
            return self.json({"ok": True})
        return self.json({"error": "not found"}, 404)

    def ai_chat(self, data):
        model = str(data.get("model", ""))
        if not re.fullmatch(MODEL_RE, model):
            return self.json({"error": "pick a model first"}, 400)
        messages = clean_messages(data.get("messages"), str(data.get("system") or ""))
        if not messages or messages[-1]["role"] != "user":
            return self.json({"error": "nothing to answer"}, 400)
        payload = {"model": model, "messages": messages, "stream": True}
        try:
            temp = float(data["temperature"])
            payload["options"] = {"temperature": max(0.0, min(2.0, temp))}
        except (KeyError, TypeError, ValueError):
            pass
        return self.ai_stream("/api/chat", payload)

    def ai_stream(self, path, payload):
        """Pass Ollama's line-by-line answer to the browser as server-sent events, which Cloudflare doesn't hold back.
        Closing the page (or pressing stop) drops the connection, and Ollama stops generating."""
        cfg = self.app.cfg
        try:
            upstream = self.app.ollama.open(cfg, path, payload, timeout=600)  # a big model can take a while to load
        except urllib.error.HTTPError as e:
            return self.json({"error": ollama_error(e)}, 502)
        except OSError:
            starting = self.app.ollama.start(cfg)
            msg = ("ollama wasn't running. starting it now: try again in a few seconds." if starting
                   else "ollama isn't installed on the PC. see elucidator/README.md.")
            return self.json({"error": msg}, 503)
        self.close_connection = True
        self.head(200, "text/event-stream; charset=utf-8", extra={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
        try:
            for line in upstream:
                line = line.strip()
                if line:
                    self.wfile.write(b"data: " + line + b"\n\n")
                    self.wfile.flush()
        finally:
            upstream.close()

    # -- public

    def pulse(self):
        cfg = self.app.cfg
        if not cfg["public_pulse"]:
            return self.json({"error": "off"}, 404)
        extra = {"Vary": "Origin"}
        origin = self.headers.get("Origin")
        if origin in cfg["pulse_origins"]:
            extra["Access-Control-Allow-Origin"] = origin
        self.json({"name": cfg["name"], **self.app.monitor.pulse(cfg.get("public_detail", True))}, extra=extra)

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

    def list_invites(self):
        rows = [{"token": t, "code": t, "url": self.invite_url(t), "live": i["expires"] > time.time(), **i}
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
