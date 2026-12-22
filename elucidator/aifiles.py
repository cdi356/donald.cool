"""Files the AI chat makes: found in its reply, checked, and saved in the shared folder.

    <shared folder>/ai files/<chat name> <date>/<file>
    <shared folder>/ai files/friends/<chat name> <date>/<file>    from friends' chats

What keeps the PC safe:
  - Nothing here ever runs or opens a file. They are only written, and sent back as downloads.
  - Only text is written, so a reply can't contain a working program.
  - Shortcuts, installers and other types with no use as text are refused (REFUSED).
  - Anything Windows might run on a double-click is kept on the PC with .txt on the end, so it opens in
    Notepad. That's every type not listed in PLAIN. Downloads get the real name back.
  - A friend only reaches files made in their own chats, and only MAX_GUEST_FILES of them get saved.
  - Names are cleaned, so a file can't land outside its chat's folder, and nothing is ever overwritten.
"""

import os
import re
import secrets
import shutil
import sys
import threading
import time
import unicodedata
from pathlib import Path

FOLDER = "ai files"
FRIENDS = "friends/"          # inside FOLDER. No chat's folder can clash with it: those all end in a date
MAX_SIZE = 1024 * 1024       # one file
MAX_FILES = 20               # one reply
MAX_GUEST_FILES = 200        # one invite, ever
MIN_FREE = 2 * 1024 ** 3     # leave the drive this much room

# Types that only ever open in a viewer or an editor, so they keep their own name on the PC
PLAIN = set("""txt md markdown rst log csv tsv json jsonl yaml yml toml xml html htm css scss less svg
    c h cc cpp hpp cs java kt go rs swift ts tsx jsx vue svelte glsl vert frag sql tex srt vtt ics obj mtl""".split())

# Types that run, install, or make Windows fetch something when a folder is merely opened. No use as text either.
REFUSED = set("""exe dll com scr pif cpl sys drv ocx msi msp mst msix appx appxbundle msixbundle appinstaller
    application appref-ms gadget jar jnlp hta chm hlp msc xll wll ppkg diagcab diagcfg diagpkg
    lnk url website scf library-ms search-ms searchconnector-ms settings-ms theme themepack deskthemepack
    desktop rdp iso img vhd vhdx cab""".split())
REFUSED_NAMES = {"desktop.ini", "autorun.inf"}
DEVICES = re.compile(r"(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(COM|LPT)[0-9¹²³])", re.I)

HOWTO = """You can give the user files to download. To make one, write it in your reply exactly like this, with each tag on its own line:

<file name="example.py">
the whole file goes here
</file>

It is saved and shown to the user as an attachment with a download button. Do this when the user asks for a file, a program, a script, a web page or a document. Short examples in an explanation go in ordinary code blocks instead.
Always write the complete file, with nothing left out. Don't put ``` around it or inside the tags. Use a plain file name with the right extension and no folders. Several files are fine. To change a file, write all of it again under the same name. Only text files work: no pictures, PDFs, Word files or programs like .exe.
Never write a file meant to damage a computer, steal data, or hide what it does. If a script deletes or changes things, say so."""


class Refused(Exception):
    """Why a file wasn't saved, worded for the chat page."""


def tidy(text, limit):
    """Text that is safe as part of a Windows file name: no slashes, colons, quotes or invisible characters."""
    text = "".join(" " if c.isspace() or c in '<>:"/\\|?*' else c for c in unicodedata.normalize("NFC", str(text)))
    text = "".join(c for c in text if unicodedata.category(c)[0] != "C")
    return re.sub(r" +", " ", text)[:limit].strip(" ")


def clean_name(raw):
    """(the name a download gets, the name on the PC), or Refused."""
    name = tidy(re.split(r"[/\\]", str(raw).strip())[-1], 200).rstrip(". ")
    if not name.strip("."):
        raise Refused("it has no usable name")
    stem, dot, ext = name.rpartition(".")
    if not dot:
        stem, ext = name, ""
    if ext.lower() in REFUSED or name.lower() in REFUSED_NAMES:
        raise Refused(f"{'.' + ext.lower() if name.lower() not in REFUSED_NAMES else name} files aren't allowed")
    if DEVICES.fullmatch(name.split(".")[0].strip()):
        stem = "_" + stem
    name = stem[:80].rstrip() + (dot + ext[:20] if dot else "")
    keep = bool(stem.strip(". ")) and ext.lower() in PLAIN
    return name, name if keep else name + ".txt"


