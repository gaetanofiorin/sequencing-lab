import { describe, expect, it } from 'vitest';
import { makeCorrection } from './calibration';

describe('makeCorrection', () => {
  it('returns null without readings', () => {
    expect(makeCorrection([])).toBeNull();
  });

  it('one reading is a constant offset', () => {
    const c = makeCorrection([{ note: 60, cents: 10 }])!;
    expect(c(60)).toBeCloseTo(59.9);
    expect(c(84)).toBeCloseTo(83.9);
  });

  it('two readings correct a tracking error, also beyond the measured range', () => {
    // 9 cents sharp per octave above C4, the Mother-32's kind of error
    const c = makeCorrection([
      { note: 48, cents: -9 },
      { note: 72, cents: 9 },
    ])!;
    expect(c(60)).toBeCloseTo(60, 3);
    expect(c(72)).toBeCloseTo(72 - 0.09, 2);
    expect(c(96)).toBeCloseTo(96 - 0.27, 2);
  });

  it('the corrected request lands on the wanted pitch', () => {
    const points = [
      { note: 24, cents: -30 },
      { note: 60, cents: 0 },
      { note: 96, cents: 45 },
    ];
    const c = makeCorrection(points)!;
    // simulate the instrument: it plays request + error(request)
    const error = (p: number) => (p < 60 ? (-30 * (60 - p)) / 36 : (45 * (p - 60)) / 36);
    for (const wanted of [20, 30, 59.5, 61.25, 90, 110]) {
      const q = c(wanted);
      expect(q + error(q) / 100).toBeCloseTo(wanted, 3);
    }
  });

  it('ignores missing readings and keeps the last of duplicates', () => {
    const c = makeCorrection([
      { note: 60, cents: NaN },
      { note: 72, cents: 5 },
      { note: 72, cents: 10 },
    ])!;
    expect(c(72)).toBeCloseTo(71.9);
  });
});
