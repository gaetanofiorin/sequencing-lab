/**
 * Hardware test bench: one page of checks for the MIDI 1U, the Mother-32 and the internal synth.
 * Every test plays through the same Transport → Sink path the lab itself will use.
 */
import { now } from '../core/clock';
import { control, note, pitchToHz, pulse, type Pitch, type SeqEvent } from '../core/events';
import { eventList, extent } from '../core/pattern';
import { Transport } from '../core/transport';
import { BEND_CENTER, pitchToNoteBend, type NoteAndBend } from '../outputs/midi/microtune';
import { MidiMonoSink } from '../outputs/midi/midiMonoSink';
import { WebMidiOut, describeMidi, noteName, requestMidi } from '../outputs/midi/midiOut';
import type { MonoVoice } from '../outputs/monoLine';
import type { Sink } from '../outputs/sink';
import { MonoSynth } from '../outputs/synth/monoSynth';
import { makeCorrection, type CalibrationPoint } from '../tuning/calibration';
import { scalaTuning } from '../tuning/scala';
import { edo, type Tuning } from '../tuning/tuning';

type Voice = Sink & MonoVoice;

// ───────────────────────── DOM helpers ─────────────────────────

const $ = <T extends HTMLElement = HTMLElement>(id: string) => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el as T;
};
const input = (id: string) => $<HTMLInputElement>(id);
const num = (id: string) => parseFloat(input(id).value);
const checked = (id: string) => input(id).checked;
const selected = (id: string) => $<HTMLSelectElement>(id).value;

function on(id: string, event: string, handler: (e: Event) => void): void {
  $(id).addEventListener(event, handler);
}

let messageTimer = 0;
function message(text: string): void {
  const el = $('message');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(messageTimer);
  messageTimer = window.setTimeout(() => (el.hidden = true), 6000);
}

function pill(id: string, text: string, state: '' | 'ok' | 'bad' | 'live' = ''): void {
  const el = $(id);
  el.textContent = text;
  el.className = `pill ${state}`;
}

// ───────────────────────── settings persistence ─────────────────────────

const STORE_KEY = 'sequencing-lab.test-bench';
const saved: Record<string, string | boolean> = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}');

function persist(): void {
  for (const el of document.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-persist]')) {
    saved[el.id] = el instanceof HTMLInputElement && el.type === 'checkbox' ? el.checked : el.value;
  }
  localStorage.setItem(STORE_KEY, JSON.stringify(saved));
}

for (const el of document.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-persist]')) {
  const value = saved[el.id];
  if (value !== undefined) {
    if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = Boolean(value);
    else el.value = String(value);
  }
  el.addEventListener('change', persist);
}

// ───────────────────────── outputs ─────────────────────────

const transport = new Transport();
let midiAccess: MIDIAccess | null = null;
let midiOut: WebMidiOut | null = null;
let midi1u: MidiMonoSink | null = null;
let mother32: MidiMonoSink | null = null;
let synth: MonoSynth | null = null;

/** The hardware voice the tests are aimed at. */
function targetVoice(): MidiMonoSink | null {
  const t = selected('target');
  return t === 'u' ? midi1u : t === 'm' ? mother32 : null;
}

/** Everything a test should play on: the target, plus the internal synth when monitoring. */
function activeVoices(): Voice[] {
  const voices: Voice[] = [];
  const target = targetVoice();
  if (target) voices.push(target);
  if (synth && checked('monitor')) voices.push(synth);
  if (voices.length === 0) message('Nothing to play on: connect MIDI and pick a target, or start the internal synth.');
  return voices;
}

function applyMidiSettings(): void {
  if (midiOut) midiOut.latencyMs = num('midi-latency');
  const gap = num('retrig-gap');
  if (midi1u) {
    midi1u.channel = num('u-channel');
    midi1u.bendRange = num('u-bend');
    midi1u.retrigGapMs = gap;
  }
  if (mother32) {
    mother32.channel = num('m-channel');
    mother32.bendRange = num('m-bend');
    mother32.retrigGapMs = gap;
    mother32.bendLead = Math.max(0, num('m-bendlead')) / 1000;
  }
  updateRefInfo();
  renderWalkTable();
}

