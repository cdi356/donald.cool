"""The Developer folder, for the AI page: list repos, read and search their files, and save edits you approve.

Only donald gets this, never friends (console.py checks). What keeps it safe:
  - A path only works if it's in the repo's own file list, so nothing outside the repo can be read.
  - Files git ignores aren't listed, nor are ones that usually hold secrets (.env, keys), nor the console's
    own settings and data.
  - The kinds of file the AI chat won't make as downloads (programs, installers, shortcuts) are refused here too.
    Scripts are allowed, but only after donald has seen a warning.
  - Nothing here runs a file. An edit is written only when donald presses apply, only if the file hasn't
    changed since he saw the diff, and the old version is kept so it can be undone.
"""

import difflib
import fnmatch
import hashlib
import json
import os
import re
import secrets
import shutil
import subprocess
import threading
import time
from pathlib import Path

from aifiles import REFUSED, REFUSED_NAMES

MAX_FILES = 8000
MAX_READ = 4 * 1024 * 1024
MAX_UNDO = 200
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)

SKIP_DIRS = {".git", ".hg", ".svn", "node_modules", "__pycache__", ".venv", "venv", ".idea", ".vs", ".gradle",
             ".next", ".cache", ".pytest_cache", "site-packages"}
SECRET = re.compile(r"(\.env(\..+)?|.*\.(pem|key|pfx|p12|keystore|jks|ppk|kdbx)|id_(rsa|dsa|ecdsa|ed25519)|\.netrc|_netrc|\.npmrc|"
                    r"\.pypirc|\.git-credentials|credentials(\.json)?|secrets?\.(json|ya?ml|toml|txt)|service-account.*\.json)", re.I)
FINE = re.compile(r"\.env\.(example|sample|template)", re.I)
BINARY = set("""png jpg jpeg gif webp avif bmp ico icns psd tga dds exr hdr mp3 wav flac ogg opus m4a aac aif aiff mp4 mov mkv
    avi webm zip gz tgz 7z rar tar xz bz2 jar war exe dll so dylib pdb obj o a lib bin dat iso class pyc pyd wasm woff woff2 ttf
    otf eot pdf doc docx xls xlsx ppt pptx glb blend fbx uasset umap sqlite sqlite3 db gguf safetensors onnx pt npz npy parquet""".split())
# Files that run a program when they're opened, or by themselves. A repo can need them, so they get a warning, not a no.
SCRIPTS = set("bat cmd ps1 psm1 psd1 ps1xml vbs vbe jse wsf wsh ws sct reg inf ahk sh bash command".split())
BY_ITSELF = re.compile(r"(\.vscode/(tasks|launch|settings)\.json|\.github/workflows/.+|\.(git)?hooks/.+|\.husky/.+)", re.I)
DEVICES = re.compile(r"(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(COM|LPT)[0-9¹²³])", re.I)

HOWTO = """You are helping with the code repository "{repo}" on the user's PC. You can suggest changes to its files. The user sees each change and decides whether to save it. Write a change exactly like this, with every marker on its own line:

<edit file="folder/name.js">
<<<<<<< FIND
the lines to replace, copied exactly from the file, just enough to be unique
=======
the new lines
>>>>>>> REPLACE
</edit>

Several FIND/REPLACE blocks can go in one edit. For a new file, leave the FIND part empty. Paths start at the repository's top folder. Only edit lines you have actually read in this chat. Use this, not <file>, for anything in the repository."""

LOOK = """You can look inside the repository with tools: search_code, list_files and read_file. When a question is about its code and you haven't seen the part that matters, look for it first. Search before you read, and read only what you need, because your memory is small. Never guess what a file says."""


class Problem(Exception):
    """Why something couldn't be done, worded for the page."""


