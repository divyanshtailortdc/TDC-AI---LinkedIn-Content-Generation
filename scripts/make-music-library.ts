/**
 * All audio in this music library is synthesized by this script from math:
 * oscillators, Karplus–Strong strings, noise from a seeded PRNG, filters and
 * a Freeverb-style reverb. No third-party samples or recordings are used, so
 * the tracks are free to use in published videos.
 *
 * Builds the background-music loops for short videos (Reels / Shorts) into
 * public/music/<id>.m4a: AAC-LC 128 kbps, 44.1 kHz stereo, about -16 LUFS,
 * peaks under -1 dBFS. The ids are the ones the app's music catalog uses.
 *
 * Every track is a whole number of bars and loops seamlessly (the app plays
 * it with `ffmpeg -stream_loop -1`): note tails wrap from the end of the loop
 * onto its start, delay/reverb/filters run over the loop twice and keep the
 * second pass, and the file is laid out so the AAC decoder restarts cleanly
 * at the seam (see PREROLL). Re-running gives identical audio.
 *
 *   npx tsx scripts/make-music-library.ts                  # all tracks
 *   npx tsx scripts/make-music-library.ts calm-ambient     # some tracks
 *   npx tsx scripts/make-music-library.ts --levels         # also print each bus's loudness
 *
 * ffmpeg: FFMPEG_PATH, else the ffmpeg-static package, else `ffmpeg` on PATH.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const SR = 44100
const AAC_FRAME = 1024
// AAC and `-stream_loop`: the encoder adds one frame of priming, which the mp4
// edit list hides. To loop, ffmpeg seeks to 0, which lands on the first real
// frame with a flushed decoder; without the frame before it, that frame's
// first ~700 samples decode as a fade-in, a click at every repeat. So each
// file starts with PREROLL samples from the end of the loop, hidden by the
// edit list too: the seek then lands one frame earlier and the loop starts
// 960 samples into it, past the damage. ffmpeg doesn't trim the last frame's
// padding, so priming + PREROLL + loop must fill whole frames: the loop is 64
// samples over a multiple of 1024, and the tempo a hair off the round BPM.
const PREROLL = 960
const TARGET_LUFS = -16
// Sample-peak ceiling of the limiter. Leaves room for the AAC encoder's
// overshoot, so the decoded file still peaks under -1 dBFS (true peak).
const CEILING_DB = -2
const TAU = Math.PI * 2

// ---------------------------------------------------------------- basics

type Rng = () => number

function mulberry32(seed: number): Rng {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** FNV-1a, to seed each track's PRNG from its id. */
function hash(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return h >>> 0
}

const mtof = (m: number) => 440 * 2 ** ((m - 69) / 12)
const dbToGain = (db: number) => 10 ** (db / 20)
const gainToDb = (g: number) => 20 * Math.log10(g)

interface Stereo {
  L: Float32Array
  R: Float32Array
}
const stereo = (n: number): Stereo => ({ L: new Float32Array(n), R: new Float32Array(n) })

/** Equal-power pan, -1 (left) .. 1 (right); 1/1 in the centre. */
function panGains(pan: number): [number, number] {
  const th = ((Math.max(-1, Math.min(1, pan)) + 1) * Math.PI) / 4
  return [Math.cos(th) * Math.SQRT2, Math.sin(th) * Math.SQRT2]
}

/** Adds `src * gain` into `dst` from sample `at`, wrapping past the end onto the start. */
function accum(dst: Float32Array, src: Float32Array, at: number, gain: number): void {
  const n = dst.length
  let j = ((at % n) + n) % n
  for (let i = 0; i < src.length; i++) {
    dst[j]! += src[i]! * gain
    if (++j === n) j = 0
  }
}

function addInto(dst: Stereo, src: Stereo, gain: number): void {
  accum(dst.L, src.L, 0, gain)
  accum(dst.R, src.R, 0, gain)
}

/**
 * Raised-cosine fade-in over `attack` s, cosine release to silence over
 * `release` s from `gate` s, and a 3 ms fade at the very end, so no sound
 * ever starts or stops with a click.
 */
function shape(buf: Float32Array, attack: number, gate: number, release: number, gain = 1): void {
  const a = Math.max(1, Math.round(attack * SR))
  const g = Math.round(gate * SR)
  const r = Math.max(1, Math.round(release * SR))
  const fade = Math.min(buf.length, Math.round(0.003 * SR))
  for (let i = 0; i < buf.length; i++) {
    let e = gain
    if (i < a) e *= 0.5 - 0.5 * Math.cos((Math.PI * i) / a)
    if (i >= g) e *= i - g < r ? 0.5 + 0.5 * Math.cos((Math.PI * (i - g)) / r) : 0
    const left = buf.length - i
    if (left < fade) e *= left / fade
    buf[i]! *= e
  }
}

// ---------------------------------------------------------------- filters

/** RBJ-cookbook biquad. */
class Biquad {
  private x1 = 0
  private x2 = 0
  private y1 = 0
  private y2 = 0
  constructor(
    private b0: number,
    private b1: number,
    private b2: number,
    private a1: number,
    private a2: number
  ) {}

  static of(type: 'lp' | 'hp' | 'bp', f0: number, q: number): Biquad {
    const w = (TAU * Math.min(f0, 0.45 * SR)) / SR
    const cw = Math.cos(w)
    const al = Math.sin(w) / (2 * q)
    const a0 = 1 + al
    let b0: number, b1: number, b2: number
    if (type === 'lp') [b0, b1, b2] = [(1 - cw) / 2, 1 - cw, (1 - cw) / 2]
    else if (type === 'hp') [b0, b1, b2] = [(1 + cw) / 2, -(1 + cw), (1 + cw) / 2]
    else [b0, b1, b2] = [al, 0, -al]
    return new Biquad(b0 / a0, b1 / a0, b2 / a0, (-2 * cw) / a0, (1 - al) / a0)
  }

  run(x: number): number {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2
    this.x2 = this.x1
    this.x1 = x
    this.y2 = this.y1
    this.y1 = y
    return y
  }
}

/** Trapezoidal state-variable filter (Simper); safe to sweep. */
class Svf {
  private a1 = 0
  private a2 = 0
  private a3 = 0
  private ic1 = 0
  private ic2 = 0
  band = 0

  set(cutoff: number, q: number): void {
    const g = Math.tan((Math.PI * Math.min(Math.max(cutoff, 20), 0.45 * SR)) / SR)
    const k = 1 / q
    this.a1 = 1 / (1 + g * (g + k))
    this.a2 = g * this.a1
    this.a3 = g * this.a2
  }

  /** Returns the low-pass output; the band-pass one is left in `band`. */
  lp(v0: number): number {
    const v3 = v0 - this.ic2
    const v1 = this.a1 * this.ic1 + this.a2 * v3
    const v2 = this.ic2 + this.a2 * this.ic1 + this.a3 * v3
    this.ic1 = 2 * v1 - this.ic1
    this.ic2 = 2 * v2 - this.ic2
    this.band = v1
    return v2
  }
}

/** Runs a biquad over a looping signal in place: two passes, so the filter state at the start is the one the end leaves. */
function loopFilter(s: Stereo, make: () => Biquad): void {
  for (const ch of [s.L, s.R]) {
    const x = ch.slice()
    const f = make()
    for (let i = 0; i < x.length; i++) f.run(x[i]!)
    for (let i = 0; i < x.length; i++) ch[i] = f.run(x[i]!)
  }
}

// ---------------------------------------------------------------- instruments
// Each returns one note as a buffer that starts and ends at silence.

function polyBlep(t: number, dt: number): number {
  if (t < dt) {
    t /= dt
    return t + t - t * t - 1
  }
  if (t > 1 - dt) {
    t = (t - 1) / dt
    return t * t + t + t + 1
  }
  return 0
}

