# Intellijel MIDI 1U: notes for the lab

Source: the Intellijel MIDI 1U manual (v1.1, 2021, and the firmware 1.2 edition, 2023). Intellijel also lists a v1.2 manual dated 2026-01-06, which hasn't been read yet. Current firmware is 1.2.8.0.

## Connection

- The module has no MIDI jack of its own. It receives the Palette case's MIDI inputs: **USB** and **TRS type A**.
- The Palette's **MIDI OUT acts as a thru** for "MIDI data received at its MIDI IN jack". It's unclear whether USB data is included (test bench, test 8).
- Configure the module with the Intellijel Config app (Mac/Windows) over the same USB MIDI port. Close the app before running the lab, because the lab opens the port exclusively.

## Jacks (single mode, synth 1)

| Jack  | Default | Notes |
|-------|---------|-------|
| PITCH | 1V/oct, ±5 V | note 0 = −5 V, note 120 = +5 V, **plus pitch bend** |
| VEL   | 0–5 V velocity | |
| GATE  | high (5 V) while a note is held | |
| TRIG  | +5 V trigger on every note-on | length 5–100 ms (default 5) |
| MOD   | CC 1 (mod wheel) | reassignable; 0–5 V or ±5 V |
| CC    | CC 2 (breath) | reassignable; 0–5 V or ±5 V |
| CLK   | divided MIDI clock | /1 (= every tick), /3, /6, /12, /24, /48, /96 |
| RST   | trigger on MIDI reset, or Run gate | Run: high while clock is running |

MOD and CC can each be set to: Clock (Always / Running, division 1–192 on fw ≥ 1.2), Reset, Run, CC number (7-bit), CC number (HighRes, 14-bit), channel aftertouch, Pitch, Gate, Trigger or Velocity.

**Dual mode** keeps CLK and RST. MOD, CC and TRIG then become pitch, velocity and gate for a second voice on another channel. The CVx 1U expander adds 8 more fully assignable outputs.

## Per-voice settings (Config app)

- **Pitch Bend Range**: 1–24 semitones. It must match the lab's setting (test bench Setup).
- **Coarse Tuning**: ±24 semitones.
- **Note Priority**: Last / Highest / Lowest.
- **Trigger Length**: 5–100 ms.
- **Portamento** (fw ≥ 1.2): CC 65 = 127 on / 0 off, and CC 5 sets the time, 0 to about 1.1 s, with constant-time slew.

## Results so far (2026-12-01)

- The module's synth 1 was listening on **channel 10**, not 1. Find the channel with `tools/midi-ping.ps1`, then use LEARN to change it.
- On the MIDI 1U, tests 1–3 (pitch bend, 19-EDO walk, gate and trigger articulation) all behaved as expected.
- Mother-32: the default MIDI pitch-bend range is **±12 semitones**. Measured bends matched ±12, not the ±2 the page assumed. It can be set to 0–12 with RPN 0 (CC101 = 0, CC100 = 0, CC6 = semitones), which the test bench now sends. One odd reading needs a re-check: −51¢ from C sounded as F, where ±12 predicts D.

- Mother-32 at ±2 (sent via RPN): pitch bend is accurate.
- Mother-32: slides into every note (Glide knob fully CCW, even at 12 divisions) went away after a **power cycle**. The cause is probably glide state left over from MIDI portamento (CC 65/CC 5) or a sequencer started by MIDI Start/clock. The Mother-32 receives every message sent to the port, including the clock and Start messages from tests 5, 6 and 9.
- Mother-32 tracking: about +9 to +11¢ per octave sharp going up, and −8 to −9¢ per octave flat going down. It affects all notes, not only microtonal ones. The **Calibration** card on the test bench corrects it in software. The Mother-32 also plays MIDI notes 121–127 the same as 109–115.

## Not in the manual: to measure (test bench)

- [ ] DAC resolution, i.e. how finely pitch bend can actually move PITCH (test 1)
- [x] Accuracy of a 19-EDO walk against a tuner (test 2)
- [x] Articulation of detached, back-to-back and overlapping notes (test 3)
- [x] With overlapping (legato) notes, **GATE stays high through the phrase while TRIG fires on every note**, confirmed 2026-12-02. One note stream therefore gives two rhythmic layers: phrases on GATE, attacks on TRIG.
- [x] Mother-32 **remembers the bend range set via RPN (±2) after a power cycle**. Confirmed 2026-12-02.
- Mother-32 calibration readings, 2026-12-02 (warm, C4 tuned to 0 with the Frequency knob), uncorrected tuner deviation in cents:
  C1 −32 · C2 −20 · C3 −11 · C4 0 · C5 +2 · C6 +15 · C7 +23 · C8 +35. That is about 10¢ per octave, with a flat spot between C4 and C5.
- [ ] Mother-32: how fine are its bend steps? (optional: sweep test 1 in 1¢ steps)
- [x] Portamento (CC 65 on) **glides in every case**: detached notes, legato notes, and bend-only changes. It slews the whole PITCH output. Confirmed 2026-12-02. For glide on chosen notes only, the sequencer can switch CC 65 on and off per note.
- [x] CLK at /1 **passes irregular ticks through 1:1** and stays silent in the pauses, in both Clock Mode Running and Always. Confirmed 2026-12-02. CLK can therefore carry a free rhythm line driven by MIDI clock bytes. Running mode is the safer choice, because the manual says Always keeps clocking after a MIDI Stop.
- [x] In Reset mode, **RST fires on Start and on System Reset**. It doesn't fire on Continue, Stop or Song Position. Confirmed 2026-12-02. Start could serve as a fourth trigger line, but the Mother-32 also receives Start (and its sequencer may start), and System Reset resets every device on the line. Prefer MOD/CC for extra lines.
- [x] Timing (test 9, 16 s at 8 notes/s with CLK ticks, tab hidden part of the time): **late events 0**, longest scheduler gap 39.5 ms against a 120 ms lookahead. Confirmed 2026-12-02.
- [x] MOD/CC follow CC values and work as gates (0/127). The 7-bit ramp is stepped. **HighRes = MSB on CC n plus LSB on CC n+32, and it is smooth**. Confirmed 2026-12-02 (test 7).
- [x] USB MIDI does reach the Mother-32 through the Palette's MIDI OUT (thru). Confirmed 2026-12-01 (tests 1–2 on the Mother-32).
- [x] Mother-32 pitch-bend range: the default is ±12. Set it to ±2 via RPN. Confirmed 2026-12-01.
