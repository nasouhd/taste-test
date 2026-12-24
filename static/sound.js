// Sound effects for every NasouNu game, synthesized with Web Audio (no files).
// SFX.play("name") plays a sound; a corner button mutes/unmutes and remembers it.
(() => {
  let ctx = null, master = null;
  let muted = false, musicOn = true;
  try { muted = localStorage.getItem("nn-muted") === "1"; musicOn = localStorage.getItem("nn-music") !== "0"; } catch {}
  let musicGain = null;

  function audio() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.5;
      master.connect(ctx.destination);
      musicGain = ctx.createGain();
      musicGain.gain.value = 0.16;
      musicGain.connect(master);
    }
    if (ctx.state === "suspended") ctx.resume();
    return ctx;
  }
  // Phones only allow sound after the person touches the page.
  const unlock = () => { audio(); syncMusic(); };
  ["pointerdown", "keydown", "touchstart"].forEach((e) => window.addEventListener(e, unlock, { passive: true }));

  function tone(freq, { start = 0, dur = 0.12, type = "sine", vol = 0.3, to = null, attack = 0.005, at = null, bus = null } = {}) {
    const c = audio();
    if (!c || muted) return;
    const t = at != null ? at : c.currentTime + start;
    const o = c.createOscillator(), g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(bus || master);
    o.start(t); o.stop(t + dur + 0.02);
  }
  function noise({ start = 0, dur = 0.25, vol = 0.2, from = 400, to = 3000, at = null, bus = null } = {}) {
    const c = audio();
    if (!c || muted) return;
    const t = at != null ? at : c.currentTime + start;
    const buf = c.createBuffer(1, Math.ceil(c.sampleRate * dur), c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const src = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    src.buffer = buf;
    f.type = "bandpass"; f.Q.value = 1.2;
    f.frequency.setValueAtTime(from, t); f.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + dur * 0.3);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f); f.connect(g); g.connect(bus || master);
    src.start(t); src.stop(t + dur + 0.02);
  }
  const notes = (freqs, gap, opts) => freqs.forEach((f, i) => tone(f, { ...opts, start: i * gap }));

  const SOUNDS = {
    click: () => tone(1100, { dur: 0.04, type: "triangle", vol: 0.12 }),
    pop: () => tone(420, { dur: 0.09, to: 900, vol: 0.25 }),
    card: () => { noise({ dur: 0.12, vol: 0.12, from: 2000, to: 600 }); tone(520, { dur: 0.1, to: 780, vol: 0.18, start: 0.03 }); },
    blip: (step = 0) => tone(440 * Math.pow(2, Math.min(step, 14) / 12), { dur: 0.07, type: "triangle", vol: 0.2 }),
    good: () => notes([784, 1047], 0.07, { dur: 0.14, vol: 0.22, type: "triangle" }),
    great: () => notes([784, 988, 1175, 1568], 0.06, { dur: 0.18, vol: 0.22, type: "triangle" }),
    bad: () => { tone(220, { dur: 0.14, type: "square", vol: 0.08, to: 150 }); tone(165, { dur: 0.18, type: "square", vol: 0.08, start: 0.1, to: 110 }); },
    tick: () => tone(1000, { dur: 0.03, type: "square", vol: 0.06 }),
    tickHigh: () => tone(1500, { dur: 0.05, type: "square", vol: 0.1 }),
    buzz: () => { tone(110, { dur: 0.5, type: "sawtooth", vol: 0.18 }); tone(116, { dur: 0.5, type: "sawtooth", vol: 0.12 }); },
    // Loud time's-up buzzer
    buzzer: () => {
      [98, 104, 196].forEach((f, i) => tone(f, { dur: 1.1, type: i === 2 ? "square" : "sawtooth", vol: i === 2 ? 0.25 : 0.45, attack: 0.01 }));
      noise({ dur: 0.9, vol: 0.12, from: 200, to: 400 });
    },
    clock: () => { tone(1800, { dur: 0.025, type: "square", vol: 0.14 }); tone(900, { dur: 0.04, type: "triangle", vol: 0.12, start: 0.005 }); },
    ding: () => { tone(880, { dur: 0.7, vol: 0.25 }); tone(1320, { dur: 0.5, vol: 0.12, start: 0.01 }); },
    whoosh: () => noise({ dur: 0.35, vol: 0.18, from: 300, to: 4000 }),
    reveal: () => notes([523, 659, 784], 0.09, { dur: 0.25, vol: 0.2, type: "triangle" }),
    go: () => { notes([660, 660], 0.22, { dur: 0.1, vol: 0.2, type: "square" }); tone(1320, { start: 0.44, dur: 0.3, vol: 0.2, type: "square" }); },
    join: () => notes([660, 990], 0.08, { dur: 0.12, vol: 0.18 }),
    win: () => {
      notes([523, 659, 784], 0.12, { dur: 0.18, vol: 0.22, type: "triangle" });
      tone(1047, { start: 0.36, dur: 0.6, vol: 0.25, type: "triangle" });
      tone(1319, { start: 0.36, dur: 0.6, vol: 0.12, type: "sine" });
    },
  };

  // ---------------- Background music (original loops) ----------------
  // Each track: bpm, 8th-note steps; lanes use MIDI notes (0 = rest). Perc: k kick, h hat, s snare.
  const n = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const TRACKS = {
    // Bouncy game-show "thinking" loop for timed turns.
    think: {
      bpm: 128,
      lead: [76,79,84,79, 76,79,84,0,  74,77,83,77, 74,77,83,0,  72,76,81,76, 77,81,86,0,  79,0,83,0, 86,0,79,0],
      bass: [48,0,55,0, 48,0,55,0,  43,0,50,0, 43,0,50,0,  45,0,52,0, 41,0,48,0,  43,0,47,0, 43,0,38,0],
      perc: "k.h.s.h.k.h.s.h.k.h.s.h.k.h.shh.",
      leadType: "triangle", leadVol: 0.5, bassVol: 0.7,
    },
    // Focused, driving loop for the word hunt.
    hunt: {
      bpm: 116,
      lead: [62,0,65,69, 0,65,62,0,  58,0,62,65, 0,62,58,0,  65,0,69,72, 0,69,65,0,  60,0,64,67, 0,72,0,0],
      bass: [38,38,0,38, 0,38,0,0,  34,34,0,34, 0,34,0,0,  41,41,0,41, 0,41,0,0,  36,36,0,36, 0,43,0,0],
      perc: "k.hhs.h.k.hhs.h.k.hhs.h.k.hhs.hs",
      leadType: "square", leadVol: 0.22, bassVol: 0.7,
    },
    // Laid-back party loop for lobbies and NasouNu.
    party: {
      bpm: 98,
      lead: [69,72,76,72, 0,76,74,72,  65,69,72,69, 0,72,71,69,  67,72,76,72, 0,79,76,72,  67,71,74,71, 0,74,72,71],
      bass: [45,0,0,45, 0,0,52,0,  41,0,0,41, 0,0,48,0,  48,0,0,48, 0,0,55,0,  43,0,0,43, 0,0,50,0],
      perc: "k..hs.h.k..hs.hhk..hs.h.k..hshh.",
      leadType: "sine", leadVol: 0.45, bassVol: 0.6,
    },
  };
  let want = null, cur = null, step = 0, nextAt = 0, timer = null;

  function scheduleStep(tr, i, at) {
    const len = 60 / tr.bpm / 2;
    const L = tr.lead[i % tr.lead.length], B = tr.bass[i % tr.bass.length], P = tr.perc[i % tr.perc.length];
    if (L) tone(n(L), { at, dur: len * 0.9, type: tr.leadType, vol: tr.leadVol, bus: musicGain });
    if (B) tone(n(B), { at, dur: len * 1.6, type: "triangle", vol: tr.bassVol, bus: musicGain });
    if (P === "k") tone(130, { at, dur: 0.12, to: 45, vol: 0.9, bus: musicGain });
    if (P === "s") noise({ at, dur: 0.12, vol: 0.5, from: 1800, to: 900, bus: musicGain });
    if (P === "h") noise({ at, dur: 0.04, vol: 0.25, from: 7000, to: 9000, bus: musicGain });
  }
  function pump() {
    const c = ctx;
    if (!c || c.state !== "running" || !cur || muted || !musicOn) return;
    const tr = TRACKS[cur], len = 60 / tr.bpm / 2;
    if (nextAt < c.currentTime) nextAt = c.currentTime + 0.05;
    while (nextAt < c.currentTime + 0.15) { scheduleStep(tr, step, nextAt); step++; nextAt += len; }
  }
  function syncMusic() {
    const target = !muted && musicOn ? want : null;
    if (target !== cur) { cur = target; step = 0; nextAt = 0; }
    if (cur && !timer) timer = setInterval(pump, 30);
    if (!cur && timer) { clearInterval(timer); timer = null; }
  }
  function music(track) {
    want = TRACKS[track] ? track : null;
    if (want) audio();
    syncMusic();
  }
  // Pause everything when the tab is hidden; resume when it's back.
  document.addEventListener("visibilitychange", () => {
    if (!ctx) return;
    if (document.hidden) ctx.suspend(); else ctx.resume();
  });

  function play(name, arg) {
    if (muted || !SOUNDS[name]) return;
    try { SOUNDS[name](arg); } catch { /* never let sound break the game */ }
  }

  // Soft click on button presses everywhere.
  document.addEventListener("pointerdown", (e) => {
    const b = e.target.closest && e.target.closest("button");
    if (b && !b.disabled && !b.hasAttribute("data-quiet")) play("click");
  }, true);

  // Mute button
  const btn = document.createElement("button");
  btn.id = "mute";
  btn.setAttribute("data-quiet", "");
  btn.style.cssText = "position:fixed;right:14px;bottom:14px;z-index:20;width:44px;height:44px;border-radius:50%;" +
    "border:2px solid var(--line);background:var(--card);color:var(--ink);font-size:20px;box-shadow:var(--shadow);padding:0";
  const mbtn = btn.cloneNode();
  mbtn.id = "music";
  mbtn.style.bottom = "66px";
  const paint = () => {
    btn.textContent = muted ? "🔇" : "🔊"; btn.title = muted ? "Sound off" : "Sound on"; btn.setAttribute("aria-label", btn.title);
    mbtn.textContent = "🎵"; mbtn.title = musicOn ? "Music on" : "Music off"; mbtn.setAttribute("aria-label", mbtn.title);
    mbtn.style.opacity = musicOn && !muted ? "1" : ".4";
  };
  btn.onclick = () => {
    muted = !muted;
    try { localStorage.setItem("nn-muted", muted ? "1" : "0"); } catch {}
    paint(); syncMusic();
    if (!muted) play("pop");
  };
  mbtn.onclick = () => {
    musicOn = !musicOn;
    try { localStorage.setItem("nn-music", musicOn ? "1" : "0"); } catch {}
    if (musicOn && muted) { muted = false; try { localStorage.setItem("nn-muted", "0"); } catch {} }
    paint(); syncMusic();
  };
  paint();
  const mount = () => { document.body.appendChild(mbtn); document.body.appendChild(btn); };
  document.body ? mount() : document.addEventListener("DOMContentLoaded", mount);

  window.SFX = { play, music };
})();
