import type { SeqEvent } from './events';

/**
 * Anything that can say which events fall in a span of time.
 * Times are seconds since transport start. This is the contract sequencing modules will implement.
 */
export interface Pattern {
  /** Events with start <= time < end, in any order. */
  query(start: number, end: number): SeqEvent[];
}

/** A fixed list of events. With `loop`, the list repeats every `loop` seconds (events should lie in [0, loop)). */
export function eventList(events: SeqEvent[], loop?: number): Pattern {
  return {
    query(start, end) {
      if (!loop) return events.filter((e) => e.time >= start && e.time < end);
      const out: SeqEvent[] = [];
      for (let k = Math.floor(start / loop); k * loop < end; k++) {
        for (const e of events) {
          const time = e.time + k * loop;
          if (time >= start && time < end) out.push({ ...e, time });
        }
      }
      return out;
    },
  };
}

/** When the last event of a list is over (note durations included). */
export function extent(events: SeqEvent[]): number {
  return events.reduce((end, e) => Math.max(end, e.time + (e.kind === 'note' ? e.duration : 0)), 0);
}
