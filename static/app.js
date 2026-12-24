(() => {
  const app = document.getElementById("app");
  const COLORS = ["#ff4f6d", "#6c4dff", "#19a974", "#ff7a2f", "#3aa0ff", "#b04dff", "#d9a400", "#ff4f9a"];

  let creds = load();          // {code, pid, token}
  let state = null;            // latest server view
  let pollTimer = null;
  let busy = false;
  // Local, per-turn UI state
  let ui = { key: null, selected: null, order: [] };

  const music = (t) => window.SFX && window.SFX.music && window.SFX.music(t);
  const sfx = (name, arg) => window.SFX && window.SFX.play(name, arg);
  // ---------- utils ----------
  function load() { try { return JSON.parse(sessionStorage.getItem("tt-creds")); } catch { return null; } }
  function lastRoom() { try { return JSON.parse(localStorage.getItem("tt-last")); } catch { return null; } }
  function setLastRoom(v) { try { v ? localStorage.setItem("tt-last", JSON.stringify(v)) : localStorage.removeItem("tt-last"); } catch {} }
  function save(c) { creds = c; try { c ? sessionStorage.setItem("tt-creds", JSON.stringify(c)) : sessionStorage.removeItem("tt-creds"); } catch {} }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const toastEl = document.getElementById("toast");
  let toastT;
  function toast(msg) { toastEl.textContent = msg; toastEl.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove("show"), 2600); }
  const colorOf = (pid) => { const i = state ? state.players.findIndex((p) => p.id === pid) : 0; return COLORS[(i < 0 ? 0 : i) % COLORS.length]; };
  const nameOf = (pid) => (state.players.find((p) => p.id === pid) || { name: "?" }).name;
  const avatar = (p) => `<span class="avatar" style="background:${colorOf(p.id)}">${p.bot ? "🤖" : esc(p.name[0].toUpperCase())}</span>`;

  async function api(path, body) {
    const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({ error: "Server error." }));
    if (j.error) throw new Error(j.error);
    return j;
  }
  async function act(type, extra = {}) {
    if (busy) return;
    busy = true;
    try {
      const v = await api("/api/action", { ...creds, type, ...extra });
      setState(v);
    } catch (e) { toast(e.message); sfx("bad"); } finally { busy = false; }
  }

  // Sounds for what changed since the last update.
  function soundsFor(prev, v) {
    if (!prev) return;
    const g = v.game, pg = prev.game;
    if (v.players.length > prev.players.length) sfx("join");
    if (prev.phase !== v.phase) {
      if (v.phase === "submit") sfx(g && g.chooser === v.you ? "ding" : "whoosh");
      else if (v.phase === "rank") sfx(g && g.chooser === v.you ? "ding" : "whoosh");
      else if (v.phase === "reveal") sfx("reveal");
      else if (v.phase === "over") sfx("win");
      return;
    }
    if (!g || !pg) return;
    if (v.phase === "submit" && g.submitted.length > pg.submitted.length) sfx("pop");
    if (v.phase === "rank" && g.chooser !== v.you && (g.draft || []).length > (pg.draft || []).length) sfx("card");
  }

  // Send the chooser's partial ranking so others can watch it fill in.
  let draftBusy = false, draftDirty = false;
  async function sendDraft() {
    if (draftBusy) { draftDirty = true; return; }
    draftBusy = true;
    try {
      do { draftDirty = false; await api("/api/action", { ...creds, type: "rankDraft", order: [...ui.order] }); } while (draftDirty);
    } catch { /* the final lock-in is what counts */ } finally { draftBusy = false; }
  }

  // ---------- polling ----------
  async function poll() {
    clearTimeout(pollTimer);
    if (!creds) return;
    try {
      const q = new URLSearchParams({ ...creds, v: state ? state.version : "" });
      const r = await fetch("/api/state?" + q);
      const j = await r.json();
      if (j.gone) {
        save(null); state = null;
        if (r.status === 404) { setLastRoom(null); toast("That room has ended."); }
        else toast("You were disconnected. Tap Rejoin to get back in.");
        renderHome(); return;
      }
      if (!j.same) setState(j);
    } catch { /* network blip: try again */ }
    pollTimer = setTimeout(poll, 1000);
  }
  function setState(v) {
    soundsFor(state, v);
    state = v;
    const g = v.game;
    const key = g ? `${g.turn}-${v.phase === "submit" ? "s" : "r"}` : null;
    if (key !== ui.key) ui = { key, selected: null, order: [], restored: false };
    if (g && v.phase === "rank" && g.chooser === v.you && !ui.restored) {
      ui.restored = true;
      if (!ui.order.length && g.draft && g.draft.length) ui.order = [...g.draft];
    }
    render();
  }

  // ---------- screens ----------
  function render() {
    if (!state) return renderHome();
    music("party");
    if (state.phase === "lobby") return renderLobby();
    if (state.phase === "over") return renderOver();
    renderGame();
  }

  function renderHome() {
    music(null);
    const urlCode = new URLSearchParams(location.search).get("room") || "";
    const last = lastRoom();
    app.innerHTML = `
      <div class="wrap"><div class="home stack">
        <div class="center">
          <div class="logo"><span>Nasou</span><span>Nu</span></div>
          <div class="tag">How well do you know your friends' favorites?</div>
        </div>
        ${last ? `<div class="panel stack center">
          <div class="muted" style="font-weight:800">Left by accident?</div>
          <button id="rejoin" class="btn block">Rejoin room ${esc(last.code)} as ${esc(last.name)}</button>
          <div class="hint">You'll get your seat and score back if the game's still going.</div>
        </div>` : ""}
        <div class="panel stack">
          <div><label class="lbl" for="nm">Your name</label>
            <input id="nm" class="field" maxlength="20" placeholder="e.g. Sam" autocomplete="off"></div>
          <button id="create" class="btn block">Create a room</button>
          <div class="divider">or join one</div>
          <div class="row" style="flex-wrap:nowrap">
            <input id="code" class="field code-field" maxlength="4" placeholder="CODE" value="${esc(urlCode)}" autocomplete="off">
            <button id="join" class="btn alt">Join</button>
          </div>
        </div>
        <details class="panel how">
          <summary class="display" style="cursor:pointer;font-size:18px">How to play</summary>
          <div style="margin-top:12px">
            <h3>Classic</h3>
            <p>Everyone holds a hand of 5 cards. Each turn one player is the <b>Chooser</b>. Everyone else secretly plays the card they think the Chooser will <b>love most</b> (or <b>hate most</b>, on flipped turns). With <b>Scenarios</b>, each turn asks a question instead, like <i>"Where would Sam go on their honeymoon?"</i> or <i>"What would Sam take to a desert island?"</i> The Chooser ranks the cards from worst to best. The best pick earns the most points. After each turn, everyone passes their leftover cards to the player on their left and draws back up to 5 (the host can turn passing off).</p>
            <h3>Deluxe</h3>
            <p>Same rules as Classic, but each <b>round has one category</b> — Places, Foods, Activities, Entertainment, Animals or Things. Every card in that round comes from it. When a new round starts, everyone gets a fresh hand from the new category. The host can pick each round's category or leave it random.</p>
            <h3>Winning</h3>
            <p>Everyone takes a turn as Chooser once per round. Play 1 or 2 rounds — most points wins. The room leaderboard keeps track of wins and points across every game you play together.</p>
          </div>
        </details>
        <a class="panel row" href="/words" style="text-decoration:none;color:inherit;flex-wrap:nowrap">
          <span style="font-size:34px">🔤</span>
          <span><b class="display" style="font-size:18px">Nasouggle</b><br><span class="muted" style="font-weight:700">Our word game: chain touching letters to find words before time runs out.</span></span>
          <span class="spacer"></span><b style="color:var(--good)">Play →</b></a>
        <a class="panel row" href="/tap" style="text-decoration:none;color:inherit;flex-wrap:nowrap">
          <span style="font-size:34px">⏱️</span>
          <span><b class="display" style="font-size:18px">NasouTap</b><br><span class="muted" style="font-weight:700">Name something in the category for an open letter before your timer runs out.</span></span>
          <span class="spacer"></span><b style="color:var(--warn)">Play →</b></a>
      </div></div>`;
    const nm = app.querySelector("#nm");
    nm.value = localStorage.getItem("tt-name") || "";
    const go = async (kind) => {
      const name = nm.value.trim();
      if (!name) { nm.focus(); return toast("Enter your name first."); }
      try { localStorage.setItem("tt-name", name); } catch {}
      try {
        const body = kind === "join" ? { name, code: app.querySelector("#code").value } : { name };
        const res = await api("/api/" + kind, body);
        save(res);
        setLastRoom({ code: res.code, name });
        history.replaceState(null, "", "/?room=" + res.code);
        poll();
      } catch (e) { toast(e.message); }
    };
    app.querySelector("#create").onclick = () => go("create");
    const rj = app.querySelector("#rejoin");
    if (rj) rj.onclick = async () => {
      try {
        const res = await api("/api/join", { name: last.name, code: last.code });
        save(res);
        history.replaceState(null, "", "/?room=" + res.code);
        poll();
      } catch (e) {
        toast(e.message);
        if (/No room/.test(e.message)) { setLastRoom(null); renderHome(); }
      }
    };
    app.querySelector("#join").onclick = () => go("join");
    app.querySelector("#code").onkeydown = (e) => { if (e.key === "Enter") go("join"); };
  }

  function seg(id, value, options, disabled) {
    return `<div class="seg" data-seg="${id}">${options.map(([v, label]) =>
      `<button data-v="${v}" class="${String(v) === String(value) ? "on" : ""}" ${disabled ? "disabled" : ""}>${label}</button>`).join("")}</div>`;
  }

  function catPickers(s, isHost) {
    const cats = s.cats || ["random", "random"];
    const opts = [["random", "🎲 Random"], ...state.categories.map((c) => [c.name, `${c.emoji} ${c.name}`])];
    let out = "";
    for (let r = 0; r < s.cycles; r++) {
      out += `<div><label class="lbl">Round ${r + 1} category</label>
        <div class="seg" data-seg="cats${r}" data-cats>${opts.map(([v, label]) =>
          `<button data-cat-round="${r}" data-v="${v}" class="${cats[r] === v ? "on" : ""}" ${isHost ? "" : "disabled"}>${label}</button>`).join("")}</div></div>`;
    }
    return out + `<div class="hint" style="margin-top:-6px">All cards in a round come from its category. Random picks a different one each round.</div>`;
  }

  function leaderboardHTML(title) {
    const lb = state.leaderboard || [];
    if (!lb.length) return "";
    return `<div class="panel" style="text-align:left">
      <h2 style="margin-bottom:4px">${title}</h2>
      <p class="muted" style="margin:0 0 8px;font-weight:700">${state.gamesPlayed} game${state.gamesPlayed === 1 ? "" : "s"} played in this room</p>
      <table class="board"><thead><tr><th></th><th>Player</th><th>Wins</th><th>Points</th><th>Games</th></tr></thead>
      <tbody>${lb.map((r, i) => `<tr><td>${i === 0 ? "👑" : i + 1}</td><td><b>${esc(r.name)}</b></td><td>${r.wins}</td><td>${r.points}</td><td>${r.games}</td></tr>`).join("")}</tbody></table>
    </div>`;
  }

  function renderLobby() {
    const s = state.settings, isHost = state.hostId === state.you;
    const n = state.players.length, max = state.limits.max[s.mode], min = state.limits.min;
    const canStart = n >= min && n <= max;
    const link = `${location.origin}/?room=${state.code}`;
    app.innerHTML = `
      <div class="wrap stack">
        <div class="row"><div class="logo" style="font-size:34px"><span>Nasou</span><span>Nu</span></div><div class="spacer"></div>
          <button class="btn ghost small" id="leave">Leave</button></div>
        <div class="panel center">
          <div class="muted" style="font-weight:800">ROOM CODE</div>
          <div class="room-code">${state.code}</div>
          <div class="row" style="justify-content:center;margin-top:12px">
            <button class="btn ghost small" id="copy">📤 Share invite link</button>
          </div>
        </div>
        <div class="lobby-grid">
          <div class="panel">
            <h2 style="margin-bottom:8px">Players <span class="muted">(${n}/${max})</span></h2>
            <ul class="plist">${state.players.map((p) => `
              <li class="${p.online ? "" : "offline"}">${avatar(p)} <span>${esc(p.name)}</span>
                ${p.id === state.hostId ? '<span class="badge host">HOST</span>' : ""}
                ${p.id === state.you ? '<span class="badge">YOU</span>' : ""}
                ${p.bot ? '<span class="badge">BOT</span>' : ""}
                <span class="spacer"></span>
                ${isHost && p.id !== state.you ? `<button class="btn ghost small" data-kick="${p.id}">Remove</button>` : ""}
              </li>`).join("")}</ul>
            ${n < min ? `<p class="hint">Need at least ${min} players to start.${isHost ? " Short on people? Add a bot." : ""}</p>` : ""}
            ${isHost ? `<button class="btn ghost small" id="addbot" style="margin-top:10px" ${n >= max ? "disabled" : ""}>🤖 Add a bot</button>
              <div class="hint">Bots play a random card and rank at random. Remove them anytime before the game starts.</div>` : ""}
          </div>
          <div class="panel stack">
            <h2>Settings ${isHost ? "" : '<span class="muted" style="font-size:15px">(host picks)</span>'}</h2>
            <div><label class="lbl">Mode</label>
              ${seg("mode", s.mode, [["standard", "Classic"], ["deluxe", "Deluxe"]], !isHost)}
              <div class="hint">${s.mode === "deluxe"
                ? "Same rules as Classic, but every card in a round comes from one category."
                : "Hand of 5 cards from everything. Chooser ranks picks from worst to best."}</div></div>
            <div><label class="lbl">Number of rounds</label>
              ${seg("cycles", s.cycles, [[1, "1 round"], [2, "2 rounds"]], !isHost)}
              <div class="hint">Everyone is the Chooser once per round — ${n * s.cycles} turns in total.</div></div>
            ${s.mode === "deluxe" ? catPickers(s, isHost) : ""}
            <div><label class="lbl">Pass hands</label>
              ${seg("pass", s.pass !== false, [[true, "Pass left"], [false, "Keep your hand"]], !isHost)}
              <div class="hint">${s.pass !== false
                ? "After every turn, everyone passes their leftover cards to the player on their left, then draws back up to 5."
                : "You keep your own hand and draw back up to 5 after each turn."}</div></div>
            <div><label class="lbl">Live ranking</label>
              ${seg("live", s.live !== false, [[true, "Show live"], [false, "Hide until reveal"]], !isHost)}
              <div class="hint">${s.live !== false
                ? "Everyone watches the Chooser place cards from worst to best as it happens."
                : "The Chooser ranks in secret, and the order is revealed at the end."}</div></div>
            <div><label class="lbl">Prompts</label>
              ${seg("direction", s.direction, [["favorite", "Favorites"], ["least", "Least fav"], ["alternate", "Alternate"], ["random", "Random"], ["scenario", "Scenarios"], ["mix", "Mix it up"]], !isHost)}
              <div class="hint">${{
                favorite: "Play what the Chooser would love most.",
                least: "Play what the Chooser would hate most.",
                alternate: "Turns flip between love-it and hate-it.",
                random: "Each turn is randomly love-it or hate-it.",
                scenario: "Each turn asks a question, like where the Chooser would honeymoon or what they'd take to a desert island.",
                mix: "A random mix of love-it, hate-it and scenario questions."
              }[s.direction]}</div></div>
            ${isHost
              ? `<button class="btn block" id="start" ${canStart ? "" : "disabled"}>Start game</button>
                 ${n > max ? `<p class="hint">Too many players (max ${max}).</p>` : ""}`
              : `<p class="muted center" style="font-weight:700">Waiting for the host to start…</p>`}
          </div>
        </div>
        ${leaderboardHTML("🏅 Room leaderboard")}
      </div>`;
    app.querySelectorAll("[data-cat-round]").forEach((b) => (b.onclick = () => {
      if (!isHost) return;
      const cats = [...(s.cats || ["random", "random"])];
      cats[Number(b.dataset.catRound)] = b.dataset.v;
      act("settings", { settings: { cats } });
    }));
    app.querySelector("#copy").onclick = () => shareInvite(link);
    app.querySelector("#leave").onclick = leave;
    app.querySelectorAll("[data-kick]").forEach((b) => (b.onclick = () => act("kick", { target: b.dataset.kick })));
    if (isHost) {
      app.querySelectorAll("[data-seg]:not([data-cats]) button").forEach((b) => (b.onclick = () => {
        const key = b.closest("[data-seg]").dataset.seg;
        const val = key === "cycles" ? Number(b.dataset.v) : (key === "pass" || key === "live") ? b.dataset.v === "true" : b.dataset.v;
        act("settings", { settings: { [key]: val } });
      }));
      app.querySelector("#start").onclick = () => act("start");
      app.querySelector("#addbot").onclick = () => act("addBot");
    }
  }

  // Opens the phone's share sheet (Messages, WhatsApp, …) where supported; otherwise copies the link.
  async function shareInvite(link) {
    if (navigator.share) {
      try { await navigator.share({ title: "NasouNu", text: "Join my NasouNu game! Room code: " + state.code, url: link }); return; }
      catch (e) { if (e && e.name === "AbortError") return; }
    }
    try { await navigator.clipboard.writeText(link); toast("Invite link copied!"); }
    catch { prompt("Copy this invite link:", link); }
  }

  async function leave() {
    if (!confirm("Leave this room? You can rejoin later with the same name and room code.")) return;
    try { await api("/api/action", { ...creds, type: "leave" }); } catch {}
    save(null); state = null; clearTimeout(pollTimer);
    history.replaceState(null, "", "/");
    renderHome();
  }

  function cardHTML(card, { tag = "div", attrs = "", extra = "", cls = "" } = {}) {
    const cat = card.cat ? `cat-${card.cat}` : "";
    return `<${tag} class="card ${cat} ${cls}" ${attrs}>
      ${card.cat ? `<span class="cat">${esc(card.cat)}</span>` : ""}
      <span>${esc(card.text)}</span>${extra}</${tag}>`;
  }

  function scoreChips() {
    const g = state.game;
    const order = g.order.map((id) => state.players.find((p) => p.id === id)).filter(Boolean);
    return `<div class="scores">${order.map((p) => `
      <div class="score-chip ${p.id === g.chooser ? "chooser" : ""} ${p.online ? "" : "offline"}">
        ${avatar(p)}<span>${esc(p.name)}${p.id === state.you ? " (you)" : ""}</span><span class="pts">${p.score}</span>
      </div>`).join("")}</div>`;
  }

  function renderGame() {
    const g = state.game, me = state.you, isChooser = g.chooser === me, isHost = state.hostId === me;
    const deluxe = state.settings.mode === "deluxe";
    const chooserName = esc(nameOf(g.chooser));
    const scenario = g.prompt === "scenario" && g.question;
    const love = g.prompt === "favorite";
    const verb = love ? "love most" : "hate most";
    const kind = scenario ? "scenario" : love ? "favorite" : "least";

    let headline, sub, icon = love ? "❤️" : "💀";
    if (isChooser) {
      headline = state.phase === "submit" ? "You're the Chooser!" : state.phase === "rank" ? "Time to rank!" : "The results are in";
      sub = love ? "Everyone's trying to guess what you'd love most." : "Everyone's trying to guess what you'd hate most.";
    } else {
      headline = `${chooserName}'s turn`;
      sub = `Play the card ${chooserName} would ${verb}.`;
    }
    if (scenario) {
      icon = "💭";
      sub = isChooser ? `${esc(g.question)} Everyone's guessing your answer.`
                      : `${esc(g.question)} Play the card you think fits best.`;
    }
    const banner = `
      <div class="banner ${kind}">
        ${g.category ? `<div class="cat-tag">${g.category.emoji} Round ${g.round}: ${esc(g.category.name)}${
          g.newRound && g.round > 1 && state.phase === "submit" ? " — new round, new cards!" : ""}</div>` : ""}
        <h2>${headline}</h2><p>${icon} ${sub}</p>
      </div>`;

    let body = "";
    if (state.phase === "submit") body = isChooser ? chooserWaiting() : submitView();
    else if (state.phase === "rank") body = isChooser ? rankView(kind) : spectateRank(chooserName, kind);
    else if (state.phase === "reveal") body = revealView(isHost || isChooser, deluxe);

    const slow = state.phase === "submit"
      ? g.order.filter((id) => id !== g.chooser && !g.submitted.includes(id) && !g.skipped.includes(id)
          && (state.players.find((p) => p.id === id) || {}).online)
      : [];
    const hostTools = isHost && (state.phase === "submit" || state.phase === "rank")
      ? `<div class="panel center" style="margin-top:18px">
          <div class="muted" style="font-weight:800;margin-bottom:8px">HOST TOOLS</div>
          ${slow.length ? `<div class="hint" style="margin-bottom:8px">Taking too long? Move on without their card:</div>
            <div class="row" style="justify-content:center;margin-bottom:10px">${slow.map((id) =>
              `<button class="btn ghost small" data-skip-player="${id}">Skip ${esc(nameOf(id))}</button>`).join("")}</div>` : ""}
          <button class="btn ghost small" id="skip">Skip this turn</button>
        </div>` : "";

    app.innerHTML = `
      <div class="wrap">
        <div class="topbar">
          <div class="logo" style="font-size:26px"><span>Nasou</span><span>Nu</span></div>
          <span class="pill">${deluxe ? "Deluxe" : "Classic"}</span>
          <span class="pill">Round ${g.round}/${state.settings.cycles}</span>
          <span class="pill">Turn ${g.turn}/${g.total}</span>
          <span class="spacer"></span>
          <button class="btn ghost small" id="leave">Leave</button>
        </div>
        ${scoreChips()}
        ${banner}
        ${body}
        ${hostTools}
      </div>`;
    app.querySelector("#leave").onclick = leave;
    const skip = app.querySelector("#skip");
    if (skip) skip.onclick = () => confirm("Skip this turn? No points will be awarded.") && act("skip");
    app.querySelectorAll("[data-skip-player]").forEach((b) => (b.onclick = () => {
      const id = b.dataset.skipPlayer;
      if (confirm(`Skip ${nameOf(id)} this turn? They won't play a card or score this turn.`)) act("skipPlayer", { target: id });
    }));
    wireGame();
  }

  function waitingPills() {
    const g = state.game;
    return `<div class="waiting-list">${g.order.filter((id) => id !== g.chooser).map((id) => {
      const done = g.submitted.includes(id), skipped = g.skipped.includes(id);
      return `<span class="pill ${done ? "done" : ""}">${done ? "✓" : skipped ? "⏭" : "…"} ${esc(nameOf(id))}</span>`;
    }).join("")}</div>`;
  }

  function chooserWaiting() {
    return `<div class="panel center stack">
      <h2>Sit tight 👀</h2>
      <p class="muted" style="font-weight:700;margin:0">Your friends are picking cards for you.</p>
      ${waitingPills()}
    </div>`;
  }

  function submitView() {
    const g = state.game;
    if (g.mine) {
      return `<div class="panel center stack">
        <h2>Card played!</h2>
        <div style="max-width:220px;margin:14px auto">${cardHTML(g.mine)}</div>
        <p class="muted" style="font-weight:700">Waiting on the others…</p>
        ${waitingPills()}
      </div>`;
    }
    return `
      <h3 style="margin:0 0 4px">Your hand — tap a card</h3>
      ${g.scenarioHand
        ? `<p class="muted" style="margin:0 0 12px;font-weight:700">🎴 Special hand for this question. Your normal hand comes back next turn.</p>`
        : g.passedFrom && g.passedFrom !== state.you
        ? `<p class="muted" style="margin:0 0 12px;font-weight:700">🔄 ${esc(nameOf(g.passedFrom))} passed you this hand.</p>`
        : `<div style="height:8px"></div>`}
      <div class="cards">${g.hand.map((c) => cardHTML(c, {
        tag: "button", attrs: `data-card="${c.id}"`, cls: ui.selected === c.id ? "selected" : (ui.selected ? "dim" : "")
      })).join("")}</div>
      <div class="actions"><button class="btn" id="play" ${ui.selected ? "" : "disabled"}>Play this card</button></div>`;
  }

  const ENDS = {
    favorite: ["👎 Least favorite", "Favorite ❤️"],
    least: ["😌 Mind least", "Hate most 💀"],
    scenario: ["👎 Worst answer", "Best answer 🏆"],
  };

  // The worst-to-best bar. order = entry ids placed so far, worst first.
  function spectrumHTML(order, kind, interactive) {
    const g = state.game, n = g.entries.length;
    const byId = Object.fromEntries(g.entries.map((e) => [e.eid, e]));
    const [lo, hi] = ENDS[kind] || ENDS.favorite;
    const slots = Array.from({ length: n }, (_, i) => {
      const e = byId[order[i]];
      if (!e) return `<div class="slot empty"><span class="slot-n">${i + 1}</span><span class="slot-pts">+${i + 1}</span></div>`;
      const tag = interactive ? "button" : "div";
      return `<${tag} class="slot filled ${e.card.cat ? "cat-" + e.card.cat : ""}" ${interactive ? `data-rank="${e.eid}" title="Tap to take back"` : ""}>
        <span class="slot-n">${i + 1}</span><span class="slot-text">${esc(e.card.text)}</span><span class="slot-pts">+${i + 1}</span></${tag}>`;
    }).join("");
    return `<div class="spectrum panel spec-${kind}">
      <div class="spec-scroll"><div class="spec-inner" style="--n:${n}">
        <div class="spec-ends"><span>${lo}</span><span>${hi}</span></div>
        <div class="spec-bar"></div>
        <div class="spec-slots">${slots}</div>
      </div></div>
    </div>`;
  }

  function rankView(kind) {
    const g = state.game, n = g.entries.length;
    const done = ui.order.length === n;
    const left = g.entries.filter((e) => !ui.order.includes(e.eid));
    return `
      ${spectrumHTML(ui.order, kind, true)}
      <div class="panel" style="margin-bottom:16px">
        ${{
          favorite: "Tap your <b>least favorite</b> first and your <b>favorite</b> last.",
          least: "Tap the one you'd <b>mind least</b> first and the one you <b>hate most</b> last.",
          scenario: "Tap the <b>worst answer</b> first and the answer you'd <b>actually pick</b> last."
        }[kind]}
        <span class="muted">Each card moves up to the bar. Tap a card in the bar to take it back.${
          state.settings.live !== false ? " Everyone can see your ranking as you go." : ""}</span>
      </div>
      ${left.length
        ? `<div class="cards">${left.map((e) => cardHTML(e.card, { tag: "button", attrs: `data-rank="${e.eid}"` })).join("")}</div>`
        : `<p class="center muted" style="font-weight:800">All placed! Lock it in, or tap a card in the bar to change it.</p>`}
      <div class="actions">
        <button class="btn ghost" id="reset" ${ui.order.length ? "" : "disabled"}>Reset</button>
        <button class="btn" id="lock" ${done ? "" : "disabled"}>Lock in ranking</button>
      </div>`;
  }

  function spectateRank(chooserName, kind) {
    const g = state.game;
    if (state.settings.live === false) {
      return `<div class="panel center" style="margin-bottom:16px"><h2>${chooserName} is ranking… 🤔</h2>
        <p class="muted" style="font-weight:700;margin:6px 0 0">Here's what everyone played (anonymous for now).</p></div>
        <div class="cards">${g.entries.map((e) => cardHTML(e.card)).join("")}</div>`;
    }
    const draft = g.draft || [];
    const left = g.entries.filter((e) => !draft.includes(e.eid));
    return `<div class="panel center" style="margin-bottom:16px"><h2>${chooserName} is ranking… 🤔</h2>
        <p class="muted" style="font-weight:700;margin:6px 0 0">Watch it live. Who played what stays secret until the reveal.</p></div>
      ${spectrumHTML(draft, kind, false)}
      ${left.length ? `<h3 style="margin:0 0 10px">Still to place</h3>
        <div class="cards">${left.map((e) => cardHTML(e.card)).join("")}</div>` : ""}`;
  }

  function revealView(canAdvance, deluxe) {
    const g = state.game;
    const last = g.turn >= g.total;
    return `
      <div class="results">${g.results.map((r, i) => `
        <div class="result" style="animation-delay:${i * 0.12}s">
          <div class="place">#${i + 1}</div>
          <div class="what"><b>${esc(r.card.text)}</b><span class="muted" style="font-weight:700">played by ${esc(r.name)}${r.pid === state.you ? " (you)" : ""}</span></div>
          <div class="gain">+${r.points}</div>
        </div>`).join("")}</div>
      <div class="actions">${canAdvance
        ? `<button class="btn" id="next">${last ? "See final scores 🏆" : "Next turn →"}</button>`
        : `<p class="muted" style="font-weight:700">Waiting for the host to continue…</p>`}</div>`;
  }

  function wireGame() {
    app.querySelectorAll("[data-card]").forEach((b) => (b.onclick = () => {
      ui.selected = ui.selected === b.dataset.card ? null : b.dataset.card; renderGame();
    }));
    const play = app.querySelector("#play");
    if (play) play.onclick = () => { sfx("card"); act("submit", { cardId: ui.selected }); };

    app.querySelectorAll("[data-rank]").forEach((b) => (b.onclick = () => {
      const id = b.dataset.rank, i = ui.order.indexOf(id);
      if (i >= 0) ui.order.splice(i, 1); else { ui.order.push(id); sfx("blip", ui.order.length * 2); }
      renderGame();
      sendDraft();
    }));
    const reset = app.querySelector("#reset");
    if (reset) reset.onclick = () => { ui.order = []; renderGame(); sendDraft(); };
    const lock = app.querySelector("#lock");
    if (lock) lock.onclick = () => act("rank", { order: ui.order });
    const next = app.querySelector("#next");
    if (next) next.onclick = () => act("next");
  }

  function renderOver() {
    const inGame = new Set((state.game && state.game.order) || state.players.map((p) => p.id));
    const ranked = state.players.filter((p) => inGame.has(p.id)).sort((a, b) => b.score - a.score);
    const top = ranked[0];
    const winners = ranked.filter((p) => p.score === top.score);
    const isHost = state.hostId === state.you;
    const podium = [ranked[1], ranked[0], ranked[2]];
    const heights = [110, 150, 80], labels = ["2", "1", "3"];
    const g = state.game || {}, rs = g.roundScores || {}, cats = g.roundCats || [];
    const rounds = Array.from({ length: state.settings.cycles }, (_, r) => r);
    const roundHeads = rounds.map((r) => `<th>Round ${r + 1}${cats[r] ? `<br><span class="muted">${esc(cats[r])}</span>` : ""}</th>`).join("");
    app.innerHTML = `
      <div class="wrap center">
        <div class="logo" style="font-size:34px"><span>Nasou</span><span>Nu</span></div>
        <h2 style="font-size:clamp(28px,6vw,44px);margin-top:18px">🏆 ${winners.map((w) => esc(w.name)).join(" & ")} ${winners.length > 1 ? "tie" : "wins"}!</h2>
        <p class="muted" style="font-weight:700">Best at reading everyone's taste with ${top.score} points.</p>
        <div class="podium">${podium.map((p, i) => p ? `
          <div class="step"><div class="nm">${esc(p.name)}</div><div class="sc">${p.score} pts</div>
            <div class="block" style="height:${heights[i]}px;background:${colorOf(p.id)}">${labels[i]}</div></div>` : "").join("")}
        </div>
        <div class="panel" style="max-width:620px;margin:0 auto;text-align:left">
          <h2 style="margin-bottom:8px">This game</h2>
          <table class="board"><thead><tr><th></th><th>Player</th>${roundHeads}<th>Total</th></tr></thead>
          <tbody>${ranked.map((p, i) => `<tr><td>${i + 1}</td><td>${avatar(p)} <b>${esc(p.name)}</b></td>${
            rounds.map((_, r) => `<td>${(rs[p.id] || [])[r] ?? 0}</td>`).join("")}<td><b>${p.score}</b></td></tr>`).join("")}</tbody></table>
        </div>
        <div style="max-width:620px;margin:18px auto 0">${leaderboardHTML("🏅 Room leaderboard")}</div>
        <div class="actions">
          ${isHost ? `<button class="btn" id="again">Back to lobby</button>` : `<p class="muted" style="font-weight:700">The host can start a new game.</p>`}
          <button class="btn ghost" id="leave">Leave</button>
        </div>
      </div>`;
    const again = app.querySelector("#again");
    if (again) again.onclick = () => act("again");
    app.querySelector("#leave").onclick = leave;
  }

  // ---------- boot ----------
  if (creds) poll(); else renderHome();
})();