function applySynthSettings(): void {
  if (!synth) return;
  synth.setVolume(num('volume'));
  synth.setFilter(num('cutoff'), num('resonance'));
  synth.latencyMs = num('synth-latency');
}

for (const id of ['midi-latency', 'u-channel', 'u-bend', 'm-channel', 'm-bend', 'm-bendlead', 'retrig-gap', 'target']) {
  on(id, 'change', applyMidiSettings);
}

/** The Mother-32 defaults to ±12 semitones of bend; tell it the range we assume. */
function sendMother32BendRange(force = false): void {
  if (!mother32 || !(force || checked('m-rpn'))) return;
  mother32.sendBendRange(now());
}
for (const id of ['m-channel', 'm-bend', 'm-rpn']) on(id, 'change', () => sendMother32BendRange());
on('m-rpn-send', 'click', () => {
  if (!mother32) return message('Connect a MIDI port first.');
  sendMother32BendRange(true);
});
for (const id of ['volume', 'cutoff', 'resonance', 'synth-latency']) on(id, 'input', applySynthSettings);

// MIDI connection

on('connect', 'click', async () => {
  try {
    midiAccess = await requestMidi();
  } catch (err) {
    pill('midi-status', 'MIDI: unavailable', 'bad');
    message(err instanceof Error ? err.message : String(err));
    return;
  }
  midiAccess.onstatechange = () => refreshPorts();
  refreshPorts();
});

function refreshPorts(): void {
  if (!midiAccess) return;
  const select = $<HTMLSelectElement>('port');
  const outputs = [...midiAccess.outputs.values()];
  const current = midiOut && outputs.some((o) => o.id === midiOut!.port.id) ? midiOut.port.id : '';
  select.replaceChildren(new Option('— none —', ''), ...outputs.map((o) => new Option(o.name ?? o.id, o.id)));
  const wanted =
    current ||
    outputs.find((o) => o.name === saved.portName)?.id ||
    outputs.find((o) => /intellijel|palette|midi 1u/i.test(o.name ?? ''))?.id ||
    '';
  select.value = wanted;
  if (wanted !== (midiOut?.port.id ?? '')) void openPort(wanted);
  if (outputs.length === 0) pill('midi-status', 'MIDI: no outputs found', 'bad');
}

on('port', 'change', () => void openPort(selected('port')));

async function openPort(id: string): Promise<void> {
  stopAll();
  if (midiOut) await midiOut.port.close().catch(() => {});
  midiOut = midi1u = mother32 = null;
  const port = id ? midiAccess?.outputs.get(id) : undefined;
  if (!port) {
    pill('midi-status', midiAccess ? 'MIDI: no port selected' : 'MIDI: not connected');
    return;
  }
  try {
    await port.open();
  } catch {
    pill('midi-status', `MIDI: could not open ${port.name}`, 'bad');
    message(`Could not open "${port.name}". Is another program (e.g. Intellijel Config) using it?`);
    return;
  }
  midiOut = new WebMidiOut(port);
  midiOut.onSend = logMidi;
  midi1u = new MidiMonoSink(midiOut, { channel: num('u-channel'), bendRange: num('u-bend') });
  mother32 = new MidiMonoSink(midiOut, { channel: num('m-channel'), bendRange: num('m-bend') });
  applyMidiSettings();
  applyCalibration();
  sendMother32BendRange();
  saved.portName = port.name ?? '';
  persist();
  pill('midi-status', `MIDI: ${port.name}`, 'ok');
}

// Internal synth

/**
 * Browsers only allow sound after a user gesture, once per page load. Start the synth on the
 * first click or key press anywhere, so it is ready whenever a test wants to use it.
 */
