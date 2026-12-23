"""Replies the AI page asked for. Each one is written on the PC whether or not the page is still there.

The page starts a reply under an id it made up, then follows it. If the phone sleeps or the tab closes,
the reply carries on, and the page picks it up again by that id. Replies wait in memory only: they go a few
minutes after the page says it has them, or after a day, or when the console restarts.
"""

import http.client
import json
import socket
import threading
import time
import urllib.parse

KEEP = 24 * 3600      # a reply nobody came back for
KEEP_GOT = 600        # one the page has: long enough for a second device that's following it
MAX_WAITING = 3       # replies one friend can have on the go


class Stopped(Exception):
    """The reply was stopped, from the page or because an invite ended."""


class Reply:
    def __init__(self, key, by):
        self.key, self.by = key, by
        self.events = []              # what the page is sent, in order
        self.status = "queued" if by else "loading"
        self.done = self.stopped = False
        self.changed = threading.Condition()
        self.finished = self.got = 0
        self.conn = None

    def emit(self, event):
        with self.changed:
            self.events.append(event)
            self.changed.notify_all()

    def say(self, status):
        with self.changed:
            if status != self.status:
                self.status = status
                self.changed.notify_all()

    def finish(self):
        with self.changed:
            self.done, self.finished = True, time.time()
            self.changed.notify_all()

    def stop(self):
        self.stopped = True
        self.hang_up()

    def hang_up(self):
        """Drop the line to Ollama, which makes it stop writing. Shutting the socket down also wakes a thread
        that's waiting on it; closing the response from here would hang until the next word arrived."""
        sock = getattr(self.conn, "sock", None)
        if sock:
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

    def follow(self, beat=10):
        """Everything so far, then the rest as it's written: lists of events, or a status word when there's
        nothing new. Ends when the reply does."""
        at, told, last = 0, None, 0
        while True:
            with self.changed:
                if at >= len(self.events) and not self.done and self.status == told:
                    self.changed.wait(max(0.05, last + beat - time.time()))
                fresh, at = self.events[at:], len(self.events)
                status, done = self.status, self.done
            if fresh:
                yield merge(fresh)
                last = time.time()
            elif not done and (status != told or time.time() - last >= beat):
                yield status
                last = time.time()
            told = status
            if done and at >= len(self.events):
                return


def merge(events):
    """Join neighbouring pieces of text, so catching up on a long reply is one small message, not thousands."""
    out = []
    for e in events:
        m, last = e.get("message"), out[-1].get("message") if out else None
        if m and last and not e.get("done") and not out[-1].get("done"):
            out[-1] = {"message": {k: (last.get(k) or "") + (m.get(k) or "") for k in ("content", "thinking")}}
        else:
            out.append(e)
    return out


class Replies:
    def __init__(self):
        self.items, self.lock = {}, threading.Lock()

    def find(self, by, key):
        with self.lock:
            return self.items.get((by or "", key))

    def start(self, by, key, work):
        """Begin a reply, or return the one already going under this id (the page asked twice)."""
        with self.lock:
            self.tidy()
            at = (by or "", key)
            if at in self.items:
                return self.items[at]
            if by and sum(not r.done for k, r in self.items.items() if k[0] == by) >= MAX_WAITING:
                return None
            reply = self.items[at] = Reply(key, by or "")
        threading.Thread(target=self.run, args=(reply, work), daemon=True).start()
        return reply

    @staticmethod
    def run(reply, work):
        try:
            work(reply)
        except Stopped as e:
            reply.emit({"error": str(e)} if str(e) else {"done": True, "done_reason": "stopped"})
        except Exception as e:
            print(f"ai reply: {e!r}")
            reply.emit({"error": "something broke on the PC."})
        finally:
            reply.finish()

    def tidy(self):
        now = time.time()
        for k, r in list(self.items.items()):
            if r.done and (now - r.finished > KEEP or r.got and now - r.got > KEEP_GOT):
                del self.items[k]

    def busy(self):
        with self.lock:
            return any(not r.done for r in self.items.values())


def ask_ollama(reply, url, payload, timeout=1800):
    """One request to Ollama's /api/chat, as parsed lines. Raises OSError when it isn't answering."""
    u = urllib.parse.urlsplit(url)
    cls = http.client.HTTPSConnection if u.scheme == "https" else http.client.HTTPConnection
    reply.conn = conn = cls(u.hostname, u.port, timeout=timeout)
    try:
        conn.connect()
        if reply.stopped:
            raise Stopped
        conn.request("POST", u.path.rstrip("/") + "/api/chat", json.dumps(payload).encode(), {"Content-Type": "application/json"})
        r = conn.getresponse()
        if r.status != 200:
            try:
                yield {"error": json.loads(r.read() or b"{}").get("error") or f"error {r.status}"}
            except (ValueError, AttributeError):
                yield {"error": f"error {r.status}"}
            return
        ended = False
        for line in r:
            if reply.stopped:
                raise Stopped
            if line.strip():
                d = json.loads(line)
                ended = ended or bool(d.get("done") or d.get("error"))
                yield d
        if reply.stopped:
            raise Stopped
        if not ended:
            raise OSError("Ollama stopped in the middle of the reply")
    except (http.client.HTTPException, ValueError) as e:
        if reply.stopped:
            raise Stopped from None
        raise OSError(str(e)) from None
    except OSError:
        if reply.stopped:
            raise Stopped from None
        raise
    finally:
        reply.conn = None
        conn.close()
