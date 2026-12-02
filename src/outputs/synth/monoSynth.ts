import { now } from '../../core/clock';
import { pitchToHz, type Pitch, type SeqEvent } from '../../core/events';
import { MonoLine, type MonoVoice } from '../monoLine';
import type { Sink } from '../sink';

export interface SynthParams {
  /** Envelope times in seconds, sustain 0..1 */
  attack: number;
  decay: number;
  sustain: number;
  release: number;
  /** Filter base cutoff (Hz), envelope depth (Hz), resonance (Q) */
  cutoff: number;
  envAmount: number;
  resonance: number;
  /** Legato glide time (s) */
  glide: number;
  /** Master level 0..1 */
  volume: number;
}

/**
 * What drives the amplitude envelope.
 * - 'gate': the notes do (attack-decay-sustain-release, legato notes glide);
 * - 'trigger': notes only set the pitch, and an attack-decay envelope fires on trigger events from
 *   the chosen line ('any' = every line), like an envelope patched to a trigger output.
 */
export interface SynthEnvelope {
  mode: 'gate' | 'trigger';
  line: string;
  /** seconds */
  attack: number;
  /** seconds, roughly the time to fade to silence */
  decay: number;
}

const PEAK = 0.9;
/** Wet level at reverb amount 1 (the convolver normalises its impulse, so this sets the balance). */
const REVERB_LEVEL = 1.2;

/**
 * A small monophonic subtractive synth for auditioning without hardware:
 * saw + sub-octave square → resonant low-pass → amp envelope. Bare pulses play as clicks,
 * so rhythm lines can be heard too. Frequencies are computed straight from pitch, so any
 * tuning is exact here.
 */
export class MonoSynth implements Sink, MonoVoice {
  readonly ctx: AudioContext;
  envelope: SynthEnvelope = { mode: 'gate', line: 'any', attack: 0.005, decay: 0.3 };
  params: SynthParams = {
    attack: 0.005,
    decay: 0.3,
    sustain: 0.6,
    release: 0.25,
    cutoff: 500,
    envAmount: 3000,
    resonance: 5,
    glide: 0.04,
    volume: 0.5,
  };
  /** Extra delay (ms) to line the synth up with hardware. */
  latencyMs = 0;

  private line = new MonoLine(this);
  private oscs: OscillatorNode[];
  private filter: BiquadFilterNode;
  private vca: GainNode;
  private master: GainNode;
  private clickBuffer: AudioBuffer;
  private pendingClicks = new Set<AudioBufferSourceNode>();
  private meter: AnalyserNode;
  private wet: GainNode;
  private meterData = new Float32Array(1024);