async function ensureAudio(): Promise<void> {
  if (!synth) {
    synth = new MonoSynth();
    synth.ctx.onstatechange = () => updateAudioStatus();
    applySynthSettings();
  }
  if (synth.ctx.state !== 'running') await synth.resume().catch(() => {});
  updateAudioStatus();
}

function updateAudioStatus(): void {
  if (!synth) return;
  const running = synth.ctx.state === 'running';
  const latency = Math.round((synth.ctx.outputLatency || synth.ctx.baseLatency) * 1000);
  if (running) pill('audio-status', `Synth: on (${latency} ms output latency)`, 'ok');
  else pill('audio-status', 'Synth: blocked by the browser, click Start audio', 'bad');
  $('audio').textContent = running ? 'Test sound' : 'Start audio';
}

/** Start audio if needed, then beep, so the button always gives an audible answer. */
on('audio', 'click', async () => {
  await ensureAudio();
  if (synth?.ctx.state === 'running') synth.testTone();
});

// Live diagnostics: engine state, output latency, clock mapping and output level.
setInterval(() => {
  if (!synth) return;
  const ctx = synth.ctx;
  const rms = synth.level();
  const db = rms > 1e-5 ? `${(20 * Math.log10(rms)).toFixed(0)} dB` : 'silent';
  const skew = synth.clockSkewMs();
  $('synth-diag').textContent =
    `engine ${ctx.state} · ${ctx.sampleRate} Hz · output latency ${Math.round((ctx.outputLatency || ctx.baseLatency) * 1000)} ms` +
    ` · clock ${skew === null ? 'simple' : `${skew.toFixed(0)} ms`} · level ${db}`;
}, 200);
for (const type of ['pointerdown', 'keydown']) {
  document.addEventListener(type, () => void ensureAudio(), { capture: true, once: true });
}

// ───────────────────────── transport ─────────────────────────

let cueTimers: number[] = [];
let onStopExtra: (() => void) | null = null;

/** Run `fn` when transport time `t` is actually reached (for UI highlighting). */
function cue(t: number, fn: () => void): void {
  cueTimers.push(window.setTimeout(fn, (transport.origin + t - now()) * 1000));
}

function play(label: string, events: SeqEvent[], options: { loop?: number; voices?: Voice[] } = {}): boolean {
  stopAll();
  const voices = options.voices ?? activeVoices();
  if (voices.length === 0) return false;
  const length = options.loop ? Infinity : extent(events) + 0.1;
  transport.play([{ pattern: eventList(events, options.loop), sinks: voices }], length);
  pill('transport-status', `Playing: ${label}`, 'live');
  return true;
}

transport.onStop = () => {
  cueTimers.forEach(clearTimeout);
  cueTimers = [];
  onStopExtra?.();
  onStopExtra = null;
  transport.onEvent = undefined;
  document.querySelectorAll('tr.current').forEach((tr) => tr.classList.remove('current'));
  for (const id of ['art-now', 'porta-now']) $(id).textContent = '';
  pill('transport-status', 'Stopped');
  updateTimingStats();
};

function stopAll(): void {
  transport.stop();
  releaseHold();
}

function panic(): void {
  stopAll();
  const t = now();
  if (midiOut) {
    for (let ch = 0; ch < 16; ch++) {
      midiOut.send([0xb0 | ch, 120, 0], t); // all sound off
      midiOut.send([0xb0 | ch, 123, 0], t); // all notes off
    }
  }
  midi1u?.panic(t);
  mother32?.panic(t);
  synth?.stop();
}

on('stop', 'click', stopAll);
on('panic', 'click', panic);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') stopAll();
});

setInterval(() => {
  if (transport.running) updateTimingStats();
}, 250);

// ───────────────────────── 1 · reference tone ─────────────────────────

/** A sustained note started from a button (test 1, calibration). One at a time. */
interface Hold {
  voices: Voice[];
  button: HTMLElement;
  label: string;
  after?: () => void;
}
let held: Hold | null = null;

