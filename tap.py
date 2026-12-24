"""NasouTap — a fast multiplayer category game that runs alongside NasouNu.

Each round has a category and a wheel of 20 letters. On your turn, name
something in the category that starts with a letter nobody has used yet,
before your timer runs out. That letter is then locked. Run out of time and
you're out. Other players can challenge an answer that doesn't fit: if most of
them do, it's struck, its letter reopens, and whoever said it is out. The last
player standing wins the round.
"""
import random
import secrets
import time

OFFLINE_AFTER = 10
HOST_HANDOFF_AFTER = 20
ROOM_TTL = 60 * 60
MAX_PLAYERS = 10
MIN_PLAYERS = 2
CHALLENGE_WINDOW = 6     # seconds others have to challenge an answer
LETTERS = list("ABCDEFGHIJKLMNOPRSTW")   # 20 letters; the hardest ones are left off

CATEGORIES = [
    "Fruits", "Vegetables", "Animals", "Countries", "Cities", "Things in a kitchen", "Boy names",
    "Girl names", "Sports", "Foods", "Movies", "TV shows", "Famous people", "Brands",
    "Things that are red", "Things at the beach", "Jobs", "Body parts", "Clothing", "School subjects",
    "Things in a bathroom", "Musical instruments", "Car brands", "Desserts", "Board games",
    "Video games", "Cartoon characters", "Superheroes", "Things that fly", "Things with wheels",
    "Things in a park", "Hobbies", "Hot or cold drinks", "Breakfast foods", "Things at a wedding",
    "Middle Eastern foods", "Syrian dishes", "Arabic words", "Places in a city", "Things in space",
    "Weather words", "Feelings", "Colors", "Insects", "Birds", "Sea creatures", "Things in a classroom",
    "Office supplies", "Tools", "Furniture", "Things that are cold", "Things that are hot",
    "Things that smell good", "Things that are sticky", "Excuses for being late", "Adjectives", "Verbs",
    "Things in a backpack", "Things at an airport", "Things you do on vacation", "Pizza toppings",
    "Ice cream flavors", "Spices", "Candy", "Things in a fridge", "Things in a garden", "Flowers",
    "Trees", "Dog breeds", "Singers or bands", "Songs", "Apps", "Things at a party", "Gifts",
    "Things people collect", "Things that are round", "Things that are soft", "Things that are loud",
    "Things in a hospital", "Things at a gym", "Things on a farm", "Things in a forest",
    "Stores at the mall", "Fast food chains", "Things you wear in winter", "Things you plug in",
    "Things with buttons", "Things that are green", "Things that are yellow",
    "Things you see on a road trip", "Things in a purse or wallet", "Things a baby needs",
    "Famous athletes", "Soccer teams", "Basketball teams", "Countries in Europe", "Countries in Asia",
    "Countries in Africa", "US states", "Languages", "Things at a zoo", "Camping gear",
    "Things in a castle", "Fairy tale characters", "Mythical creatures", "Holidays",
    "Things you say when surprised", "Things you see in the sky", "Shapes", "Things that are fast",
    "Things that are small", "Things that are expensive", "Things you pack for a trip", "Snacks",
    "Sandwiches", "Things you put on a burger", "Things that are sweet", "Things that are sour",
    "Kitchen appliances", "Electronics", "Things in a car", "Things in a hotel",
    "Things at a movie theater", "Music genres", "Dances", "Movie characters", "Animated movies",
    "Famous landmarks", "Animal sounds", "Things at a restaurant", "Things in a toy store",
    "Things you do every morning", "Things that make you happy",
    "Things in a supermarket", "Things that come in pairs", "Things you can open",
    "Things with a screen", "Things you can break", "Things that are white", "Words that describe a friend",
]


class TapError(Exception):
    pass


ROOMS = {}


def new_code():
    letters = "ABCDEFGHJKLMNPQRSTUVWXYZ"
    while True:
        code = "".join(random.choice(letters) for _ in range(4))
        if code not in ROOMS:
            return code


def clean(word):
    word = " ".join(str(word or "").split())[:40]
    return word


