/**
 * The rig: MIDI port, the two hardware voices (MIDI 1U synth 1, Mother-32) and the internal synth,
 * configured from the settings and calibration saved by the hardware test bench (same browser,
 * same site). Pages other than the test bench use this instead of their own setup.
 */
import { now } from '../core/clock';
import { MidiMonoSink } from '../outputs/midi/midiMonoSink';
import { WebMidiOut, requestMidi } from '../outputs/midi/midiOut';
import { MonoSynth } from '../outputs/synth/monoSynth';
import { makeCorrection, type CalibrationPoint } from '../tuning/calibration';

const BENCH_KEY = 'sequencing-lab.test-bench';
const CAL_KEY = 'sequencing-lab.calibration';

interface BenchSettings {
  uChannel: number;
  uBend: number;
  mChannel: number;
  mBend: number;
  mRpn: boolean;
  mBendLead: number;
  retrigGap: number;
  midiLatency: number;
  volume: number;
  cutoff: number;
  resonance: number;
  synthLatency: number;
  calApply: boolean;
  portName: string;
}

function readJson(key: string): Record<string, unknown> {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '{}');
  } catch {
    return {};
  }
}

export function benchSettings(): BenchSettings {
  const s = readJson(BENCH_KEY);
  const num = (k: string, d: number) => {
    const v = parseFloat(String(s[k]));
    return Number.isFinite(v) ? v : d;
  };
  return {
    uChannel: num('u-channel', 1),
    uBend: num('u-bend', 2),
    mChannel: num('m-channel', 2),
    mBend: num('m-bend', 2),
    mRpn: s['m-rpn'] !== false,
    mBendLead: num('m-bendlead', 0),
    retrigGap: num('retrig-gap', 2),
    midiLatency: num('midi-latency', 0),
    volume: num('volume', 0.5),
    cutoff: num('cutoff', 500),
    resonance: num('resonance', 5),
    synthLatency: num('synth-latency', 0),
    calApply: s['cal-apply'] !== false,
    portName: typeof s.portName === 'string' ? s.portName : '',
  };
}

function calibrationFor(device: 'u' | 'm'): CalibrationPoint[] {
  const readings = (readJson(CAL_KEY)[device] ?? {}) as Record<string, number>;
  return Object.entries(readings).map(([n, cents]) => ({ note: Number(n), cents }));
}

export class Rig {
  access: MIDIAccess | null = null;
  out: WebMidiOut | null = null;
  midi1u: MidiMonoSink | null = null;
  mother32: MidiMonoSink | null = null;
  synth: MonoSynth | null = null;
  /** Called when ports appear/disappear or the open port changes. */
  onChange?: () => void;

  /** Ask for MIDI access and open the port used last time (or one that looks like the MIDI 1U). */
  async connect(): Promise<void> {
    this.access = await requestMidi();
    this.access.onstatechange = () => this.onChange?.();
    const outputs = this.outputs();
    const saved = benchSettings().portName;
    const pick =
      outputs.find((o) => o.name === saved) ?? outputs.find((o) => /intellijel|palette|midi 1u/i.test(o.name ?? ''));
    if (pick) await this.openPort(pick.id);
    else this.onChange?.();
  }

  outputs(): MIDIOutput[] {
    return this.access ? [...this.access.outputs.values()] : [];
  }

  async openPort(id: string): Promise<void> {
    if (this.out) await this.out.port.close().catch(() => {});
    this.out = this.midi1u = this.mother32 = null;
    const port = id ? this.access?.outputs.get(id) : undefined;
    if (port) {
      await port.open();
      const s = benchSettings();
      this.out = new WebMidiOut(port);
      this.out.latencyMs = s.midiLatency;
      this.midi1u = new MidiMonoSink(this.out, { channel: s.uChannel, bendRange: s.uBend, retrigGapMs: s.retrigGap });
      this.mother32 = new MidiMonoSink(this.out, {
        channel: s.mChannel,
        bendRange: s.mBend,
        retrigGapMs: s.retrigGap,
        bendLeadMs: s.mBendLead,
      });
      if (s.calApply) {
        this.midi1u.correction = makeCorrection(calibrationFor('u'));
        this.mother32.correction = makeCorrection(calibrationFor('m'));
      }
      if (s.mRpn) this.mother32.sendBendRange(now());
    }
    this.onChange?.();
  }

  /** Start the internal synth (needs a user gesture the first time). */
  async ensureAudio(): Promise<MonoSynth> {
    if (!this.synth) {
      const s = benchSettings();
      this.synth = new MonoSynth();
      this.synth.setVolume(s.volume);
      this.synth.setFilter(s.cutoff, s.resonance);
      this.synth.latencyMs = s.synthLatency;
      this.synth.ctx.onstatechange = () => this.onChange?.();
    }
    if (this.synth.ctx.state !== 'running') await this.synth.resume().catch(() => {});
    this.onChange?.();
    return this.synth;
  }

  get audioRunning(): boolean {
    return this.synth?.ctx.state === 'running';
  }

  /** All notes off everywhere. */
  panic(): void {
    const t = now();
    if (this.out) {
      for (let ch = 0; ch < 16; ch++) {
        this.out.send([0xb0 | ch, 120, 0], t);
        this.out.send([0xb0 | ch, 123, 0], t);
      }
    }
    this.midi1u?.panic(t);
    this.mother32?.panic(t);
    this.synth?.stop();
  }
}