function startHold(
  button: HTMLElement,
  voices: Voice[],
  pitch: Pitch,
  options: { activeLabel?: string; before?: () => void; after?: () => void } = {},
): void {
  stopAll();
  options.before?.();
  const t = now() + 0.01;
  for (const v of voices) v.attack(t, pitch, 0.8);
  held = { voices, button, label: button.textContent ?? '', after: options.after };
  button.textContent = options.activeLabel ?? 'Stop';
  button.classList.add('active');
}

function releaseHold(): void {
  if (!held) return;
  const t = now();
  for (const v of held.voices) v.release(t);
  held.after?.();
  held.button.textContent = held.label;
  held.button.classList.remove('active');
  held = null;
}

/** What the target voice will send for a pitch (calibration included), for display. */
function sendPlan(p: Pitch): NoteAndBend & { range: number; calibrated: boolean } {
  const voice = targetVoice();
  if (voice) return { ...voice.noteBendFor(p), range: voice.bendRange, calibrated: voice.calibrated };
  const range = num('u-bend');
  return { ...pitchToNoteBend(p, range), range, calibrated: false };
}

const refPitch = () => num('ref-note') + num('ref-cents') / 100;

function updateRefInfo(): void {
  const p = refPitch();
  const { note: n, bend, range, calibrated } = sendPlan(p);
  const b = bend - BEND_CENTER;
  $('ref-cents-out').textContent = `${num('ref-cents') > 0 ? '+' : ''}${num('ref-cents')}`;
  $('ref-info').textContent =
    `${pitchToHz(p).toFixed(2)} Hz  ·  sends note ${n} (${noteName(n)}) + bend ${b >= 0 ? '+' : ''}${b} of ±8192 (range ±${range})` +
    (calibrated ? '  ·  calibrated' : '');
}

on('ref-hold', 'click', () => {
  const button = $('ref-hold');
  if (held?.button === button) return releaseHold();
  const voices = activeVoices();
  if (voices.length === 0) return;
  startHold(button, voices, refPitch(), { activeLabel: 'Release' });
});

function retuneHeld(): void {
  updateRefInfo();
  if (held?.button !== $('ref-hold')) return;
  const t = now() + 0.005;
  for (const v of held.voices) v.slide(t, refPitch(), 0.8);
}
on('ref-cents', 'input', retuneHeld);
on('ref-note', 'input', retuneHeld);

// ───────────────────────── calibration ─────────────────────────

type Device = 'u' | 'm';
const DEVICE_NAMES: Record<Device, string> = { u: 'MIDI 1U · synth 1', m: 'Mother-32' };
const CAL_NOTES = [24, 36, 48, 60, 72, 84, 96, 108];
const CAL_KEY = 'sequencing-lab.calibration';
/** device → MIDI note → tuner reading in cents */
const calStore: Partial<Record<Device, Record<string, number>>> = JSON.parse(localStorage.getItem(CAL_KEY) ?? '{}');

function calDevice(): Device | null {
  const t = selected('target');
  return t === 'u' || t === 'm' ? t : null;
}

function calPoints(device: Device): CalibrationPoint[] {
  return Object.entries(calStore[device] ?? {}).map(([n, cents]) => ({ note: Number(n), cents }));
}

function applyCalibration(): void {
  const sinks: [Device, MidiMonoSink | null][] = [
    ['u', midi1u],
    ['m', mother32],
  ];
  for (const [device, sink] of sinks) {
    if (sink) sink.correction = checked('cal-apply') ? makeCorrection(calPoints(device)) : null;
  }
  updateRefInfo();
  renderWalkTable();
  renderCalCorrections();
}

