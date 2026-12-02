import { describe, expect, it } from 'vitest';
import { edo, scaleTuning } from './tuning';
import { parseScala, scalaTuning } from './scala';

describe('edo', () => {
  it('12-EDO reproduces MIDI note numbers', () => {
    const t = edo(12, 60);
    expect(t.pitch(0)).toBeCloseTo(60);
    expect(t.pitch(7)).toBeCloseTo(67);
    expect(t.pitch(12)).toBeCloseTo(72);
    expect(t.pitch(-1)).toBeCloseTo(59);
  });

  it('19-EDO steps are 1200/19 cents', () => {
    const t = edo(19, 60);
    expect(t.pitch(1)).toBeCloseTo(60 + 12 / 19);
    expect(t.pitch(19)).toBeCloseTo(72);
    expect(t.pitch(-19)).toBeCloseTo(48);
  });

  it('supports non-octave periods (Bohlen-Pierce: 13 steps of a tritave)', () => {
    const t = edo(13, 60, 1901.955);
    expect(t.pitch(13)).toBeCloseTo(60 + 19.01955);
  });
});

describe('scaleTuning', () => {
  it('wraps degrees across periods', () => {
    const major = scaleTuning('major', [200, 400, 500, 700, 900, 1100, 1200], 60);
    expect(major.pitch(4)).toBeCloseTo(67);
    expect(major.pitch(7)).toBeCloseTo(72);
    expect(major.pitch(-1)).toBeCloseTo(59);
  });
});

describe('parseScala', () => {
  const scl = `! just.scl
!
Just major
 7
!
 9/8
 5/4
 4/3
 3/2
 5/3
 15/8
 2/1
`;

  it('reads ratios', () => {
    const s = parseScala(scl);
    expect(s.description).toBe('Just major');
    expect(s.cents).toHaveLength(7);
    expect(s.cents[3]).toBeCloseTo(701.955, 2);
    expect(s.cents[6]).toBeCloseTo(1200);
  });

  it('reads cents and trailing comments', () => {
    const s = parseScala('quarter tones\n2\n150.0 three quarter\n1200.\n');
    expect(s.cents).toEqual([150, 1200]);
  });

  it('builds a tuning', () => {
    const t = scalaTuning(scl, 60);
    expect(t.pitch(2)).toBeCloseTo(60 + 3.8631, 3);
  });

  it('rejects a short file', () => {
    expect(() => parseScala('x\n3\n100.0\n')).toThrow();
  });
});
