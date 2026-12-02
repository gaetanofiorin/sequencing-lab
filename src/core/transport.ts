import { now } from './clock';
import type { SeqEvent } from './events';
import type { Pattern } from './pattern';
import { Ticker } from './ticker';
import type { Sink } from '../outputs/sink';

export interface Track {
  pattern: Pattern;
  sinks: Sink[];
}

export interface TransportStats {
  passes: number;
  /** Longest time between two scheduling passes (s). If it approaches the lookahead, events arrive late. */
  maxPassGap: number;
  /** Events whose time had already passed when they were scheduled. */
  lateEvents: number;
}

export interface TransportOptions {
  /** How far ahead events are scheduled (s). Larger is safer; smaller reacts faster to edits. */
  lookahead?: number;
  /** How often the scheduler runs (ms). */
  intervalMs?: number;
  /** Delay between pressing play and transport time 0 (s). */
  startDelay?: number;
}

/**
 * Lookahead scheduler. Every `intervalMs` it asks each track's pattern for the events in the next
 * slice of time and hands them to the sinks with absolute timestamps, ahead of when they sound.
 */
export class Transport {
  readonly lookahead: number;
  readonly intervalMs: number;
  readonly startDelay: number;

  running = false;
  stats: TransportStats = { passes: 0, maxPassGap: 0, lateEvents: 0 };
  /** Called for every event as it is scheduled (absolute time). */
  onEvent?: (ev: SeqEvent) => void;
  onStop?: () => void;

  private tracks: Track[] = [];
  private ticker = new Ticker();
  private _origin = 0;
  private cursor = 0;
  private lastPass = 0;
  private length = Infinity;

  constructor(options: TransportOptions = {}) {
    this.lookahead = options.lookahead ?? 0.12;
    this.intervalMs = options.intervalMs ?? 25;
    this.startDelay = options.startDelay ?? 0.05;
  }

  /** Absolute time of transport time 0. */
  get origin(): number {
    return this._origin;
  }

  /** Current transport time (s). */
  get position(): number {
    return now() - this._origin;
  }

  /** Start playing these tracks from time 0. With a finite `length` (s), stops by itself afterwards. */
  play(tracks: Track[], length = Infinity): void {
    this.stop();
    this.tracks = tracks;
    this.length = length;
    this._origin = now() + this.startDelay;
    this.cursor = 0;
    this.lastPass = now();
    this.stats = { passes: 0, maxPassGap: 0, lateEvents: 0 };
    this.running = true;
    this.pass();
    this.ticker.start(this.intervalMs, () => this.pass());
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.ticker.stop();
    const t = now();
    for (const sink of this.sinks()) sink.stop(t);
    this.tracks = [];
    this.onStop?.();
  }

  private sinks(): Set<Sink> {
    return new Set(this.tracks.flatMap((t) => t.sinks));
  }

  private pass(): void {
    if (!this.running) return;
    const t = now();
    this.stats.passes++;
    this.stats.maxPassGap = Math.max(this.stats.maxPassGap, t - this.lastPass);
    this.lastPass = t;

    const horizon = Math.min(t - this._origin + this.lookahead, this.length);
    if (horizon > this.cursor) {
      // Gather all tracks' events for this slice and deliver them in time order,
      // so a sink fed by several tracks still sees a single ordered stream.
      const batch: { ev: SeqEvent; sinks: Sink[] }[] = [];
      for (const track of this.tracks) {
        for (const ev of track.pattern.query(this.cursor, horizon)) {
          batch.push({ ev: { ...ev, time: ev.time + this._origin }, sinks: track.sinks });
        }
      }
      batch.sort((a, b) => a.ev.time - b.ev.time);
      for (const { ev, sinks } of batch) {
        if (ev.time < t) this.stats.lateEvents++;
        for (const sink of sinks) sink.handle(ev);
        this.onEvent?.(ev);
      }
      this.cursor = horizon;
    }

    const until = this._origin + horizon;
    for (const sink of this.sinks()) sink.flush(until);

    if (t > this._origin + this.length) this.stop();
  }
}