function renderCalTable(): void {
  const device = calDevice();
  $('cal-device').textContent = device
    ? `Calibrating: ${DEVICE_NAMES[device]}`
    : 'Pick MIDI 1U or Mother-32 as the target in Setup to calibrate it.';
  const table = $('cal-table');
  if (!device) {
    table.innerHTML = '';
    return;
  }
  const readings = calStore[device] ?? {};
  table.innerHTML =
    '<tr><th>note</th><th></th><th>tuner reading (¢)</th><th>correction</th><th></th></tr>' +
    CAL_NOTES.map(
      (n) => `<tr data-note="${n}"><td>${noteName(n)} · ${n}</td>
        <td><button data-cal="play" title="Plays the note uncorrected, for reading the tuner">Play</button></td>
        <td><input type="number" step="1" value="${readings[n] ?? ''}" placeholder="—" /></td>
        <td class="cal-corr"></td>
        <td><button data-cal="check" title="Plays the note with the correction applied">Check</button></td></tr>`,
    ).join('');
  renderCalCorrections();
}

/** Show how far each reference note is moved by the current correction. */
function renderCalCorrections(): void {
  const sink = targetVoice();
  for (const row of document.querySelectorAll<HTMLTableRowElement>('#cal-table tr[data-note]')) {
    const n = Number(row.dataset.note);
    const cents = sink?.calibrated ? (sink.correction!(n) - n) * 100 : 0;
    row.querySelector('.cal-corr')!.textContent = Math.abs(cents) < 0.05 ? '' : `${cents > 0 ? '+' : ''}${cents.toFixed(1)}¢`;
  }
}

on('cal-table', 'click', (e) => {
  const button = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-cal]');
  if (!button) return;
  if (held?.button === button) return releaseHold();
  const sink = targetVoice();
  if (!sink) return message('Connect MIDI and pick MIDI 1U or Mother-32 as the target first.');
  const n = Number(button.closest('tr')!.dataset.note);
  if (button.dataset.cal === 'play') {
    startHold(button, [sink], n, {
      before: () => (sink.correctionEnabled = false),
      after: () => (sink.correctionEnabled = true),
    });
  } else {
    if (!sink.calibrated) message('No calibration applied yet, so Check plays the note uncorrected.');
    startHold(button, [sink], n);
  }
});

on('cal-table', 'change', (e) => {
  const field = e.target as HTMLInputElement;
  const device = calDevice();
  if (field.tagName !== 'INPUT' || !device) return;
  const n = field.closest('tr')!.dataset.note!;
  const cents = parseFloat(field.value);
  const readings = (calStore[device] ??= {});
  if (Number.isFinite(cents)) readings[n] = cents;
  else delete readings[n];
  localStorage.setItem(CAL_KEY, JSON.stringify(calStore));
  applyCalibration();
});

on('cal-clear', 'click', () => {
  const device = calDevice();
  if (!device) return;
  delete calStore[device];
  localStorage.setItem(CAL_KEY, JSON.stringify(calStore));
  renderCalTable();
  applyCalibration();
});

on('cal-apply', 'change', applyCalibration);
on('target', 'change', renderCalTable);

// ───────────────────────── 2 · tuning walk ─────────────────────────

let scalaText: string | null = null;
let scalaName = '';

function currentTuning(): Tuning {
  const ref = num('walk-ref');
  return scalaText ? scalaTuning(scalaText, ref, scalaName) : edo(Math.max(1, Math.round(num('walk-edo'))), ref);
}

function walkDegrees(t: Tuning): number[] {
  const up = Array.from({ length: t.size + 1 }, (_, i) => i);
  return selected('walk-dir') === 'updown' ? [...up, ...up.slice(0, -1).reverse()] : up;
}

