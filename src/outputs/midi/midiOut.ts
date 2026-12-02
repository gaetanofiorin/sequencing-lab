/** Where MIDI bytes go. `time` is absolute, in seconds on the performance clock (core/clock.ts). */
export interface MidiOut {
  send(bytes: number[], time: number): void;
}

/** A Web MIDI output port. */
export class WebMidiOut implements MidiOut {
  /** Added to every timestamp: use to line hardware up with the internal synth. */
  latencyMs = 0;
  /** Observer for every message sent (used by the MIDI monitor). */
  onSend?: (bytes: number[], time: number) => void;

  constructor(readonly port: MIDIOutput) {}

  get name(): string {
    return this.port.name ?? this.port.id;
  }

  send(bytes: number[], time: number): void {
    this.port.send(bytes, time * 1000 + this.latencyMs);
    this.onSend?.(bytes, time);
  }
}

export async function requestMidi(): Promise<MIDIAccess> {
  if (!('requestMIDIAccess' in navigator)) {
    throw new Error('This browser has no Web MIDI support. Use Chrome or Edge.');
  }
  return navigator.requestMIDIAccess({ sysex: false });
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** 60 → "C4" (middle C = C4; Intellijel's manual calls the same note C3). */
export function noteName(n: number): string {
  return `${NOTE_NAMES[n % 12]}${Math.floor(n / 12) - 1}`;
}

const SYSTEM_NAMES: Record<number, string> = {
  0xf2: 'Song Position',
  0xf8: 'Clock',
  0xfa: 'Start',
  0xfb: 'Continue',
  0xfc: 'Stop',
  0xff: 'System Reset',
};

/** Human-readable description of a MIDI message. */
export function describeMidi(bytes: number[]): string {
  const [status, d1 = 0, d2 = 0] = bytes;
  if (status >= 0xf0) return SYSTEM_NAMES[status] ?? `System ${status.toString(16)}`;
  const ch = `ch${(status & 0x0f) + 1}`;
  switch (status & 0xf0) {
    case 0x80:
      return `${ch} Note Off ${d1} (${noteName(d1)})`;
    case 0x90:
      return d2 === 0
        ? `${ch} Note Off ${d1} (${noteName(d1)})`
        : `${ch} Note On  ${d1} (${noteName(d1)}) vel ${d2}`;
    case 0xb0:
      return `${ch} CC ${d1} = ${d2}`;
    case 0xe0: {
      const bend = (d1 | (d2 << 7)) - 8192;
      return `${ch} Pitch Bend ${bend >= 0 ? '+' : ''}${bend}`;
    }
    default:
      return bytes.map((b) => b.toString(16).padStart(2, '0')).join(' ');
  }
}