class Catcher:
    """Finds <file name="..."> blocks in a reply as it streams in, whole lines at a time.
    ai.js splits replies by the same rules, so the two always count the same files."""

    OPEN = re.compile(r"""\s*<file\s+name=(["'])(.{1,200}?)\1\s*>(.*)""", re.S)

    def __init__(self):
        self.tail, self.name, self.lines, self.size = "", None, [], 0
        self.started, self.thinking = False, False

    def feed(self, text):
        """The files finished by this piece, as (name, content); content is None when it was too big."""
        *lines, self.tail = (self.tail + text).split("\n")
        return [f for f in map(self.line, lines) if f]

    def end(self):
        done, self.tail = self.line(self.tail), ""
        return [done] if done else []

    def line(self, line):
        if not self.started and line.strip():  # some models put their reasoning in the reply, in <think> tags
            self.started = True
            self.thinking = line.lstrip().startswith("<think>")
        if self.thinking:
            _, over, line = line.partition("</think>")
            if not over:
                return None
            self.thinking = False
        if self.name is None:
            m = self.OPEN.fullmatch(line)
            if not m:
                return None
            self.name, line, self.lines, self.size = m.group(2), m.group(3), [], 0
            if not line.strip():
                return None
        body = line.rstrip()
        last = body.endswith("</file>")
        if last:
            line = body[:-len("</file>")]
        self.size += len(line) + 1
        if self.size <= MAX_SIZE and (line or not last):
            self.lines.append(line)
        if not last:
            return None
        name, self.name = self.name, None
        return name, unfence("\n".join(self.lines)) if self.size <= MAX_SIZE else None


def unfence(text):
    """Models often put ``` around the whole file anyway: take that off."""
    m = re.fullmatch(r"\s*```[^\n`]*\n(.*?)\n?```\s*", text, re.S)
    return m.group(1) if m and not re.search(r"^```", m.group(1), re.M) else text


