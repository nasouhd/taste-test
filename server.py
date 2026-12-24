#!/usr/bin/env python3
"""NasouNu — a multiplayer "rank your friends' picks" party game.

Zero dependencies: run `python3 server.py` and open http://localhost:8000
Players on the same Wi-Fi can join using the LAN address printed at startup.
"""
import json
import os
import random
import re
import secrets
import socket
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import tap
import words
from cards import DELUXE, SCENARIOS, STANDARD

CARD_CAT = {t: k for k, d in DELUXE.items() for t in d["cards"]}
DIRECTIONS = ("favorite", "least", "alternate", "random", "scenario", "mix")

PORT = int(os.environ.get("PORT", "8000"))
STATIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
HAND_SIZE = 5            # classic: cards in hand
MIN_PLAYERS = 3
MAX_PLAYERS = {"standard": 8, "deluxe": 8}
OFFLINE_AFTER = 10       # seconds without a poll before a player counts as offline
HOST_HANDOFF_AFTER = 20  # seconds the host may be offline before hosting moves on
ROOM_TTL = 60 * 60       # drop rooms idle for an hour
BOT_NAMES = ["Robo Rami", "Botty", "Chip", "Pixel", "Byte", "Sparky", "Widget", "Gizmo"]
BOT_RANK_STEP = 1.3      # seconds between each card a bot Chooser places

LOCK = threading.RLock()
ROOMS = {}
_card_seq = [0]


def new_card(text, cat=None):
    _card_seq[0] += 1
    c = {"id": "c%d" % _card_seq[0], "text": text}
    if cat:
        c["cat"] = cat
    return c


def new_code():
    letters = "ABCDEFGHJKLMNPQRSTUVWXYZ"
    while True:
        code = "".join(random.choice(letters) for _ in range(4))
        if code not in ROOMS:
            return code


class GameError(Exception):
    pass


