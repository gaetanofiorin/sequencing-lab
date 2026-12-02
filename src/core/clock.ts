/**
 * The master timeline: seconds on the performance.now() clock.
 * This is the clock Web MIDI timestamps use, so MIDI events can be handed over without conversion;
 * the internal synth maps it onto its AudioContext clock.
 *
 * Time is deliberately not measured in beats. Tempo, grids and meters are things a sequencing
 * module may impose, not assumptions of the system.
 */
export function now(): number {
  return performance.now() / 1000;
}
