"""Nasouggle — a multiplayer word-grid game that runs alongside NasouNu.

Find words by chaining letters that touch (sideways, up/down or diagonally),
using each tile once per word. Words come from the public-domain ENABLE list
in words.txt. When the timer runs out, words that more than one player found
are crossed out (if that setting is on), and everyone else scores by length.
"""
import bisect
import os
import random
import secrets
import string
import time

HERE = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(HERE, "words.txt")) as f:
    WORDS = sorted({w.strip().lower() for w in f if w.strip().isalpha()})
WORD_SET = set(WORDS)

OFFLINE_AFTER = 10
HOST_HANDOFF_AFTER = 20
ROOM_TTL = 60 * 60
MAX_PLAYERS = 12
MIN_WORDS = {4: 45, 5: 90}       # reroll boards with fewer findable words than this

# Letter mix, weighted roughly by how often letters show up in English words.
# "Qu" is one tile, because Q almost never appears without U.
WEIGHTS = {
    "E": 12, "T": 8, "A": 8, "O": 7, "I": 7, "N": 7, "S": 7, "R": 7, "H": 4,
    "D": 4, "L": 5, "U": 3, "C": 3, "M": 3, "W": 2, "F": 2, "G": 3, "Y": 2,
    "P": 3, "B": 2, "V": 1, "K": 1, "J": 0.3, "X": 0.4, "Qu": 0.4, "Z": 0.4,
}
VOWELS = set("AEIOU")
TILES, TILE_W = zip(*WEIGHTS.items())


def points(word, size):
    n = len(word)
    if size == 5 and n < 4:
        return 0
    return 1 if n <= 4 else 2 if n == 5 else 3 if n == 6 else 5 if n == 7 else 11


def has_prefix(prefix):
    i = bisect.bisect_left(WORDS, prefix)
    return i < len(WORDS) and WORDS[i].startswith(prefix)


def neighbors(i, size):
    r, c = divmod(i, size)
    for dr in (-1, 0, 1):
        for dc in (-1, 0, 1):
            rr, cc = r + dr, c + dc
            if (dr or dc) and 0 <= rr < size and 0 <= cc < size:
                yield rr * size + cc


def solve(grid, size, min_len):
    """Every dictionary word that can be traced on this board."""
    tiles = [t.lower() for t in grid]
    found = set()

    def walk(i, used, word):
        word += tiles[i]
        if not has_prefix(word):
            return
        if len(word) >= min_len and word in WORD_SET:
            found.add(word)
        used.add(i)
        for j in neighbors(i, size):
            if j not in used:
                walk(j, used, word)
        used.discard(i)

    for i in range(len(tiles)):
        walk(i, set(), "")
    return found


def find_path(grid, size, word):
    """Tile indexes that spell `word`, or None if it can't be traced."""
    tiles = [t.lower() for t in grid]

    def walk(i, used, rest):
        t = tiles[i]
        if not rest.startswith(t):
            return None
        rest = rest[len(t):]
        path = used + [i]
        if not rest:
            return path
        for j in neighbors(i, size):
            if j not in used:
                p = walk(j, path, rest)
                if p:
                    return p
        return None

    for i in range(len(tiles)):
        p = walk(i, [], word)
        if p:
            return p
    return None


