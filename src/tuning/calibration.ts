import type { Pitch } from '../core/events';

/** A tuner reading: when asked for `note`, the instrument played `cents` sharp (+) or flat (−). */
export interface CalibrationPoint {
  note: number;
  cents: number;
}

export type Correction = (pitch: Pitch) => Pitch;

/**
 * Turns tuner readings into a correction: given the pitch you want, returns the pitch to ask the
 * instrument for so that it actually plays the one you want.
 *
 * The error is interpolated in straight lines between measured notes, and continued along the
 * nearest line beyond them. One reading gives a constant offset; two give a straight-line
 * (tracking) correction; more handle uneven tracking.
 */
export function makeCorrection(points: CalibrationPoint[]): Correction | null {
  const byNote = new Map<number, number>();
  for (const p of points) if (Number.isFinite(p.note) && Number.isFinite(p.cents)) byNote.set(p.note, p.cents);
  const pts = [...byNote].map(([note, cents]) => ({ note, cents })).sort((a, b) => a.note - b.note);
  if (pts.length === 0) return null;

  const errorAt = (pitch: Pitch): number => {
    if (pts.length === 1) return pts[0].cents;
    let i = 0;
    while (i < pts.length - 2 && pitch > pts[i + 1].note) i++;
    const a = pts[i];
    const b = pts[i + 1];
    return a.cents + ((pitch - a.note) / (b.note - a.note)) * (b.cents - a.cents);
  };

  // We need the request q whose result q + error(q) equals the wanted pitch.
  // The error changes slowly with pitch, so a few rounds of q = wanted − error(q) settle it.
  return (wanted) => {
    let q = wanted;
    for (let k = 0; k < 4; k++) q = wanted - errorAt(q) / 100;
    return q;
  };
}
