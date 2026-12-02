import { describe, expect, it } from 'vitest';
import type { ControlEvent, NoteEvent, SeqEvent } from '../core/events';
import { LanesEngine, type Lane } from './engine';
import { LanesPlayer } from './player';

const cells = (s: string) => [...s].map((c) => c === 'x');

function play(lanes: Lane[], beats: number, beat = 1): SeqEvent[] {
  const player = new LanesPlayer(new LanesEngine(lanes), () => lanes, { beat: () => beat, pitch: (d) => 60 + d });
  return player.query(0, beats * beat - 1e-9);
}

const notes = (evs: SeqEvent[]) => evs.filter((e): e is NoteEvent => e.kind === 'note');

describe('LanesPlayer', () => {
  const pitchLanes: Lane[] = [
    { id: 'A', kind: 'pitch', cells: cells('x...'), op: 'add', value: 3 },
    { id: 'B', kind: 'pitch', cells: cells('xx...'), op: 'add', value: 7 },
  ];

  it('without gate lanes, plays one continuous legato line', () => {
    const ns = notes(play(pitchLanes, 6));
    expect(ns.map((n) => n.pitch)).toEqual([70, 67, 60, 60, 63, 67]);
    // every note overlaps the next: GATE stays high, only pitch changes
    for (let i = 0; i < ns.length - 1; i++) expect(ns[i].time + ns[i].duration).toBeGreaterThan(ns[i + 1].time);
  });

  it('a gate lane articulates the voice: short gates on each on cell', () => {
    const lanes: Lane[] = [...pitchLanes, { id: 'T', kind: 'rhythm', cells: cells('x.x'), dest: 'gate', tie: false }];
    const ns = notes(play(lanes, 6));
    expect(ns.map((n) => [n.time, n.duration, n.pitch])).toEqual([
      [0, 0.5, 70],
      [2, 0.5, 60],
      [3, 0.5, 60],
      [5, 0.5, 67],
    ]);
  });

  it('a tied gate lane holds the note across its run, following the pitch legato', () => {
    const lanes: Lane[] = [...pitchLanes, { id: 'T', kind: 'rhythm', cells: cells('xxx.'), dest: 'gate', tie: true }];
    const ns = notes(play(lanes, 4));
    expect(ns.map((n) => n.pitch)).toEqual([70, 67, 60]);
    expect(ns[0].time + ns[0].duration).toBeGreaterThan(1); // ties into beat 1
    expect(ns[1].time + ns[1].duration).toBeGreaterThan(2); // ties into beat 2
    expect(ns[2].time + ns[2].duration).toBeCloseTo(3); // run ends: released
  });

  it('announces every trigger by line, for listeners like the internal synth', () => {
    const lanes: Lane[] = [
      { id: 'G', kind: 'rhythm', cells: cells('x.'), dest: 'gate', tie: false },
      { id: 'C', kind: 'rhythm', cells: cells('x..'), dest: 'clk', tie: false },
    ];
    const triggers = play(lanes, 4).filter((e) => e.kind === 'trigger');
    expect(triggers.map((e) => [e.time, e.kind === 'trigger' && e.line])).toEqual([
      [0, 'gate'],
      [0, 'clk'],
      [2, 'gate'],
      [3, 'clk'],
    ]);
  });

  it('peeks ahead without disturbing playback', () => {
    const player = new LanesPlayer(new LanesEngine(pitchLanes), () => pitchLanes, { beat: () => 1, pitch: (d) => 60 + d });
    player.query(0, 3); // beats 0, 1, 2
    expect(player.nextIndex).toBe(3);
    expect(player.peek(4).map((s) => s.degree)).toEqual([0, 3, 7, 7]); // beats 3..6
    const later = notes(player.query(3, 7)).map((n) => n.pitch - 60);
    expect(later).toEqual([0, 3, 7, 7]);
  });

  it('CLK lanes send one pulse per trigger', () => {
    const lanes: Lane[] = [{ id: 'C', kind: 'rhythm', cells: cells('x.xx'), dest: 'clk', tie: false }];
    const pulses = play(lanes, 4).filter((e) => e.kind === 'pulse');
    expect(pulses.map((p) => p.time)).toEqual([0, 2, 3]);
  });

  it('MOD lanes become controller gates, re-triggering when a new trigger starts while high', () => {
    const lanes: Lane[] = [{ id: 'M', kind: 'rhythm', cells: cells('x.'), dest: 'mod', tie: false }];
    const cc = play(lanes, 4).filter((e): e is ControlEvent => e.kind === 'control');
    expect(cc.map((c) => [c.time, c.controller, c.value])).toEqual([
      [0, 1, 1],
      [0.5, 1, 0],
      [2, 1, 1],
      [2.5, 1, 0],
    ]);

    const tied: Lane[] = [
      { id: 'M', kind: 'rhythm', cells: cells('xx'), dest: 'mod', tie: true },
      { id: 'N', kind: 'rhythm', cells: cells('.x.'), dest: 'mod', tie: false },
    ];
    const cc2 = play(tied, 3).filter((e): e is ControlEvent => e.kind === 'control');
    // high from 0; at beat 1 lane N starts while high → brief drop and back up
    expect(cc2.map((c) => [+c.time.toFixed(3), c.value])).toEqual([
      [0, 1],
      [1, 0],
      [1.003, 1],
    ]);
  });
});