class Repos:
    def __init__(self, cfg, private, undo_dir):
        self.cfg, self.private, self.undo_dir = cfg, [Path(p).resolve() for p in private], Path(undo_dir)
        self.lists, self.lock = {}, threading.Lock()

    # -- which repos and files there are

    def root(self):
        want = str(self.cfg().get("ai_repos", "") or "")
        if want.lower() == "off":
            return None
        path = Path(want).expanduser() if want else Path.home() / "Developer"
        return path.resolve() if path.is_dir() else None

    def names(self):
        root = self.root()
        if not root:
            return []
        out = []
        for entry in os.scandir(root):
            try:
                if entry.is_dir() and not entry.name.startswith(".") and Path(entry.path).resolve().parent == root:
                    out.append(entry.name)
            except OSError:
                continue
        return sorted(out, key=str.lower)

    def base(self, repo):
        if repo not in self.names():
            raise Problem("that repo isn't in the Developer folder")
        return self.root() / repo

    def hidden(self, path):
        """The console's own settings, passwords and saved chats."""
        return any(path == p or p in path.parents for p in self.private)

    def files(self, repo):
        """{path in the repo: size}, for the text files git would keep."""
        base = self.base(repo)
        with self.lock:
            at, known = self.lists.get(repo, (0, None))
            if known is not None and time.time() - at < 15:
                return known
        found = {}
        for rel in self.from_git(base) or self.from_disk(base):
            parts = rel.split("/")
            if any(p.lower() in SKIP_DIRS for p in parts[:-1]) or not self.showable(parts[-1]):
                continue
            path = base / rel
            try:
                real = path.resolve()
                if base not in real.parents or self.hidden(real) or not real.is_file() or not self.showable(real.name):
                    continue
                found[rel] = real.stat().st_size
            except OSError:
                continue
            if len(found) >= MAX_FILES:
                break
        found = dict(sorted(found.items(), key=lambda f: f[0].lower()))
        with self.lock:
            self.lists[repo] = (time.time(), found)
        return found

    @staticmethod
    def showable(name):
        ext = name.rpartition(".")[2].lower() if "." in name else ""
        return ext not in BINARY and (not SECRET.fullmatch(name) or bool(FINE.fullmatch(name)))

    @staticmethod
    def from_git(base):
        git = shutil.which("git")
        if not git or not (base / ".git").exists():
            return None
        try:   # the overrides stop a repo's own settings from starting programs
            out = subprocess.run([git, "-c", "safe.directory=*", "-c", "core.fsmonitor=false", "-C", str(base), "ls-files", "-z",
                                  "--cached", "--others", "--exclude-standard"],
                                 capture_output=True, timeout=20, creationflags=NO_WINDOW)
        except (OSError, subprocess.SubprocessError):
            return None
        return [f for f in out.stdout.decode("utf-8", "replace").split("\0") if f] if out.returncode == 0 else None

    @staticmethod
    def from_disk(base):
        """Without git: every file, minus what the top .gitignore plainly names."""
        try:
            lines = (base / ".gitignore").read_text("utf-8", "replace").splitlines()
        except OSError:
            lines = []
        rules = [ln.strip().strip("/") for ln in lines if ln.strip() and ln.strip()[0] not in "#!"]

        def ignored(rel, name):
            return any(fnmatch.fnmatch(name, r) or fnmatch.fnmatch(rel, r) for r in rules)

        out = []
        for folder, dirs, names in os.walk(base):
            here = Path(folder).relative_to(base).as_posix()
            here = "" if here == "." else here + "/"
            dirs[:] = sorted(d for d in dirs if d.lower() not in SKIP_DIRS and not ignored(here + d, d))
            out += [here + n for n in sorted(names) if not ignored(here + n, n)]
            if len(out) > MAX_FILES * 3:
                break
        return out

    # -- reading

    def path(self, repo, rel):
        rel = str(rel or "").replace("\\", "/").strip().lstrip("/").removeprefix("./")
        files = self.files(repo)
        if rel not in files:
            rel = rel.removeprefix(repo + "/")   # models like to put the repo's name in front
        if rel not in files:
            raise Problem(f"there's no readable file {rel or '(blank)'} in {repo}")
        return rel, self.base(repo) / rel

    def read(self, repo, rel):
        rel, path = self.path(repo, rel)
        return rel, decode(self.load(path))[0]

    @staticmethod
    def load(path):
        try:
            if path.stat().st_size > MAX_READ:
                raise Problem(f"{path.name} is over {MAX_READ // 1024 // 1024} MB")
            return path.read_bytes()
        except OSError:
            raise Problem(f"the PC couldn't open {path.name}") from None

    def search(self, repo, text, limit=40, seconds=6):
        """Lines that match, best first: the whole phrase, then lines with the most of its words."""
        phrase = str(text or "").strip().lower()
        words = list(dict.fromkeys(w for w in re.findall(r"\w+", phrase) if len(w) > 1))
        if not phrase:
            return []
        hits, until, base = [], time.time() + seconds, self.base(repo)
        for rel, size in self.files(repo).items():
            if time.time() > until:
                break
            low = rel.lower()
            if phrase in low or words and all(w in low for w in words):
                hits.append((-len(words) - 1, rel, 0, "(file name)"))
            if size > MAX_READ:
                continue
            try:
                body = decode((base / rel).read_bytes())[0]
            except (OSError, Problem):
                continue
            if phrase not in body.lower() and not any(w in body.lower() for w in words):
                continue
            for n, line in enumerate(body.split("\n"), 1):
                low = line.lower()
                score = len(words) + 2 if phrase in low else sum(w in low for w in words)
                if score and score >= min(2, len(words)):
                    hits.append((-score, rel, n, line.strip()[:160]))
        hits.sort(key=lambda h: h[0])   # stays in file order within a score
        return [{"path": p, "line": n, "text": t} for _, p, n, t in hits[:limit]]

    # -- changing files

    def new_path(self, repo, rel):
        """Where a file that doesn't exist yet may go."""
        rel = str(rel or "").replace("\\", "/").strip().lstrip("/").removeprefix("./").removeprefix(repo + "/")
        parts = rel.split("/")
        for p in parts:
            if not p.strip(". ") or p != p.strip() or p.endswith(".") or re.search(r'[<>:"|?*\x00-\x1f]', p) \
                    or DEVICES.fullmatch(p.split(".")[0]) or p.lower() in SKIP_DIRS or re.search(r"~\d", p):
                raise Problem(f"{rel or '(blank)'} isn't a file name the PC can use here")
        if not self.showable(parts[-1]):
            raise Problem(f"{parts[-1]} is a kind of file the AI may not write")
        base = self.base(repo)
        path = base / rel
        real = path.resolve()
        if base not in real.parents or self.hidden(real):
            raise Problem("that's outside the repo")
        if real.exists():
            raise Problem(f"{rel} already exists, but the AI page can't open it")
        return rel, path

    def warning(self, rel, path):
        """What donald should know before saving this file, or None."""
        ext = rel.rpartition(".")[2].lower()
        if any(path.resolve().is_relative_to(p.parent) for p in self.private):
            return "this is part of the console itself, which runs on this PC all the time. read every line first"
        if ext in SCRIPTS:
            return f"this is a .{ext} script. opening it runs commands on the PC, so read every line first"
        if BY_ITSELF.search(rel):
            return "a file like this can run commands by itself, without anyone opening it. read every line first"
        return None

    def edit(self, repo, rel, blocks, sha=None, apply=False, warned=False):
        """Work out an edit. With apply, save it too, but only if the file is still the one in the diff."""
        try:
            rel, path = self.path(repo, rel)
            raw = self.load(path)
        except Problem:
            if any(find.strip() for find, _ in blocks):
                raise
            rel, path = self.new_path(repo, rel)
            raw = None
        name = rel.rpartition("/")[2].lower()
        if name.rpartition(".")[2] in REFUSED or name in REFUSED_NAMES:
            raise Problem(f"the AI may not write {'.' + name.rpartition('.')[2] if name not in REFUSED_NAMES else name} files")
        text, bom, crlf = decode(raw) if raw is not None else ("", False, False)
        if raw and any(not find.strip() for find, _ in blocks):
            raise Problem(f"{rel} already exists, and the edit doesn't say which lines to replace")
        new = text
        for find, put in blocks:
            new = replace(new, find, put) if find.strip() else put.strip("\n") + "\n"
        if new == text:
            raise Problem("this edit doesn't change anything")
        now = hashlib.sha256(raw or b"").hexdigest() if raw is not None else "new"
        diff, added, removed = compare(text, new)
        out = {"path": rel, "new": raw is None, "sha": now, "diff": diff, "added": added, "removed": removed,
               "warn": self.warning(rel, path)}
        if not apply:
            return out
        if out["warn"] and not warned:
            raise Problem(out["warn"] + ". look at the change again")
        if sha != now:
            raise Problem("the file changed since this was shown. look at the change again")
        data = (b"\xef\xbb\xbf" if bom else b"") + (new.replace("\n", "\r\n") if crlf else new).encode("utf-8")
        out["undo"] = self.remember(repo, rel, raw, data)
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            write(path, data)
        except OSError:
            raise Problem(f"the PC couldn't write {rel}") from None
        self.forget_list(repo)
        return out

    def forget_list(self, repo):
        with self.lock:
            self.lists.pop(repo, None)

    def remember(self, repo, rel, raw, data):
        self.undo_dir.mkdir(parents=True, exist_ok=True)
        key = f"{int(time.time())}-{secrets.token_hex(6)}"
        if raw is not None:
            (self.undo_dir / f"{key}.old").write_bytes(raw)
        (self.undo_dir / f"{key}.json").write_text(json.dumps(
            {"repo": repo, "path": rel, "after": hashlib.sha256(data).hexdigest(), "existed": raw is not None}), "utf-8")
        for old in sorted(self.undo_dir.glob("*.json"))[:-MAX_UNDO]:
            old.with_suffix(".old").unlink(missing_ok=True)
            old.unlink(missing_ok=True)
        return key

    def undo(self, key):
        if not re.fullmatch(r"\d+-[0-9a-f]{12}", str(key)):
            raise Problem("nothing to undo")
        note = self.undo_dir / f"{key}.json"
        try:
            was = json.loads(note.read_text("utf-8"))
        except (OSError, ValueError):
            raise Problem("the old version isn't kept any more") from None
        rel, path = self.path(was["repo"], was["path"])
        if hashlib.sha256(self.load(path)).hexdigest() != was["after"]:
            raise Problem(f"{rel} has changed since, so undoing would lose that. use git instead")
        try:
            if was["existed"]:
                write(path, note.with_suffix(".old").read_bytes())
            else:
                path.unlink()
        except OSError:
            raise Problem(f"the PC couldn't write {rel}") from None
        note.with_suffix(".old").unlink(missing_ok=True)
        note.unlink(missing_ok=True)
        self.forget_list(was["repo"])
        return was


