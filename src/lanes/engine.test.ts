import { describe, expect, it } from 'vitest';
import { findCycle, LanesEngine, type Lane } from './engine';

const cells = (s: string) => [...s].map((c) => c === 'x');
const pitch = (id: string, pattern: string, value: number, op: 'add' | 'mul' | 'set' | 'wrap' = 'add'): Lane => ({
  id,
  kind: 'pitch',
  cells: cells(pattern),
  op,
  value,
});

const run = (lanes: Lane[], beats: number) => {
  const e = new LanesEngine(lanes);
  return Array.from({ length: beats }, () => e.step());
};

describe('LanesEngine', () => {
  it('reproduces the two-lane example (every 4 add 3 for 1; every 5 add 7 for 2)', () => {
    const lanes = [pitch('A', 'x...', 3), pitch('B', 'xx...', 7)];
    const degrees = run(lanes, 20).map((s) => s.degree);
    expect(degrees).toEqual([10, 7, 0, 0, 3, 7, 7, 0, 3, 0, 7, 7, 3, 0, 0, 7, 10, 0, 0, 0]);
  });

  it('finds the cycle length (LCM of lane lengths)', () => {
    const c = findCycle([pitch('A', 'x...', 3), pitch('B', 'xx...', 7)]);
    expect(c).toMatchObject({ leadIn: 0, length: 20 });
  });

  it('applies pitch lanes in order: multiply acts on what comes from above', () => {
    const addThenMul = run([pitch('A', 'x', 3), pitch('B', 'x', 2, 'mul')], 1)[0].degree;
    const mulThenAdd = run([pitch('B', 'x', 2, 'mul'), pitch('A', 'x', 3)], 1)[0].degree;
    expect([addThenMul, mulThenAdd]).toEqual([6, 3]);
  });

  it('wrap folds the interval into a range', () => {
    const lanes = [pitch('A', 'x', 10), pitch('B', 'x', 7), pitch('W', 'x', 12, 'wrap')];
    expect(run(lanes, 1)[0].degree).toBe(5);
  });

  it('reset sends the target back to its first cell on the same beat', () => {
    const lanes: Lane[] = [
      { id: 'R', kind: 'control', cells: cells('...x'), op: 'reset', target: 'B' },
      pitch('B', 'x.....', 1),
    ];
    // B alone would sound at beats 0 and 6; reset every 4 beats restarts it at beat 3 and 7.
    const degrees = run(lanes, 8).map((s) => s.degree);
    expect(degrees).toEqual([1, 0, 0, 1, 0, 0, 0, 1]);
  });

  it('mute silences the target while on', () => {
    const lanes: Lane[] = [
      { id: 'M', kind: 'control', cells: cells('.x'), op: 'mute', target: 'A' },
      pitch('A', 'x', 5),
    ];
    expect(run(lanes, 4).map((s) => s.degree)).toEqual([5, 0, 5, 0]);
  });

  it('freeze holds the target on its current cell', () => {
    const lanes: Lane[] = [
      { id: 'F', kind: 'control', cells: cells('x.'), op: 'freeze', target: 'A' },
      pitch('A', 'x..', 4),
    ];
    // A advances only on beats where F is off.
    expect(run(lanes, 6).map((s) => s.cell[1])).toEqual([0, 0, 1, 1, 2, 2]);
  });

  it('rhythm lanes fire on every on cell, or once per run with tie', () => {
    const lanes: Lane[] = [
      { id: 'T', kind: 'rhythm', cells: cells('xx.'), dest: 'gate', tie: false },
      { id: 'U', kind: 'rhythm', cells: cells('xx.'), dest: 'clk', tie: true },
    ];
    const steps = run(lanes, 3);
    expect(steps.map((s) => s.start)).toEqual([
      [true, true],
      [true, false],
      [false, false],
    ]);
  });

  it('keeps positions when lanes are edited live', () => {
    const e = new LanesEngine([pitch('A', 'x...', 3)]);
    e.step();
    e.step();
    e.setLanes([pitch('A', 'x...', 5), pitch('B', 'x', 1)]);
    const s = e.step();
    expect(s.cell).toEqual([2, 0]);
  });

  it('a reset that changes the cycle is detected', () => {
    const lanes: Lane[] = [
      { id: 'R', kind: 'control', cells: cells('......x'), op: 'reset', target: 'B' },
      pitch('B', 'xx...', 7),
    ];
    expect(findCycle(lanes).length).toBe(7);
  });
});