interface SynthOpts {
  attack: number
  decay?: number
  sustain?: number
  release: number
  /** Low-pass cutoff (Hz); with envAmt it starts at cutoff * (1 + envAmt) and falls back with envTau. */
  cutoff: number
  q?: number
  envAmt?: number
  envTau?: number
  /** Unison saws per note, spread over `detune` cents and `spread` of the stereo field. */
  voices?: number
  detune?: number
  spread?: number
  /** A plain sine at each note's pitch, after the filter. */
  sine?: number
  /** Cutoff LFO in octaves; its phase comes from the note's place in the loop (lfoAt, s), so it repeats with the loop. */
  lfoHz?: number
  lfoDepth?: number
  lfoAt?: number
  drive?: number
}

/** Subtractive synth: band-limited (PolyBLEP) saws through a state-variable low-pass, raised-cosine ADSR. */
function synth(midis: readonly number[], gate: number, o: SynthOpts, rng: Rng): Stereo {
  const len = Math.ceil((gate + o.release) * SR) + 1
  const out = stereo(len)
  const voices = o.voices ?? 1
  const det = o.detune ?? 0
  const spread = o.spread ?? 0
  const norm = 1 / Math.sqrt(voices)
  for (const m of midis) {
    const f0 = mtof(m)
    for (let v = 0; v < voices; v++) {
      const pos = voices === 1 ? 0 : (2 * v) / (voices - 1) - 1
      const dt = (f0 * 2 ** ((pos * det) / 1200)) / SR
      const [gl, gr] = panGains(pos * spread)
      let ph = rng()
      for (let i = 0; i < len; i++) {
        const s = (2 * ph - 1 - polyBlep(ph, dt)) * norm
        ph += dt
        if (ph >= 1) ph -= 1
        out.L[i]! += s * gl
        out.R[i]! += s * gr
      }
    }
  }
  const q = o.q ?? 0.707
  const envAmt = o.envAmt ?? 0
  const envTau = o.envTau ?? 0.1
  const att = Math.max(o.attack, 0.001)
  const dec = o.decay ?? 0
  const sus = o.sustain ?? 1
  const level = (t: number) =>
    t < att ? 0.5 - 0.5 * Math.cos((Math.PI * t) / att) : dec > 0 ? sus + (1 - sus) * Math.exp(-(t - att) / dec) : 1
  const atGate = level(gate)
  const sineAmt = o.sine ?? 0
  const ws = midis.map((m) => (TAU * mtof(m)) / SR)
  const drive = o.drive ?? 0
  const dn = drive > 0 ? Math.tanh(drive) : 1
  const fL = new Svf()
  const fR = new Svf()
  for (let i = 0; i < len; i++) {
    const t = i / SR
    if ((i & 15) === 0) {
      let cut = o.cutoff * (1 + envAmt * Math.exp(-t / envTau))
      let cutR = cut
      if (o.lfoHz) {
        const ph = TAU * o.lfoHz * ((o.lfoAt ?? 0) + t)
        const depth = o.lfoDepth ?? 0
        cut *= 2 ** (depth * Math.sin(ph))
        cutR *= 2 ** (depth * Math.sin(ph + 1.1))
      }
      fL.set(cut, q)
      fR.set(cutR, q)
    }
    const env =
      t < gate ? level(t) : t - gate < o.release ? atGate * (0.5 + 0.5 * Math.cos((Math.PI * (t - gate)) / o.release)) : 0
    let l = fL.lp(out.L[i]!)
    let r = fR.lp(out.R[i]!)
    if (sineAmt) {
      let s = 0
      for (const w of ws) s += Math.sin(w * i)
      l += s * sineAmt
      r += s * sineAmt
    }
    if (drive) {
      l = Math.tanh(l * drive) / dn
      r = Math.tanh(r * drive) / dn
    }
    out.L[i] = l * env
    out.R[i] = r * env
  }
  return out
}

interface PluckOpts {
  /** Seconds to fall 60 dB (low notes; high notes die sooner, like a real string). */
  t60: number
  /** 0 (dark, muted) .. 1 (bright) excitation. */
  bright?: number
  release?: number
  /** Pluck position along the string, 0..0.5. */
  pick?: number
  /** Low-pass (Hz) on the output, for a rounder, softer attack. */
  lowpass?: number
}

/** Karplus–Strong string with an allpass fractional delay for exact tuning. */
function pluck(midi: number, gate: number, o: PluckOpts, rng: Rng): Float32Array {
  const f = mtof(midi)
  const d = SR / f - 0.5 // the two-point average adds half a sample
  const period = Math.max(2, Math.floor(d - 0.1))
  const frac = d - period
  const C = (1 - frac) / (1 + frac)
  const rho = 0.001 ** (1 / (o.t60 * f))
  const rel = o.release ?? 0.08
  const len = Math.ceil(Math.min(gate + rel, o.t60) * SR)
  const line = new Float32Array(period)
  const a = 0.08 + 0.9 * (o.bright ?? 0.5)
  let lp = 0
  for (let k = 0; k < period; k++) {
    lp += a * (rng() * 2 - 1 - lp)
    line[k] = lp
  }
  const exc = line.slice()
  const pick = Math.max(1, Math.round((o.pick ?? 0.13) * period))
  let mean = 0
  for (let k = 0; k < period; k++) {
    line[k] = exc[k]! - (k >= pick ? exc[k - pick]! : 0)
    mean += line[k]! / period
  }
  let peak = 1e-9
  for (let k = 0; k < period; k++) peak = Math.max(peak, Math.abs((line[k]! -= mean)))
  for (let k = 0; k < period; k++) line[k]! /= peak
  const out = new Float32Array(len)
  let p = 0
  let prev = 0
  let ax = 0
  let ay = 0
  for (let i = 0; i < len; i++) {
    const x = line[p]!
    out[i] = x
    const avg = rho * 0.5 * (x + prev)
    prev = x
    const y = C * avg + ax - C * ay
    ax = avg
    ay = y
    line[p] = y
    if (++p === period) p = 0
  }
  if (o.lowpass) {
    const f1 = Biquad.of('lp', o.lowpass, 0.6)
    for (let i = 0; i < len; i++) out[i] = f1.run(out[i]!)
  }
  shape(out, 0.001, gate, rel)
  return out
}

interface KeysOpts {
  /** Decay time constant (s) of the fundamental at middle C. */
  decay: number
  harmonics?: number
  /** Harmonic roll-off exponent: higher is darker. */
  bright?: number
  inharm?: number
  /** Two "strings" this many cents apart, for a gentle beating. */
  detune?: number
  attack?: number
  release?: number
}

/** Piano-like keys: decaying additive partials (recursive sine oscillators), slightly stretched. */
function keys(midi: number, gate: number, o: KeysOpts): Float32Array {
  const f = mtof(midi)
  const tau1 = o.decay * (261.63 / f) ** 0.4
  const rel = o.release ?? 0.25
  const len = Math.ceil(Math.min(gate + rel, tau1 * 6) * SR)
  const out = new Float32Array(len)
  const H = o.harmonics ?? 8
  const B = o.inharm ?? 0.0003
  const bright = o.bright ?? 1.4
  const det = o.detune ?? 0.7
  let norm = 0
  for (const cents of det ? [-det, det] : [0]) {
    for (let k = 1; k <= H; k++) {
      const fk = k * f * Math.sqrt(1 + B * k * k) * 2 ** (cents / 1200)
      if (fk > 0.4 * SR) break
      const amp = 1 / k ** bright
      norm += amp
      const w = (TAU * fk) / SR
      const c2 = 2 * Math.cos(w)
      let y1 = -Math.sin(w)
      let y2 = -Math.sin(2 * w)
      const dk = Math.exp(-(1 + 0.8 * (k - 1)) / (tau1 * SR))
      let e = amp
      for (let i = 0; i < len; i++) {
        const y = c2 * y1 - y2
        y2 = y1
        y1 = y
        out[i]! += e * y
        e *= dk
      }
    }
  }
  shape(out, o.attack ?? 0.003, gate, rel, 1 / norm)
  return out
}

