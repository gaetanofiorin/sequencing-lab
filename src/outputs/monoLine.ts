import type { Pitch } from '../core/events';

/** The three things a monophonic voice can be told to do. */
export interface MonoVoice {
  /** New articulation: gate on (or re-trigger). */
  attack(time: number, pitch: Pitch, velocity: number): void;
  /** Legato: change pitch without re-articulating. */
  slide(time: number, pitch: Pitch, velocity: number): void;
  /** Gate off. */
  release(time: number): void;
}

const EPSILON = 1e-6;

/**
 * Turns a stream of notes (start + duration) into attack / slide / release calls for a mono voice.
 *
 * - A note that starts while the previous one is still sounding slides into it (legato).
 * - A note that starts exactly when, or after, the previous one ends re-articulates. If the gap
 *   would be shorter than `retrigGap`, the previous note is cut short so the gate visibly drops.
 *
 * Releases are held back until it is certain no overlapping note follows, so the decision between
 * legato and re-trigger is always made with full knowledge.
 */
export class MonoLine {
  private releaseAt: number | null = null;
  private lastOnset = -Infinity;

  constructor(
    private voice: MonoVoice,
    /** Minimum gate-low time between re-articulated notes (s). */
    public retrigGap = 0.002,
  ) {}

  note(time: number, duration: number, pitch: Pitch, velocity: number): void {
    const end = time + Math.max(duration, 0.001);
    if (this.releaseAt !== null) {
      if (this.releaseAt > time + EPSILON) {
        this.voice.slide(time, pitch, velocity);
        this.lastOnset = time;
        this.releaseAt = end;
        return;
      }
      this.commitRelease(Math.min(this.releaseAt, time - this.retrigGap));
    }
    this.voice.attack(time, pitch, velocity);
    this.lastOnset = time;
    this.releaseAt = end;
  }

  flush(until: number): void {
    if (this.releaseAt !== null && this.releaseAt + this.retrigGap <= until) {
      this.commitRelease(this.releaseAt);
    }
  }

  stop(time: number): void {
    if (this.releaseAt !== null) this.commitRelease(time);
  }

  /** Forget any pending release without sending it (after a panic). */
  reset(): void {
    this.releaseAt = null;
    this.lastOnset = -Infinity;
  }

  private commitRelease(time: number): void {
    this.voice.release(Math.max(time, this.lastOnset));
    this.releaseAt = null;
  }
}
