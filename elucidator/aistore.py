"""Donald's chats and projects, kept in data/ so every device he logs in on shows the same ones.
Friends' chats never come here: they stay in their own browsers."""

import json
import os
import re
import secrets
import shutil
import threading
import time

MIN_FREE = 2 * 1024 ** 3
FORGET = 90 * 86400      # how long a deleted chat is remembered, so other devices delete it too
MAX_PROJECTS = 50
ID = re.compile(r"[a-z0-9]{6,32}")


class Full(Exception):
    pass


class Chats:
    """One file per chat. Each save gets the next number; a device has to name the number it started from,
    so two devices can't quietly overwrite each other."""

    def __init__(self, folder, load_json, save_json):
        self.folder, self.index, self.save_json = folder, folder / "index.json", save_json
        self.lock = threading.Lock()
        self.items = load_json(self.index, {})

    def all(self):
        with self.lock:
            return {k: dict(v) for k, v in self.items.items()}

    def get(self, key):
        with self.lock:
            item = self.items.get(key)
            if not item or item.get("deleted"):
                return None
            try:
                return {"rev": item["rev"], "chat": json.loads((self.folder / f"{key}.json").read_text("utf-8"))}
            except (OSError, ValueError):
                return None

    def put(self, key, rev, chat):
        """The new number, or None if another device saved first."""
        with self.lock:
            now = self.items.get(key, {"rev": 0})["rev"]
            if rev != now:
                return None
            self.folder.mkdir(parents=True, exist_ok=True)
            if shutil.disk_usage(self.folder).free < MIN_FREE:
                raise Full
            tmp = self.folder / f"{key}.tmp"
            tmp.write_text(json.dumps(chat, ensure_ascii=False), "utf-8")
            os.replace(tmp, self.folder / f"{key}.json")
            self.items[key] = {"rev": now + 1, "t": round(time.time())}
            self.save_json(self.index, self.items)
            return now + 1

    def delete(self, key):
        with self.lock:
            now = time.time()
            item = self.items.get(key)
            if item and not item.get("deleted"):
                self.items[key] = {"rev": item["rev"] + 1, "t": round(now), "deleted": True}
                (self.folder / f"{key}.json").unlink(missing_ok=True)
            self.items = {k: v for k, v in self.items.items() if not v.get("deleted") or now - v["t"] < FORGET}
            self.folder.mkdir(parents=True, exist_ok=True)
            self.save_json(self.index, self.items)


class Projects:
    def __init__(self, path, load_json, save_json):
        self.path, self.save_json, self.lock = path, save_json, threading.Lock()
        self.items = load_json(path, {})

    def all(self):
        with self.lock:
            return sorted(({"id": k, **v} for k, v in self.items.items()), key=lambda p: p["name"].lower())

    def get(self, key):
        with self.lock:
            return dict(self.items[key]) if key in self.items else None

    def put(self, data):
        """Make or change one. ValueError says what's wrong with it."""
        name = re.sub(r"\s+", " ", str(data.get("name") or "")).strip()[:60]
        if not name:
            raise ValueError("give the project a name.")
        with self.lock:
            key = str(data.get("id") or "")
            if key and key not in self.items:
                raise ValueError("that project was deleted.")
            if not key:
                if len(self.items) >= MAX_PROJECTS:
                    raise ValueError(f"{MAX_PROJECTS} projects is the most it keeps.")
                key = secrets.token_hex(6)
            self.items[key] = {"name": name, "instructions": str(data.get("instructions") or "").strip()[:4000],
                               "repo": str(data.get("repo") or "")[:200]}
            self.save_json(self.path, self.items)
            return {"id": key, **self.items[key]}

    def delete(self, key):
        with self.lock:
            if self.items.pop(key, None) is not None:
                self.save_json(self.path, self.items)
