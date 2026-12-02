import type { Pitch, SeqEvent } from '../../core/events';
import { MonoLine, type MonoVoice } from '../monoLine';
import type { Sink } from '../sink';
import type { Correction } from '../../tuning/calibration';
import { BEND_CENTER, pitchToNoteBend, type NoteAndBend } from './microtune';
import type { MidiOut } from './midiOut';

export interface MidiMonoOptions {
  /** 1..16 */
  channel: number;
  /** Must match the receiver's pitch-bend range (semitones). */
  bendRange: number;
  /** Minimum gate-low time between re-articulated notes (ms). */
  retrigGapMs?: number;
  /**
   * Send a new note's pitch bend up to this long before its note-on (ms), but never before the
   * previous note's release. Gives receivers that smooth pitch bend time to settle in the gap.
   */
  bendLeadMs?: number;
}

/**
 * A monophonic voice on one MIDI channel, e.g. MIDI 1U synth 1 or the Mother-32.
 *
 * Pitches are microtuned with pitch bend: every note is sent as the nearest MIDI note, with a
 * pitch-bend message just before it for the remainder. Legato slides that stay on the same MIDI
 * note only send a new bend, so no new gate or trigger is produced.
 */
export class MidiMonoSink implements Sink, MonoVoice {
  private line: MonoLine;
  private held: number | null = null;
  /** Last bend sent; -1 = unknown, so the next note always sends one. */
  private sentBend = -1;
  private lastTime = 0;
  private lastRelease = -Infinity;
  private _channel: number;
  private _bendRange: number;
  /** See MidiMonoOptions.bendLeadMs (seconds here). */
  bendLead: number;
  /** Tracking correction for the instrument behind this channel (see tuning/calibration.ts). */
  correction: Correction | null = null;
  /** Set false to play uncorrected, e.g. while taking tuner readings. */
  correctionEnabled = true;

  constructor(
    private out: MidiOut,
    options: MidiMonoOptions,
  ) {
    this._channel = options.channel;
    this._bendRange = options.bendRange;
    this.bendLead = (options.bendLeadMs ?? 0) / 1000;
    this.line = new MonoLine(this, (options.retrigGapMs ?? 2) / 1000);
  }

  get channel(): number {
    return this._channel;
  }
  set channel(ch: number) {
    this._channel = ch;
    this.sentBend = -1;
  }

  get bendRange(): number {
    return this._bendRange;
  }
  set bendRange(semitones: number) {
    this._bendRange = semitones;
    this.sentBend = -1;
  }

  set retrigGapMs(ms: number) {
    this.line.retrigGap = ms / 1000;
  }

  // --- Sink ---

  handle(ev: SeqEvent): void {
    this.lastTime = Math.max(this.lastTime, ev.time);
    switch (ev.kind) {
      case 'note':
        this.line.note(ev.time, ev.duration, ev.pitch, ev.velocity);
        break;
      case 'control':
        this.sendControl(ev.time, ev.controller, ev.value, ev.hiRes);
        break;
      case 'pulse':
        this.out.send([0xf8], ev.time);
        break;
      case 'raw':
        this.out.send(ev.bytes, ev.time);
        break;
      case 'trigger':
        break; // abstract trigger lines reach hardware as pulses or controls, sent separately
    }
  }

  flush(until: number): void {
    this.line.flush(until);
  }

  stop(now: number): void {
    // MIDI already handed to the port can't be recalled, so release after the last scheduled event.
    this.line.stop(Math.max(now, this.lastTime));
  }

  // --- MonoVoice ---

  attack(time: number, pitch: Pitch, velocity: number): void {
    const { note, bend } = this.noteBendFor(pitch);
    this.sendBend(Math.min(time, Math.max(this.lastRelease, time - this.bendLead)), bend);
    this.out.send([0x90 | this.status, note, toVelocity(velocity)], time);
    this.held = note;
  }

  slide(time: number, pitch: Pitch, velocity: number): void {
    const { note, bend } = this.noteBendFor(pitch);
    this.sendBend(time, bend);
    if (note !== this.held) {
      // New note before releasing the old one: a mono receiver plays it legato.
      this.out.send([0x90 | this.status, note, toVelocity(velocity)], time);
      if (this.held !== null) this.out.send([0x80 | this.status, this.held, 0], time);
      this.held = note;
    }
  }

  release(time: number): void {
    if (this.held === null) return;
    this.out.send([0x80 | this.status, this.held, 0], time);
    this.held = null;
    this.lastRelease = time;
  }

  /** Whether a correction is currently being applied. */
  get calibrated(): boolean {
    return this.correction !== null && this.correctionEnabled;
  }

  /** The note and bend this voice will send for a pitch, calibration included. */
  noteBendFor(pitch: Pitch): NoteAndBend {
    const request = this.calibrated ? this.correction!(pitch) : pitch;
    return pitchToNoteBend(request, this._bendRange);
  }

  // --- direct control ---

  /** 0..1 → CC. With `hiRes`, a 14-bit value as MSB on `controller` and LSB on `controller + 32`. */
  sendControl(time: number, controller: number, value: number, hiRes = false): void {
    const v = Math.min(1, Math.max(0, value));
    if (hiRes) {
      const v14 = Math.round(v * 16383);
      this.out.send([0xb0 | this.status, controller, v14 >> 7], time);
      this.out.send([0xb0 | this.status, controller + 32, v14 & 0x7f], time);
    } else {
      this.out.send([0xb0 | this.status, controller, Math.round(v * 127)], time);
    }
  }

  /**
   * Tell the receiver its pitch-bend range: RPN 0 (CC101 = 0, CC100 = 0, CC6 = semitones), then the
   * "null" RPN so later CC6 messages can't change it by accident. Whole semitones only.
   * The Mother-32 accepts 0–12 (default 12). The MIDI 1U is set in the Intellijel Config app instead.
   */
  sendBendRange(time: number): void {
    const s = 0xb0 | this.status;
    const semitones = Math.max(0, Math.min(127, Math.round(this._bendRange)));
    for (const [cc, v] of [[101, 0], [100, 0], [6, semitones], [101, 127], [100, 127]]) {
      this.out.send([s, cc, v], time);
    }
    this.sentBend = -1;
  }

  /** All notes off and bend reset on this channel. */
  panic(time: number): void {
    this.out.send([0xb0 | this.status, 123, 0], time);
    this.out.send([0xe0 | this.status, BEND_CENTER & 0x7f, BEND_CENTER >> 7], time);
    this.sentBend = BEND_CENTER;
    this.held = null;
    this.line.reset();
  }

  private get status(): number {
    return (this._channel - 1) & 0x0f;
  }

  private sendBend(time: number, bend: number): void {
    if (bend === this.sentBend) return;
    this.out.send([0xe0 | this.status, bend & 0x7f, bend >> 7], time);
    this.sentBend = bend;
  }
}

/** 0..1 → 1..127 (velocity 0 would mean note-off). */
function toVelocity(v: number): number {
  return Math.min(127, Math.max(1, Math.round(v * 127)));
}
