import * as THREE from "three";

/**
 * Every sound synthesized with WebAudio — no files, same rule as the rest of
 * the repo. Sounds with a world position are attenuated by distance and
 * panned by where they are relative to the listener's facing.
 */

type Sfx =
  | "blaster" | "overheat" | "turret" | "zap" | "explode" | "bigExplode" | "hit" | "melee"
  | "whoosh" | "place" | "buy" | "deny" | "waveStart" | "waveClear" | "coreHit" | "hurt"
  | "drone" | "down" | "win" | "lose";

export class DefenseAudio {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private noise!: AudioBuffer;
  private listener = new THREE.Vector3();
  private right = new THREE.Vector3(1, 0, 0);
  private lastPlayed = new Map<Sfx, number>();
  private hum: OscillatorNode | null = null;

  init() {
    if (this.ctx) return;
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new Ctx();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.55;
    const comp = this.ctx.createDynamicsCompressor();
    this.master.connect(comp).connect(this.ctx.destination);
    const len = this.ctx.sampleRate * 1.5;
    this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    // the reactor hums under everything
    const hum = this.ctx.createOscillator();
    hum.type = "sawtooth";
    hum.frequency.value = 55;
    const lp = this.ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 180;
    const g = this.ctx.createGain();
    g.gain.value = 0.05;
    hum.connect(lp).connect(g).connect(this.master);
    hum.start();
    this.hum = hum;
  }

  resume() {
    void this.ctx?.resume();
  }
  suspend() {
    void this.ctx?.suspend();
  }

  setListener(pos: THREE.Vector3, yaw: number) {
    this.listener.copy(pos);
    this.right.set(Math.cos(yaw), 0, -Math.sin(yaw));
  }

  /** pitch of the reactor hum climbs as the core gets hurt */
  setCoreHealth(f: number) {
    if (this.hum && this.ctx) this.hum.frequency.setTargetAtTime(55 + (1 - f) * 45, this.ctx.currentTime, 0.5);
  }

