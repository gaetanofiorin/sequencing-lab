import type { Pitch } from '../../core/events';

export const BEND_CENTER = 8192;
export const BEND_MAX = 16383;

export interface NoteAndBend {
  /** MIDI note number, 0..127 */
  note: number;
  /** 14-bit pitch bend, 0..16383, 8192 = no bend */
  bend: number;
  /** Difference between the pitch produced and the pitch asked for, in cents (rounding, or clamping when out of range). */
  errorCents: number;
}

/**
 * Express any pitch as "nearest MIDI note + pitch bend for the rest".
 * `bendRange` must match the receiver's pitch-bend range setting (semitones each way).
 * The remainder is at most half a semitone, so a small range (1 or 2) gives the finest steps.
 */
export function pitchToNoteBend(pitch: Pitch, bendRange: number): NoteAndBend {
  const note = clamp(Math.round(pitch), 0, 127);
  const offset = pitch - note;
  const bend = clamp(Math.round(BEND_CENTER + (offset / bendRange) * BEND_CENTER), 0, BEND_MAX);
  const produced = note + ((bend - BEND_CENTER) / BEND_CENTER) * bendRange;
  return { note, bend, errorCents: (produced - pitch) * 100 };
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}
