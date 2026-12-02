/**
 * Lanes: sequences built by stacking short looping lanes of different lengths.
 *
 * Each lane is a loop of cells, some on. Every beat, all lanes advance one cell. Three kinds:
 * - pitch lanes: when on, apply an operation (add, multiply, ...) to the interval built so far;
 * - rhythm lanes: when on, fire a trigger/gate at a destination (voice gate, CLK, MOD, CC);
 * - control lanes: when on, act on another lane (reset it, mute it, freeze it).
 *
 * Evaluation order within a beat: control lanes first (top to bottom), then pitch and rhythm
 * lanes (top to bottom). Pitch lanes fold over the interval, so their order matters.
 */

export type PitchOp = 'add' | 'mul' | 'set' | 'wrap' | 'atMost' | 'atLeast';
export type ControlOp = 'reset' | 'mute' | 'freeze';
export type Destination = 'gate' | 'clk' | 'mod' | 'cc';

export type Lane =
  | { id: string; kind: 'pitch'; cells: boolean[]; op: PitchOp; value: number }
  | { id: string; kind: 'rhythm'; cells: boolean[]; dest: Destination; tie: boolean }
  | { id: string; kind: 'control'; cells: boolean[]; op: ControlOp; target: string };

/** What happened on one beat. Arrays are indexed like the lanes. */
export interface Step {
  /** Lane ids, in the order of the other arrays (lanes may be edited while playing). */
  ids: string[];
  /** Interval built by the pitch lanes, in scale degrees (rounded to whole degrees). */
  degree: number;
  /** Whether each lane was (effectively) on: its cell was on and it wasn't muted. */
  on: boolean[];
  /** Which cell of each lane was read. */
  cell: number[];
  /** Rhythm lanes: whether a new trigger starts on this beat. */
  start: boolean[];
}

export function applyPitchOp(op: PitchOp, x: number, v: number): number {
  switch (op) {
    case 'add':
      return x + v;
    case 'mul':
      return x * v;
    case 'set':
      return v;
    case 'wrap':
      return v > 0 ? ((x % v) + v) % v : x;
    case 'atMost':
      return Math.min(x, v);
    case 'atLeast':
      return Math.max(x, v);
  }
}

export class LanesEngine {
  private lanes: Lane[] = [];
  private pos: number[] = [];
  private prevOn: boolean[] = [];

  constructor(lanes: Lane[] = []) {
    this.setLanes(lanes);
  }

  /** Replace the lanes. Lanes that still exist (same id) keep their position, so edits apply live. */
  setLanes(lanes: Lane[]): void {
    const old = new Map(this.lanes.map((l, i) => [l.id, i]));
    const pos: number[] = [];
    const prevOn: boolean[] = [];
    for (const lane of lanes) {
      const i = old.get(lane.id);
      pos.push(i === undefined ? 0 : this.pos[i] % Math.max(1, lane.cells.length));
      prevOn.push(i === undefined ? false : this.prevOn[i]);
    }
    this.lanes = lanes;
    this.pos = pos;
    this.prevOn = prevOn;
  }

  /** Back to the first cell of every lane. */
  rewind(): void {
    this.pos = this.lanes.map(() => 0);
    this.prevOn = this.lanes.map(() => false);
  }

  /** An independent copy in the same state, for looking ahead without disturbing playback. */
  clone(): LanesEngine {
    const copy = new LanesEngine();
    copy.lanes = this.lanes;
    copy.pos = [...this.pos];
    copy.prevOn = [...this.prevOn];
    return copy;
  }

  /** A string that identifies the complete state; equal keys mean the future is identical. */
  stateKey(): string {
    return this.pos.join(',') + '|' + this.prevOn.map((b) => (b ? 1 : 0)).join('');
  }

  step(): Step {
    const lanes = this.lanes;
    const n = lanes.length;
    const index = new Map(lanes.map((l, i) => [l.id, i]));
    const muted = new Array<boolean>(n).fill(false);
    const frozen = new Array<boolean>(n).fill(false);
    const wasReset = new Array<boolean>(n).fill(false);
    const on = new Array<boolean>(n).fill(false);
    const cell = new Array<number>(n).fill(0);
    const read = (i: number) => {
      const len = Math.max(1, lanes[i].cells.length);
      this.pos[i] %= len;
      cell[i] = this.pos[i];
      on[i] = Boolean(lanes[i].cells[this.pos[i]]) && !muted[i];
      return on[i];
    };

    // 1. Control lanes act first, so their effects apply on this same beat.
    for (let i = 0; i < n; i++) {
      const lane = lanes[i];
      if (lane.kind !== 'control' || !read(i)) continue;
      const j = index.get(lane.target);
      if (j === undefined || j === i) continue;
      if (lane.op === 'reset') {
        this.pos[j] = 0;
        wasReset[j] = true;
      } else if (lane.op === 'mute') {
        muted[j] = true;
      } else {
        frozen[j] = true;
      }
    }

    // 2. Pitch lanes fold over the interval; rhythm lanes just read their cell.
    let x = 0;
    for (let i = 0; i < n; i++) {
      const lane = lanes[i];
      if (lane.kind === 'control') continue;
      if (read(i) && lane.kind === 'pitch') x = applyPitchOp(lane.op, x, lane.value);
    }

    // A rhythm lane starts a trigger on every on cell, or with `tie`, only where a run of on cells begins.
    const start = lanes.map((lane, i) => {
      if (lane.kind !== 'rhythm' || !on[i]) return false;
      return !lane.tie || !this.prevOn[i] || wasReset[i];
    });

    // 3. Advance.
    for (let i = 0; i < n; i++) {
      this.prevOn[i] = on[i];
      if (!frozen[i]) this.pos[i] = (this.pos[i] + 1) % Math.max(1, lanes[i].cells.length);
    }

    return { ids: lanes.map((l) => l.id), degree: Math.round(x), on, cell, start };
  }
}

export interface CycleInfo {
  /** Beats before the repeating part begins (0 unless control lanes create a lead-in). */
  leadIn: number;
  /** Length of the repeating cycle in beats, or null if longer than the search limit. */
  length: number | null;
  steps: Step[];
}

/** Run a fresh copy of the lanes from the start until the state repeats. */
export function findCycle(lanes: Lane[], limit = 4096): CycleInfo {
  const engine = new LanesEngine(lanes);
  const seen = new Map<string, number>();
  const steps: Step[] = [];
  for (let k = 0; k < limit; k++) {
    const key = engine.stateKey();
    const first = seen.get(key);
    if (first !== undefined) return { leadIn: first, length: k - first, steps };
    seen.set(key, k);
    steps.push(engine.step());
  }
  return { leadIn: 0, length: null, steps };
}