class TapRoom:
    def __init__(self):
        self.code = new_code()
        self.players = []
        self.host_id = None
        self.settings = {"seconds": 10, "target": 3}
        self.phase = "lobby"            # lobby | turn | roundover | over
        self.round = 0
        self.category = None
        self.recent_cats = []
        self.used = {}                  # letter -> {"word", "pid"}
        self.alive = []                 # player ids still in, in turn order
        self.in_round = []              # everyone who started the round
        self.cur = None
        self.deadline = 0
        self.turn_seq = 0
        self.last = None                # most recent answer, open to challenges
        self.log = []
        self.winner = None
        self.starter = 0
        self.version = 0
        self.touched = time.time()

    # ---- basics --------------------------------------------------------
    def bump(self):
        self.version += 1

    def player(self, pid):
        return next((p for p in self.players if p["id"] == pid), None)

    def name(self, pid):
        p = self.player(pid)
        return p["name"] if p else "?"

    def auth(self, pid, token):
        p = self.player(pid)
        if not p or p["token"] != token:
            raise TapError("You're not in this room.")
        return p

    def online(self, p):
        return time.time() - p["seen"] < OFFLINE_AFTER

    def add_player(self, name):
        name = (name or "").strip()[:20]
        if not name:
            raise TapError("Enter a name.")
        same = next((p for p in self.players if p["name"].lower() == name.lower()), None)
        if same:
            if self.online(same):
                raise TapError("That name is taken in this room.")
            same["token"] = secrets.token_hex(16)      # rejoin with the same name
            same["seen"] = time.time()
            self.bump()
            return same
        if len(self.players) >= MAX_PLAYERS:
            raise TapError("Room is full.")
        p = {"id": secrets.token_hex(4), "token": secrets.token_hex(16), "name": name,
             "wins": 0, "seen": time.time()}
        self.players.append(p)
        if not self.host_id:
            self.host_id = p["id"]
        self.bump()
        return p

    def say(self, text, kind="info"):
        self.log.append({"t": text, "k": kind})
        self.log = self.log[-12:]

    # ---- upkeep --------------------------------------------------------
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
        if self.phase == "turn" and now >= self.deadline:
            self.say("⏰ %s ran out of time and is out!" % self.name(self.cur), "out")
            self.knock_out(self.cur)

    # ---- game flow -----------------------------------------------------
    def start_game(self):
        if sum(1 for p in self.players if self.online(p)) < MIN_PLAYERS:
            raise TapError("Need at least %d players online." % MIN_PLAYERS)
        for p in self.players:
            p["wins"] = 0
        self.round = 0
        self.start_round()

    def start_round(self):
        ids = [p["id"] for p in self.players if self.online(p)]
        if len(ids) < MIN_PLAYERS:
            raise TapError("Need at least %d players online." % MIN_PLAYERS)
        self.round += 1
        pool = [c for c in CATEGORIES if c not in self.recent_cats] or CATEGORIES
        self.category = random.choice(pool)
        self.recent_cats = (self.recent_cats + [self.category])[-40:]
        self.starter = self.starter % len(ids)
        self.alive = ids[self.starter:] + ids[:self.starter]     # a different player goes first each round
        self.starter += 1
        self.in_round = list(self.alive)
        self.used = {}
        self.last = None
        self.winner = None
        self.log = []
        self.say("New round! Category: %s" % self.category)
        self.phase = "turn"
        self.set_turn(self.alive[0])

    def set_turn(self, pid):
        self.cur = pid
        self.turn_seq += 1
        self.deadline = time.time() + self.settings["seconds"]
        self.bump()

    def next_after(self, pid):
        """The next player still in, after pid (pid may have just been knocked out)."""
        order = self.in_round
        i = order.index(pid)
        for k in range(1, len(order) + 1):
            cand = order[(i + k) % len(order)]
            if cand in self.alive and cand != pid:
                return cand
        return None

    def knock_out(self, pid):
        if pid not in self.alive:
            return
        nxt = self.next_after(pid)
        self.alive.remove(pid)
        if len(self.alive) <= 1:
            self.end_round()
        elif pid == self.cur:
            self.set_turn(nxt)
        else:
            self.bump()

    def end_round(self):
        self.winner = self.alive[0] if self.alive else None
        w = self.player(self.winner)
        if w:
            w["wins"] += 1
            self.say("🏆 %s wins the round!" % w["name"], "win")
        self.phase = "over" if w and w["wins"] >= self.settings["target"] else "roundover"
        self.last = None
        self.bump()

    def submit(self, p, word):
        if self.phase != "turn":
            raise TapError("No turn in progress.")
        if p["id"] != self.cur:
            raise TapError("It's not your turn.")
        word = clean(word)
        if len(word.replace(" ", "")) < 2:
            raise TapError("Type a real answer.")
        letter = word[0].upper()
        if letter not in LETTERS:
            raise TapError("%s isn't on the wheel." % letter)
        if letter in self.used:
            raise TapError("%s is already taken. Pick an open letter." % letter)
        if any(u["word"].lower() == word.lower() for u in self.used.values()):
            raise TapError("Someone already said that.")
        self.used[letter] = {"word": word, "pid": p["id"]}
        self.last = {"word": word, "pid": p["id"], "letter": letter, "challengers": set(),
                     "until": time.time() + CHALLENGE_WINDOW}
        self.say("%s: %s" % (p["name"], word), "answer")
        if len(self.used) == len(LETTERS):
            self.used = {}
            self.say("Every letter is used! The wheel resets.", "info")
        self.set_turn(self.next_after(p["id"]))

    def revive(self, pid):
        """Host brings a knocked-out player back into the current round."""
        target = self.player(pid)
        if self.phase != "turn":
            raise TapError("You can only revive players during a round.")
        if not target or pid not in self.in_round:
            raise TapError("That player isn't in this round.")
        if pid in self.alive:
            raise TapError("%s is still in." % target["name"])
        if not self.online(target):
            raise TapError("%s isn't connected right now." % target["name"])
        self.alive.append(pid)          # turn order follows in_round, so they slot back into their seat
        self.say("💚 The host revived %s!" % target["name"], "win")
        self.bump()

    def challenge(self, p):
        last = self.last
        if self.phase != "turn" or not last or time.time() > last["until"]:
            raise TapError("Too late to challenge that one.")
        if p["id"] == last["pid"]:
            raise TapError("You can't challenge your own answer.")
        if p["id"] not in self.in_round:
            raise TapError("Only players in this round can challenge.")
        last["challengers"].add(p["id"])
        voters = [pid for pid in self.in_round if pid != last["pid"] and self.player(pid) and self.online(self.player(pid))]
        if len(last["challengers"]) * 2 > len(voters):
            self.used.pop(last["letter"], None)
            self.say("❌ \"%s\" was challenged off the board. %s is out!" % (last["word"], self.name(last["pid"])), "out")
            self.last = None
            self.knock_out(last["pid"])
        self.bump()

    # ---- what players see ----------------------------------------------
    def view(self, pid):
        v = {
            "code": self.code, "you": pid, "hostId": self.host_id, "phase": self.phase,
            "settings": self.settings, "version": self.version, "round": self.round,
            "letters": LETTERS,
            "players": [{"id": p["id"], "name": p["name"], "wins": p["wins"], "online": self.online(p)}
                        for p in self.players],
        }
        if self.phase != "lobby":
            last = self.last
            voters = [x for x in self.in_round if last and x != last["pid"]]
            v.update({
                "category": self.category, "used": self.used, "alive": self.alive, "inRound": self.in_round,
                "cur": self.cur, "turnSeq": self.turn_seq, "log": self.log, "winner": self.winner,
                "remaining": max(0, self.deadline - time.time()) if self.phase == "turn" else None,
                "last": {
                    "word": last["word"], "pid": last["pid"], "letter": last["letter"],
                    "count": len(last["challengers"]), "needed": len(voters) // 2 + 1,
                    "mine": pid in last["challengers"],
                    "open": max(0, last["until"] - time.time()),
                } if last and time.time() <= last["until"] else None,
            })
        return v

    def act(self, p, data):
        t = data.get("type")
        is_host = p["id"] == self.host_id
        if t == "settings":
            if not is_host or self.phase == "turn":
                raise TapError("Only the host can change settings between rounds.")
            s = data.get("settings") or {}
            if s.get("seconds") in (5, 10, 15):
                self.settings["seconds"] = s["seconds"]
            if s.get("target") in (1, 3, 5):
                self.settings["target"] = s["target"]
            self.bump()
        elif t == "start":
            if not is_host or self.phase not in ("lobby", "over"):
                raise TapError("Only the host can start.")
            self.start_game()
        elif t == "nextRound":
            if not is_host or self.phase != "roundover":
                raise TapError("Only the host can start the next round.")
            self.start_round()
        elif t == "submit":
            self.submit(p, data.get("word"))
        elif t == "challenge":
            self.challenge(p)
        elif t == "revive":
            if not is_host:
                raise TapError("Only the host can revive players.")
            self.revive(data.get("target"))
        elif t == "skip":
            if not is_host or self.phase != "turn":
                raise TapError("Only the host can skip a turn.")
            self.say("⏭ The host skipped %s, who is out." % self.name(self.cur), "out")
            self.knock_out(self.cur)
        elif t == "lobby":
            if not is_host or self.phase == "turn":
                raise TapError("Only the host can do that.")
            self.phase = "lobby"
            self.bump()
        elif t == "kick":
            if not is_host or self.phase == "turn":
                raise TapError("Only the host can remove players between rounds.")
            target = self.player(data.get("target"))
            if target and target["id"] != p["id"]:
                self.players.remove(target)
                self.bump()
        elif t == "leave":
            if self.phase == "turn":
                p["seen"] = 0
                if p["id"] in self.alive:
                    self.say("%s left and is out." % p["name"], "out")
                    self.knock_out(p["id"])
            else:
                self.players.remove(p)
            if self.host_id == p["id"]:
                nxt = next((x for x in self.players if x is not p and self.online(x)), None)
                self.host_id = nxt["id"] if nxt else (self.players[0]["id"] if self.players else None)
            if not self.players:
                ROOMS.pop(self.code, None)
            self.bump()
        else:
            raise TapError("Unknown action.")


