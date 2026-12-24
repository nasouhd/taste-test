(() => {
  const app = document.getElementById("app");
  const COLORS = ["#ff7a2f", "#6c4dff", "#19a974", "#ff4f6d", "#3aa0ff", "#b04dff", "#d9a400", "#ff4f9a"];

  let creds = load();
  let state = null;
  let pollTimer = null, tickTimer = null;
  let busy = false;
  let endAt = 0, chalEndAt = 0;
  let draft = { seq: null, text: "", focus: false };

  const music = (t) => window.SFX && window.SFX.music && window.SFX.music(t);
  let lastBuzzer = 0, buzzedSeq = null;
  const sfx = (name, arg) => window.SFX && window.SFX.play(name, arg);
  // ---------- utils ----------
  function load() { try { return JSON.parse(sessionStorage.getItem("nt-creds")); } catch { return null; } }
  function save(c) { creds = c; try { c ? sessionStorage.setItem("nt-creds", JSON.stringify(c)) : sessionStorage.removeItem("nt-creds"); } catch {} }
  function lastRoom() { try { return JSON.parse(localStorage.getItem("nt-last")); } catch { return null; } }
  function setLastRoom(v) { try { v ? localStorage.setItem("nt-last", JSON.stringify(v)) : localStorage.removeItem("nt-last"); } catch {} }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const toastEl = document.getElementById("toast");
  let toastT;
  function toast(msg) { toastEl.textContent = msg; toastEl.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove("show"), 2600); }
  const colorOf = (pid) => { const i = state ? state.players.findIndex((p) => p.id === pid) : 0; return COLORS[(i < 0 ? 0 : i) % COLORS.length]; };
  const nameOf = (pid) => (state.players.find((p) => p.id === pid) || { name: "?" }).name;
  const avatar = (p) => `<span class="avatar" style="background:${colorOf(p.id)}">${esc(p.name[0].toUpperCase())}</span>`;
  const logo = (size) => `<div class="logo nt-logo" style="font-size:${size}px"><span>Nasou</span><span>Tap</span></div>`;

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
      const v = await api("/api/t/action", { ...creds, type, ...extra });
      if (v.left) { save(null); state = null; renderHome(); return v; }
      setState(v);
      return v;
    } catch (e) { toast(e.message); sfx("bad"); return null; } finally { busy = false; }
  }

  // ---------- polling ----------
  async function poll() {
    clearTimeout(pollTimer);
    if (!creds) return;
    try {
      const q = new URLSearchParams({ ...creds, v: state ? state.version : "" });
      const r = await fetch("/api/t/state?" + q);
      const j = await r.json();
      if (j.gone) {
        save(null); state = null;
        if (r.status === 404) { setLastRoom(null); toast("That room has ended."); } else toast("You were disconnected. Tap Rejoin to get back in.");
        renderHome(); return;
      }
      if (!j.same) setState(j);
    } catch { /* network blip */ }
    pollTimer = setTimeout(poll, 500);
  }
  function setState(v) {
    // Keep whatever the player is typing across refreshes during their turn.
    const input = app.querySelector("#answer");
    if (input && state && draft.seq === state.turnSeq) {
      draft.text = input.value;
      draft.focus = document.activeElement === input;
    }
    soundsFor(state, v);
    state = v;
    if (v.remaining != null) endAt = performance.now() + v.remaining * 1000;
    chalEndAt = v.last ? performance.now() + v.last.open * 1000 : 0;
    if (draft.seq !== v.turnSeq) draft = { seq: v.turnSeq, text: "", focus: v.cur === v.you };
    render();
  }

  function turnFlash() {
    const el = document.createElement("div");
    el.className = "turn-flash";
    el.innerHTML = "<span>YOUR TURN!</span>";
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 1400);
    try { navigator.vibrate && navigator.vibrate([120, 60, 120]); } catch {}
  }
  function nextUp() {
    const order = state.inRound || [], i = order.indexOf(state.cur);
    for (let k = 1; k <= order.length; k++) {
      const id = order[(i + k) % order.length];
      if (state.alive.includes(id) && id !== state.cur) return id;
    }
    return null;
  }
  function markTurn() {
    const mine = !!state && state.phase === "turn" && state.cur === state.you;
    document.body.classList.toggle("my-turn", mine);
    music(!state ? null : state.phase === "turn" ? "think" : "party");
    document.title = mine ? "⏰ Your turn! · NasouTap" : "NasouTap";
  }

  function soundsFor(prev, v) {
    if (!prev) return;
    if (v.players.length > prev.players.length) sfx("join");
    if (v.phase === "turn" && prev.phase !== "turn") {
      sfx("go");
      if (v.cur === v.you) setTimeout(() => { sfx("ding"); turnFlash(); }, 500);
      return;
    }
    const justBuzzed = performance.now() - lastBuzzer < 2000;
    if ((v.phase === "roundover" || v.phase === "over") && prev.phase === "turn") {
      if (!justBuzzed) sfx("buzz");
      setTimeout(() => sfx("win"), justBuzzed ? 1100 : 500); return;
    }
    if (v.phase !== "turn") return;
    const knocked = prev.alive && v.alive.length < prev.alive.length;
    if (knocked && !justBuzzed) sfx("buzz");
    if (prev.alive && v.alive.length > prev.alive.length) sfx("great");
    if (v.turnSeq !== prev.turnSeq) {
      if (v.cur === v.you) setTimeout(() => { sfx("ding"); turnFlash(); }, knocked ? 450 : 0);
      else if (!knocked) sfx("pop");
    } else if (v.last && prev.last && v.last.count > prev.last.count) sfx("bad");
  }

  // ---------- screens ----------
  function render() {
    markTurn();
    if (!state) return renderHome();
    stopTick();
    if (state.phase === "lobby") return renderLobby();
    renderGame();
  }

  function renderHome() {
    stopTick();
    document.body.classList.remove("my-turn");
    music(null);
    const urlCode = new URLSearchParams(location.search).get("room") || "";
    const last = lastRoom();
    app.innerHTML = `
      <div class="wrap"><div class="home stack">
        <div class="center">${logo(64)}
          <div class="tag">Name it, tap it, pass it on, before the clock runs out.</div></div>
        ${last ? `<div class="panel stack center">
          <div class="muted" style="font-weight:800">Left by accident?</div>
          <button id="rejoin" class="btn block">Rejoin room ${esc(last.code)} as ${esc(last.name)}</button>
        </div>` : ""}
        <div class="panel stack">
          <div><label class="lbl" for="nm">Your name</label>
            <input id="nm" class="field" maxlength="20" placeholder="e.g. Sam" autocomplete="off"></div>
          <button id="create" class="btn block" style="background:var(--warn);color:#3b2a00">Create a room</button>
          <div class="divider">or join one</div>
          <div class="row" style="flex-wrap:nowrap">
            <input id="code" class="field code-field" maxlength="4" placeholder="CODE" value="${esc(urlCode)}" autocomplete="off">
            <button id="join" class="btn alt">Join</button>
          </div>
        </div>
        <details class="panel how">
          <summary class="display" style="cursor:pointer;font-size:18px">How to play</summary>
          <div style="margin-top:12px">
            <p>Each round has a <b>category</b> (like "Fruits") and a wheel of 20 letters. On your turn, name something in the category that starts with an <b>open letter</b>, before your timer runs out. Tap a letter or just type. That letter is then locked for the round.</p>
            <p>Run out of time and you're <b>out</b>. If an answer doesn't fit, the others can <b>challenge</b> it: if most of them do, the answer is struck, its letter reopens, and whoever said it is out.</p>
            <p>Last player standing wins the round. First to the target number of round wins takes the game.</p>
          </div>
        </details>
        <p class="center"><a href="/" style="color:var(--muted);font-weight:800">← Back to NasouNu</a></p>
      </div></div>`;
    const nm = app.querySelector("#nm");
    try { nm.value = localStorage.getItem("tt-name") || ""; } catch {}
    const enter = (res, name) => {
      save(res); setLastRoom({ code: res.code, name });
      history.replaceState(null, "", "/tap?room=" + res.code);
      poll();
    };
    const go = async (kind) => {
      const name = nm.value.trim();
      if (!name) { nm.focus(); return toast("Enter your name first."); }
      try { localStorage.setItem("tt-name", name); } catch {}
      try {
        const body = kind === "join" ? { name, code: app.querySelector("#code").value } : { name };
        enter(await api("/api/t/" + kind, body), name);
      } catch (e) { toast(e.message); }
    };
    app.querySelector("#create").onclick = () => go("create");
    app.querySelector("#join").onclick = () => go("join");
    app.querySelector("#code").onkeydown = (e) => { if (e.key === "Enter") go("join"); };
    const rj = app.querySelector("#rejoin");
    if (rj) rj.onclick = async () => {
      try { enter(await api("/api/t/join", { name: last.name, code: last.code }), last.name); }
      catch (e) { toast(e.message); if (/No room/.test(e.message)) { setLastRoom(null); renderHome(); } }
    };
  }

  function seg(id, value, options, disabled) {
    return `<div class="seg" data-seg="${id}">${options.map(([v, label]) =>
      `<button data-v="${v}" class="${String(v) === String(value) ? "on" : ""}" ${disabled ? "disabled" : ""}>${label}</button>`).join("")}</div>`;
  }

  function renderLobby() {
    const isHost = state.hostId === state.you, s = state.settings;
    const online = state.players.filter((p) => p.online).length;
    const link = `${location.origin}/tap?room=${state.code}`;
    app.innerHTML = `
      <div class="wrap stack">
        <div class="row">${logo(34)}<div class="spacer"></div><button class="btn ghost small" id="leave">Leave</button></div>
        <div class="panel center">
          <div class="muted" style="font-weight:800">ROOM CODE</div>
          <div class="room-code" style="color:var(--warn)">${state.code}</div>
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
                ${isHost && p.id !== state.you ? `<button class="btn ghost small" data-kick="${p.id}">Remove</button>` : ""}
              </li>`).join("")}</ul>
            ${online < 2 ? `<p class="hint">Need at least 2 players to start.</p>` : ""}
          </div>
          <div class="panel stack">
            <h2>Settings ${isHost ? "" : '<span class="muted" style="font-size:15px">(host picks)</span>'}</h2>
            <div><label class="lbl">Turn timer</label>${seg("seconds", s.seconds, [[5, "5 sec"], [10, "10 sec"], [15, "15 sec"]], !isHost)}</div>
            <div><label class="lbl">Round wins to take the game</label>${seg("target", s.target, [[1, "1"], [3, "3"], [5, "5"]], !isHost)}</div>
            ${isHost ? `<button class="btn block" id="start" style="background:var(--warn);color:#3b2a00" ${online < 2 ? "disabled" : ""}>Start game</button>`
              : `<p class="muted center" style="font-weight:700">Waiting for the host to start…</p>`}
          </div>
        </div>
      </div>`;
    app.querySelector("#copy").onclick = () => shareInvite(link);
    app.querySelector("#leave").onclick = leave;
    app.querySelectorAll("[data-kick]").forEach((b) => (b.onclick = () => act("kick", { target: b.dataset.kick })));
    if (isHost) {
      app.querySelectorAll("[data-seg] button").forEach((b) => (b.onclick = () =>
        act("settings", { settings: { [b.closest("[data-seg]").dataset.seg]: Number(b.dataset.v) } })));
      app.querySelector("#start").onclick = () => act("start");
    }
  }

  // Opens the phone's share sheet where supported; otherwise copies the link.
  async function shareInvite(link) {
    if (navigator.share) {
      try { await navigator.share({ title: "NasouTap", text: "Join my NasouTap game! Room code: " + state.code, url: link }); return; }
      catch (e) { if (e && e.name === "AbortError") return; }
    }
    try { await navigator.clipboard.writeText(link); toast("Invite link copied!"); }
    catch { prompt("Copy this invite link:", link); }
  }

  async function leave() {
    if (!confirm("Leave this room? You can rejoin later with the same name and room code.")) return;
    try { await api("/api/t/action", { ...creds, type: "leave" }); } catch {}
    save(null); state = null; clearTimeout(pollTimer);
    history.replaceState(null, "", "/tap");
    renderHome();
  }

  // ---------- game ----------
  function wheelHTML(myTurn) {
    const L = state.letters, n = L.length, typed = (draft.text || "").trim().charAt(0).toUpperCase();
    const R = 41;   // % from center
    const letters = L.map((ch, i) => {
      const a = (i / n) * Math.PI * 2 - Math.PI / 2;
      const used = state.used[ch];
      return `<button class="letter ${used ? "used" : ""} ${!used && ch === typed ? "picked" : ""}" data-letter="${ch}"
        style="left:${50 + R * Math.cos(a)}%;top:${50 + R * Math.sin(a)}%" ${myTurn && !used ? "" : "disabled"}
        title="${used ? esc(used.word) : ch}">${ch}</button>`;
    }).join("");
    const live = state.phase === "turn";
    return `<div class="wheel ${myTurn ? "mine" : ""}"><div class="ring"></div>${letters}
      <div class="hub">
        ${live ? `<svg viewBox="0 0 100 100"><circle class="track" cx="50" cy="50" r="46"/><circle class="bar" id="bar" cx="50" cy="50" r="46" stroke-dasharray="289" stroke-dashoffset="0"/></svg>` : ""}
        <div>${live ? `<div class="secs" id="secs">${state.settings.seconds}</div>
          <div class="who">${state.cur === state.you ? "Your turn!" : esc(nameOf(state.cur))}</div>`
          : `<div style="font-size:48px">🏆</div><div class="who">${state.winner ? esc(nameOf(state.winner)) : "Round over"}</div>`}</div>
      </div></div>`;
  }

  function sideHTML() {
    const isHost = state.hostId === state.you, live = state.phase === "turn";
    const L = state.last;
    const canChallenge = live && L && L.pid !== state.you && state.inRound.includes(state.you) && !L.mine;
    const roster = state.inRound.map((id) => state.players.find((p) => p.id === id)).filter(Boolean);
    const usedEntries = Object.entries(state.used);
    return `
            ${L ? `<div class="panel">
              <div class="muted" style="font-weight:800;font-size:13px;margin-bottom:4px">LAST ANSWER</div>
              <div class="last-answer"><span class="big">${esc(L.word)}</span><span class="muted" style="font-weight:800">${esc(nameOf(L.pid))}</span>
                <span class="spacer"></span>
                ${canChallenge ? `<button class="btn small" id="challenge">👎 Challenge (<span id="chal">${Math.ceil(L.open)}</span>s)</button>` : ""}</div>
              ${L.count ? `<div class="hint">${L.count} of ${L.needed} challenge${L.needed === 1 ? "" : "s"} needed to strike it${L.mine ? " (including yours)" : ""}</div>` : ""}
            </div>` : ""}
            <div class="panel"><h3 style="margin:0 0 8px">Players</h3><div class="roster">${roster.map((p) => `
              <div class="r ${state.alive.includes(p.id) ? "" : "out"} ${live && p.id === state.cur ? "cur" : ""}">${avatar(p)}
                <span>${esc(p.name)}${p.id === state.you ? " (you)" : ""}</span><span class="w">${"★".repeat(p.wins) || ""}</span>
                ${isHost && live && !state.alive.includes(p.id) && p.online ? `<button class="btn small revive" data-revive="${p.id}">💚 Revive</button>` : ""}</div>`).join("")}
            </div></div>
            ${usedEntries.length ? `<div class="panel"><h3 style="margin:0 0 8px">Said so far</h3>
              <div class="used-list">${usedEntries.map(([ch, u]) => `<span><b>${ch}</b>${esc(u.word)}</span>`).join("")}</div></div>` : ""}
            <div class="panel"><h3 style="margin:0 0 8px">What happened</h3>
              <ul class="log">${[...state.log].reverse().map((l) => `<li class="${l.k}">${esc(l.t)}</li>`).join("")}</ul></div>
            ${isHost && live ? `<button class="btn ghost small block" id="skip">Skip ${esc(nameOf(state.cur))} (they're out)</button>` : ""}`;
  }

  let gameKey = null;
  function renderGame() {
    const isHost = state.hostId === state.you;
    const live = state.phase === "turn";
    const myTurn = live && state.cur === state.you;
    const key = `${state.phase}-${state.turnSeq}`;
    if (myTurn && key === gameKey && app.querySelector("#answer")) {
      // Same turn and you're typing: update around the answer box, not over it.
      app.querySelector("#side").innerHTML = sideHTML();
      wireSide();
      app.querySelectorAll(".letter").forEach((b) => {
        const used = !!state.used[b.dataset.letter];
        b.classList.toggle("used", used); b.disabled = used;
      });
      return startTick();
    }
    gameKey = key;
    const amIn = state.alive.includes(state.you);
    const winnerP = state.winner && state.players.find((p) => p.id === state.winner);
    const champ = state.phase === "over" && winnerP;

    let center = "";
    if (myTurn) {
      center = `
        <form class="answer-box" id="ansform" autocomplete="off">
          <input class="field" id="answer" maxlength="40" placeholder="Tap a letter or start typing…" autocapitalize="words" autocorrect="off" spellcheck="false">
          <button class="btn" type="submit" style="background:var(--warn);color:#3b2a00">Go!</button>
        </form>
        <p class="turn-note mine">Your turn! Say one of: ${esc(state.category)}, starting with any open letter.</p>`;
    } else if (live) {
      center = `<p class="turn-note theirs">${amIn ? `It's <b>${esc(nameOf(state.cur))}</b>'s turn.${nextUp() === state.you ? " <b>You're next, get ready!</b>" : ""}` : `You're out this round. It's <b>${esc(nameOf(state.cur))}</b>'s turn.`}</p>`;
    } else if (champ) {
      center = `<div class="panel center" style="margin-top:16px"><h2>🎉 ${esc(winnerP.name)} wins the game!</h2>
        <p class="muted" style="font-weight:700;margin:6px 0 0">First to ${state.settings.target} round win${state.settings.target === 1 ? "" : "s"}.</p></div>`;
    } else {
      center = `<div class="panel center" style="margin-top:16px"><h2>${winnerP ? `${esc(winnerP.name)} wins round ${state.round}!` : "Round over"}</h2></div>`;
    }

    const controls = !live ? (isHost
      ? `<div class="actions">${state.phase === "roundover" ? `<button class="btn" id="nextround" style="background:var(--warn);color:#3b2a00">Next round →</button>`
          : `<button class="btn" id="again" style="background:var(--warn);color:#3b2a00">Play again</button>`}
          <button class="btn ghost" id="lobby">Lobby</button></div>`
      : `<p class="muted center" style="font-weight:700;margin-top:14px">Waiting for the host…</p>`) : "";

    app.innerHTML = `
      <div class="wrap">
        <div class="topbar">${logo(26)}<span class="pill">Round ${state.round}</span>
          <span class="pill">First to ${state.settings.target}</span><span class="spacer"></span>
          <button class="btn ghost small" id="leave">Leave</button></div>
        <div class="cat-banner ${myTurn ? "mine" : ""}">${myTurn ? `<div class="yt">🔥 YOUR TURN 🔥</div>` : `<div class="lbl2">Category</div>`}<h2>${esc(state.category)}</h2></div>
        <div class="tap-grid">
          <div>
            ${wheelHTML(myTurn)}
            ${center}
            ${controls}
          </div>
          <div class="stack" id="side">${sideHTML()}</div>
        </div>
      </div>`;
    wireGame(myTurn);
    if (live) startTick();
  }

  function wireGame(myTurn) {
    app.querySelector("#leave").onclick = leave;
    const input = app.querySelector("#answer");
    if (input) {
      input.value = draft.text;
      if (draft.focus) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
      input.addEventListener("input", () => {
        draft.text = input.value;
        const ch = input.value.trim().charAt(0).toUpperCase();
        app.querySelectorAll(".letter").forEach((b) => b.classList.toggle("picked", b.dataset.letter === ch && !b.classList.contains("used")));
      });
      app.querySelector("#ansform").onsubmit = async (e) => {
        e.preventDefault();
        const word = input.value.trim();
        if (!word) return;
        draft.text = word;
        await act("submit", { word });
      };
    }
    if (myTurn) app.querySelectorAll(".letter:not(:disabled)").forEach((b) => (b.onclick = () => {
      const rest = (input.value.trim().charAt(0).toUpperCase() === b.dataset.letter) ? input.value.trim() : b.dataset.letter;
      input.value = rest; draft.text = rest; draft.focus = true;
      input.focus(); input.setSelectionRange(rest.length, rest.length);
      app.querySelectorAll(".letter").forEach((x) => x.classList.toggle("picked", x === b));
    }));
    wireSide();
    const nr = app.querySelector("#nextround");
    if (nr) nr.onclick = () => act("nextRound");
    const again = app.querySelector("#again");
    if (again) again.onclick = () => act("start");
    const lobby = app.querySelector("#lobby");
    if (lobby) lobby.onclick = () => act("lobby");
  }

  function wireSide() {
    app.querySelectorAll("[data-revive]").forEach((b) => (b.onclick = () => act("revive", { target: b.dataset.revive })));
    const ch = app.querySelector("#challenge");
    if (ch) ch.onclick = () => act("challenge");
    const skip = app.querySelector("#skip");
    if (skip) skip.onclick = () => confirm(`Skip ${nameOf(state.cur)}? They'll be out this round.`) && act("skip");
  }

  let lastSec = null;
  function startTick() {
    stopTick();
    const total = state.settings.seconds;
    const tick = () => {
      const left = Math.max(0, (endAt - performance.now()) / 1000);
      const secs = app.querySelector("#secs"), bar = app.querySelector("#bar");
      if (secs) { secs.textContent = Math.ceil(left); secs.classList.toggle("low", left <= 3); }
      const whole = Math.ceil(left);
      // The clock ticks out loud every second, sharper in the last 3, then a loud buzzer.
      if (whole !== lastSec && whole > 0) sfx(whole <= 3 ? "tickHigh" : "clock");
      if (whole === 0 && buzzedSeq !== state.turnSeq) { buzzedSeq = state.turnSeq; lastBuzzer = performance.now(); sfx("buzzer"); }
      lastSec = whole;
      if (bar) { bar.setAttribute("stroke-dashoffset", String(289 * (1 - left / total))); bar.classList.toggle("low", left <= 3); }
      const chal = app.querySelector("#chal"), cb = app.querySelector("#challenge");
      const cl = Math.max(0, (chalEndAt - performance.now()) / 1000);
      if (chal) chal.textContent = Math.ceil(cl);
      if (cb && cl <= 0) cb.remove();
    };
    tick();
    tickTimer = setInterval(tick, 100);
  }
  function stopTick() { clearInterval(tickTimer); tickTimer = null; }

  // ---------- boot ----------
  if (creds) poll(); else renderHome();
})();
