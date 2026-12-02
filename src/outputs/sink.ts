import type { SeqEvent } from '../core/events';

/** Something events can be sent to: a MIDI voice, the internal synth, a logger... */
export interface Sink {
  /** Events arrive ahead of time, in time order, with absolute timestamps (see core/clock.ts). */
  handle(ev: SeqEvent): void;
  /** Called after each scheduling pass: every event before `until` has now been delivered. */
  flush(until: number): void;
  /** The transport stopped at time `now`: silence anything still sounding or pending. */
  stop(now: number): void;
}