def decode(raw):
    """(text with plain line ends, had a byte-order mark, used Windows line ends), or Problem if it isn't text."""
    bom = raw.startswith(b"\xef\xbb\xbf")
    try:
        text = raw[3 if bom else 0:].decode("utf-8")
    except UnicodeDecodeError:
        raise Problem("that isn't a UTF-8 text file") from None
    if "\0" in text:
        raise Problem("that isn't a text file")
    ends = text.count("\r\n")
    crlf = ends > 0 and ends == text.count("\n")   # a file that mixes both is left exactly as it is
    return (text.replace("\r\n", "\n") if crlf else text), bom, crlf


def write(path, data):
    tmp = path.with_name(f"{path.name}.{secrets.token_hex(4)}.tmp")
    try:
        tmp.write_bytes(data)
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def replace(text, find, put):
    """Swap whole lines; spaces at line ends don't have to match. Part of one line works if it's unique."""
    lines, want = text.split("\n"), find.strip("\n").split("\n")
    new = put.strip("\n").split("\n") if put.strip("\n") else []
    for same in (lambda s: s.rstrip("\r"), str.rstrip):
        a, b = [same(x) for x in lines], [same(x) for x in want]
        at = [i for i in range(len(a) - len(b) + 1) if a[i] == b[0] and a[i:i + len(b)] == b]
        if len(at) == 1:
            return "\n".join(lines[:at[0]] + new + lines[at[0] + len(b):])
        if at:
            raise Problem(f"the lines it wants to replace appear {len(at)} times, so it isn't clear which")
    piece = find.strip("\n")
    if text.count(piece) == 1:
        return text.replace(piece, put.strip("\n"))
    raise Problem("the lines it wants to replace aren't in the file. ask it to read that part again")


def compare(old, new, around=3):
    """The change as rows for the page: [kind, line number, text], kind one of = - + or … for a gap."""
    a, b = (old.split("\n") if old else []), new.split("\n")
    if b[-1] == "" and (not a or a[-1] == ""):
        a, b = a[:-1], b[:-1]   # the line end at the bottom isn't a line of its own
    rows, added, removed = [], 0, 0
    for group in difflib.SequenceMatcher(None, a, b, autojunk=len(a) > 3000).get_grouped_opcodes(around):
        if rows:
            rows.append(["…", 0, ""])
        for tag, i1, i2, j1, j2 in group:
            if tag == "equal":
                rows += [["=", j1 + n + 1, ln] for n, ln in enumerate(a[i1:i2])]
                continue
            rows += [["-", i1 + n + 1, ln] for n, ln in enumerate(a[i1:i2])]
            rows += [["+", j1 + n + 1, ln] for n, ln in enumerate(b[j1:j2])]
            removed, added = removed + i2 - i1, added + j2 - j1
    return rows[:2000], added, removed
