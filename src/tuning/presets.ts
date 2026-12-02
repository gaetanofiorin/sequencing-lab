import type { Pitch } from '../core/events';
import { edo, ratioToCents, scaleTuning, type Tuning } from './tuning';

export interface TuningPreset {
  id: string;
  name: string;
  make(reference: Pitch): Tuning;
}

const just = [9 / 8, 5 / 4, 4 / 3, 3 / 2, 5 / 3, 15 / 8, 2].map(ratioToCents);

/** Scales selectable by name. "Equal divisions" (any number) and Scala files are handled separately. */
export const TUNING_PRESETS: TuningPreset[] = [
  { id: 'major', name: 'Major (12-EDO)', make: (r) => scaleTuning('Major', [200, 400, 500, 700, 900, 1100, 1200], r) },
  { id: 'minor', name: 'Natural minor (12-EDO)', make: (r) => scaleTuning('Natural minor', [200, 300, 500, 700, 800, 1000, 1200], r) },
  { id: 'pent', name: 'Minor pentatonic (12-EDO)', make: (r) => scaleTuning('Minor pentatonic', [300, 500, 700, 1000, 1200], r) },
  { id: 'just', name: 'Just major (5-limit)', make: (r) => scaleTuning('Just major', just, r) },
  { id: 'bp', name: 'Bohlen-Pierce (13 steps per 3:1)', make: (r) => edo(13, r, ratioToCents(3)) },
];