class Room:
    def __init__(self):
        self.code = new_code()
        self.players = []          # list of dicts, join order
        self.host_id = None
        self.settings = {"mode": "standard", "cycles": 1, "direction": "favorite", "pass": True,
                         "cats": ["random", "random"], "live": True}
        self.history = []          # finished games, for the running leaderboard
        self.recent_cards = set()  # card texts dealt last game: dealt last next time
        self.recent_qs = set()     # scenario prompts used last game
        self.phase = "lobby"       # lobby | submit | rank | reveal | over
        self.game = None
        self.version = 0
        self.touched = time.time()

    # ---- helpers -------------------------------------------------------
    def bump(self):
        self.version += 1

    def player(self, pid):
        for p in self.players:
            if p["id"] == pid:
                return p
        return None

    def auth(self, pid, token):
        p = self.player(pid)
        if not p or p["token"] != token:
            raise GameError("You're not in this room.")
        return p

    def online(self, p):
        return p.get("bot") or time.time() - p["seen"] < OFFLINE_AFTER

    def humans_online(self):
        return [p for p in self.players if not p.get("bot") and self.online(p)]

    def add_bot(self):
        if self.phase != "lobby":
            raise GameError("Add bots in the lobby.")
        if len(self.players) >= MAX_PLAYERS["standard"]:
            raise GameError("Room is full.")
        taken = {p["name"].lower() for p in self.players}
        name = next((n for n in BOT_NAMES if n.lower() not in taken), None)
        if not name:
            raise GameError("That's enough bots!")
        self.players.append({"id": secrets.token_hex(4), "token": secrets.token_hex(16), "name": name,
                             "score": 0, "seen": time.time(), "bot": True})
        self.bump()

    def add_player(self, name):
        name = (name or "").strip()[:20]
        if not name:
            raise GameError("Enter a name.")
        same = next((p for p in self.players if p["name"].lower() == name.lower()), None)
        if same:
            if self.online(same):
                raise GameError("That name is taken in this room.")
            # Rejoin: someone who left or lost connection reclaims their seat
            # (and score) by joining again with the same name.
            same["token"] = secrets.token_hex(16)
            same["seen"] = time.time()
            self.bump()
            return same
        if self.phase != "lobby":
            raise GameError("That game already started. If you were in it, rejoin with the same name you used.")
        if len(self.players) >= MAX_PLAYERS["standard"]:
            raise GameError("Room is full.")
        p = {"id": secrets.token_hex(4), "token": secrets.token_hex(16), "name": name,
             "score": 0, "seen": time.time()}
        self.players.append(p)
        if not self.host_id:
            self.host_id = p["id"]
        self.bump()
        return p

    # ---- upkeep run on every request -----------------------------------
    def maintain(self):
        now = time.time()
        status = tuple(self.online(p) for p in self.players)
        if status != getattr(self, "_last_status", None):
            self._last_status = status
            self.bump()
        host = self.player(self.host_id)
        if host and now - host["seen"] > HOST_HANDOFF_AFTER:
            nxt = next(iter(self.humans_online()), None)
            if nxt and nxt["id"] != self.host_id:
                self.host_id = nxt["id"]
                self.bump()
        if self.phase == "submit":
            self.check_submissions()
        self.run_bots(now)

    def run_bots(self, now):
        """Bots play a random card after a few seconds, and rank one card at a time."""
        g = self.game
        if not g or self.phase not in ("submit", "rank"):
            return
        elapsed = now - g.get("phase_at", now)
        if self.phase == "submit":
            for pid in self.submitters():
                bot = self.player(pid)
                if (bot and bot.get("bot") and pid not in g["submissions"] and self.hand_of(pid)
                        and elapsed >= g["bot_delay"].setdefault(pid, random.uniform(2, 6))):
                    self.submit(bot, random.choice(self.hand_of(pid))["id"])
                    if self.phase != "submit":
                        return
        elif self.phase == "rank":
            bot = self.player(g["chooser"])
            if not (bot and bot.get("bot")):
                return
            steps = int(elapsed / BOT_RANK_STEP)
            left = [e["eid"] for e in g["entries"] if e["eid"] not in g["draft"]]
            random.shuffle(left)
            draft = list(g["draft"])
            while left and len(draft) < steps:
                draft.append(left.pop())
            if draft != g["draft"]:
                self.rank_draft(bot, {"order": draft})
            if not left and steps > len(draft):
                self.rank(bot, {"order": draft})

    # ---- game flow -----------------------------------------------------
    def start(self):
        n = len(self.players)
        mode = self.settings["mode"]
        if n < MIN_PLAYERS:
            raise GameError("Need at least %d players." % MIN_PLAYERS)
        if n > MAX_PLAYERS[mode]:
            raise GameError("This mode supports up to %d players." % MAX_PLAYERS[mode])
        for p in self.players:
            p["score"] = 0
        order = [p["id"] for p in self.players]
        random.shuffle(order)
        cycles = self.settings["cycles"]
        # Deluxe: one category per round, chosen by the host or at random (no repeats).
        round_cats = []
        if mode == "deluxe":
            wanted = list(self.settings.get("cats", []))[:cycles]
            wanted += ["random"] * (cycles - len(wanted))
            for w in wanted:
                if w in DELUXE:
                    round_cats.append(w)
                else:
                    pool = [c for c in DELUXE if c not in round_cats and c not in wanted] \
                        or [c for c in DELUXE if c not in round_cats] or list(DELUXE)
                    round_cats.append(random.choice(pool))
        self.game = {
            "order": order,
            "turn": 0,
            "total": len(order) * cycles,
            "hands": {pid: [] for pid in order},
            "decks": {},
            "round_cats": round_cats,
            "cur_round": None,
            "round_scores": {pid: [0] * cycles for pid in order},
            "dealt": set(),        # card texts dealt this game
            "used_qs": set(),      # scenario prompts used this game
        }
        self.start_turn()

    def draw(self, cat=None, texts=None, key=None):
        """Draw from the classic deck (cat=None), a Deluxe category deck, or a
        scenario's hand-picked card list (texts, under its own deck key)."""
        g = self.game
        key = key or cat or "_classic"
        deck = g["decks"].get(key)
        if not deck:
            # Don't deal a card someone is already holding. A scenario hand replaces the
            # normal hand for one turn, so it only needs to avoid other scenario hands.
            in_hands = {c["text"] for h in (g.get("scenario_hands") or {}).values() for c in h}
            if texts is None:
                in_hands |= {c["text"] for h in g["hands"].values() for c in h}
            pool = texts if texts is not None else (DELUXE[cat]["cards"] if cat else STANDARD)
            source = [t for t in pool if t not in in_hands]
            # Keep games fresh: cards nobody has seen lately come out first, then
            # cards from the last game, and cards already dealt this game come last.
            # The deck pops from the end, so the freshest cards go at the back.
            stale = g["dealt"]
            recent = self.recent_cards - stale
            tiers = [[t for t in source if t in stale],
                     [t for t in source if t in recent],
                     [t for t in source if t not in stale and t not in recent]]
            deck = []
            for tier in tiers:
                random.shuffle(tier)
                deck += [new_card(t, cat if texts is None else CARD_CAT.get(t)) for t in tier]
            g["decks"][key] = deck
        if not deck:
            return None
        card = deck.pop()
        g["dealt"].add(card["text"])
        return card

    def pick_scenario(self, cat):
        """A scenario that fits the round's category, avoiding recent repeats."""
        g = self.game
        fits = [sc for sc in SCENARIOS if cat is None or sc["cats"] is None or cat in sc["cats"]]
        if not fits:
            return None
        for avoid in (g["used_qs"] | self.recent_qs, g["used_qs"], set()):
            pool = [sc for sc in fits if sc["q"] not in avoid]
            if pool:
                sc = random.choice(pool)
                g["used_qs"].add(sc["q"])
                return sc

    def hand_of(self, pid):
        """The hand a player plays from this turn (a scenario hand if there is one)."""
        g = self.game
        sh = g.get("scenario_hands")
        return sh[pid] if sh and pid in sh else g["hands"].get(pid, [])

    def start_turn(self):
        g = self.game
        n = len(g["order"])
        # Skip choosers who have dropped out.
        while g["turn"] < g["total"]:
            chooser = self.player(g["order"][g["turn"] % n])
            if chooser and self.online(chooser):
                break
            g["turn"] += 1
        if g["turn"] >= g["total"]:
            self.finish()
            return
        g["chooser"] = chooser["id"]
        g["submissions"] = {}
        g["skipped"] = set()       # players the host stopped waiting for this turn
        g["draft"] = []            # chooser's in-progress ranking (worst first)
        g["phase_at"] = time.time()
        g["bot_delay"] = {}
        g["entries"] = []
        g["results"] = []

        order = g["order"]
        rnd = g["turn"] // n
        cat = g["round_cats"][rnd] if g["round_cats"] else None
        g["category"] = cat
        d = self.settings["direction"]
        if d == "alternate":
            g["prompt"] = "favorite" if g["turn"] % 2 == 0 else "least"
        elif d == "random":
            g["prompt"] = random.choice(["favorite", "least"])
        elif d == "mix":
            g["prompt"] = random.choice(["favorite", "least", "scenario", "scenario"])
        else:
            g["prompt"] = d
        g["question"] = None
        scenario = None
        if g["prompt"] == "scenario":
            scenario = self.pick_scenario(cat)
            if scenario:
                g["question"] = scenario["q"].replace("{name}", chooser["name"])
            else:
                g["prompt"] = "favorite"
        g["passed_from"] = {}
        g["new_round"] = rnd != g["cur_round"]
        if g["new_round"]:
            g["cur_round"] = rnd
            if cat:
                # New round, new category: everyone gets a fresh hand.
                g["hands"] = {pid: [] for pid in order}
                g["decks"].pop(cat, None)
        elif self.settings.get("pass", True):
            # Everyone hands their leftover cards to the player on their left.
            g["hands"] = {order[(i + 1) % n]: g["hands"][order[i]] for i in range(n)}
            g["passed_from"] = {order[(i + 1) % n]: order[i] for i in range(n)}
        for pid in order:
            while len(g["hands"][pid]) < HAND_SIZE:
                card = self.draw(cat)
                if not card:
                    break
                g["hands"][pid].append(card)
        # Classic scenario turns: the mixed deck doesn't fit questions like "Where
        # would X retire?", so everyone gets a one-turn hand from the categories that
        # fit the question. Their normal hand comes back next turn.
        g["scenario_hands"] = None
        if scenario and scenario.get("cards"):
            # Hand-picked answers; in Deluxe, only the ones from this round's category.
            texts = [t for t in scenario["cards"] if not cat or CARD_CAT.get(t) == cat]
            g["scenario_hands"] = {}
            for pid in order:
                hand = g["scenario_hands"][pid] = []   # register first so refills skip it
                for _ in range(HAND_SIZE):
                    card = self.draw(texts=texts, key="_sc:" + scenario["q"])
                    if card:
                        hand.append(card)
        elif scenario and not cat and scenario["cats"]:
            g["scenario_hands"] = {}
            for pid in order:
                hand = g["scenario_hands"][pid] = []   # register first so refills skip it
                for _ in range(HAND_SIZE):
                    card = self.draw(random.choice(scenario["cats"]))
                    if card:
                        hand.append(card)
        self.phase = "submit"
        self.bump()

    def finish(self):
        """End the game and add it to this room's running leaderboard."""
        g = self.game
        self.phase = "over"
        self.recent_cards = set(g["dealt"])
        self.recent_qs = set(g["used_qs"])
        scores = [(p["name"], p["score"]) for p in self.players if p["id"] in g["order"]]
        best = max((sc for _, sc in scores), default=0)
        self.history.append({
            "mode": self.settings["mode"],
            "cats": g["round_cats"],
            "scores": [{"name": nm, "score": sc, "won": sc == best} for nm, sc in scores],
        })
        self.bump()

    def leaderboard(self):
        table = {}
        for game in self.history:
            for r in game["scores"]:
                row = table.setdefault(r["name"], {"name": r["name"], "games": 0, "wins": 0, "points": 0})
                row["games"] += 1
                row["wins"] += 1 if r["won"] else 0
                row["points"] += r["score"]
        return sorted(table.values(), key=lambda r: (-r["wins"], -r["points"], r["name"]))

    def submitters(self):
        g = self.game
        return [pid for pid in g["order"] if pid != g["chooser"]]

    def submit(self, p, card_id):
        g = self.game
        if self.phase != "submit":
            raise GameError("Not accepting cards right now.")
        if p["id"] == g["chooser"]:
            raise GameError("You're the chooser this turn.")
        if p["id"] not in g["order"]:
            raise GameError("You're not in this game.")
        if p["id"] in g["submissions"]:
            raise GameError("You already submitted.")
        g["skipped"].discard(p["id"])
        hand = self.hand_of(p["id"])
        card = next((c for c in hand if c["id"] == card_id), None)
        if not card:
            raise GameError("That card isn't in your hand.")
        hand.remove(card)
        g["submissions"][p["id"]] = card
        self.bump()
        self.check_submissions()

    def check_submissions(self):
        g = self.game
        subs = g["submissions"]
        if self.waiting() or not subs:
            return
        items = list(subs.items())
        random.shuffle(items)
        g["entries"] = [{"eid": secrets.token_hex(4), "pid": pid, "card": c} for pid, c in items]
        g["draft"] = []
        g["phase_at"] = time.time()
        self.phase = "rank"
        self.bump()

    def rank_draft(self, p, data):
        """The chooser's partial ranking, so others can watch it live."""
        g = self.game
        if self.phase != "rank" or p["id"] != g["chooser"]:
            return
        valid = {e["eid"] for e in g["entries"]}
        order = data.get("order") or []
        if not isinstance(order, list) or len(set(order)) != len(order) or not set(order) <= valid:
            raise GameError("Bad ranking.")
        if order != g["draft"]:
            g["draft"] = order
            self.bump()

    def rank(self, p, data):
        g = self.game
        if self.phase != "rank":
            raise GameError("Not ranking right now.")
        if p["id"] != g["chooser"]:
            raise GameError("Only the chooser can rank.")
        entries = {e["eid"]: e for e in g["entries"]}
        order = data.get("order") or []
        if sorted(order) != sorted(entries.keys()):
            raise GameError("Rank every card.")
        # Chooser taps worst -> best, so the first card is worth 1 point.
        points = {eid: i + 1 for i, eid in enumerate(order)}
        rnd = g["cur_round"] or 0
        results = []
        for eid, pts in points.items():
            e = entries[eid]
            pl = self.player(e["pid"])
            if pl:
                pl["score"] += pts
                g["round_scores"][pl["id"]][rnd] += pts
            results.append({"pid": e["pid"], "name": pl["name"] if pl else "?",
                            "card": e["card"], "points": pts})
        results.sort(key=lambda r: -r["points"])
        g["results"] = results
        self.phase = "reveal"
        self.bump()

    def next_turn(self):
        if self.phase != "reveal":
            raise GameError("Nothing to advance.")
        self.game["turn"] += 1
        self.start_turn()

    def skip_player(self, pid):
        """Host stops waiting for one slow player's card this turn."""
        g = self.game
        if self.phase != "submit":
            raise GameError("You can only skip players while cards are being played.")
        if pid not in self.submitters() or pid in g["submissions"]:
            raise GameError("That player isn't holding things up.")
        if not g["submissions"] and self.waiting() == [pid]:
            raise GameError("Nobody has played a card yet. Use \"Skip this turn\" instead.")
        g["skipped"].add(pid)
        self.bump()
        self.check_submissions()

    def waiting(self):
        g = self.game
        return [pid for pid in self.submitters()
                if pid not in g["submissions"] and pid not in g["skipped"]
                and self.player(pid) and self.online(self.player(pid))]

    def skip_turn(self):
        if self.phase not in ("submit", "rank"):
            raise GameError("Can't skip right now.")
        g = self.game
        for pid, c in g["submissions"].items():   # hand submitted cards back
            self.hand_of(pid).append(c)
        g["turn"] += 1
        self.start_turn()

    # ---- what each player is allowed to see ----------------------------
    def view(self, pid):
        v = {
            "code": self.code, "you": pid, "hostId": self.host_id, "phase": self.phase,
            "settings": self.settings, "version": self.version,
            "limits": {"min": MIN_PLAYERS, "max": MAX_PLAYERS},
            "categories": [{"name": k, "emoji": d["emoji"]} for k, d in DELUXE.items()],
            "leaderboard": self.leaderboard(),
            "gamesPlayed": len(self.history),
            "players": [{"id": p["id"], "name": p["name"], "score": p["score"],
                         "online": self.online(p), "bot": bool(p.get("bot"))} for p in self.players],
        }
        g = self.game
        if self.phase != "lobby" and g:
            cat = g.get("category")
            gv = {
                "turn": min(g["turn"] + 1, g["total"]), "total": g["total"],
                "round": min(g["turn"] // len(g["order"]) + 1, self.settings["cycles"]),
                "order": g["order"],
                "chooser": g.get("chooser"), "prompt": g.get("prompt"), "question": g.get("question"),
                "category": {"name": cat, "emoji": DELUXE[cat]["emoji"]} if cat else None,
                "hand": self.hand_of(pid),
                "scenarioHand": bool(g.get("scenario_hands")),
                "submitted": list(g.get("submissions", {}).keys()),
                "skipped": list(g.get("skipped", ())),
                "mine": g.get("submissions", {}).get(pid),
                "passedFrom": g.get("passed_from", {}).get(pid),
                "newRound": g.get("new_round", False),
                "roundCats": g["round_cats"],
                "roundScores": g["round_scores"],
                "entries": [{"eid": e["eid"], "card": e["card"]} for e in g.get("entries", [])]
                if self.phase == "rank" else [],
                "draft": g.get("draft", []) if self.phase == "rank"
                and (self.settings.get("live", True) or pid == g.get("chooser")) else [],
                "results": g.get("results", []) if self.phase in ("reveal",) else [],
            }
            v["game"] = gv
        return v


# ---- HTTP layer -----------------------------------------------------------
MIME = {".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml"}


def cleanup():
    now = time.time()
    for code in [c for c, r in ROOMS.items() if now - r.touched > ROOM_TTL]:
        del ROOMS[code]


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send_json(self, obj, status=200):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        url = urlparse(self.path)
        mini = {"/api/w/state": words, "/api/t/state": tap}.get(url.path)
        if mini:
            q = {k: v[0] for k, v in parse_qs(url.query).items()}
            with LOCK:
                status, obj = mini.handle_state(q)
            return self.send_json(obj, status)
        if url.path == "/api/state":
            q = {k: v[0] for k, v in parse_qs(url.query).items()}
            with LOCK:
                room = ROOMS.get(q.get("code", "").upper())
                if not room:
                    return self.send_json({"error": "Room not found.", "gone": True}, 404)
                try:
                    p = room.auth(q.get("pid"), q.get("token"))
                except GameError as e:
                    return self.send_json({"error": str(e), "gone": True}, 403)
                p["seen"] = room.touched = time.time()
                room.maintain()
                if q.get("v") == str(room.version):
                    return self.send_json({"same": True})
                return self.send_json(room.view(p["id"]))
        path = {"/": "/index.html", "": "/index.html", "/words": "/words.html", "/tap": "/tap.html"}.get(url.path, url.path)
        full = os.path.normpath(os.path.join(STATIC_DIR, path.lstrip("/")))
        if not full.startswith(STATIC_DIR) or not os.path.isfile(full):
            full = os.path.join(STATIC_DIR, "index.html")
        with open(full, "rb") as f:
            body = f.read()
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(os.path.splitext(full)[1], "application/octet-stream"))
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
            data = json.loads(self.rfile.read(length) or b"{}")
        except ValueError:
            return self.send_json({"error": "Bad request."}, 400)
        path = urlparse(self.path).path
        mini = words if path.startswith("/api/w/") else tap if path.startswith("/api/t/") else None
        if mini:
            with LOCK:
                status, obj = mini.handle_post(path, data)
            return self.send_json(obj, status)
        with LOCK:
            try:
                if path == "/api/create":
                    cleanup()
                    room = Room()
                    ROOMS[room.code] = room
                    p = room.add_player(data.get("name"))
                    return self.send_json({"code": room.code, "pid": p["id"], "token": p["token"]})
                if path == "/api/join":
                    room = ROOMS.get(str(data.get("code", "")).strip().upper())
                    if not room:
                        raise GameError("No room with that code.")
                    p = room.add_player(data.get("name"))
                    return self.send_json({"code": room.code, "pid": p["id"], "token": p["token"]})
                if path == "/api/action":
                    room = ROOMS.get(str(data.get("code", "")).upper())
                    if not room:
                        raise GameError("Room not found.")
                    p = room.auth(data.get("pid"), data.get("token"))
                    p["seen"] = room.touched = time.time()
                    self.act(room, p, data)
                    return self.send_json(room.view(p["id"]))
                return self.send_json({"error": "Not found."}, 404)
            except GameError as e:
                return self.send_json({"error": str(e)}, 400)

    def act(self, room, p, data):
        t = data.get("type")
        is_host = p["id"] == room.host_id
        g = room.game
        if t == "settings":
            if not is_host or room.phase != "lobby":
                raise GameError("Only the host can change settings.")
            s = data.get("settings") or {}
            if s.get("mode") in ("standard", "deluxe"):
                room.settings["mode"] = s["mode"]
            if s.get("cycles") in (1, 2):
                room.settings["cycles"] = s["cycles"]
            cats = s.get("cats")
            if isinstance(cats, list) and len(cats) == 2 and all(c == "random" or c in DELUXE for c in cats):
                room.settings["cats"] = cats
            if s.get("live") in (True, False):
                room.settings["live"] = s["live"]
            if s.get("pass") in (True, False):
                room.settings["pass"] = s["pass"]
            if s.get("direction") in DIRECTIONS:
                room.settings["direction"] = s["direction"]
            room.bump()
        elif t == "start":
            if not is_host or room.phase != "lobby":
                raise GameError("Only the host can start.")
            room.start()
        elif t == "submit":
            room.submit(p, data.get("cardId"))
        elif t == "rankDraft":
            room.rank_draft(p, data)
        elif t == "rank":
            room.rank(p, data)
        elif t == "next":
            if not (is_host or (g and p["id"] == g.get("chooser"))):
                raise GameError("Only the host or chooser can continue.")
            room.next_turn()
        elif t == "skipPlayer":
            if not is_host:
                raise GameError("Only the host can skip a player.")
            room.skip_player(data.get("target"))
        elif t == "skip":
            if not is_host:
                raise GameError("Only the host can skip.")
            room.skip_turn()
        elif t == "again":
            if not is_host or room.phase != "over":
                raise GameError("Only the host can restart.")
            room.phase = "lobby"
            room.game = None
            for pl in room.players:
                pl["score"] = 0
            room.bump()
        elif t == "addBot":
            if not is_host:
                raise GameError("Only the host can add bots.")
            room.add_bot()
        elif t == "kick":
            if not is_host or room.phase != "lobby":
                raise GameError("Only the host can remove players in the lobby.")
            target = room.player(data.get("target"))
            if target and target["id"] != p["id"]:
                room.players.remove(target)
                room.bump()
        elif t == "leave":
            if room.phase == "lobby":
                room.players.remove(p)
                humans = [x for x in room.players if not x.get("bot")]
                if room.host_id == p["id"]:
                    room.host_id = humans[0]["id"] if humans else None
                if not humans:
                    del ROOMS[room.code]
            else:
                p["seen"] = 0
                if room.host_id == p["id"]:
                    nxt = next(iter(room.humans_online()), None)
                    room.host_id = nxt["id"] if nxt else room.host_id
                room.maintain()
            room.bump()
        else:
            raise GameError("Unknown action.")


def lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except OSError:
        return None


def start_tunnel():
    """Open a public HTTPS link via localhost.run (uses the built-in ssh, no account)."""
    cmd = ["ssh", "-T", "-o", "StrictHostKeyChecking=accept-new", "-o", "ServerAliveInterval=30",
           "-o", "ExitOnForwardFailure=yes", "-R", "80:localhost:%d" % PORT, "nokey@localhost.run"]
    try:
        proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, text=True, bufsize=1)
    except OSError as e:
        print("  ⚠️  Couldn't start the online tunnel (%s). Local play still works." % e)
        return None

    def watch():
        announced = False
        for line in proc.stdout:
            m = re.search(r"https://[\w.-]+\.(?:lhr\.life|localhost\.run)\b", line)
            if m and "admin." not in m.group(0) and not announced:
                announced = True
                print("\n  🌍 ONLINE — share this link with anyone, anywhere:")
                print("     %s\n" % m.group(0), flush=True)
        print("  ⚠️  The online link closed. Restart with --online to get a new one.", flush=True)

    threading.Thread(target=watch, daemon=True).start()
    return proc


if __name__ == "__main__":
    online = "--online" in sys.argv
    srv = None
    for attempt in range(20):
        try:
            srv = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
            break
        except OSError:
            if "PORT" in os.environ:   # an explicitly chosen port: don't silently move
                sys.exit("  Port %d is already in use. Try another, e.g. PORT=%d python3 server.py"
                         % (PORT, PORT + 1))
            PORT += 1
    if srv is None:
        sys.exit("  Couldn't find a free port.")
    print("\n  🍽️  NasouNu is running!")
    print("     On this computer:  http://localhost:%d" % PORT)
    ip = lan_ip()
    if ip:
        print("     Friends on Wi-Fi:  http://%s:%d" % (ip, PORT))
    tunnel = None
    if online:
        print("     Opening a public link…", flush=True)
        tunnel = start_tunnel()
    else:
        print("\n  Tip: run `python3 server.py --online` to get a link friends anywhere can use.")
    print("\n  Press Ctrl+C to stop.\n", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if tunnel:
            tunnel.terminate()