/** Soft FM bell: inharmonic modulator whose index fades faster than the tone. */
function bell(midi: number, o: { ratio: number; index: number; tau: number }): Float32Array {
  const f = mtof(midi)
  const len = Math.ceil(o.tau * 5 * SR)
  const out = new Float32Array(len)
  for (let i = 0; i < len; i++) {
    const t = i / SR
    const idx = o.index * Math.exp(-t / (o.tau * 0.25))
    out[i] =
      Math.exp(-t / o.tau) * Math.sin(TAU * f * t + idx * Math.sin(TAU * f * o.ratio * t)) +
      0.2 * Math.exp(-t / (o.tau * 0.5)) * Math.sin(TAU * 2 * f * t)
  }
  shape(out, 0.004, len / SR, 0.001, 0.8)
  return out
}

/** Marimba-like bar: decaying sine, a faster 4th harmonic and a tiny mallet tick. */
function marimba(midi: number, tau: number): Float32Array {
  const f = mtof(midi)
  const len = Math.ceil(tau * 6 * SR)
  const out = new Float32Array(len)
  const w1 = (TAU * f) / SR
  const w10 = Math.min(9.9 * w1, TAU * 0.4)
  for (let i = 0; i < len; i++) {
    const t = i / SR
    out[i] =
      Math.sin(w1 * i) * Math.exp(-t / tau) +
      0.3 * Math.sin(4 * w1 * i) * Math.exp(-t / (tau * 0.25)) +
      0.06 * Math.sin(w10 * i) * Math.exp(-t / 0.004)
  }
  shape(out, 0.0008, len / SR, 0.001, 0.8)
  return out
}

const noise = (rng: Rng) => rng() * 2 - 1

interface KickOpts {
  f0: number
  f1: number
  /** Pitch-drop time constant (s). */
  bend: number
  tau: number
  click: number
  drive: number
}

function kick(o: KickOpts, rng: Rng): Float32Array {
  const len = Math.ceil(Math.min(0.8, o.tau * 6) * SR)
  const out = new Float32Array(len)
  const dn = Math.tanh(o.drive)
  let ph = 0
  let lp = 0
  for (let i = 0; i < len; i++) {
    const t = i / SR
    ph += (TAU * (o.f1 + (o.f0 - o.f1) * Math.exp(-t / o.bend))) / SR
    const body = Math.sin(ph) * Math.exp(-Math.max(0, t - 0.005) / o.tau)
    lp += 0.25 * (noise(rng) - lp)
    out[i] = Math.tanh(o.drive * (body + o.click * lp * Math.exp(-t / 0.0025))) / dn
  }
  shape(out, 0.0005, len / SR, 0.001)
  return out
}

function snare(o: { tone: number; noise: number; tau: number }, rng: Rng): Float32Array {
  const len = Math.ceil(0.4 * SR)
  const out = new Float32Array(len)
  const bp = Biquad.of('bp', 3000, 0.6)
  const hp = Biquad.of('hp', 500, 0.7)
  for (let i = 0; i < len; i++) {
    const t = i / SR
    const tone = (0.6 * Math.sin(TAU * 185 * t) + 0.4 * Math.sin(TAU * 330 * t)) * Math.exp(-t / 0.045)
    out[i] = o.tone * tone + o.noise * 2 * hp.run(bp.run(noise(rng))) * Math.exp(-t / o.tau)
  }
  shape(out, 0.0005, len / SR, 0.001)
  return out
}

function clap(rng: Rng): Float32Array {
  const len = Math.ceil(0.45 * SR)
  const out = new Float32Array(len)
  const bp = Biquad.of('bp', 1400, 1.2)
  const hp = Biquad.of('hp', 600, 0.7)
  for (let i = 0; i < len; i++) {
    const t = i / SR
    let env = t >= 0.027 ? Math.exp(-(t - 0.027) / 0.1) : 0
    for (let k = 0; k < 3; k++) {
      const s = k * 0.009
      if (t >= s) env = Math.max(env, Math.exp(-(t - s) / 0.0035))
    }
    out[i] = 2.5 * env * hp.run(bp.run(noise(rng)))
  }
  shape(out, 0.0003, len / SR, 0.001)
  return out
}

function hat(open: boolean, rng: Rng): Float32Array {
  const len = Math.ceil((open ? 0.6 : 0.1) * SR)
  const out = new Float32Array(len)
  const hp1 = Biquad.of('hp', 7000, 0.7)
  const hp2 = Biquad.of('hp', 7000, 0.7)
  const lp = Biquad.of('lp', 13000, 0.7)
  const tau = open ? 0.16 : 0.022
  for (let i = 0; i < len; i++) out[i] = 1.5 * lp.run(hp2.run(hp1.run(noise(rng)))) * Math.exp(-i / SR / tau)
  shape(out, 0.0005, len / SR, 0.001)
  return out
}

function shaker(rng: Rng): Float32Array {
  const len = Math.ceil(0.16 * SR)
  const out = new Float32Array(len)
  const bp = Biquad.of('bp', 6500, 1)
  const hp = Biquad.of('hp', 3000, 0.7)
  for (let i = 0; i < len; i++) {
    const t = i / SR
    const env = t < 0.012 ? 0.5 - 0.5 * Math.cos((Math.PI * t) / 0.012) : Math.exp(-(t - 0.012) / 0.035)
    out[i] = 2 * env * hp.run(bp.run(noise(rng)))
  }
  shape(out, 0.001, len / SR, 0.001)
  return out
}

/** Finger-snap-like: a sharp, ringing noise burst around 2.6 kHz with a little body. */
function snap(rng: Rng): Float32Array {
  const len = Math.ceil(0.18 * SR)
  const out = new Float32Array(len)
  const bp1 = Biquad.of('bp', 2600, 3)
  const bp2 = Biquad.of('bp', 1200, 6)
  for (let i = 0; i < len; i++) {
    const t = i / SR
    const n = noise(rng)
    out[i] = 3 * bp1.run(n) * Math.exp(-t / 0.016) + 2 * bp2.run(n) * Math.exp(-t / 0.035)
  }
  shape(out, 0.0003, len / SR, 0.001)
  return out
}

/** Woodblock-like tick. */
function block(freq: number): Float32Array {
  const len = Math.ceil(0.12 * SR)
  const out = new Float32Array(len)
  for (let i = 0; i < len; i++) {
    const t = i / SR
    out[i] = Math.sin(TAU * freq * t) * Math.exp(-t / 0.02) + 0.5 * Math.sin(TAU * 2.76 * freq * t) * Math.exp(-t / 0.008)
  }
  shape(out, 0.0005, len / SR, 0.001)
  return out
}

function crash(rng: Rng): Float32Array {
  const len = Math.ceil(3 * SR)
  const out = new Float32Array(len)
  const hp = Biquad.of('hp', 3500, 0.7)
  const lp = Biquad.of('lp', 11000, 0.7)
  for (let i = 0; i < len; i++) out[i] = lp.run(hp.run(noise(rng))) * Math.exp(-i / SR / 0.8)
  shape(out, 0.001, len / SR, 0.001)
  return out
}

/** Noise swept up through a band-pass, swelling into the next downbeat. */
function riser(sec: number, rng: Rng): Float32Array {
  const len = Math.ceil(sec * SR)
  const out = new Float32Array(len)
  const f = new Svf()
  for (let i = 0; i < len; i++) {
    const x = i / len
    if ((i & 15) === 0) f.set(300 * (7000 / 300) ** x, 1.5)
    f.lp(noise(rng))
    out[i] = 1.5 * f.band * x * x
  }
  shape(out, 0.01, sec, 0.001)
  return out
}