def make_board(size):
    min_len = 4 if size == 5 else 3
    best = None
    for _ in range(40):
        grid = random.choices(TILES, TILE_W, k=size * size)
        vowels = sum(1 for t in grid if t in VOWELS)
        if not (size * size // 4 <= vowels <= size * size // 2):
            continue
        found = solve(grid, size, min_len)
        if not best or len(found) > len(best[1]):
            best = (grid, found)
        if len(found) >= MIN_WORDS[size]:
            break
    return list(best[0]), best[1]


class WordError(Exception):
    pass


ROOMS = {}


def new_code():
    letters = "ABCDEFGHJKLMNPQRSTUVWXYZ"
    while True:
        code = "".join(random.choice(letters) for _ in range(4))
        if code not in ROOMS:
            return code


class WordRoom:
    def __init__(self):
        self.code = new_code()
        self.players = []
        self.host_id = None
        self.settings = {"size": 4, "minutes": 1.5, "cancel": True, "rounds": 3}
        self.game_over = False
        self.phase = "lobby"          # lobby | play | results
        self.round = 0
        self.grid = []
        self.size = 4
        self.all_words = set()
        self.ends_at = 0
        self.results = None
        self.version = 0
        self.touched = time.time()

    def bump(self):
        self.version += 1

    def player(self, pid):
        return next((p for p in self.players if p["id"] == pid), None)

    def auth(self, pid, token):
        p = self.player(pid)
        if not p or p["token"] != token:
            raise WordError("You're not in this room.")
        return p

    def online(self, p):
        return time.time() - p["seen"] < OFFLINE_AFTER

    def add_player(self, name):
        name = (name or "").strip()[:20]
        if not name:
            raise WordError("Enter a name.")
        same = next((p for p in self.players if p["name"].lower() == name.lower()), None)
        if same:
            if self.online(same):
                raise WordError("That name is taken in this room.")
            same["token"] = secrets.token_hex(16)      # rejoin with the same name
            same["seen"] = time.time()
            self.bump()
            return same
        if len(self.players) >= MAX_PLAYERS:
            raise WordError("Room is full.")
        p = {"id": secrets.token_hex(4), "token": secrets.token_hex(16), "name": name,
             "total": 0, "words": [], "seen": time.time()}
        self.players.append(p)
        if not self.host_id:
            self.host_id = p["id"]
        self.bump()
        return p

    def maintain(self):
        now = time.time()
        status = tuple(self.online(p) for p in self.players)
        if status != getattr(self, "_last_status", None):
            self._last_status = status
            self.bump()
        host = self.player(self.host_id)
        if host and now - host["seen"] > HOST_HANDOFF_AFTER:
            nxt = next((p for p in self.players if self.online(p)), None)
            if nxt and nxt["id"] != self.host_id:
                self.host_id = nxt["id"]
                self.bump()
        if self.phase == "play" and now >= self.ends_at:
            self.finish_round()

    def new_game(self):
        for p in self.players:
            p["total"] = 0
        self.round = 0
        self.game_over = False

    def start_round(self):
        self.size = self.settings["size"]
        self.grid, self.all_words = make_board(self.size)
        self.round += 1
        for p in self.players:
            p["words"] = []
        self.ends_at = time.time() + self.settings["minutes"] * 60
        self.results = None
        self.phase = "play"
        self.bump()

    def submit(self, p, word):
        if self.phase != "play":
            raise WordError("The round is over.")
        word = "".join(ch for ch in str(word or "").lower() if ch in string.ascii_lowercase)
        min_len = 4 if self.size == 5 else 3
        if len(word) < min_len:
            return {"ok": False, "msg": "Too short. Words need %d+ letters." % min_len}
        if word in p["words"]:
            return {"ok": False, "msg": "You already found that one."}
        if not find_path(self.grid, self.size, word):
            return {"ok": False, "msg": "That's not on the board."}
        if word not in WORD_SET:
            return {"ok": False, "msg": "Not in the dictionary."}
        p["words"].append(word)
        self.bump()
        return {"ok": True, "word": word, "points": points(word, self.size)}

    def finish_round(self):
        counts = {}
        for p in self.players:
            for w in p["words"]:
                counts[w] = counts.get(w, 0) + 1
        cancel = self.settings["cancel"] and sum(1 for p in self.players if p["words"]) > 1
        rows = []
        for p in self.players:
            words = []
            score = 0
            for w in sorted(p["words"], key=lambda w: (-len(w), w)):
                shared = counts[w] > 1
                pts = 0 if (cancel and shared) else points(w, self.size)
                score += pts
                words.append({"w": w, "pts": pts, "shared": shared})
            p["total"] += score
            rows.append({"pid": p["id"], "name": p["name"], "score": score, "total": p["total"], "words": words})
        rows.sort(key=lambda r: (-r["score"], r["name"]))
        final = self.round >= self.settings["rounds"]
        self.game_over = final
        best = max((p["total"] for p in self.players), default=0)
        self.results = {
            "final": final,
            "gameWinners": [p["name"] for p in self.players if final and p["total"] == best and best > 0],
            "rows": rows,
            "cancel": cancel,
            "possible": len(self.all_words),
            "foundByAnyone": len(set(counts) & self.all_words),
        }
        self.phase = "results"
        self.bump()

    def view(self, pid):
        me = self.player(pid)
        v = {
            "code": self.code, "you": pid, "hostId": self.host_id, "phase": self.phase,
            "settings": self.settings, "version": self.version, "round": self.round, "gameOver": self.game_over,
            "players": [{"id": p["id"], "name": p["name"], "total": p["total"], "online": self.online(p),
                         "count": len(p["words"])} for p in self.players],
        }
        if self.phase in ("play", "results"):
            v["grid"] = self.grid
            v["size"] = self.size
            v["minLen"] = 4 if self.size == 5 else 3
        if self.phase == "play":
            v["remaining"] = max(0, self.ends_at - time.time())
            v["mine"] = [{"w": w, "pts": points(w, self.size)} for w in me["words"]] if me else []
        if self.phase == "results":
            v["results"] = self.results
        return v

    def act(self, p, data):
        t = data.get("type")
        is_host = p["id"] == self.host_id
        if t == "settings":
            if not is_host or self.phase == "play":
                raise WordError("Only the host can change settings between rounds.")
            s = data.get("settings") or {}
            if s.get("size") in (4, 5):
                self.settings["size"] = s["size"]
            if s.get("minutes") in (1, 1.5, 2, 3):
                self.settings["minutes"] = s["minutes"]
            if s.get("cancel") in (True, False):
                self.settings["cancel"] = s["cancel"]
            if s.get("rounds") in (3, 4, 5):
                self.settings["rounds"] = s["rounds"]
            self.bump()
        elif t == "start":
            if not is_host or self.phase == "play":
                raise WordError("Only the host can start a round.")
            if self.game_over or self.round == 0 or self.round >= self.settings["rounds"]:
                self.new_game()
            self.start_round()
        elif t == "submit":
            return self.submit(p, data.get("word"))
        elif t == "endNow":
            if not is_host or self.phase != "play":
                raise WordError("Only the host can end the round.")
            self.finish_round()
        elif t == "lobby":
            if not is_host or self.phase != "results":
                raise WordError("Only the host can do that.")
            self.phase = "lobby"
            self.bump()
        elif t == "resetScores":
            if not is_host or self.phase == "play":
                raise WordError("Only the host can reset scores between rounds.")
            self.new_game()
            self.bump()
        elif t == "kick":
            if not is_host or self.phase == "play":
                raise WordError("Only the host can remove players between rounds.")
            target = self.player(data.get("target"))
            if target and target["id"] != p["id"]:
                self.players.remove(target)
                self.bump()
        elif t == "leave":
            if self.phase == "play":
                p["seen"] = 0
            else:
                self.players.remove(p)
            if self.host_id == p["id"]:
                nxt = next((x for x in self.players if x is not p and self.online(x)), None)
                self.host_id = nxt["id"] if nxt else (self.players[0]["id"] if self.players else None)
            if not self.players:
                ROOMS.pop(self.code, None)
            self.bump()
        else:
            raise WordError("Unknown action.")
        return None


def cleanup():
    now = time.time()
    for code in [c for c, r in ROOMS.items() if now - r.touched > ROOM_TTL]:
        del ROOMS[code]


def handle_post(path, data):
    """Returns (status, json) for /api/w/* POSTs. Caller holds the lock."""
    try:
        if path == "/api/w/create":
            cleanup()
            room = WordRoom()
            ROOMS[room.code] = room
            p = room.add_player(data.get("name"))
            return 200, {"code": room.code, "pid": p["id"], "token": p["token"]}
        if path == "/api/w/join":
            room = ROOMS.get(str(data.get("code", "")).strip().upper())
            if not room:
                raise WordError("No room with that code.")
            p = room.add_player(data.get("name"))
            return 200, {"code": room.code, "pid": p["id"], "token": p["token"]}
        if path == "/api/w/action":
            room = ROOMS.get(str(data.get("code", "")).upper())
            if not room:
                raise WordError("Room not found.")
            p = room.auth(data.get("pid"), data.get("token"))
            p["seen"] = room.touched = time.time()
            room.maintain()
            extra = room.act(p, data)
            if room.code not in ROOMS:
                return 200, {"left": True}
            v = room.view(p["id"])
            if extra:
                v["feedback"] = extra
            return 200, v
        return 404, {"error": "Not found."}
    except WordError as e:
        return 400, {"error": str(e)}


def handle_state(q):
    room = ROOMS.get(q.get("code", "").upper())
    if not room:
        return 404, {"error": "Room not found.", "gone": True}
    try:
        p = room.auth(q.get("pid"), q.get("token"))
    except WordError as e:
        return 403, {"error": str(e), "gone": True}
    p["seen"] = room.touched = time.time()
    room.maintain()
    if q.get("v") == str(room.version) and room.phase != "play":
        return 200, {"same": True}
    if q.get("v") == str(room.version):
        return 200, {"same": True, "remaining": max(0, room.ends_at - time.time())}
    return 200, room.view(p["id"])
