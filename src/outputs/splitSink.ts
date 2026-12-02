import type { SeqEvent } from '../core/events';
import type { Sink } from './sink';

/** Sends each event to the sinks `route` picks for it, e.g. notes to the voice and pulses to the MIDI 1U. */
export class SplitSink implements Sink {
  private all: Sink[];

  constructor(
    private route: (ev: SeqEvent) => (Sink | null | undefined)[],
    sinks: (Sink | null | undefined)[],
  ) {
    this.all = [...new Set(sinks.filter((s): s is Sink => Boolean(s)))];
  }

  handle(ev: SeqEvent): void {
    for (const sink of new Set(this.route(ev))) sink?.handle(ev);
  }

  flush(until: number): void {
    for (const sink of this.all) sink.flush(until);
  }

  stop(now: number): void {
    for (const sink of this.all) sink.stop(now);
  }
}
