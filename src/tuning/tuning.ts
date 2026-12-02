import type { Pitch } from '../core/events';

/**
 * Maps scale degrees to pitches. Degree 0 is the reference pitch; degrees count up (and down)
 * through the scale, wrapping at the period, which need not be an octave.
 */
export interface Tuning {
  name: string;
  /** Degrees per period. */
  size: number;
  /** Period in cents (1200 for octave-repeating scales). */
  period: number;
  pitch(degree: number): Pitch;
}

/**
 * Build a tuning from the cents of degrees 1..n, Scala-style: the last value is the period.
 * E.g. [200, 400, 500, 700, 900, 1100, 1200] is a 12-TET major scale.
 */
export function scaleTuning(name: string, cents: number[], reference: Pitch = 60): Tuning {
  if (cents.length === 0) throw new Error('A scale needs at least one step.');
  const size = cents.length;
  const period = cents[size - 1];
  const steps = [0, ...cents.slice(0, -1)];
  return {
    name,
    size,
    period,
    pitch(degree) {
      const k = Math.floor(degree / size);
      const i = degree - k * size;
      return reference + (k * period + steps[i]) / 100;
    },
  };
}

/** n equal divisions of a period (default: the octave). 19-EDO, 31-EDO, ... */
export function edo(n: number, reference: Pitch = 60, period = 1200): Tuning {
  const cents = Array.from({ length: n }, (_, i) => ((i + 1) * period) / n);
  const name = period === 1200 ? `${n}-EDO` : `${n} equal divisions of ${period}¢`;
  return scaleTuning(name, cents, reference);
}

export function ratioToCents(ratio: number): number {
  return 1200 * Math.log2(ratio);
}