function renderWalkTable(): void {
  let tuning: Tuning;
  try {
    tuning = currentTuning();
  } catch (err) {
    $('walk-name').textContent = `Scale error: ${err instanceof Error ? err.message : err}`;
    return;
  }
  const ref = tuning.pitch(0);
  $('walk-name').textContent =
    `${tuning.name}  ·  ${tuning.size} steps per ${tuning.period.toFixed(2)}¢ period` +
    (sendPlan(ref).calibrated ? '  ·  notes and bends include calibration' : '');
  const rows = Array.from({ length: tuning.size + 1 }, (_, d) => {
    const p = tuning.pitch(d);
    const { note: n, bend, errorCents } = sendPlan(p);
    const b = bend - BEND_CENTER;
    return `<tr data-degree="${d}"><td>${d}</td><td>${((p - ref) * 100).toFixed(2)}</td><td>${pitchToHz(p).toFixed(2)}</td>
      <td>${n} ${noteName(n)}</td><td>${b >= 0 ? '+' : ''}${b}</td><td>${p >= 0 && p <= 127 ? '' : 'out of MIDI range'}${Math.abs(errorCents) > 1 ? ` err ${errorCents.toFixed(1)}¢` : ''}</td></tr>`;
  });
  $('walk-table').innerHTML =
    '<tr><th>degree</th><th>cents</th><th>Hz</th><th>MIDI note</th><th>bend</th><th></th></tr>' + rows.join('');
}

for (const id of ['walk-edo', 'walk-ref', 'walk-dir']) on(id, 'input', renderWalkTable);

on('walk-scl', 'change', async () => {
  const file = input('walk-scl').files?.[0];
  if (!file) return;
  const text = await file.text();
  try {
    scalaTuning(text);
  } catch (err) {
    message(`${file.name}: ${err instanceof Error ? err.message : err}`);
    return;
  }
  scalaText = text;
  scalaName = file.name;
  $('walk-scl-clear').hidden = false;
  renderWalkTable();
});

on('walk-scl-clear', 'click', () => {
  scalaText = null;
  input('walk-scl').value = '';
  $('walk-scl-clear').hidden = true;
  renderWalkTable();
});

on('walk-play', 'click', () => {
  const tuning = currentTuning();
  const len = Math.max(0.1, num('walk-len'));
  const degrees = walkDegrees(tuning);
  const events = degrees.map((d, i) => note(i * len, len * 0.9, tuning.pitch(d)));
  if (!play(`tuning walk (${tuning.name})`, events)) return;
  degrees.forEach((d, i) =>
    cue(i * len, () => {
      document.querySelectorAll('#walk-table tr.current').forEach((tr) => tr.classList.remove('current'));
      const row = document.querySelector<HTMLTableRowElement>(`#walk-table tr[data-degree="${d}"]`);
      row?.classList.add('current');
      row?.scrollIntoView({ block: 'nearest' });
    }),
  );
});

// ───────────────────────── 3 · articulation ─────────────────────────

on('art-play', 'click', () => {
  const step = Math.max(0.05, num('art-step'));
  const pitches = [60, 63, 65, 67];
  const groups: [string, number][] = [
    ['detached', 0.5],
    ['adjacent', 1],
    ['overlapping', 1.3],
  ];
  const events: SeqEvent[] = [];
  const labels: [number, string][] = [];
  let t = 0;
  for (const [label, factor] of groups) {
    labels.push([t, label]);
    for (const p of pitches) {
      events.push(note(t, step * factor, p));
      t += step;
    }
    t += step; // rest between groups
  }
  const loop = t;
  if (!play('articulation', events, { loop })) return;
  // label the current group as it plays
  transport.onEvent = (ev) => {
    if (ev.kind !== 'note') return;
    const local = (ev.time - transport.origin) % loop;
    const group = labels.find(([start], i) => local >= start - 1e-6 && (i === labels.length - 1 || local < labels[i + 1][0]));
    if (group) cueAbs(ev.time, () => ($('art-now').textContent = `now: ${group[1]}`));
  };
});

function cueAbs(time: number, fn: () => void): void {
  cueTimers.push(window.setTimeout(fn, (time - now()) * 1000));
}

// ───────────────────────── 4 · portamento ─────────────────────────

