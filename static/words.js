(() => {
  const app = document.getElementById("app");
  const COLORS = ["#19a974", "#6c4dff", "#ff4f6d", "#ff7a2f", "#3aa0ff", "#b04dff", "#d9a400", "#ff4f9a"];

  let creds = load();
  let state = null;
  let pollTimer = null, tickTimer = null;
  let busy = false;
  let endAt = 0;                 // local clock time the round ends
  let playKey = null;            // which round's play screen is on screen
  let path = [];                 // tile indexes being traced
  let dragging = false, moved = false;
  let selWord = null;
  let inputMode = "swipe";       // "swipe" or "tap": how this player builds words
  try { if (localStorage.getItem("lh-mode") === "tap") inputMode = "tap"; } catch {}            // results: word whose path is highlighted
  let freshWord = null;

  const music = (t) => window.SFX && window.SFX.music && window.SFX.music(t);
  let lastBuzzer = 0;
  const sfx = (name, arg) => window.SFX && window.SFX.play(name, arg);
  // ---------- utils ----------
  function load() { try { return JSON.parse(sessionStorage.getItem("lh-creds")); } catch { return null; } }
  function save(c) { creds = c; try { c ? sessionStorage.setItem("lh-creds", JSON.stringify(c)) : sessionStorage.removeItem("lh-creds"); } catch {} }
  function lastRoom() { try { return JSON.parse(localStorage.getItem("lh-last")); } catch { return null; } }
  function setLastRoom(v) { try { v ? localStorage.setItem("lh-last", JSON.stringify(v)) : localStorage.removeItem("lh-last"); } catch {} }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const toastEl = document.getElementById("toast");
  let toastT;
  function toast(msg) { toastEl.textContent = msg; toastEl.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove("show"), 2600); }
  const colorOf = (pid) => { const i = state ? state.players.findIndex((p) => p.id === pid) : 0; return COLORS[(i < 0 ? 0 : i) % COLORS.length]; };
  const avatar = (p) => `<span class="avatar" style="background:${colorOf(p.id)}">${esc(p.name[0].toUpperCase())}</span>`;
  const logo = (size) => `<div class="logo lh-logo" style="font-size:${size}px"><span>Nasou</span><span>ggle</span></div>`;

  async function api(p, body) {
    const r = await fetch(p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({ error: "Server error." }));
    if (j.error) throw new Error(j.error);
    return j;
  }
  async function act(type, extra = {}) {
    if (busy) return null;
    busy = true;
    try {
      const v = await api("/api/w/action", { ...creds, type, ...extra });
      if (v.left) { save(null); state = null; renderHome(); return v; }
      setState(v);
      return v;
    } catch (e) { toast(e.message); sfx("bad"); return null; } finally { busy = false; }
  }

  // ---------- board helpers ----------
  const size = () => state.size;
  function adjacent(a, b) {
    const n = size(), ar = Math.floor(a / n), ac = a % n, br = Math.floor(b / n), bc = b % n;
    return a !== b && Math.abs(ar - br) <= 1 && Math.abs(ac - bc) <= 1;
  }
  const wordOf = (p) => p.map((i) => state.grid[i]).join("").toLowerCase();
  function findPath(word) {
    const tiles = state.grid.map((t) => t.toLowerCase()), n = size();
    function walk(i, used, rest) {
      const t = tiles[i];
      if (!rest.startsWith(t)) return null;
      rest = rest.slice(t.length);
      const p = [...used, i];
      if (!rest) return p;
      for (let j = 0; j < tiles.length; j++) {
        if (!p.includes(j) && adjacent(i, j)) { const r = walk(j, p, rest); if (r) return r; }
      }
      return null;
    }
    for (let i = 0; i < tiles.length; i++) { const r = walk(i, [], word); if (r) return r; }
    return null;
  }
  function boardHTML(highlight = [], cls = "") {
    return `<div class="lboard ${cls}" id="board" style="--size:${size()}">${cls ? "" : `<svg class="trail" id="trail"><polyline id="trailLine"/></svg>`}${state.grid.map((t, i) => {
      const pos = highlight.indexOf(i);
      return `<div class="tile ${t === "Qu" ? "qu" : ""} ${pos >= 0 ? "on" : ""} ${pos >= 0 && pos === highlight.length - 1 ? "last" : ""}" data-i="${i}">
        ${pos >= 0 && cls ? `<span class="step">${pos + 1}</span>` : ""}<span class="hit" data-i="${i}"></span><b>${esc(t)}</b></div>`;
    }).join("")}</div>`;
  }

  // ---------- polling ----------
  async function poll() {
    clearTimeout(pollTimer);
    if (!creds) return;
    try {
      const q = new URLSearchParams({ ...creds, v: state ? state.version : "" });
      const r = await fetch("/api/w/state?" + q);
      const j = await r.json();
      if (j.gone) {
        save(null); state = null;
        if (r.status === 404) { setLastRoom(null); toast("That room has ended."); } else toast("You were disconnected. Tap Rejoin to get back in.");
        renderHome(); return;
      }
      if (j.same) { if (j.remaining != null) endAt = performance.now() + j.remaining * 1000; }
      else setState(j);
    } catch { /* network blip */ }
    pollTimer = setTimeout(poll, 1000);
  }
  function setState(v) {
    const prevPhase = state && state.phase;
    if (state) {
      if (v.players.length > state.players.length) sfx("join");
      if (prevPhase !== v.phase && v.phase === "play") sfx("go");
      if (prevPhase === "play" && v.phase === "results") {
        const justBuzzed = performance.now() - lastBuzzer < 2500;
        if (!justBuzzed) sfx("buzzer");
        setTimeout(() => sfx("win"), 1200);
      }
    }
    state = v;
    if (v.remaining != null) endAt = performance.now() + v.remaining * 1000;
    if (v.phase !== "results" || prevPhase !== "results") selWord = null;
    render();
  }

  // ---------- screens ----------
  function render() {
    if (!state) return renderHome();
    music(state.phase === "play" ? "hunt" : "party");
    if (state.phase === "play") return renderPlay();
    playKey = null;
    stopTick();
    if (state.phase === "lobby") return renderLobby();
    renderResults();
  }

  function renderHome() {
    playKey = null; stopTick();
    music(null);
    const urlCode = new URLSearchParams(location.search).get("room") || "";
    const last = lastRoom();
    app.innerHTML = `
      <div class="wrap"><div class="home stack">
        <div class="center">${logo(64)}
          <div class="tag">Chain touching letters. Find more words than your friends.</div></div>
        ${last ? `<div class="panel stack center">
          <div class="muted" style="font-weight:800">Left by accident?</div>
          <button id="rejoin" class="btn block">Rejoin room ${esc(last.code)} as ${esc(last.name)}</button>
        </div>` : ""}
        <div class="panel stack">
          <div><label class="lbl" for="nm">Your name</label>
            <input id="nm" class="field" maxlength="20" placeholder="e.g. Sam" autocomplete="off"></div>
          <button id="create" class="btn block" style="background:var(--good)">Create a room</button>
          <div class="divider">or join one</div>
          <div class="row" style="flex-wrap:nowrap">
            <input id="code" class="field code-field" maxlength="4" placeholder="CODE" value="${esc(urlCode)}" autocomplete="off">
            <button id="join" class="btn alt">Join</button>
          </div>
        </div>
        <details class="panel how">
          <summary class="display" style="cursor:pointer;font-size:18px">How to play</summary>
          <div style="margin-top:12px">
            <p>Everyone gets the same board of letters. Make words from letters that touch (sideways, up and down, or diagonally). Pick your style with the switch above the board: <b>Swipe</b> across the letters, or <b>Tap</b> them one at a time. You can always type a word too. Each tile can be used once per word.</p>
            <p>Words need at least 3 letters (4 on the big board). When time runs out, any word that more than one player found is <b>crossed out</b>, so hunt for the ones nobody else will see!</p>
            <h3>Points</h3>
            <p>3–4 letters: 1 · 5 letters: 2 · 6 letters: 3 · 7 letters: 5 · 8+ letters: 11</p>
          </div>
        </details>
        <p class="center"><a href="/" style="color:var(--muted);font-weight:800">← Back to NasouNu</a></p>
      </div></div>`;
    const nm = app.querySelector("#nm");
    try { nm.value = localStorage.getItem("tt-name") || ""; } catch {}
    const enter = (res, name) => {
      save(res); setLastRoom({ code: res.code, name });
      history.replaceState(null, "", "/words?room=" + res.code);
      poll();
    };
    const go = async (kind) => {
      const name = nm.value.trim();
      if (!name) { nm.focus(); return toast("Enter your name first."); }
      try { localStorage.setItem("tt-name", name); } catch {}
      try {
        const body = kind === "join" ? { name, code: app.querySelector("#code").value } : { name };
        enter(await api("/api/w/" + kind, body), name);
      } catch (e) { toast(e.message); }
    };
    app.querySelector("#create").onclick = () => go("create");
    app.querySelector("#join").onclick = () => go("join");
    app.querySelector("#code").onkeydown = (e) => { if (e.key === "Enter") go("join"); };
    const rj = app.querySelector("#rejoin");
    if (rj) rj.onclick = async () => {
      try { enter(await api("/api/w/join", { name: last.name, code: last.code }), last.name); }
      catch (e) { toast(e.message); if (/No room/.test(e.message)) { setLastRoom(null); renderHome(); } }
    };
  }

  function seg(id, value, options, disabled) {
    return `<div class="seg" data-seg="${id}">${options.map(([v, label]) =>
      `<button data-v="${v}" class="${String(v) === String(value) ? "on" : ""}" ${disabled ? "disabled" : ""}>${label}</button>`).join("")}</div>`;
  }

  function settingsHTML(isHost) {
    const s = state.settings;
    return `
      <div><label class="lbl">Board</label>${seg("size", s.size, [[4, "4 × 4"], [5, "5 × 5"]], !isHost)}
        <div class="hint">${s.size === 5 ? "Bigger board, more words. Words need 4+ letters." : "Classic size. Words need 3+ letters."}</div></div>
      <div><label class="lbl">Rounds</label>${seg("rounds", s.rounds, [[3, "3 rounds"], [4, "4 rounds"], [5, "5 rounds"]], !isHost)}
        <div class="hint">Points add up across rounds. Most points after the last round wins.</div></div>
      <div><label class="lbl">Timer</label>${seg("minutes", s.minutes, [[1, "1 min"], [1.5, "1½ min"], [2, "2 min"], [3, "3 min"]], !isHost)}</div>
      <div><label class="lbl">Shared words</label>${seg("cancel", s.cancel, [[true, "Cross out"], [false, "Everyone scores"]], !isHost)}
        <div class="hint">${s.cancel ? "Words more than one player found score nothing." : "Every word you find scores, even if others found it too."}</div></div>`;
  }

  function wireSettings(isHost) {
    if (!isHost) return;
    app.querySelectorAll("[data-seg] button").forEach((b) => (b.onclick = () => {
      const key = b.closest("[data-seg]").dataset.seg;
      const val = key === "cancel" ? b.dataset.v === "true" : Number(b.dataset.v);
      act("settings", { settings: { [key]: val } });
    }));
  }

  const midGame = () => state.round > 0 && !state.gameOver && state.round < state.settings.rounds;

  function renderLobby() {
    const isHost = state.hostId === state.you;
    const link = `${location.origin}/words?room=${state.code}`;
    app.innerHTML = `
      <div class="wrap stack">
        <div class="row">${logo(34)}<div class="spacer"></div><button class="btn ghost small" id="leave">Leave</button></div>
        <div class="panel center">
          <div class="muted" style="font-weight:800">ROOM CODE</div>
          <div class="room-code" style="color:var(--good)">${state.code}</div>
          <div class="row" style="justify-content:center;margin-top:12px"><button class="btn ghost small" id="copy">📤 Share invite link</button></div>
        </div>
        <div class="lobby-grid">
          <div class="panel">
            <h2 style="margin-bottom:8px">Players <span class="muted">(${state.players.length})</span></h2>
            <ul class="plist">${state.players.map((p) => `
              <li class="${p.online ? "" : "offline"}">${avatar(p)} <span>${esc(p.name)}</span>
                ${p.id === state.hostId ? '<span class="badge host">HOST</span>' : ""}
                ${p.id === state.you ? '<span class="badge">YOU</span>' : ""}
                <span class="spacer"></span>
                ${state.round ? `<span class="muted" style="font-weight:800">${p.total} pts</span>` : ""}
                ${isHost && p.id !== state.you ? `<button class="btn ghost small" data-kick="${p.id}">Remove</button>` : ""}
              </li>`).join("")}</ul>
            <p class="hint">Play solo or with friends. Anyone can join between rounds.</p>
          </div>
          <div class="panel stack">
            <h2>Settings ${isHost ? "" : '<span class="muted" style="font-size:15px">(host picks)</span>'}</h2>
            ${settingsHTML(isHost)}
            ${isHost ? `<button class="btn block" id="start" style="background:var(--good)">${midGame() ? `Start round ${state.round + 1} of ${state.settings.rounds}` : "Start game"}</button>
              ${state.round ? `<button class="btn ghost small" id="reset">Reset scores</button>` : ""}`
              : `<p class="muted center" style="font-weight:700">Waiting for the host to start…</p>`}
          </div>
        </div>
      </div>`;
    app.querySelector("#copy").onclick = () => shareInvite(link);
    app.querySelector("#leave").onclick = leave;
    app.querySelectorAll("[data-kick]").forEach((b) => (b.onclick = () => act("kick", { target: b.dataset.kick })));
    wireSettings(isHost);
    if (isHost) {
      app.querySelector("#start").onclick = () => act("start");
      const reset = app.querySelector("#reset");
      if (reset) reset.onclick = () => confirm("Reset everyone's total score?") && act("resetScores");
    }
  }

  // Opens the phone's share sheet (Messages, WhatsApp, …) where supported; otherwise copies the link.
  async function shareInvite(link) {
    if (navigator.share) {
      try { await navigator.share({ title: "Nasouggle", text: "Join my Nasouggle game! Room code: " + state.code, url: link }); return; }
      catch (e) { if (e && e.name === "AbortError") return; }
    }
    try { await navigator.clipboard.writeText(link); toast("Invite link copied!"); }
    catch { prompt("Copy this invite link:", link); }
  }

  async function leave() {
    if (!confirm("Leave this room? You can rejoin later with the same name and room code.")) return;
    try { await api("/api/w/action", { ...creds, type: "leave" }); } catch {}
    save(null); state = null; clearTimeout(pollTimer);
    history.replaceState(null, "", "/words");
    renderHome();
  }

  // ---------- play ----------
  function renderPlay() {
    const key = `${state.code}-${state.round}`;
    if (playKey === key) return updatePlay();
    playKey = key; path = [];
    const isHost = state.hostId === state.you;
    app.innerHTML = `
      <div class="wrap">
        <div class="topbar">${logo(26)}<span class="pill">Round ${state.round} of ${state.settings.rounds}</span><span class="pill">${state.size} × ${state.size}</span>
          <span class="spacer"></span><div class="timer" id="timer">0:00</div></div>
        <div class="play-grid">
          <div>
            <div class="seg mode-seg" id="modeSeg">
              <button data-mode="swipe" class="${inputMode === "swipe" ? "on" : ""}">👆 Swipe</button>
              <button data-mode="tap" class="${inputMode === "tap" ? "on" : ""}">🔤 Tap letters</button>
            </div>
            <div class="preview" id="preview"></div>
            <div class="flash" id="flash"></div>
            ${boardHTML()}
            <form class="word-input" id="typeform" autocomplete="off">
              <input class="field" id="typed" placeholder="…or type a word" autocapitalize="off" autocorrect="off" spellcheck="false">
              <button class="btn" type="submit" style="background:var(--good)">Enter</button>
            </form>
            <div class="actions" id="tapActions" style="margin-top:12px;${inputMode === "tap" ? "" : "display:none"}">
              <button class="btn ghost small" id="clear">Clear</button>
              <button class="btn small" id="send" style="background:var(--good)">Submit word</button>
            </div>
          </div>
          <div class="stack side">
            <div class="panel"><h3>Your words <span class="muted" id="mycount"></span></h3><div class="found" id="found"></div></div>
            <div class="panel"><h3>Players</h3><div class="rivals" id="rivals"></div></div>
            ${isHost ? `<button class="btn ghost small block" id="endnow">End round now</button>` : ""}
            <button class="btn ghost small block" id="leave">Leave</button>
          </div>
        </div>
      </div>`;
    wirePlay();
    updatePlay();
    startTick();
  }

  function updatePlay() {
    const mine = state.mine || [];
    const pts = mine.reduce((a, w) => a + w.pts, 0);
    app.querySelector("#mycount").textContent = `· ${mine.length} · ${pts} pts`;
    app.querySelector("#found").innerHTML = mine.length
      ? [...mine].reverse().map((w) => `<span class="wchip ${w.w === freshWord ? "new" : ""}">${esc(w.w)}<span class="p">+${w.pts}</span></span>`).join("")
      : `<span class="muted" style="font-weight:700">Nothing yet. Start tracing!</span>`;
    freshWord = null;
    app.querySelector("#rivals").innerHTML = state.players.map((p) => `
      <div class="rival ${p.online ? "" : "offline"}">${avatar(p)}<span>${esc(p.name)}${p.id === state.you ? " (you)" : ""}</span>
        <span class="cnt">${p.count} word${p.count === 1 ? "" : "s"}</span></div>`).join("");
  }

  function drawPath() {
    app.querySelectorAll(".tile").forEach((el) => {
      const i = Number(el.dataset.i), pos = path.indexOf(i);
      el.classList.toggle("on", pos >= 0);
      el.classList.toggle("last", pos >= 0 && pos === path.length - 1);
    });
    drawTrail();
    const pv = app.querySelector("#preview");
    if (pv) pv.innerHTML = path.length ? esc(wordOf(path)) : `<span class="ghost-word">${inputMode === "tap"
      ? "Tap touching letters, then tap the last one again" : "Swipe across touching letters"}</span>`;
  }

  let flashT;
  function flash(msg, good) {
    const el = app.querySelector("#flash");
    if (!el) return;
    el.textContent = msg; el.className = "flash " + (good ? "good" : "bad"); el.style.opacity = 1;
    clearTimeout(flashT); flashT = setTimeout(() => (el.style.opacity = 0), 1600);
  }

  // Flash the letters that were used: green for a good word, red for a miss.
  let flashTilesT;
  function clearTileFlash() {
    app.querySelectorAll(".tile.flash-good, .tile.flash-bad").forEach((el) => el.classList.remove("flash-good", "flash-bad"));
  }
  function flashTiles(idx, good) {
    clearTileFlash();
    const els = idx.map((i) => app.querySelector(`.tile[data-i="${i}"]`)).filter(Boolean);
    els.forEach((el) => { el.classList.remove("flash-good", "flash-bad"); void el.offsetWidth; el.classList.add(good ? "flash-good" : "flash-bad"); });
    clearTimeout(flashTilesT);
    flashTilesT = setTimeout(clearTileFlash, 280);
  }

  async function submitWord(word, idx) {
    if (!idx) idx = word ? (findPath(word.toLowerCase().replace(/[^a-z]/g, "")) || []) : [];
    path = []; drawPath();
    if (!word) return;
    try {
      const v = await api("/api/w/action", { ...creds, type: "submit", word });
      const fb = v.feedback || {};
      setState(v);
      if (fb.ok) { freshWord = fb.word; flash(`${fb.word.toUpperCase()}  +${fb.points}`, true); sfx(fb.points >= 2 ? "great" : "good"); }
      else { flash(fb.msg || "Hmm, try again.", false); sfx("bad"); }
      flashTiles(idx, !!fb.ok);
    } catch (e) { flash(e.message, false); sfx("bad"); flashTiles(idx, false); }
  }

  // ---- Swipe geometry ----
  // Tile centers are measured once when a swipe starts. A point counts as being on a
  // tile when it's within ~42% of a tile's width from its center, so the corners
  // between tiles are neutral and diagonal swipes don't catch the wrong neighbor.
  let geo = null, finger = null, lastPt = null;
  function measure() {
    const board = app.querySelector("#board");
    if (!board) return null;
    const br = board.getBoundingClientRect();
    const centers = [...board.querySelectorAll(".tile")].map((el) => {
      const r = el.getBoundingClientRect();
      return { i: Number(el.dataset.i), x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    const w = board.querySelector(".tile").getBoundingClientRect().width;
    return { br, centers, w, reach: w * 0.42 };
  }
  function tileNear(x, y, reach) {
    let best = null, bd = Infinity;
    for (const c of geo.centers) {
      const d = Math.hypot(c.x - x, c.y - y);
      if (d < bd) { bd = d; best = c.i; }
    }
    return bd <= reach ? best : null;
  }
  function visit(x, y) {
    const i = tileNear(x, y, geo.reach);
    if (i == null) return;
    const last = path[path.length - 1];
    if (i === last) return;
    if (i === path[path.length - 2]) { path.pop(); moved = true; drawPath(); sfx("blip", path.length); }   // slide back to undo
    else if (!path.includes(i) && adjacent(last, i)) { path.push(i); moved = true; drawPath(); sfx("blip", path.length); }
  }
  function drawTrail() {
    const line = app.querySelector("#trailLine");
    if (!line) return;
    const g = geo || measure();
    if (!g || !path.length) { line.setAttribute("points", ""); return; }
    const pts = path.map((i) => g.centers.find((c) => c.i === i)).map((c) => [c.x - g.br.left, c.y - g.br.top]);
    if (dragging && finger) pts.push([finger.x - g.br.left, finger.y - g.br.top]);
    line.setAttribute("points", pts.map((p) => p.join(",")).join(" "));
  }

  function wirePlay() {
    const board = app.querySelector("#board");
    board.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      clearTileFlash();   // never let the last word's flash get in the way of the next one
      geo = measure();
      const i = tileNear(e.clientX, e.clientY, geo.w * 0.75);   // starting a swipe is forgiving
      if (i == null) return;
      if (inputMode === "tap") {
        // Tap mode: one letter per tap. Tap the last letter again to submit, the
        // one before it to undo, or a letter that doesn't touch to start over.
        const last = path[path.length - 1];
        if (path.length >= 2 && i === last) { submitWord(wordOf(path), path.slice()); return; }
        if (path.length === 1 && i === last) path = [];
        else if (i === path[path.length - 2]) path.pop();
        else if (path.length && adjacent(last, i) && !path.includes(i)) path.push(i);
        else path = [i];
        sfx("blip", path.length);
        geo = null;
        drawPath();
        return;
      }
      // Swipe mode: every touch starts a fresh word; lifting your finger submits it.
      finger = lastPt = { x: e.clientX, y: e.clientY };
      path = [i];
      sfx("blip", path.length);
      dragging = true; moved = false;
      board.setPointerCapture(e.pointerId);
      drawPath();
    });
    board.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      e.preventDefault();
      // Use every intermediate sample the browser recorded, and fill the gaps between
      // them, so a fast swipe can't jump over a tile.
      const samples = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      for (const s of samples.length ? samples : [e]) {
        const x = s.clientX, y = s.clientY;
        const steps = Math.max(1, Math.ceil(Math.hypot(x - lastPt.x, y - lastPt.y) / (geo.w / 6)));
        for (let k = 1; k <= steps; k++) visit(lastPt.x + (x - lastPt.x) * k / steps, lastPt.y + (y - lastPt.y) * k / steps);
        lastPt = { x, y };
      }
      finger = lastPt;
      drawTrail();
    });
    const end = () => {
      if (!dragging) return;
      dragging = false; finger = null; geo = null;   // re-measure next time (layout may change)
      if (moved && path.length >= 2) submitWord(wordOf(path), path.slice());
      else { path = []; drawPath(); }   // a tap in swipe mode doesn't build a word
    };
    board.addEventListener("pointerup", end);
    board.addEventListener("pointercancel", end);

    const typed = app.querySelector("#typed");
    typed.addEventListener("input", () => {
      const w = typed.value.toLowerCase().replace(/[^a-z]/g, "");
      path = w ? (findPath(w) || []) : [];
      drawPath();
      if (w && !path.length) app.querySelector("#preview").innerHTML = `<span class="ghost-word">${esc(w)} isn't on the board</span>`;
    });
    app.querySelector("#typeform").onsubmit = (e) => {
      e.preventDefault();
      const w = typed.value.trim(); typed.value = "";
      submitWord(w);
    };
    app.querySelector("#clear").onclick = () => { path = []; drawPath(); };
    app.querySelectorAll("#modeSeg [data-mode]").forEach((b) => (b.onclick = () => {
      inputMode = b.dataset.mode;
      try { localStorage.setItem("lh-mode", inputMode); } catch {}
      app.querySelectorAll("#modeSeg [data-mode]").forEach((x) => x.classList.toggle("on", x === b));
      app.querySelector("#tapActions").style.display = inputMode === "tap" ? "" : "none";
      path = []; drawPath();
    }));
    app.querySelector("#send").onclick = () => path.length && submitWord(wordOf(path), path.slice());
    app.querySelector("#leave").onclick = leave;
    const endnow = app.querySelector("#endnow");
    if (endnow) endnow.onclick = () => confirm("End the round for everyone now?") && act("endNow");
    drawPath();
  }

  let askedEnd = false, lastSec = null;
  function startTick() {
    stopTick();
    askedEnd = false;
    const tick = () => {
      const el = app.querySelector("#timer");
      if (!el) return;
      const left = Math.max(0, Math.ceil((endAt - performance.now()) / 1000));
      el.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
      el.classList.toggle("low", left <= 10);
      if (left !== lastSec && left > 0 && left <= 10) sfx(left <= 3 ? "tickHigh" : "tick");
      lastSec = left;
      if (left === 0 && !askedEnd) { askedEnd = true; lastBuzzer = performance.now(); sfx("buzzer"); poll(); }   // fetch results right away
    };
    tick();
    tickTimer = setInterval(tick, 250);
  }
  function stopTick() { clearInterval(tickTimer); tickTimer = null; }

  // ---------- results ----------
  function renderResults() {
    const R = state.results, isHost = state.hostId === state.you;
    const top = R.rows[0];
    const hl = selWord ? (findPath(selWord) || []) : [];
    const chip = (w) => `<button class="wchip ${w.shared ? "shared" : ""} ${w.w === selWord ? "sel" : ""}" data-w="${esc(w.w)}">${esc(w.w)}<span class="p">${w.shared && R.cancel ? "shared" : "+" + w.pts}</span></button>`;
    const totals = [...state.players].sort((a, b) => b.total - a.total);
    app.innerHTML = `
      <div class="wrap">
        <div class="topbar">${logo(26)}<span class="pill">${R.final ? "Final results" : `Round ${state.round} of ${state.settings.rounds}`}</span><span class="spacer"></span>
          <button class="btn ghost small" id="leave">Leave</button></div>
        <div class="center" style="margin-bottom:16px">
          ${R.final ? `<div style="font-size:56px;line-height:1">🏆</div>
          <h2 style="font-size:clamp(30px,7vw,48px)">${R.gameWinners.length ? `${R.gameWinners.map(esc).join(" & ")} ${R.gameWinners.length > 1 ? "tie for the win" : "wins the game"}!` : "Game over!"}</h2>
          <p class="muted" style="font-weight:700;margin:6px 0 0">${totals[0] ? `${totals[0].total} points after ${state.settings.rounds} rounds.` : ""} ${top && top.score > 0 ? `${esc(top.name)} took the last round with ${top.score}.` : ""}</p>`
          : `<h2 style="font-size:clamp(26px,6vw,40px)">${top && top.score > 0 ? `${esc(top.name)} wins round ${state.round} with ${top.score} points!` : "Time's up!"}</h2>`}
          <p class="muted" style="font-weight:700;margin:6px 0 0">Together you found ${R.foundByAnyone} of ${R.possible} possible words.</p>
        </div>
        <div class="res-grid">
          <div class="stack sticky">
            <div class="panel">${boardHTML(hl, "small")}
              <p class="hint center" style="margin-bottom:0">${selWord ? `Showing <b>${esc(selWord)}</b>` : "Tap any word to see where it was."}</p></div>
            <div class="panel">
              <h3 style="margin:0 0 6px">${R.final ? "Final scores" : `Scores after round ${state.round} of ${state.settings.rounds}`}</h3>
              <table class="board"><tbody>${totals.map((p, i) => `<tr><td>${i === 0 ? "👑" : i + 1}</td><td>${avatar(p)} <b>${esc(p.name)}</b></td><td><b>${p.total}</b></td></tr>`).join("")}</tbody></table>
            </div>
            ${isHost ? `<div class="panel stack">
                <button class="btn block" id="again" style="background:var(--good)">${R.final ? "New game" : `Next round (${state.round + 1} of ${state.settings.rounds}) →`}</button>
                <button class="btn ghost small block" id="lobby">Change settings</button></div>`
              : `<p class="muted center" style="font-weight:700">Waiting for the host to start the next round…</p>`}
          </div>
          <div class="stack">
            <div class="panel">
              ${R.rows.map((r) => {
                const p = state.players.find((x) => x.id === r.pid) || { id: r.pid, name: r.name };
                return `<div class="res-row"><div class="res-head">${avatar(p)}<span>${esc(r.name)}${r.pid === state.you ? " (you)" : ""}</span>
                  <span class="tot">${r.words.length} words</span><span class="sc">+${r.score}</span></div>
                  <div class="found" style="max-height:none">${r.words.length ? r.words.map(chip).join("") : '<span class="muted" style="font-weight:700">No words this round.</span>'}</div></div>`;
              }).join("")}
              ${R.cancel ? `<p class="hint" style="margin-bottom:0">Crossed-out words were found by more than one player, so they score nothing.</p>` : ""}
            </div>
          </div>
        </div>
      </div>`;
    app.querySelectorAll("[data-w]").forEach((b) => (b.onclick = () => { selWord = selWord === b.dataset.w ? null : b.dataset.w; renderResults(); }));
    app.querySelector("#leave").onclick = leave;
    wireSettings(false);
    if (isHost) {
      app.querySelector("#again").onclick = () => act("start");
      app.querySelector("#lobby").onclick = () => act("lobby");
    }
  }

  // ---------- boot ----------
  if (creds) poll(); else renderHome();
})();