  play(s: Sfx, at?: THREE.Vector3, vol = 1) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== "running") return;
    // throttle machine-gun repeats of the same sound
    const minGap = s === "turret" ? 0.05 : s === "hit" ? 0.03 : s === "coreHit" ? 0.9 : s === "zap" ? 0.08 : 0;
    const now = ctx.currentTime;
    if (minGap && now - (this.lastPlayed.get(s) ?? -1) < minGap) return;
    this.lastPlayed.set(s, now);

    let gain = vol, pan = 0;
    if (at) {
      const dx = at.x - this.listener.x, dz = at.z - this.listener.z;
      const d = Math.hypot(dx, dz);
      gain *= 1 / (1 + d / 7);
      pan = d > 0.5 ? Math.max(-1, Math.min(1, (dx * this.right.x + dz * this.right.z) / d)) * 0.8 : 0;
      if (gain < 0.03) return;
    }
    const out = ctx.createGain();
    out.gain.value = gain;
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    out.connect(p).connect(this.master);
    this.voice(s, out, now);
  }

  private env(g: GainNode, t: number, peak: number, attack: number, decay: number) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }

  private osc(out: AudioNode, t: number, type: OscillatorType, f0: number, f1: number, dur: number, peak: number) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = ctx.createGain();
    this.env(g, t, peak, 0.004, dur);
    o.connect(g).connect(out);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  private noiseHit(out: AudioNode, t: number, type: BiquadFilterType, freq: number, q: number, dur: number, peak: number, sweepTo?: number) {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.playbackRate.value = 0.8 + Math.random() * 0.4;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
    f.Q.value = q;
    const g = ctx.createGain();
    this.env(g, t, peak, 0.003, dur);
    src.connect(f).connect(g).connect(out);
    src.start(t, Math.random() * 0.8);
    src.stop(t + dur + 0.05);
  }

  private voice(s: Sfx, out: AudioNode, t: number) {
    switch (s) {
      case "blaster":
        this.osc(out, t, "square", 1500, 220, 0.11, 0.25);
        this.noiseHit(out, t, "highpass", 2500, 0.7, 0.06, 0.2);
        break;
      case "overheat":
        this.noiseHit(out, t, "bandpass", 4000, 2, 0.7, 0.3, 800);
        break;
      case "turret":
        this.noiseHit(out, t, "lowpass", 2200, 1, 0.07, 0.5);
        this.osc(out, t, "triangle", 220, 90, 0.06, 0.25);
        break;
      case "drone":
        this.osc(out, t, "sawtooth", 900, 300, 0.12, 0.15);
        break;
      case "zap":
        this.noiseHit(out, t, "bandpass", 3200, 8, 0.22, 0.5, 900);
        this.osc(out, t, "square", 120, 60, 0.18, 0.12);
        break;
      case "explode":
        this.noiseHit(out, t, "lowpass", 1600, 0.8, 0.5, 0.8, 120);
        this.osc(out, t, "sine", 120, 40, 0.4, 0.6);
        break;
      case "bigExplode":
        this.noiseHit(out, t, "lowpass", 900, 0.8, 1.6, 1, 60);
        this.osc(out, t, "sine", 80, 25, 1.4, 0.9);
        break;
      case "hit":
        this.noiseHit(out, t, "bandpass", 3800, 6, 0.05, 0.35);
        break;
      case "melee":
        this.noiseHit(out, t, "bandpass", 1800, 3, 0.12, 0.7);
        this.osc(out, t, "square", 300, 60, 0.1, 0.3);
        break;
      case "whoosh":
        this.noiseHit(out, t, "bandpass", 600, 1.5, 0.18, 0.25, 2400);
        break;
      case "place":
        this.osc(out, t, "square", 440, 440, 0.06, 0.15);
        this.osc(out, t + 0.07, "square", 660, 660, 0.08, 0.15);
        this.noiseHit(out, t, "lowpass", 600, 1, 0.15, 0.4);
        break;
      case "buy":
        [660, 880, 1320].forEach((f, i) => this.osc(out, t + i * 0.06, "triangle", f, f, 0.1, 0.2));
        break;
      case "deny":
        this.osc(out, t, "square", 160, 150, 0.22, 0.2);
        break;
      case "waveStart": {
        // siren
        const ctx = this.ctx!;
        const o = ctx.createOscillator();
        o.type = "sawtooth";
        o.frequency.setValueAtTime(300, t);
        for (let i = 0; i < 3; i++) {
          o.frequency.linearRampToValueAtTime(700, t + i * 0.8 + 0.4);
          o.frequency.linearRampToValueAtTime(300, t + i * 0.8 + 0.8);
        }
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.18, t + 0.1);
        g.gain.setValueAtTime(0.18, t + 2.2);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 2.5);
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = 1400;
        o.connect(lp).connect(g).connect(out);
        o.start(t);
        o.stop(t + 2.6);
        break;
      }
      case "waveClear":
        [523, 659, 784, 1046].forEach((f, i) => this.osc(out, t + i * 0.09, "triangle", f, f, 0.25, 0.18));
        break;
      case "coreHit":
        this.osc(out, t, "square", 880, 880, 0.12, 0.15);
        this.osc(out, t + 0.16, "square", 660, 660, 0.12, 0.15);
        break;
      case "hurt":
        this.osc(out, t, "sine", 180, 60, 0.25, 0.6);
        this.noiseHit(out, t, "lowpass", 500, 1, 0.2, 0.4);
        break;
      case "down":
        this.osc(out, t, "sawtooth", 400, 40, 1.2, 0.3);
        break;
      case "win":
        [523, 659, 784, 1046, 1318].forEach((f, i) => this.osc(out, t + i * 0.14, "triangle", f, f, 0.5, 0.22));
        break;
      case "lose":
        [392, 330, 262, 196].forEach((f, i) => this.osc(out, t + i * 0.25, "sawtooth", f, f * 0.97, 0.5, 0.15));
        break;
    }
  }

  dispose() {
    try {
      this.hum?.stop();
    } catch {
      /* not started */
    }
    void this.ctx?.close();
    this.ctx = null;
  }
}
