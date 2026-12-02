# Sequencing Lab

A laboratory for monophonic sequencing ideas. It outputs to an Intellijel MIDI 1U (in a Palette case) and a Moog Mother-32, with an internal synth for working away from the hardware.

Online: https://gaetanofiorin.github.io/sequencing-lab/

## Running

```sh
npm install
npm run dev        # then open http://localhost:5173/ in Chrome or Edge
npm test           # unit tests
npm run typecheck
```

Web MIDI needs Chrome or Edge. The browser asks for MIDI permission the first time you press **Connect MIDI**.

## Layout

```
src/
  core/
    events.ts      event model: notes, controls, pulses, raw MIDI; Pitch
    clock.ts       master timeline (seconds, performance clock)
    pattern.ts     Pattern: the contract sequencing modules implement
    transport.ts   lookahead scheduler: patterns → sinks, ahead of time
    ticker.ts      worker-based timer (not throttled in background tabs)
  tuning/
    tuning.ts      scale degrees → pitch; equal divisions, any period
    scala.ts       Scala .scl import
    calibration.ts tuner readings → per-instrument tracking correction
  outputs/
    sink.ts        Sink: anything events can be sent to
    monoLine.ts    notes → attack / slide (legato) / release for a mono voice
    midi/          Web MIDI port, mono voice with pitch-bend microtuning
    synth/         internal Web Audio mono synth (plus clicks for pulses)
  lanes/
    engine.ts      lanes: looping cells → pitch, rhythm and control actions
    player.ts      plays the engine as a Pattern (voice, CLK, MOD, CC)
  app/
    rig.ts         MIDI port + voices + synth, configured from the test bench
  pages/
    lanes.ts       the Lanes page (lanes.html)
    testBench.ts   the hardware test bench (test.html)
docs/
  midi-1u.md       what the MIDI 1U does, from its manual, and what we still need to test
```

## Design decisions

- **Time is in seconds, not beats.** Tempo and grids are things a module may impose, not assumptions of the system. The sequencer is always the clock master; there is no external sync.
- **Pitch is continuous.** `Pitch` is a log-frequency number where 69 = A4 = 440 Hz and 60.25 is 25 cents above middle C. Tunings map scale degrees to pitches. The MIDI driver sends the nearest note plus pitch bend; the internal synth uses the frequency directly.
- **Rhythm is first-class.** Pulses are their own event type, separate from notes, so rhythm lines can be routed to their own outputs (e.g. the MIDI 1U's CLK jack, or MOD/CC used as gates).
- **Monophonic voices.** Overlapping notes play legato; touching or separated notes re-articulate, with a minimum gate gap so envelopes retrigger.
- **Lookahead scheduling.** Every 25 ms the transport asks each pattern for the next ~120 ms of events and hands them to the outputs with exact timestamps.