/** Airy texture for the whole loop: band-passed noise breathing in and out `cycles` times per loop. */
function air(n: number, rng: Rng, cycles: number): Stereo {
  const out = stereo(n)
  const chans: [Float32Array, number][] = [
    [out.L, 0],
    [out.R, 1.3],
  ]
  for (const [ch, phase] of chans) {
    const x = new Float32Array(n)
    for (let i = 0; i < n; i++) x[i] = noise(rng)
    const bp = Biquad.of('bp', 5500, 0.7)
    const lp = Biquad.of('lp', 9000, 0.7)
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < n; i++) {
        const y = lp.run(bp.run(x[i]!))
        ch[i] = y * (0.55 + 0.45 * Math.sin((TAU * cycles * i) / n + phase))
      }
    }
  }
  return out
}

// ---------------------------------------------------------------- mixing

class Mix {
  readonly buses = new Map<string, Stereo>()
  readonly revIn: Stereo
  readonly delIn: Stereo

  constructor(readonly n: number) {
    this.revIn = stereo(n)
    this.delIn = stereo(n)
  }

  bus(name: string): Stereo {
    let b = this.buses.get(name)
    if (!b) {
      b = stereo(this.n)
      this.buses.set(name, b)
    }
    return b
  }

  /** A mono sound at sample `at` (tails wrap round the loop), panned, with reverb and delay sends. */
  add(bus: string, sound: Float32Array, at: number, gain: number, pan = 0, rev = 0, del = 0): void {
    const [gl, gr] = panGains(pan)
    const b = this.bus(bus)
    accum(b.L, sound, at, gain * gl)
    accum(b.R, sound, at, gain * gr)
    for (const [dst, amt] of [
      [this.revIn, rev],
      [this.delIn, del],
    ] as const) {
      if (!amt) continue
      accum(dst.L, sound, at, gain * gl * amt)
      accum(dst.R, sound, at, gain * gr * amt)
    }
  }

  addStereo(bus: string, sound: Stereo, at: number, gain: number, rev = 0, del = 0): void {
    const b = this.bus(bus)
    accum(b.L, sound.L, at, gain)
    accum(b.R, sound.R, at, gain)
    for (const [dst, amt] of [
      [this.revIn, rev],
      [this.delIn, del],
    ] as const) {
      if (!amt) continue
      accum(dst.L, sound.L, at, gain * amt)
      accum(dst.R, sound.R, at, gain * amt)
    }
  }
}

/** Sidechain-style ducking of a bus under the given hits (sample positions). */
function duck(s: Stereo, hits: readonly number[], depth: number, tau: number): void {
  const n = s.L.length
  const g = new Float32Array(n).fill(1)
  const len = Math.round(tau * 5 * SR)
  const att = Math.round(0.005 * SR)
  for (const h of hits) {
    for (let i = 0; i < len; i++) {
      const j = (h + i) % n
      const v = 1 - depth * (i < att ? 0.5 - 0.5 * Math.cos((Math.PI * i) / att) : 1) * Math.exp(-i / (tau * SR))
      if (v < g[j]!) g[j] = v
    }
  }
  for (let i = 0; i < n; i++) {
    s.L[i]! *= g[i]!
    s.R[i]! *= g[i]!
  }
}

interface Fx {
  room: number
  damp: number
  width: number
  preDelayMs: number
  revGain: number
  /** Ping-pong delay time in beats. */
  delayBeats: number
  delayFb: number
  delGain: number
}

const COMBS = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617]
const ALLPASSES = [556, 441, 341, 225]

/** Freeverb (Schroeder–Moorer: 8 damped combs + 4 allpasses per side), run over the loop twice so the tail wraps. */
function reverb(src: Stereo, o: Fx): Stereo {
  const n = src.L.length
  const out = stereo(n)
  const fb = o.room * 0.28 + 0.7
  const damp = o.damp * 0.4
  const chans = [0, 23].map((spread) => ({
    combs: COMBS.map((t) => ({ buf: new Float32Array(t + spread), i: 0, z: 0 })),
    aps: ALLPASSES.map((t) => ({ buf: new Float32Array(t + spread), i: 0 })),
  }))
  const pre = new Float32Array(Math.max(1, Math.round((o.preDelayMs / 1000) * SR)))
  let pi = 0
  const hpA = Math.exp((-TAU * 180) / SR) // keep low end out of the tail
  let hx = 0
  let hy = 0
  const wet1 = o.width / 2 + 0.5
  const wet2 = (1 - o.width) / 2
  const res = [0, 0]
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < n; i++) {
      const x0 = (src.L[i]! + src.R[i]!) * 0.015
      hy = hpA * (hy + x0 - hx)
      hx = x0
      const x = pre[pi]!
      pre[pi] = hy
      if (++pi === pre.length) pi = 0
      for (let c = 0; c < 2; c++) {
        const ch = chans[c]!
        let acc = 0
        for (const cb of ch.combs) {
          const y = cb.buf[cb.i]!
          cb.z = y * (1 - damp) + cb.z * damp
          cb.buf[cb.i] = x + cb.z * fb
          if (++cb.i === cb.buf.length) cb.i = 0
          acc += y
        }
        for (const ap of ch.aps) {
          const b = ap.buf[ap.i]!
          ap.buf[ap.i] = acc + b * 0.5
          if (++ap.i === ap.buf.length) ap.i = 0
          acc = b - acc
        }
        res[c] = acc
      }
      const l = res[0]!
      const r = res[1]!
      out.L[i] = l * wet1 + r * wet2
      out.R[i] = r * wet1 + l * wet2
    }
  }
  return out
}

/** Ping-pong delay with a darkening feedback path, run over the loop twice. */
function pingPong(src: Stereo, time: number, fb: number): Stereo {
  const n = src.L.length
  const out = stereo(n)
  const bufL = new Float32Array(time)
  const bufR = new Float32Array(time)
  const lpA = 1 - Math.exp((-TAU * 3500) / SR)
  const hpA = Math.exp((-TAU * 250) / SR)
  let k = 0
  let lpL = 0
  let lpR = 0
  let hx = 0
  let hy = 0
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < n; i++) {
      const x = (src.L[i]! + src.R[i]!) * 0.5
      hy = hpA * (hy + x - hx)
      hx = x
      const yL = bufL[k]!
      const yR = bufR[k]!
      lpL += lpA * (yL - lpL)
      lpR += lpA * (yR - lpR)
      bufL[k] = hy + fb * lpR
      bufR[k] = fb * lpL
      if (++k === time) k = 0
      out.L[i] = yL
      out.R[i] = yR
    }
  }
  return out
}

/** Sums the buses and effect returns into the loop's mix. */
function finish(mix: Mix, fx: Fx, spb: number): { out: Stereo; returns: Map<string, Stereo> } {
  const out = stereo(mix.n)
  for (const b of mix.buses.values()) addInto(out, b, 1)
  const del = pingPong(mix.delIn, Math.round(fx.delayBeats * spb), fx.delayFb)
  addInto(out, del, fx.delGain)
  addInto(mix.revIn, del, fx.delGain * 0.4) // echoes get a little room too
  const rev = reverb(mix.revIn, fx)
  addInto(out, rev, fx.revGain)
  loopFilter(out, () => Biquad.of('hp', 28, 0.707))
  const scaled = (s: Stereo, g: number) => ({ L: s.L.map((v) => v * g), R: s.R.map((v) => v * g) })
  return {
    out,
    returns: new Map([
      ['(delay)', scaled(del, fx.delGain)],
      ['(reverb)', scaled(rev, fx.revGain)],
    ]),
  }
}

// ---------------------------------------------------------------- loudness

