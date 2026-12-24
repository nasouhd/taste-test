// Sound effects for every NasouNu game, synthesized with Web Audio (no files).
// SFX.play("name") plays a sound; a corner button mutes/unmutes and remembers it.
(() => {
  let ctx = null, master = null;
  let muted = false;
  try { muted = localStorage.getItem("nn-muted") === "1"; } catch {}

  function audio() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.5;
      master.connect(ctx.destination);
    }
    if (ctx.state === "suspended") ctx.resume();
    return ctx;
  }
  // Phones only allow sound after the person touches the page.
  const unlock = () => audio();
  ["pointerdown", "keydown", "touchstart"].forEach((e) => window.addEventListener(e, unlock, { passive: true }));

  function tone(freq, { start = 0, dur = 0.12, type = "sine", vol = 0.3, to = null, attack = 0.005 } = {}) {
    const c = audio();
    if (!c || muted) return;
    const t = c.currentTime + start;
    const o = c.createOscillator(), g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(master);
    o.start(t); o.stop(t + dur + 0.02);
  }
  function noise({ start = 0, dur = 0.25, vol = 0.2, from = 400, to = 3000 } = {}) {
    const c = audio();
    if (!c || muted) return;
    const t = c.currentTime + start;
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
    src.connect(f); f.connect(g); g.connect(master);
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
  const paint = () => { btn.textContent = muted ? "🔇" : "🔊"; btn.title = muted ? "Sound off" : "Sound on"; btn.setAttribute("aria-label", btn.title); };
  btn.onclick = () => {
    muted = !muted;
    try { localStorage.setItem("nn-muted", muted ? "1" : "0"); } catch {}
    paint();
    if (!muted) play("pop");
  };
  paint();
  const mount = () => document.body.appendChild(btn);
  document.body ? mount() : document.addEventListener("DOMContentLoaded", mount);

  window.SFX = { play };
})();