function sendNow(fn: (voice: MidiMonoSink, t: number) => void): void {
  const voice = targetVoice();
  if (!voice) return message('Portamento and CC tests need a MIDI target.');
  fn(voice, now());
}

on('porta-on', 'click', () => sendNow((v, t) => v.sendControl(t, 65, 1)));
on('porta-off', 'click', () => sendNow((v, t) => v.sendControl(t, 65, 0)));
on('porta-time', 'input', () => {
  $('porta-time-out').textContent = input('porta-time').value;
  sendNow((v, t) => v.sendControl(t, 5, num('porta-time') / 127));
});

on('porta-play', 'click', () => {
  const s = 0.45;
  const events = [
    // detached
    note(0 * s, s * 0.6, 60),
    note(1 * s, s * 0.6, 67),
    // legato (overlapping), different MIDI notes
    note(3 * s, s * 1.2, 60),
    note(4 * s, s * 1.2, 67),
    note(5 * s, s * 0.8, 60),
    // legato within one MIDI note: only the bend changes
    note(7 * s, s * 1.2, 60),
    note(8 * s, s * 1.2, 60.4),
    note(9 * s, s * 0.8, 59.6),
  ];
  const labels: [number, string][] = [
    [0, 'detached'],
    [3 * s, 'legato, new notes'],
    [7 * s, 'legato, bend only'],
  ];
  const loop = 11 * s;
  if (!play('portamento phrase', events, { loop })) return;
  transport.onEvent = (ev) => {
    if (ev.kind !== 'note') return;
    const local = (ev.time - transport.origin) % loop;
    const label = [...labels].reverse().find(([start]) => local >= start - 1e-6);
    if (label) cueAbs(ev.time, () => ($('porta-now').textContent = `now: ${label[1]}`));
  };
});

// ───────────────────────── 5 · CLK trigger line ─────────────────────────

function clockRhythm(kind: string): { times: number[]; loop: number } {
  if (kind === 'random') {
    const times: number[] = [];
    let t = 0;
    for (let i = 0; i < 24; i++) {
      times.push(t);
      t += Math.min(0.6, 0.04 - Math.log(1 - Math.random()) * 0.15);
    }
    return { times, loop: t };
  }
  if (kind === 'euclid') {
    const [k, n, step] = [5, 13, 0.12];
    const times = Array.from({ length: n }, (_, i) => i).filter((i) => (i * k) % n < k).map((i) => i * step);
    return { times, loop: n * step };
  }
  // accelerando then ritardando, with a long pause at the end
  const intervals = Array.from({ length: 16 }, (_, i) => 0.4 * Math.pow(0.1, i / 15));
  const all = [...intervals, ...intervals.slice().reverse()];
  const times: number[] = [];
  let t = 0;
  for (const dt of all) {
    times.push(t);
    t += dt;
  }
  return { times, loop: t + 1.2 };
}

on('clk-play', 'click', () => {
  stopAll(); // first, so a previous run's Stop can't land after this Start
  const { times, loop } = clockRhythm(selected('clk-pattern'));
  const startStop = checked('clk-startstop');
  if (startStop && midiOut) midiOut.send([0xfa], now());
  if (!play('CLK rhythm', times.map(pulse), { loop })) return;
  if (startStop && midiOut) {
    const out = midiOut;
    onStopExtra = () => out.send([0xfc], now() + transport.lookahead);
  }
});

// ───────────────────────── 6 · system messages ─────────────────────────

for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-sys]')) {
  button.addEventListener('click', () => {
    if (!midiOut) return message('Connect a MIDI port first.');
    midiOut.send(button.dataset.sys!.split(',').map((h) => parseInt(h, 16)), now());
  });
}

// ───────────────────────── 7 · MOD / CC ─────────────────────────

const ccNum = () => Math.max(0, Math.min(127, Math.round(num('cc-num'))));

function playControls(label: string, events: SeqEvent[], loop?: number): void {
  const voice = targetVoice();
  if (!voice) return message('Control tests need a MIDI target.');
  play(label, events, { loop, voices: [voice] });
}