/** BS.1770 K-weighting (pre-filter + RLB high-pass), coefficients for any rate as in libebur128. */
function kWeight(x: Float32Array): Float64Array {
  let f0 = 1681.974450955533
  const G = 3.999843853973347
  let Q = 0.7071752369554196
  let K = Math.tan((Math.PI * f0) / SR)
  const Vh = 10 ** (G / 20)
  const Vb = Vh ** 0.4996667741545416
  const a0 = 1 + K / Q + K * K
  const pb = [(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0]
  const pa = [(2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0]
  f0 = 38.13547087602444
  Q = 0.5003270373238773
  K = Math.tan((Math.PI * f0) / SR)
  const d = 1 + K / Q + K * K
  const ra = [(2 * (K * K - 1)) / d, (1 - K / Q + K * K) / d]
  const [b0, b1, b2] = pb as [number, number, number]
  const [a1, a2] = pa as [number, number]
  const [c1, c2] = ra as [number, number]
  const out = new Float64Array(x.length)
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0, z1 = 0, z2 = 0
  for (let i = 0; i < x.length; i++) {
    const v = x[i]!
    const y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
    x2 = x1
    x1 = v
    const z = y - 2 * y1 + y2 - c1 * z1 - c2 * z2
    y2 = y1
    y1 = y
    z2 = z1
    z1 = z
    out[i] = z
  }
  return out
}

/** Integrated loudness (LUFS), gated as in BS.1770-4. */
function lufs(s: Stereo): number {
  const l = kWeight(s.L)
  const r = kWeight(s.R)
  const n = l.length
  const cum = new Float64Array(n + 1)
  for (let i = 0; i < n; i++) cum[i + 1] = cum[i]! + l[i]! * l[i]! + r[i]! * r[i]!
  const block = Math.round(0.4 * SR)
  const step = Math.round(0.1 * SR)
  const zs: number[] = []
  for (let st = 0; st + block <= n; st += step) zs.push((cum[st + block]! - cum[st]!) / block)
  const loud = (z: number) => -0.691 + 10 * Math.log10(z)
  const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length
  const abs = zs.filter((z) => loud(z) > -70)
  if (!abs.length) return -Infinity
  const rel = loud(mean(abs)) - 10
  return loud(mean(abs.filter((z) => loud(z) > rel)))
}

function peakOf(s: Stereo): number {
  let p = 0
  for (let i = 0; i < s.L.length; i++) p = Math.max(p, Math.abs(s.L[i]!), Math.abs(s.R[i]!))
  return p
}

/**
 * Look-ahead peak limiter for a loop: the gain each over-ceiling sample needs
 * is held over ±2.5 ms and box-smoothed over the same span (so it is reached
 * before the peak), then released over ~80 ms, all wrapping round the loop.
 */
function limit(s: Stereo, gain: number, ceiling: number): { out: Stereo; maxGrDb: number } {
  const n = s.L.length
  const look = Math.round(0.0025 * SR)
  const req = new Float32Array(n).fill(1)
  for (let i = 0; i < n; i++) {
    const p = Math.max(Math.abs(s.L[i]!), Math.abs(s.R[i]!)) * gain
    if (p <= ceiling) continue
    const g = ceiling / p
    for (let k = -look; k <= look; k++) {
      const j = (i + k + n) % n
      if (req[j]! > g) req[j] = g
    }
  }
  const width = 2 * look + 1
  const smooth = new Float32Array(n)
  let sum = 0
  for (let k = -look; k <= look; k++) sum += req[(k + n) % n]!
  for (let i = 0; i < n; i++) {
    smooth[i] = sum / width
    sum += req[(i + look + 1) % n]! - req[(i - look + n) % n]!
  }
  const rel = Math.exp(-1 / (0.08 * SR))
  const out = stereo(n)
  let g = 1
  let minG = 1
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < n; i++) {
      const t = smooth[i]!
      g = t < g ? t : t + (g - t) * rel
      if (pass) {
        // Float rounding aside, never above the ceiling.
        const lim = Math.min(g, req[i]!) * gain
        out.L[i] = s.L[i]! * lim
        out.R[i] = s.R[i]! * lim
        minG = Math.min(minG, g)
      }
    }
  }
  return { out, maxGrDb: -gainToDb(minG) }
}

/** Gain to TARGET_LUFS with the limiter in the loop, iterating as limiting takes a little loudness away. */
function normalise(mix: Stereo): { out: Stereo; lufs: number; peakDb: number; maxGrDb: number } {
  const ceiling = dbToGain(CEILING_DB)
  let gain = dbToGain(TARGET_LUFS - lufs(mix))
  let best = limit(mix, gain, ceiling)
  let l = lufs(best.out)
  for (let i = 0; i < 6 && Math.abs(l - TARGET_LUFS) > 0.05; i++) {
    gain *= dbToGain(TARGET_LUFS - l)
    best = limit(mix, gain, ceiling)
    l = lufs(best.out)
  }
  return { out: best.out, lufs: l, peakDb: gainToDb(peakOf(best.out)), maxGrDb: best.maxGrDb }
}

// ---------------------------------------------------------------- tracks

interface Ctx {
  /** Loop length in samples. */
  n: number
  /** Samples per beat. */
  spb: number
  loopSec: number
  rng: Rng
  mix: Mix
  /** Sample index of a beat counted from the loop start (bar * 4 + beat). */
  at: (beat: number) => number
  /** Beats to seconds. */
  sec: (beats: number) => number
  /** Renders a sound once per track and reuses it. */
  memo: <T>(key: string, make: () => T) => T
}

interface TrackDef {
  id: string
  mood: string
  bpm: number
  bars: number
  fx: Fx
  render: (c: Ctx) => void
}

