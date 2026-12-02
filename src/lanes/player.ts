import { control, note, pulse, type Pitch, type SeqEvent } from '../core/events';
import type { Pattern } from '../core/pattern';
import type { Destination, Lane, LanesEngine, Step } from './engine';

export interface PlayerSettings {
  /** Beat length (s). Read every beat, so it can change while playing. */
  beat(): number;
  /** Scale degree (relative to the base note) → pitch. */
  pitch(degree: number): Pitch;
  /** Controller numbers for the MOD and CC destinations (MIDI 1U factory defaults: 1 and 2). */
  modController?: number;
  ccController?: number;
}

/** Fraction of a beat a non-tied trigger stays high. */
export const SHORT_GATE = 0.5;
/** Overlap that makes consecutive notes legato. */
const LEGATO = 1.02;
/** How long a gate drops when it must re-trigger while already high (s). */
const RETRIGGER_DROP = 0.003;

/** What a destination does on one beat. */
interface DestState {
  /** How long it is high from the start of the beat (s); 0 if not at all. */
  high: number;
  start: boolean;
}

/**
 * Plays a LanesEngine as a Pattern. It produces, every beat:
 * - the voice: notes whose pitch comes from the pitch lanes. Articulation comes from rhythm lanes
 *   sent to "gate". With no such lane, the voice is one continuous legato line (GATE stays high and
 *   only the pitch moves), for when envelopes are triggered from CLK, MOD or CC.
 * - CLK: a pulse (MIDI clock tick) for each trigger of the lanes sent to CLK;
 * - MOD and CC: gates (controller 127 / 0) following the lanes sent there.
 *
 * The transport asks for consecutive windows of time; beats are generated in order, one beat ahead,
 * so each note knows whether it ties into the next.
 */
export class LanesPlayer implements Pattern {
  /** Called for every beat as it is scheduled: beat number, transport time, what happened. */
  onStep?: (index: number, time: number, step: Step) => void;

  private index = 0;
  private time = 0;
  private current: Step | null = null;
  private highAtBoundary: Record<Destination, boolean> = { gate: false, clk: false, mod: false, cc: false };

  constructor(
    private engine: LanesEngine,
    private lanes: () => Lane[],
    private settings: PlayerSettings,
  ) {}

  /** Start again from beat 0 (call before the transport plays). */
  rewind(): void {
    this.engine.rewind();
    this.index = 0;
    this.time = 0;
    this.current = null;
    this.highAtBoundary = { gate: false, clk: false, mod: false, cc: false };
  }

  /** Number of the next beat to be generated (beats before it have been passed to onStep). */
  get nextIndex(): number {
    return this.index;
  }

  /** The next `n` beats after those already generated, computed on a copy (playback is unaffected). */
  peek(n: number): Step[] {
    if (n <= 0) return [];
    const copy = this.engine.clone();
    const steps = this.current ? [this.current] : [];
    while (steps.length < n) steps.push(copy.step());
    return steps;
  }

  query(_start: number, end: number): SeqEvent[] {
    const out: SeqEvent[] = [];
    while (this.time < end) {
      const cur = this.current ?? this.engine.step();
      const next = this.engine.step();
      const beat = this.settings.beat();
      this.emitBeat(out, this.time, beat, cur, next);
      this.onStep?.(this.index, this.time, cur);
      this.current = next;
      this.time += beat;
      this.index++;
    }
    return out;
  }

  private emitBeat(out: SeqEvent[], t: number, beat: number, cur: Step, next: Step): void {
    const lanes = this.lanes();
    const hasGateLanes = lanes.some((l) => l.kind === 'rhythm' && l.dest === 'gate');

    // Voice.
    const pitch = this.settings.pitch(cur.degree);
    if (!hasGateLanes) {
      // Continuous line: always overlapping the next beat, so only the pitch changes.
      out.push(note(t, beat * LEGATO, pitch));
    } else {
      const g = this.dest(lanes, cur, 'gate', beat);
      if (g.high > 0) {
        const n = this.dest(lanes, next, 'gate', beat);
        const tiesOn = g.high >= beat && n.high > 0 && !n.start;
        out.push(note(t, tiesOn ? beat * LEGATO : g.high, pitch));
      }
    }

    // Abstract triggers, one per destination that fires (for the internal synth's envelope).
    for (const line of ['gate', 'clk', 'mod', 'cc'] as const) {
      if (this.dest(lanes, cur, line, beat).start) out.push({ kind: 'trigger', time: t, line });
    }

    // CLK: one pulse per trigger start.
    if (this.dest(lanes, cur, 'clk', beat).start) out.push(pulse(t));

    // MOD and CC: gates as controller values.
    for (const [dest, cc] of [
      ['mod', this.settings.modController ?? 1],
      ['cc', this.settings.ccController ?? 2],
    ] as const) {
      const d = this.dest(lanes, cur, dest, beat);
      const wasHigh = this.highAtBoundary[dest];
      if (d.high > 0) {
        if (!wasHigh) out.push(control(t, cc, 1));
        else if (d.start) out.push(control(t, cc, 0), control(t + RETRIGGER_DROP, cc, 1));
      } else if (wasHigh) {
        out.push(control(t, cc, 0));
      }
      const n = this.dest(lanes, next, dest, beat);
      const staysHigh = d.high >= beat && n.high > 0;
      if (d.high > 0 && !staysHigh) out.push(control(t + d.high, cc, 0));
      this.highAtBoundary[dest] = staysHigh;
    }
  }

  /** Combine every rhythm lane sent to `dest`: high for the longest of them, start if any starts. */
  private dest(lanes: Lane[], step: Step, dest: Destination, beat: number): DestState {
    const byId = new Map(lanes.map((l) => [l.id, l]));
    let high = 0;
    let start = false;
    step.ids.forEach((id, i) => {
      const lane = byId.get(id);
      if (!lane || lane.kind !== 'rhythm' || lane.dest !== dest || !step.on[i]) return;
      high = Math.max(high, lane.tie ? beat : beat * SHORT_GATE);
      start ||= step.start[i];
    });
    return { high, start };
  }
}