on('cc-value', 'input', () => {
  $('cc-value-out').textContent = num('cc-value').toFixed(4);
  sendNow((v, t) => v.sendControl(t, ccNum(), num('cc-value'), checked('cc-hires')));
});

on('cc-gates', 'click', () => {
  const cc = ccNum();
  const hits: [number, number][] = [
    [0, 0.1],
    [0.25, 0.05],
    [0.375, 0.2],
    [0.75, 0.05],
    [0.875, 0.05],
    [1.125, 0.35],
  ];
  const events = hits.flatMap(([t, len]) => [control(t, cc, 1), control(t + len, cc, 0)]);
  playControls('CC gate rhythm', events, 1.75);
});

on('cc-ramp', 'click', () => {
  const [cc, hiRes, rate, length] = [ccNum(), checked('cc-hires'), 100, 8];
  const events = Array.from({ length: rate * length + 1 }, (_, i) => control(i / rate, cc, i / (rate * length), hiRes));
  playControls('CC ramp', events);
});

on('cc-tri', 'click', () => {
  const [cc, hiRes, rate, period] = [ccNum(), checked('cc-hires'), 100, 2];
  const n = rate * period;
  const events = Array.from({ length: n }, (_, i) => control(i / rate, cc, 1 - Math.abs((2 * i) / n - 1), hiRes));
  playControls('CC triangle', events, period);
});

// ───────────────────────── 8 · Mother-32 ─────────────────────────

on('m32-play', 'click', () => {
  if (!mother32) return message('Connect a MIDI port first.');
  const t19 = edo(19, 48);
  const degrees = [0, 6, 11, 17, 19, 17, 11, 8, 6, 0];
  const events = degrees.map((d, i) => note(i * 0.3, 0.22, t19.pitch(d)));
  const voices: Voice[] = [mother32];
  if (synth && checked('monitor')) voices.push(synth);
  play('Mother-32 phrase', events, { voices });
});

// ───────────────────────── 9 · timing ─────────────────────────

on('tim-play', 'click', () => {
  const interval = Math.max(0.02, num('tim-interval'));
  const length = Math.max(1, num('tim-length'));
  const withPulses = checked('tim-pulses');
  const events: SeqEvent[] = [];
  for (let t = 0, i = 0; t < length; t += interval, i++) {
    events.push(note(t, Math.min(0.05, interval / 2), i % 4 === 0 ? 72 : 67, i % 4 === 0 ? 1 : 0.6));
    if (withPulses) events.push(pulse(t));
  }
  play('timing', events);
});

function updateTimingStats(): void {
  const s = transport.stats;
  if (s.passes === 0) return;
  $('tim-stats').textContent =
    `scheduler passes ${s.passes}  ·  longest gap ${(s.maxPassGap * 1000).toFixed(1)} ms` +
    ` (lookahead ${transport.lookahead * 1000} ms)  ·  late events ${s.lateEvents}`;
}

// ───────────────────────── MIDI monitor ─────────────────────────

const logLines: string[] = [];
let logQueued = false;

function logMidi(bytes: number[], time: number): void {
  if (checked('log-pause')) return;
  logLines.push(`${time.toFixed(3).padStart(10)}  ${describeMidi(bytes)}`);
  if (logLines.length > 500) logLines.splice(0, logLines.length - 500);
  if (!logQueued) {
    logQueued = true;
    requestAnimationFrame(() => {
      logQueued = false;
      const el = $('log');
      el.textContent = logLines.join('\n');
      el.scrollTop = el.scrollHeight;
    });
  }
}

on('log-clear', 'click', () => {
  logLines.length = 0;
  $('log').textContent = '';
});

// ───────────────────────── init ─────────────────────────

$('build').textContent = __BUILD__;
updateRefInfo();
renderWalkTable();
renderCalTable();
$('porta-time-out').textContent = input('porta-time').value;
