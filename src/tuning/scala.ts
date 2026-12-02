import { ratioToCents, scaleTuning, type Tuning } from './tuning';
import type { Pitch } from '../core/events';

export interface ScalaScale {
  description: string;
  /** Cents of degrees 1..n; the last one is the period. */
  cents: number[];
}

/**
 * Parse a Scala .scl file (https://www.huygens-fokker.org/scala/scl_format.html).
 * Lines starting with "!" are comments. Then: a description, the number of notes, and one pitch
 * per line: a value containing "." is cents, anything else is a ratio ("3/2") or integer ("2").
 */
export function parseScala(text: string): ScalaScale {
  const lines = text.split(/\r?\n/).filter((l) => !l.startsWith('!'));
  if (lines.length < 2) throw new Error('Not a Scala file: missing description or note count.');
  const description = lines[0].trim();
  const count = parseInt(lines[1].trim(), 10);
  if (!Number.isFinite(count) || count < 0) throw new Error(`Bad note count: "${lines[1].trim()}"`);

  const cents: number[] = [];
  for (const line of lines.slice(2)) {
    if (cents.length === count) break;
    const token = line.trim().split(/\s+/)[0];
    if (!token) continue;
    cents.push(parsePitch(token));
  }
  if (cents.length !== count) throw new Error(`Expected ${count} pitches, found ${cents.length}.`);
  return { description, cents };
}

export function scalaTuning(text: string, reference: Pitch = 60, name?: string): Tuning {
  const scale = parseScala(text);
  return scaleTuning(name ?? (scale.description || 'Scala scale'), scale.cents, reference);
}

function parsePitch(token: string): number {
  if (token.includes('.')) {
    const c = parseFloat(token);
    if (!Number.isFinite(c)) throw new Error(`Bad cents value: "${token}"`);
    return c;
  }
  const [num, den = '1'] = token.split('/');
  const ratio = parseInt(num, 10) / parseInt(den, 10);
  if (!Number.isFinite(ratio) || ratio <= 0) throw new Error(`Bad ratio: "${token}"`);
  return ratioToCents(ratio);
}
