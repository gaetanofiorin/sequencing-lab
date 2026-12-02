/**
 * Pitch: a logarithmic frequency measure in semitone units, anchored so that 69 = A4 = 440 Hz
 * (the same numbering as MIDI notes, 60 = middle C).
 *
 * It is a continuous scale, not a 12-tone grid: 60.37 means "37 cents above middle C".
 * Tunings produce these values; each output driver turns them into whatever its target
 * understands (a frequency for the internal synth, note + pitch bend for MIDI).
 */
export type Pitch = number;

export const A4_HZ = 440;

export function pitchToHz(pitch: Pitch, a4 = A4_HZ): number {
  return a4 * 2 ** ((pitch - 69) / 12);
}

export function hzToPitch(hz: number, a4 = A4_HZ): Pitch {
  return 69 + 12 * Math.log2(hz / a4);
}

/**
 * A note on a monophonic line.
 * A note that overlaps the next one ties into it (legato); one that doesn't re-articulates.
 */
export interface NoteEvent {
  kind: 'note';
  time: number;
  duration: number;
  pitch: Pitch;
  /** 0..1 */
  velocity: number;
}

/** A continuous control value, 0..1. On MIDI it becomes a CC; `hiRes` sends a 14-bit MSB/LSB pair. */
export interface ControlEvent {
  kind: 'control';
  time: number;
  controller: number;
  value: number;
  hiRes?: boolean;
}

/**
 * A bare rhythmic pulse, independent of notes.
 * On MIDI it is sent as a clock tick (0xF8), which the MIDI 1U can turn into a CLK pulse.
 */
export interface PulseEvent {
  kind: 'pulse';
  time: number;
}

/** Escape hatch: arbitrary MIDI bytes. */
export interface RawMidiEvent {
  kind: 'raw';
  time: number;
  bytes: number[];
}

/**
 * A trigger on a named rhythm line ('gate', 'clk', 'mod', 'cc', ...), independent of how the line
 * reaches hardware. Listeners such as the internal synth's envelope use it; MIDI outputs ignore it.
 */
export interface TriggerEvent {
  kind: 'trigger';
  time: number;
  line: string;
}

export type SeqEvent = NoteEvent | ControlEvent | PulseEvent | RawMidiEvent | TriggerEvent;

/** All event times are seconds. Inside patterns: since transport start. At sinks: absolute (see clock.ts). */
export function note(time: number, duration: number, pitch: Pitch, velocity = 0.8): NoteEvent {
  return { kind: 'note', time, duration, pitch, velocity };
}

export function control(time: number, controller: number, value: number, hiRes = false): ControlEvent {
  return { kind: 'control', time, controller, value, hiRes };
}

export function pulse(time: number): PulseEvent {
  return { kind: 'pulse', time };
}

export function raw(time: number, bytes: number[]): RawMidiEvent {
  return { kind: 'raw', time, bytes };
}