const TRACKS: TrackDef[] = [
  {
    // D major, I–V–vi–IV.
    id: 'upbeat-pop',
    mood: 'upbeat',
    bpm: 120,
    bars: 16,
    fx: { room: 0.6, damp: 0.5, width: 0.9, preDelayMs: 15, revGain: 1, delayBeats: 0.75, delayFb: 0.35, delGain: 0.8 },
    render(c) {
      const chords = [
        { root: 38, arp: [62, 66, 69, 74], pad: [57, 62, 66] }, // D
        { root: 33, arp: [61, 64, 69, 73], pad: [57, 61, 64] }, // A
        { root: 35, arp: [62, 66, 71, 74], pad: [59, 62, 66] }, // Bm
        { root: 31, arp: [62, 67, 71, 74], pad: [59, 62, 67] }, // G
      ]
      const kickSound = c.memo('kick', () =>
        kick({ f0: 150, f1: 50, bend: 0.035, tau: 0.16, click: 0.25, drive: 1.6 }, c.rng)
      )
      const arpPat = [0, 1, 2, 3, 2, 1, 2, 3]
      const kicks: number[] = []
      for (let bar = 0; bar < 16; bar++) {
        const ch = chords[bar % 4]!
        const b0 = bar * 4
        for (let beat = 0; beat < 4; beat++) {
          kicks.push(c.at(b0 + beat))
          c.mix.add('kick', kickSound, c.at(b0 + beat), 0.58)
          const open = bar % 2 === 1 && beat === 3
          const h = open ? c.memo('ohat', () => hat(true, c.rng)) : c.memo(`hat${beat % 3}`, () => hat(false, c.rng))
          c.mix.add('hats', h, c.at(b0 + beat + 0.5), open ? 0.3 : 0.45, 0.25, 0.1)
          if (bar >= 8) {
            c.mix.add('hats', c.memo('hat1', () => hat(false, c.rng)), c.at(b0 + beat + 0.25), 0.13, -0.2)
            c.mix.add('hats', c.memo('hat2', () => hat(false, c.rng)), c.at(b0 + beat + 0.75), 0.18, -0.2)
          }
        }
        const cl = c.memo('clap', () => clap(c.rng))
        for (const b of [1, 3]) c.mix.add('clap', cl, c.at(b0 + b), 0.57, -0.05, 0.3)
        if (bar % 8 === 7) {
          c.mix.add('clap', cl, c.at(b0 + 3.5), 0.34, 0.1, 0.3)
          c.mix.add('clap', cl, c.at(b0 + 3.75), 0.48, -0.1, 0.3)
        }
        for (let e = 0; e < 8; e++) {
          const m = ch.root + (e === 7 ? 12 : 0)
          const note = c.memo(`bass${m}`, () =>
            synth([m], c.sec(0.42), { attack: 0.004, release: 0.05, cutoff: 450, envAmt: 2, envTau: 0.06, q: 0.8, sine: 0.6 }, c.rng)
          )
          c.mix.addStereo('bass', note, c.at(b0 + e * 0.5), e % 2 ? 0.3 : 0.36)
        }
        for (let e = 0; e < 8; e++) {
          const m = ch.arp[arpPat[e]!]!
          const note = c.memo(`pluck${m}`, () => pluck(m, c.sec(0.45), { t60: 1.0, bright: 0.55 }, c.rng))
          c.mix.add('arp', note, c.at(b0 + e * 0.5), e % 2 ? 0.7 : 0.92, e % 2 ? 0.2 : -0.2, 0.25, 0.35)
        }
        const pad = c.memo(`pad${bar % 4}`, () =>
          synth(ch.pad, c.sec(3.8), { attack: 0.08, release: 0.4, cutoff: 1100, q: 0.6, voices: 3, detune: 14, spread: 0.7 }, c.rng)
        )
        c.mix.addStereo('pad', pad, c.at(b0), 0.12, 0.3)
      }
      duck(c.mix.bus('pad'), kicks, 0.5, 0.14)
      duck(c.mix.bus('bass'), kicks, 0.35, 0.1)
    },
  },
  {
    // D major / Lydian colour, two bars per chord: Dmaj9 – Bm9 – Gmaj9 – Aadd9.
    id: 'calm-ambient',
    mood: 'calm',
    bpm: 80,
    bars: 16,
    fx: { room: 0.88, damp: 0.6, width: 1, preDelayMs: 25, revGain: 1, delayBeats: 0.75, delayFb: 0.45, delGain: 1 },
    render(c) {
      const chords = [
        { bass: 38, pad: [50, 57, 61, 64, 66] },
        { bass: 35, pad: [50, 54, 57, 61, 64] },
        { bass: 31, pad: [47, 54, 57, 59, 62] },
        { bass: 33, pad: [52, 57, 59, 61, 64] },
      ]
      for (let i = 0; i < 8; i++) {
        const ch = chords[i % 4]!
        const start = c.at(i * 8)
        const pad = synth(
          ch.pad,
          c.sec(8),
          {
            attack: 2.2,
            release: 3.5,
            cutoff: 850,
            q: 0.6,
            voices: 4,
            detune: 14,
            spread: 0.9,
            lfoHz: 3 / c.loopSec,
            lfoDepth: 0.5,
            lfoAt: start / SR,
          },
          c.rng
        )
        c.mix.addStereo('pad', pad, start, 0.16, 0.4)
        const sub = c.memo(`sub${ch.bass}`, () =>
          synth([ch.bass], c.sec(8), { attack: 1.5, release: 3, cutoff: 250, q: 0.5, sine: 0.5 }, c.rng)
        )
        c.mix.addStereo('sub', sub, start, 0.17, 0.05)
      }
      // Sparse bells on the D major pentatonic: one or two per bar.
      const notes = [74, 76, 78, 81, 83, 86]
      for (let bar = 0; bar < 16; bar++) {
        const slots = new Set<number>([Math.floor(c.rng() * 8)])
        if (c.rng() < 0.5) slots.add(Math.floor(c.rng() * 8))
        for (const slot of [...slots].sort((a, b) => a - b)) {
          const m = notes[Math.floor(c.rng() * notes.length)]!
          const b = c.memo(`bell${m}`, () => bell(m, { ratio: 3.5, index: 1.2, tau: 1.6 }))
          c.mix.add('bells', b, c.at(bar * 4 + slot * 0.5), 0.12 + 0.06 * c.rng(), (c.rng() * 2 - 1) * 0.5, 0.7, 0.5)
        }
      }
      c.mix.addStereo('air', air(c.n, c.rng, 2), 0, 0.07, 0.3)
    },
  },
  {
    // C major, I–IV–vi–V.
    id: 'corporate-light',
    mood: 'corporate',
    bpm: 100,
    bars: 16,
    fx: { room: 0.7, damp: 0.5, width: 0.9, preDelayMs: 20, revGain: 1, delayBeats: 0.75, delayFb: 0.3, delGain: 0.8 },
    render(c) {
      const chords = [
        { root: 36, keys: [60, 64, 67, 72], pad: [55, 60, 64], top: [76, 79, 84] }, // C
        { root: 41, keys: [60, 65, 69, 72], pad: [57, 60, 65], top: [77, 81, 84] }, // F
        { root: 45, keys: [60, 64, 69, 72], pad: [57, 60, 64], top: [76, 81, 84] }, // Am
        { root: 43, keys: [59, 62, 67, 71], pad: [55, 59, 62], top: [74, 79, 83] }, // G
      ]
      const kickSound = c.memo('kick', () =>
        kick({ f0: 120, f1: 50, bend: 0.04, tau: 0.15, click: 0.1, drive: 1.2 }, c.rng)
      )
      const keyPat = [0, 2, 1, 3, 0, 2, 1, 3]
      const keyVel = [1, 0.65, 0.8, 0.65, 0.9, 0.65, 0.8, 0.7]
      const shakeVel = [0.35, 0.15, 0.5, 0.2]
      const bassPat: [number, number, number][] = [
        [0, 0.9, 0],
        [1.5, 0.4, 0],
        [2, 0.9, 0],
        [3, 0.4, 0],
        [3.5, 0.4, 7],
      ]
      const kicks: number[] = []
      for (let bar = 0; bar < 16; bar++) {
        const ch = chords[bar % 4]!
        const b0 = bar * 4
        for (const b of bar % 4 === 3 ? [0, 2, 2.5] : [0, 2]) {
          kicks.push(c.at(b0 + b))
          c.mix.add('kick', kickSound, c.at(b0 + b), b === 2.5 ? 0.36 : 0.54)
        }
        for (let s = 0; s < 16; s++) {
          const sh = c.memo(`shaker${s % 3}`, () => shaker(c.rng))
          c.mix.add('shaker', sh, c.at(b0 + s * 0.25), shakeVel[s % 4]! * 0.49, 0.3, 0.1)
        }
        const cl = c.memo('clap', () => clap(c.rng))
        for (const b of [1, 3]) c.mix.add('clap', cl, c.at(b0 + b), 0.26, -0.1, 0.4)
        for (const [b, gate, iv] of bassPat) {
          const m = ch.root + iv
          const note = c.memo(`bass${m}-${gate}`, () =>
            synth([m], c.sec(gate), { attack: 0.006, release: 0.08, cutoff: 320, envAmt: 1.5, envTau: 0.08, q: 0.7, sine: 0.7 }, c.rng)
          )
          c.mix.addStereo('bass', note, c.at(b0 + b), 0.23)
        }
        for (let e = 0; e < 8; e++) {
          const idx = keyPat[e]!
          const m = ch.keys[idx]!
          const note = c.memo(`keys${m}`, () => keys(m, c.sec(0.45), { decay: 1.2, bright: 1.3, release: 0.2 }))
          c.mix.add('keys', note, c.at(b0 + e * 0.5), keyVel[e]! * 0.64, (idx - 1.5) * 0.12, 0.3, 0.12)
        }
        if (bar >= 4) {
          const motif: [number, number][] = [
            [0, 0],
            [0.75, 1],
            [1.5, 2],
          ]
          for (const [b, idx] of motif) {
            const m = ch.top[idx]!
            const note = c.memo(`pluck${m}`, () => pluck(m, c.sec(0.5), { t60: 0.9, bright: 0.45 }, c.rng))
            c.mix.add('plucks', note, c.at(b0 + b), 0.6, 0.3, 0.35, 0.45)
          }
        }
        const pad = c.memo(`pad${bar % 4}`, () =>
          synth(ch.pad, c.sec(3.8), { attack: 0.4, release: 1, cutoff: 800, q: 0.6, voices: 3, detune: 12, spread: 0.8 }, c.rng)
        )
        c.mix.addStereo('pad', pad, c.at(b0), 0.09, 0.4)
      }
      duck(c.mix.bus('pad'), kicks, 0.25, 0.15)
      duck(c.mix.bus('bass'), kicks, 0.2, 0.1)
    },
  },
  {
    // A minor, Am – F – C – G; a top line and a soft pulse join in the second half.
    id: 'emotional-keys',
    mood: 'emotional',
    bpm: 70,
    bars: 16,
    fx: { room: 0.85, damp: 0.55, width: 1, preDelayMs: 25, revGain: 1.1, delayBeats: 0.75, delayFb: 0.35, delGain: 0.7 },
    render(c) {
      const chords: { bass: number; arp: number[]; pad: number[]; mel: [number, number, number][] }[] = [
        {
          bass: 45,
          arp: [57, 64, 69, 72, 76],
          pad: [57, 60, 64],
          mel: [
            [0, 2, 76],
            [2, 2, 72],
          ],
        },
        {
          bass: 41,
          arp: [53, 60, 65, 69, 72],
          pad: [57, 60, 65],
          mel: [
            [0, 3, 77],
            [3, 1, 76],
          ],
        },
        {
          bass: 36,
          arp: [55, 60, 64, 67, 72],
          pad: [55, 60, 64],
          mel: [
            [0, 2, 79],
            [2, 2, 76],
          ],
        },
        {
          bass: 43,
          arp: [55, 62, 67, 71, 74],
          pad: [55, 59, 62],
          mel: [
            [0, 2, 74],
            [2, 1, 71],
            [3, 1, 74],
          ],
        },
      ]
      const arpPat = [0, 1, 2, 3, 4, 3, 2, 1]
      const arpVel = [1, 0.7, 0.8, 0.7, 0.85, 0.7, 0.75, 0.65]
      const pulse = c.memo('pulse', () => kick({ f0: 80, f1: 42, bend: 0.05, tau: 0.2, click: 0, drive: 1 }, c.rng))
      for (let bar = 0; bar < 16; bar++) {
        const ch = chords[bar % 4]!
        const b0 = bar * 4
        const start = c.at(b0)
        const pad = synth(
          ch.pad,
          c.sec(4),
          {
            attack: 0.8,
            release: 2,
            cutoff: 1000,
            q: 0.6,
            voices: 3,
            detune: 10,
            spread: 0.8,
            lfoHz: 4 / c.loopSec,
            lfoDepth: 0.3,
            lfoAt: start / SR,
          },
          c.rng
        )
        c.mix.addStereo('pad', pad, start, 0.1, 0.5)
        const bass = c.memo(`bass${ch.bass}`, () =>
          synth([ch.bass], c.sec(4), { attack: 0.05, release: 0.8, cutoff: 220, q: 0.5, sine: 0.5 }, c.rng)
        )
        c.mix.addStereo('bass', bass, start, 0.135)
        for (let e = 0; e < 8; e++) {
          const idx = arpPat[e]!
          const m = ch.arp[idx]!
          const note = c.memo(`arp${m}`, () =>
            keys(m, c.sec(1.5), { decay: 2.2, bright: 1.5, harmonics: 7, detune: 0.9, attack: 0.005, release: 0.4 })
          )
          c.mix.add('keys', note, c.at(b0 + e * 0.5), arpVel[e]! * 0.4, (idx - 2) * 0.12, 0.4, 0.2)
        }
        if (bar >= 8) {
          for (const [b, dur, m] of ch.mel) {
            const note = c.memo(`mel${m}-${dur}`, () =>
              keys(m, c.sec(dur), { decay: 2.6, bright: 1.2, harmonics: 8, attack: 0.008, release: 0.6 })
            )
            c.mix.add('melody', note, c.at(b0 + b), 0.42, 0.05, 0.5, 0.35)
          }
          for (const b of [0, 2]) c.mix.add('pulse', pulse, c.at(b0 + b), 0.22)
        }
      }
    },
  },
  {
    // E minor, i–VI–III–VII: Em – C – G – D.
    id: 'energetic-drive',
    mood: 'energetic',
    bpm: 128,
    bars: 16,
    fx: { room: 0.55, damp: 0.5, width: 0.9, preDelayMs: 10, revGain: 1.5, delayBeats: 0.75, delayFb: 0.3, delGain: 0.8 },
    render(c) {
      const chords = [
        { root: 40, stab: [64, 67, 71] },
        { root: 36, stab: [64, 67, 72] },
        { root: 43, stab: [62, 67, 71] },
        { root: 38, stab: [62, 66, 69] },
      ]
      const kickSound = c.memo('kick', () =>
        kick({ f0: 170, f1: 50, bend: 0.03, tau: 0.17, click: 0.35, drive: 2.2 }, c.rng)
      )
      const sn = c.memo('snare', () => snare({ tone: 0.5, noise: 0.8, tau: 0.08 }, c.rng))
      const cl = c.memo('clap', () => clap(c.rng))
      const hatVel = [0.45, 0.2, 0.75, 0.25]
      const kicks: number[] = []
      for (let bar = 0; bar < 16; bar++) {
        const ch = chords[bar % 4]!
        const b0 = bar * 4
        for (let beat = 0; beat < 4; beat++) {
          kicks.push(c.at(b0 + beat))
          c.mix.add('kick', kickSound, c.at(b0 + beat), 0.66)
          for (let s = 0; s < 4; s++) {
            const open = bar % 2 === 1 && beat === 3 && s === 2
            const h = open ? c.memo('ohat', () => hat(true, c.rng)) : c.memo(`hat${s % 3}`, () => hat(false, c.rng))
            c.mix.add('hats', h, c.at(b0 + beat + s * 0.25), (open ? 0.6 : hatVel[s]!) * 0.75, 0.25, 0.08)
          }
          for (const s of [0.25, 0.5, 0.75]) {
            const m = ch.root
            const note = c.memo(`bass${m}`, () =>
              synth(
                [m],
                c.sec(0.2),
                { attack: 0.002, release: 0.04, cutoff: 350, envAmt: 4, envTau: 0.04, q: 1.1, sine: 0.5, drive: 1.5 },
                c.rng
              )
            )
            c.mix.addStereo('bass', note, c.at(b0 + beat + s), s === 0.5 ? 0.44 : 0.38)
          }
          const stab = c.memo(`stab${bar % 4}`, () =>
            synth(
              ch.stab,
              c.sec(0.22),
              { attack: 0.003, release: 0.1, cutoff: 900, envAmt: 3, envTau: 0.06, q: 0.9, voices: 2, detune: 14, spread: 0.7 },
              c.rng
            )
          )
          c.mix.addStereo('stabs', stab, c.at(b0 + beat + 0.5), 0.31, 0.35, 0.3)
        }
        for (const b of [1, 3]) {
          c.mix.add('snare', sn, c.at(b0 + b), 0.63, 0.05, 0.25)
          c.mix.add('snare', cl, c.at(b0 + b), 0.35, -0.05, 0.25)
        }
        if (bar === 15) for (const [b, g] of [[3.25, 0.3], [3.5, 0.38], [3.75, 0.46]] as const) c.mix.add('snare', sn, c.at(b0 + b), g, 0, 0.2)
        if (bar === 7) for (const [b, g] of [[3.5, 0.3], [3.75, 0.4]] as const) c.mix.add('snare', sn, c.at(b0 + b), g, 0, 0.2)
        if (bar % 8 === 0) c.mix.add('fx', c.memo('crash', () => crash(c.rng)), c.at(b0), 0.25, -0.2, 0.3)
        if (bar % 8 === 7) c.mix.add('fx', c.memo('riser', () => riser(c.sec(4), c.rng)), c.at(b0), 0.16, 0.2, 0.3)
      }
      duck(c.mix.bus('bass'), kicks, 0.6, 0.09)
      duck(c.mix.bus('stabs'), kicks, 0.45, 0.12)
    },
  },
  {
    // F major, I–vi–ii–V (F – Dm – Gm – C7) with a walking bass.
    id: 'playful-bounce',
    mood: 'playful',
    bpm: 110,
    bars: 16,
    fx: { room: 0.5, damp: 0.45, width: 0.9, preDelayMs: 10, revGain: 0.9, delayBeats: 0.5, delayFb: 0.25, delGain: 0.6 },
    render(c) {
      const chords = [
        { walk: [41, 43, 45, 40], mar: [69, 72, 77, 81] }, // F
        { walk: [38, 41, 45, 44], mar: [69, 74, 77, 81] }, // Dm
        { walk: [43, 46, 50, 49], mar: [67, 70, 74, 79] }, // Gm
        { walk: [48, 46, 43, 40], mar: [67, 70, 76, 79] }, // C7
      ]
      const rhythmA: [number, number][] = [
        [0, 0],
        [0.5, 2],
        [1, 1],
        [1.75, 3],
        [2.5, 2],
        [3, 1],
        [3.5, 3],
      ]
      const rhythmB: [number, number][] = [
        [0, 1],
        [0.75, 2],
        [1.5, 3],
        [2, 0],
        [2.75, 2],
        [3.5, 1],
      ]
      const kickSound = c.memo('kick', () => kick({ f0: 110, f1: 48, bend: 0.03, tau: 0.11, click: 0.1, drive: 1.3 }, c.rng))
      const sn = c.memo('snap', () => snap(c.rng))
      const tick = c.memo('tick', () => block(1600))
      for (let bar = 0; bar < 16; bar++) {
        const ch = chords[bar % 4]!
        const b0 = bar * 4
        ch.walk.forEach((m, beat) => {
          const note = c.memo(`walk${m}`, () => pluck(m, c.sec(0.75), { t60: 1.4, bright: 0.3, release: 0.06, pick: 0.2, lowpass: 900 }, c.rng))
          c.mix.add('bass', note, c.at(b0 + beat), beat === 0 ? 1.05 : 0.9)
        })
        ;(bar % 2 ? rhythmB : rhythmA).forEach(([b, idx], i) => {
          const m = ch.mar[idx]!
          const note = c.memo(`mar${m}`, () => marimba(m, 0.28))
          c.mix.add('marimba', note, c.at(b0 + b), i % 2 ? 0.2 : 0.27, i % 2 ? 0.35 : -0.35, 0.25, 0.15)
        })
        for (const b of [1, 3]) c.mix.add('snaps', sn, c.at(b0 + b), 0.47, 0.15, 0.35)
        for (const b of [0, 2]) c.mix.add('kick', kickSound, c.at(b0 + b), 0.34)
        for (const b of bar % 2 ? [1.75, 3.75] : [3.75]) c.mix.add('ticks', tick, c.at(b0 + b), 0.17, -0.4, 0.2)
        for (let beat = 0; beat < 4; beat++) {
          c.mix.add('shaker', c.memo(`shaker${beat % 2}`, () => shaker(c.rng)), c.at(b0 + beat + 0.5), 0.12, 0.35, 0.1)
        }
      }
    },
  },
]