  constructor(ctx = new AudioContext({ latencyHint: 'interactive' })) {
    this.ctx = ctx;
    this.master = new GainNode(ctx, { gain: this.params.volume });
    this.master.connect(ctx.destination);
    this.meter = new AnalyserNode(ctx, { fftSize: 1024 });
    this.master.connect(this.meter);
    // Reverb send: convolution with a generated impulse (decaying noise). Silent until setReverb().
    this.wet = new GainNode(ctx, { gain: 0 });
    this.master.connect(new ConvolverNode(ctx, { buffer: makeImpulse(ctx, 2.4) })).connect(this.wet).connect(ctx.destination);
    this.vca = new GainNode(ctx, { gain: 0 });
    this.vca.connect(this.master);
    this.filter = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: this.params.cutoff, Q: this.params.resonance });
    this.filter.connect(this.vca);

    const saw = new OscillatorNode(ctx, { type: 'sawtooth', frequency: 220 });
    const sub = new OscillatorNode(ctx, { type: 'square', frequency: 220, detune: -1200 });
    saw.connect(new GainNode(ctx, { gain: 0.6 })).connect(this.filter);
    sub.connect(new GainNode(ctx, { gain: 0.3 })).connect(this.filter);
    saw.start();
    sub.start();
    this.oscs = [saw, sub];

    this.clickBuffer = makeClick(ctx);
  }

  /** Browsers only start audio after a user gesture: call this from a click handler. */
  async resume(): Promise<void> {
    await this.ctx.resume();
  }

  /** A plain 440 Hz beep, right now, bypassing all scheduling: for checking that sound comes out. */
  testTone(): void {
    const t = this.ctx.currentTime;
    const osc = new OscillatorNode(this.ctx, { type: 'triangle', frequency: 440 });
    const gain = new GainNode(this.ctx, { gain: 0 });
    osc.connect(gain).connect(this.master);
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.6, t + 0.01);
    gain.gain.setTargetAtTime(0, t + 0.5, 0.05);
    osc.start(t);
    osc.stop(t + 1);
  }

  /** Current output level (RMS, 0..1) after the volume control. */
  level(): number {
    this.meter.getFloatTimeDomainData(this.meterData);
    let sum = 0;
    for (const x of this.meterData) sum += x * x;
    return Math.sqrt(sum / this.meterData.length);
  }

  /**
   * Diagnostics: how far the precise clock mapping (from getOutputTimestamp) is from the simple
   * one (ms), or null when the browser gives no usable timestamp. Should be about −output latency.
   */
  clockSkewMs(): number | null {
    const t = now();
    const precise = this.preciseCtxTime(t);
    return precise === null ? null : (precise - this.simpleCtxTime(t)) * 1000;
  }

  setVolume(v: number): void {
    this.params.volume = v;
    this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }

  /** Reverb amount, 0 (dry) to 1. */
  setReverb(amount: number): void {
    this.wet.gain.setTargetAtTime(Math.min(1, Math.max(0, amount)) * REVERB_LEVEL, this.ctx.currentTime, 0.05);
  }

  setFilter(cutoff: number, resonance: number): void {
    this.params.cutoff = cutoff;
    this.params.resonance = resonance;
    this.filter.Q.setTargetAtTime(resonance, this.ctx.currentTime, 0.02);
  }

  // --- Sink ---

  handle(ev: SeqEvent): void {
    switch (ev.kind) {
      case 'note':
        this.line.note(ev.time, ev.duration, ev.pitch, ev.velocity);
        break;
      case 'pulse':
        this.click(ev.time);
        break;
      case 'trigger':
        if (this.envelope.mode === 'trigger' && (this.envelope.line === 'any' || this.envelope.line === ev.line)) {
          this.fire(ev.time);
        }
        break;
      default:
        break; // controls and raw MIDI have no meaning here (yet)
    }
  }

  flush(until: number): void {
    this.line.flush(until);
  }

  stop(): void {
    // Unlike MIDI, Web Audio can cancel what is already scheduled: silence right away.
    const t = this.ctx.currentTime;
    for (const p of [this.vca.gain, this.filter.frequency, ...this.oscs.map((o) => o.frequency)]) hold(p, t);
    this.vca.gain.setTargetAtTime(0, t, 0.01);
    this.filter.frequency.setTargetAtTime(this.params.cutoff, t, 0.05);
    for (const c of this.pendingClicks) c.stop();
    this.pendingClicks.clear();
    this.line.reset();
  }

  // --- MonoVoice ---

  attack(time: number, pitch: Pitch, velocity: number): void {
    const t = this.toCtx(time);
    const p = this.params;
    for (const osc of this.oscs) {
      hold(osc.frequency, t);
      osc.frequency.setValueAtTime(pitchToHz(pitch), t);
    }
    if (this.envelope.mode === 'trigger') return; // notes only set the pitch
    const level = PEAK * velocity;
    const gain = this.vca.gain;
    hold(gain, t);
    gain.linearRampToValueAtTime(level, t + p.attack);
    gain.setTargetAtTime(level * p.sustain, t + p.attack, p.decay / 3);

    const fc = this.filter.frequency;
    hold(fc, t);
    fc.linearRampToValueAtTime(p.cutoff + p.envAmount * velocity, t + p.attack);
    fc.setTargetAtTime(p.cutoff + p.envAmount * velocity * p.sustain * 0.3, t + p.attack, p.decay / 3);
  }

  slide(time: number, pitch: Pitch): void {
    const t = this.toCtx(time);
    for (const osc of this.oscs) {
      hold(osc.frequency, t);
      // With trigger envelopes the pitch steps like a CV into an oscillator; with gate envelopes, legato glides.
      if (this.envelope.mode === 'trigger') osc.frequency.setValueAtTime(pitchToHz(pitch), t);
      else osc.frequency.exponentialRampToValueAtTime(pitchToHz(pitch), t + this.params.glide);
    }
  }

  /** Attack-decay envelope (amplitude, plus a little filter), as from a trigger. */
  fire(time: number, velocity = 0.9): void {
    const t = this.toCtx(time);
    const { attack, decay } = this.envelope;
    const p = this.params;
    const gain = this.vca.gain;
    hold(gain, t);
    gain.linearRampToValueAtTime(PEAK * velocity, t + attack);
    gain.setTargetAtTime(0, t + attack, decay / 4);
    const fc = this.filter.frequency;
    hold(fc, t);
    fc.linearRampToValueAtTime(p.cutoff + p.envAmount * velocity * 0.6, t + attack);
    fc.setTargetAtTime(p.cutoff, t + attack, decay / 4);
  }

  release(time: number): void {
    if (this.envelope.mode === 'trigger') return; // the envelope decays by itself
    const t = this.toCtx(time);
    const tc = this.params.release / 3;
    hold(this.vca.gain, t);
    this.vca.gain.setTargetAtTime(0, t, tc);
    hold(this.filter.frequency, t);
    this.filter.frequency.setTargetAtTime(this.params.cutoff, t, tc);
  }

  // --- internals ---

  private click(time: number): void {
    const src = new AudioBufferSourceNode(this.ctx, { buffer: this.clickBuffer });
    src.connect(this.master);
    src.onended = () => this.pendingClicks.delete(src);
    this.pendingClicks.add(src);
    src.start(this.toCtx(time));
  }

  /**
   * Performance-clock time → AudioContext time, so a sound scheduled for time t is *heard* at t,
   * the same moment a MIDI message with that timestamp leaves the computer.
   */
  private toCtx(time: number): number {
    const simple = this.simpleCtxTime(time);
    const precise = this.preciseCtxTime(time);
    // Some audio drivers report implausible timestamps; then fall back to the simple mapping
    // (which is late by the output latency, but never silent).
    const ctxTime = precise !== null && Math.abs(precise - simple) < 0.5 ? precise : simple;
    return Math.max(ctxTime + this.latencyMs / 1000, this.ctx.currentTime);
  }

  /** Ignores output latency: sound is heard that much later than `time`. */
  private simpleCtxTime(time: number): number {
    return this.ctx.currentTime + (time - now());
  }

  /** Uses the browser's report of which sample is audible when; null if unavailable. */
  private preciseCtxTime(time: number): number | null {
    const ts = this.ctx.getOutputTimestamp();
    if (!ts.contextTime || !ts.performanceTime) return null;
    return ts.contextTime + (time * 1000 - ts.performanceTime) / 1000;
  }
}

/** Freeze a parameter at its value at time t, dropping anything scheduled after. */
function hold(param: AudioParam, t: number): void {
  if (typeof param.cancelAndHoldAtTime === 'function') {
    param.cancelAndHoldAtTime(t);
  } else {
    param.cancelScheduledValues(t);
    param.setValueAtTime(param.value, t);
  }
}

/**
 * A plain room-like impulse response: stereo noise, lightly low-passed, fading out over `seconds`.
 * The two channels get different noise, which gives the reverb its width.
 */
function makeImpulse(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let smooth = 0;
    for (let i = 0; i < length; i++) {
      smooth = smooth * 0.55 + (Math.random() * 2 - 1) * 0.45;
      data[i] = smooth * Math.pow(1 - i / length, 2.5);
    }
  }
  return buffer;
}

function makeClick(ctx: BaseAudioContext): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * 0.03);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  const decay = ctx.sampleRate * 0.004;
  for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * Math.exp(-i / decay) * 0.8;
  return buffer;
}