def cleanup():
    now = time.time()
    for code in [c for c, r in ROOMS.items() if now - r.touched > ROOM_TTL]:
        del ROOMS[code]


def handle_post(path, data):
    """Returns (status, json) for /api/t/* POSTs. Caller holds the lock."""
    try:
        if path == "/api/t/create":
            cleanup()
            room = TapRoom()
            ROOMS[room.code] = room
            p = room.add_player(data.get("name"))
            return 200, {"code": room.code, "pid": p["id"], "token": p["token"]}
        if path == "/api/t/join":
            room = ROOMS.get(str(data.get("code", "")).strip().upper())
            if not room:
                raise TapError("No room with that code.")
            p = room.add_player(data.get("name"))
            return 200, {"code": room.code, "pid": p["id"], "token": p["token"]}
        if path == "/api/t/action":
            room = ROOMS.get(str(data.get("code", "")).upper())
            if not room:
                raise TapError("Room not found.")
            p = room.auth(data.get("pid"), data.get("token"))
            p["seen"] = room.touched = time.time()
            room.maintain()
            room.act(p, data)
            if room.code not in ROOMS:
                return 200, {"left": True}
            return 200, room.view(p["id"])
        return 404, {"error": "Not found."}
    except TapError as e:
        return 400, {"error": str(e)}


def handle_state(q):
    room = ROOMS.get(q.get("code", "").upper())
    if not room:
        return 404, {"error": "Room not found.", "gone": True}
    try:
        p = room.auth(q.get("pid"), q.get("token"))
    except TapError as e:
        return 403, {"error": str(e), "gone": True}
    p["seen"] = room.touched = time.time()
    room.maintain()
    if q.get("v") == str(room.version):
        return 200, {"same": True}
    return 200, room.view(p["id"])