class AiFiles:
    """The saved files, and which chat each belongs to. The list is kept in data/ai-files.json."""

    def __init__(self, index_path, load_json, save_json):
        self.path, self.save_json = index_path, save_json
        self.lock = threading.Lock()
        self.items = {"chats": {}, "files": {}, **load_json(index_path, {})}

    @staticmethod
    def base(cfg):
        """The "ai files" folder in the shared folder, or None when nothing is shared or this is switched off."""
        roots = cfg.get("roots") or {}
        if not cfg.get("ai_files") or not roots:
            return None
        return Path(roots.get("share") or next(iter(roots.values()))).resolve() / FOLDER

    @staticmethod
    def free_folder(base, title, day, guest):
        """A folder name no other chat has: "snake game 2026-12-22", then "snake game 2026-12-22 (2)"."""
        want = f"{tidy(title, 60).strip('. ') or 'chat'} {day}"
        if DEVICES.fullmatch(want.split(".")[0].strip()):
            want = "_" + want
        want = (FRIENDS if guest else "") + want
        name, n = want, 2
        while (base / name).exists():
            name, n = f"{want} ({n})", n + 1
        return name

    def folder(self, base, chat):
        """This chat's folder, made if needed. Never a link leading somewhere else."""
        known = self.items["chats"].get(chat["id"])
        if not known:
            day = time.strftime("%Y-%m-%d")
            known = {"folder": self.free_folder(base, chat["title"], day, chat["by"]), "title": chat["title"], "day": day}
        path = base / known["folder"]
        path.mkdir(parents=True, exist_ok=True)
        if path.resolve() != path:
            raise Refused("its folder on the PC leads somewhere else")
        self.items["chats"][chat["id"]] = known
        return path

    def save(self, cfg, chat, raw_name, content):
        """Write one file. Returns what the page shows: id, name and size. Raises Refused."""
        if content is None:
            raise Refused(f"it's over {MAX_SIZE // 1024 // 1024} MB")
        name, disk = clean_name(raw_name)
        content = content.replace("\x00", "").encode("utf-8", "replace")
        if len(content) > MAX_SIZE:
            raise Refused(f"it's over {MAX_SIZE // 1024 // 1024} MB")
        base = self.base(cfg)
        if not base:
            raise Refused("saving files is switched off")
        with self.lock:
            if chat["by"] and sum(f["by"] == chat["by"] for f in self.items["files"].values()) >= MAX_GUEST_FILES:
                raise Refused("this invite has made as many files as it can")
            try:
                base.mkdir(parents=True, exist_ok=True)
                if shutil.disk_usage(base).free < MIN_FREE:
                    raise Refused("the PC's drive is nearly full")
                folder = self.folder(base, chat)
                path = self.write_new(folder, disk, content)
            except OSError as e:
                print("ai file not saved:", repr(e), file=sys.stderr)
                raise Refused("the PC couldn't write it") from None
            key = secrets.token_urlsafe(12)
            self.items["files"][key] = {"chat": chat["id"], "by": chat["by"], "name": name, "disk": path.name, "t": round(time.time())}
            self.save_json(self.path, self.items)
        return {"id": key, "name": name, "size": len(content)}

    @staticmethod
    def write_new(folder, disk, content):
        """Write under a name that isn't taken: game.html, then game (2).html."""
        stem, dot, ext = disk.partition(".") if not disk.startswith(".") else (disk, "", "")
        n = 1
        while True:
            path = folder / (disk if n == 1 else f"{stem} ({n}){dot}{ext}")
            try:
                with path.open("xb") as f:
                    f.write(content)
                break
            except FileExistsError:
                n += 1
        if sys.platform == "win32":  # mark it as from the internet, so Windows and Office treat it with care
            try:
                with open(f"{path}:Zone.Identifier", "w") as f:
                    f.write("[ZoneTransfer]\nZoneId=3\n")
            except OSError:
                pass  # not an NTFS drive
        return path

    def rename(self, cfg, chat):
        """The chat got a new name: its folder follows. If a file in it is open, the old name stays."""
        base = self.base(cfg)
        with self.lock:
            known = self.items["chats"].get(chat["id"])
            if not base or not known or known["title"] == chat["title"]:
                return
            old = base / known["folder"]
            new = self.free_folder(base, chat["title"], known["day"], chat["by"])
            try:
                old.rename(base / new)
            except OSError:
                return
            known.update(folder=new, title=chat["title"])
            self.save_json(self.path, self.items)

    def find(self, cfg, key, guest=None):
        """(path on the PC, download name), or None when there's no such file any more, or it isn't this friend's."""
        base = self.base(cfg)
        with self.lock:
            item = self.items["files"].get(key)
            known = self.items["chats"].get(item["chat"]) if item else None
        if not base or not known or (guest and item["by"] != guest):
            return None
        path = base / known["folder"] / item["disk"]
        return (path, item["name"]) if path.is_file() and path.resolve() == path else None


class Collector:
    """Watches one reply and saves each file in it."""

    def __init__(self, store, cfg, chat, on_saved):
        self.store, self.cfg, self.chat, self.on_saved = store, cfg, chat, on_saved
        self.catcher, self.count = Catcher(), 0

    def feed(self, text, done=False):
        """What to tell the page: one entry per finished file, saved or not, in order."""
        found = self.catcher.feed(text) + (self.catcher.end() if done else [])
        return [self.keep(*f) for f in found]

    def keep(self, name, content):
        self.count += 1
        try:
            if self.count > MAX_FILES:
                raise Refused(f"that's more than {MAX_FILES} files in one reply")
            made = self.store.save(self.cfg, self.chat, name, content)
        except Refused as e:
            return {"name": tidy(re.split(r"[/\\]", name)[-1], 100), "error": str(e)}
        self.on_saved(made)
        return made


def chat_info(data, guest=None):
    """The chat's id and name as the page sends them, and whose it is ("" for donald), or None.
    A friend's invite is part of the id, so they can't name one of somebody else's chats."""
    chat = data.get("chat") if isinstance(data, dict) else None
    if not isinstance(chat, dict) or not re.fullmatch(r"[a-z0-9]{6,32}", str(chat.get("id") or "")):
        return None
    return {"id": f"{guest}:{chat['id']}" if guest else chat["id"], "by": guest or "", "title": tidy(chat.get("title") or "", 60)}
