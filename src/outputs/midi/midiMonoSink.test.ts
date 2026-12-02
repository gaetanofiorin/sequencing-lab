import { describe, expect, it } from 'vitest';
import { note } from '../../core/events';
import { pitchToNoteBend } from './microtune';
import { MidiMonoSink } from './midiMonoSink';
import type { MidiOut } from './midiOut';

describe('pitchToNoteBend', () => {
  it('leaves 12-TET pitches unbent', () => {
    expect(pitchToNoteBend(60, 2)).toMatchObject({ note: 60, bend: 8192 });
  });

  it('bends the remainder', () => {
    // +25 cents with ±2 semitones: a quarter of a semitone = 1/8 of the range above centre
    expect(pitchToNoteBend(60.25, 2)).toMatchObject({ note: 60, bend: 8192 + 1024 });
    // -30 cents with ±1 semitone
    expect(pitchToNoteBend(61.7, 1)).toMatchObject({ note: 62, bend: Math.round(8192 - 0.3 * 8192) });
  });

  it('keeps rounding error far below a cent', () => {
    for (let p = 40; p < 80; p += 0.0137) {
      expect(Math.abs(pitchToNoteBend(p, 2).errorCents)).toBeLessThan(0.02);
    }
  });

  it('reports pitches it cannot reach', () => {
    expect(pitchToNoteBend(-5, 2).errorCents).toBeGreaterThan(100);
  });
});

function recorder() {
  const sent: { bytes: number[]; time: number }[] = [];
  const out: MidiOut = { send: (bytes, time) => sent.push({ bytes, time }) };
  return { out, sent };
}

describe('MidiMonoSink', () => {
  it('sends bend before note-on and note-off at the end', () => {
    const { out, sent } = recorder();
    const sink = new MidiMonoSink(out, { channel: 1, bendRange: 2 });
    sink.handle(note(1, 0.5, 60.25, 1));
    sink.flush(10);
    // +25 cents at ±2 semitones: 8192 + 1024 = 9216 → LSB 0, MSB 72
    expect(sent).toEqual([
      { bytes: [0xe0, 0, 72], time: 1 },
      { bytes: [0x90, 60, 127], time: 1 },
      { bytes: [0x80, 60, 0], time: 1.5 },
    ]);
  });

  it('re-triggers adjacent notes with a gate gap', () => {
    const { out, sent } = recorder();
    const sink = new MidiMonoSink(out, { channel: 2, bendRange: 2, retrigGapMs: 2 });
    sink.handle(note(0, 1, 60));
    sink.handle(note(1, 1, 62));
    sink.flush(10);
    const offs = sent.filter((m) => m.bytes[0] === 0x81);
    const ons = sent.filter((m) => m.bytes[0] === 0x91);
    expect(ons.map((m) => m.bytes[1])).toEqual([60, 62]);
    expect(offs[0].time).toBeCloseTo(0.998);
  });

  it('ties overlapping notes: new note-on before the old note-off, no gap', () => {
    const { out, sent } = recorder();
    const sink = new MidiMonoSink(out, { channel: 1, bendRange: 2 });
    sink.handle(note(0, 1.2, 60));
    sink.handle(note(1, 1, 62));
    sink.flush(10);
    const kinds = sent.filter((m) => m.bytes[0] !== 0xe0).map((m) => [m.bytes[0], m.bytes[1], m.time]);
    expect(kinds).toEqual([
      [0x90, 60, 0],
      [0x90, 62, 1],
      [0x80, 60, 1],
      [0x80, 62, 2],
    ]);
  });

  it('a legato slide within the same MIDI note sends only a bend', () => {
    const { out, sent } = recorder();
    const sink = new MidiMonoSink(out, { channel: 1, bendRange: 2 });
    sink.handle(note(0, 1.5, 60));
    sink.handle(note(1, 1, 60.3));
    sink.flush(10);
    expect(sent.map((m) => m.bytes[0])).toEqual([0xe0, 0x90, 0xe0, 0x80]);
  });

  it('does not commit a release while an overlapping note could still arrive', () => {
    const { out, sent } = recorder();
    const sink = new MidiMonoSink(out, { channel: 1, bendRange: 2 });
    sink.handle(note(0, 1, 60));
    sink.flush(0.9);
    expect(sent.some((m) => m.bytes[0] === 0x80)).toBe(false);
    sink.flush(1.1);
    expect(sent.some((m) => m.bytes[0] === 0x80)).toBe(true);
  });

  it('with a bend lead, sends the bend early but not before the previous release', () => {
    const { out, sent } = recorder();
    const sink = new MidiMonoSink(out, { channel: 1, bendRange: 2, bendLeadMs: 50 });
    sink.handle(note(0, 0.5, 60.3)); // first note: bend 50 ms early
    sink.handle(note(1, 0.98, 60.6)); // gap of 0.5 s: bend 50 ms early
    sink.handle(note(2, 0.5, 61.2)); // gap of 20 ms: bend right at the release
    sink.flush(10);
    const bends = sent.filter((m) => m.bytes[0] === 0xe0).map((m) => +m.time.toFixed(3));
    expect(bends).toEqual([-0.05, 0.95, 1.98]);
  });

  it('sends the bend range as RPN 0 followed by the null RPN', () => {
    const { out, sent } = recorder();
    const sink = new MidiMonoSink(out, { channel: 2, bendRange: 2 });
    sink.sendBendRange(0);
    expect(sent.map((m) => m.bytes)).toEqual([
      [0xb1, 101, 0],
      [0xb1, 100, 0],
      [0xb1, 6, 2],
      [0xb1, 101, 127],
      [0xb1, 100, 127],
    ]);
  });

  it('sends 14-bit controls as MSB then LSB', () => {
    const { out, sent } = recorder();
    const sink = new MidiMonoSink(out, { channel: 1, bendRange: 2 });
    sink.sendControl(0, 1, 1, true);
    expect(sent.map((m) => m.bytes)).toEqual([
      [0xb0, 1, 127],
      [0xb0, 33, 127],
    ]);
  });
});