// ---------------------------------------------------------------- output

/** 16-bit stereo WAV of the loop, preceded by its last `preroll` samples. */
function wav16(loop: Stereo, preroll: number, rng: Rng): Buffer {
  const len = loop.L.length
  const n = len + preroll
  const buf = Buffer.alloc(44 + n * 4)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + n * 4, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(2, 22)
  buf.writeUInt32LE(SR, 24)
  buf.writeUInt32LE(SR * 4, 28)
  buf.writeUInt16LE(4, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(n * 4, 40)
  let o = 44
  for (let i = 0; i < n; i++) {
    const j = (i - preroll + len) % len
    for (const ch of [loop.L, loop.R]) {
      // TPDF dither from the seeded PRNG.
      const v = Math.round(ch[j]! * 32767 + rng() - rng())
      buf.writeInt16LE(Math.max(-32768, Math.min(32767, v)), o)
      o += 2
    }
  }
  return buf
}

async function findFfmpeg(): Promise<string> {
  const configured = process.env.FFMPEG_PATH?.trim()
  if (configured) return configured
  try {
    const bundled = (await import('ffmpeg-static')).default
    if (bundled && existsSync(bundled)) return bundled
  } catch {
    // Not installed: try PATH.
  }
  return 'ffmpeg'
}

function encode(ffmpeg: string, wav: string, out: string): void {
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', wav]
  // Starting the timestamps PREROLL samples early puts the pre-roll before 0,
  // so the edit list hides it along with the encoder's priming.
  args.push('-af', `asetpts=PTS-${PREROLL}/(${SR}*TB)`)
  // No perceptual noise substitution: on some transients ffmpeg's encoder
  // turned it into bursts 8 dB over the source.
  args.push('-c:a', 'aac', '-b:a', '128k', '-aac_pns', '0', '-ar', String(SR), '-ac', '2')
  // A sample-exact edit list; +bitexact drops the encoder tag, so re-runs give identical files.
  args.push('-movie_timescale', String(SR), '-map_metadata', '-1', '-fflags', '+bitexact')
  args.push('-movflags', '+faststart', out)
  const r = spawnSync(ffmpeg, args, { encoding: 'utf8' })
  if (r.error) throw new Error(`ffmpeg could not run (${ffmpeg}): ${r.error.message}`)
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr.trim()}`)
}

function renderTrack(def: TrackDef, showLevels: boolean) {
  const beats = def.bars * 4
  const exact = ((beats * 60) / def.bpm) * SR
  const n = Math.round((exact + PREROLL) / AAC_FRAME) * AAC_FRAME - PREROLL
  const spb = n / beats
  const memo = new Map<string, unknown>()
  const c: Ctx = {
    n,
    spb,
    loopSec: n / SR,
    rng: mulberry32(hash(def.id)),
    mix: new Mix(n),
    at: (beat) => Math.round(beat * spb),
    sec: (b) => (b * spb) / SR,
    memo: <T>(key: string, make: () => T): T => {
      if (!memo.has(key)) memo.set(key, make())
      return memo.get(key) as T
    },
  }
  def.render(c)
  const { out, returns } = finish(c.mix, def.fx, spb)
  if (showLevels) {
    const total = lufs(out)
    const top = peakOf(out)
    const rows = [...c.mix.buses.entries(), ...returns.entries()]
    for (const [name, s] of rows) {
      const loud = (lufs(s) - total).toFixed(1).padStart(6)
      const peak = gainToDb(peakOf(s) / top).toFixed(1).padStart(6)
      console.log(`    ${name.padEnd(10)} ${loud} LU, peak ${peak} dB (vs mix)`)
    }
  }
  return { ...normalise(out), n, bpm: (60 * SR) / spb }
}

async function main(): Promise<void> {
  const only = process.argv.slice(2).filter((a) => !a.startsWith('--'))
  const showLevels = process.argv.includes('--levels')
  const unknown = only.filter((id) => !TRACKS.some((t) => t.id === id))
  if (unknown.length) throw new Error(`Unknown track id(s): ${unknown.join(', ')}`)
  const ffmpeg = await findFfmpeg()
  const outDir = path.resolve(__dirname, '..', 'public', 'music')
  mkdirSync(outDir, { recursive: true })
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'music-library-'))
  try {
    for (const def of TRACKS) {
      if (only.length && !only.includes(def.id)) continue
      const t0 = Date.now()
      console.log(`${def.id}:`)
      const r = renderTrack(def, showLevels)
      const wav = path.join(tmp, `${def.id}.wav`)
      writeFileSync(wav, wav16(r.out, PREROLL, mulberry32(hash(def.id) ^ 0x9e3779b9)))
      const file = path.join(outDir, `${def.id}.m4a`)
      encode(ffmpeg, wav, file)
      rmSync(wav)
      console.log(
        `  ${def.bars} bars @ ${r.bpm.toFixed(3)} BPM = ${(r.n / SR).toFixed(2)} s, ` +
          `${r.lufs.toFixed(1)} LUFS, peak ${r.peakDb.toFixed(1)} dBFS, limiter ≤${r.maxGrDb.toFixed(1)} dB, ` +
          `${(statSync(file).size / 1024).toFixed(0)} KB, ${((Date.now() - t0) / 1000).toFixed(1)} s`
      )
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
