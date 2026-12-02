/**
 * Lanes page: build a sequence by stacking looping lanes, hear it, see its whole cycle.
 */
import { Rig } from '../app/rig';
import { now } from '../core/clock';
import { pitchToHz } from '../core/events';
import { Transport } from '../core/transport';
import { findCycle, LanesEngine, type CycleInfo, type Destination, type Lane, type Step } from '../lanes/engine';
import { LanesPlayer } from '../lanes/player';
import { noteName } from '../outputs/midi/midiOut';
import type { Sink } from '../outputs/sink';
import { SplitSink } from '../outputs/splitSink';
import { TUNING_PRESETS } from '../tuning/presets';
import { scalaTuning } from '../tuning/scala';
import { edo, type Tuning } from '../tuning/tuning';

// ───────────────────────── DOM helpers ─────────────────────────

const $ = <T extends HTMLElement = HTMLElement>(id: string) => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el as T;
};
const input = (id: string) => $<HTMLInputElement>(id);
const select = (id: string) => $<HTMLSelectElement>(id);
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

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

// ───────────────────────── patch (saved in the browser) ─────────────────────────

interface Patch {
  name: string;
  beatMs: number;
  base: number;
  /** 'edo', a preset id, or 'scala' */
  tuning: string;
  edo: number;
  scala: { name: string; text: string } | null;
  lanes: Lane[];
}

const PATCH_KEY = 'sequencing-lab.lanes';
const SETUP_KEY = 'sequencing-lab.lanes-setup';
const cells = (s: string) => [...s].map((c) => c === 'x');

function examplePatch(): Patch {
  return {
    name: 'Example',
    beatMs: 250,
    base: 60,
    tuning: 'edo',
    edo: 12,
    scala: null,
    lanes: [
      { id: 'A', kind: 'pitch', cells: cells('x...'), op: 'add', value: 3 },
      { id: 'B', kind: 'pitch', cells: cells('xx...'), op: 'add', value: 7 },
      { id: 'C', kind: 'rhythm', cells: cells('x..x..x.'), dest: 'gate', tie: false },
    ],
  };
}

function loadPatch(): Patch {
  try {
    const p = JSON.parse(localStorage.getItem(PATCH_KEY) ?? 'null');
    if (p && Array.isArray(p.lanes)) return { ...examplePatch(), ...p, name: p.name || 'Untitled' };
  } catch {
    /* fall through */
  }
  return examplePatch();
}

let patch = loadPatch();
const setup: { voice: string; monitor: boolean; synthEnv: string; attackMs: number; decayMs: number; reverb: number } = {
  voice: 'u',
  monitor: true,
  synthEnv: 'any',
  attackMs: 5,
  decayMs: 300,
  reverb: 0.3,
  ...JSON.parse(localStorage.getItem(SETUP_KEY) ?? '{}'),
};

/** The working copy is saved on every edit, so nothing is lost on reload. */
function savePatch(): void {
  localStorage.setItem(PATCH_KEY, JSON.stringify(patch));
  updatePatchState();
}

// ───────────────────────── patch library ─────────────────────────

const LIBRARY_KEY = 'sequencing-lab.lanes-patches';
const FILE_FORMAT = 'sequencing-lab.lanes';
let library: Record<string, Patch> = JSON.parse(localStorage.getItem(LIBRARY_KEY) ?? '{}');

function saveLibrary(): void {
  localStorage.setItem(LIBRARY_KEY, JSON.stringify(library));
}

/** Whether the working copy differs from the saved patch of the same name. */
function isModified(): boolean {
  const saved = library[patch.name];
  return !saved || JSON.stringify(saved) !== JSON.stringify(patch);
}

function updatePatchState(): void {
  const saved = patch.name in library;
  $('patch-state').textContent = !saved ? 'not saved yet' : isModified() ? 'unsaved changes' : 'saved';
}

function renderPatchBar(): void {
  input('patch-name').value = patch.name;
  const names = Object.keys(library).sort((a, b) => a.localeCompare(b));
  select('patch-list').replaceChildren(
    new Option(names.length ? '— choose —' : '— none yet —', ''),
    ...names.map((n) => new Option(n, n)),
  );
  select('patch-list').value = patch.name in library ? patch.name : '';
  updatePatchState();
}

/** Check a patch read from storage or a file; fill in anything missing. */
function sanitize(p: unknown, fallbackName: string): Patch | null {
  if (!p || typeof p !== 'object' || !Array.isArray((p as Patch).lanes)) return null;
  const lanes = (p as Patch).lanes.filter(
    (l) => l && typeof l.id === 'string' && ['pitch', 'rhythm', 'control'].includes(l.kind) && Array.isArray(l.cells) && l.cells.length > 0,
  );
  return { ...examplePatch(), ...(p as Patch), name: String((p as Patch).name || fallbackName), lanes };
}

/** Make `p` the working patch: update every control, the engine (live, if playing) and the views. */
function applyPatch(p: Patch): void {
  patch = structuredClone(p);
  input('beat').value = String(patch.beatMs);
  input('base').value = String(patch.base);
  input('edo').value = String(patch.edo);
  select('tuning').value = patch.tuning;
  showBpm();
  tuningChanged();
  lanesChanged(true);
  renderPatchBar();
}

function download(filename: string, data: unknown): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const safeFilename = (s: string) => s.replace(/[^\w\- ]+/g, '').trim() || 'patch';

input('patch-name').addEventListener('change', () => {
  // Renaming only changes the working copy; Save stores it under the new name.
  patch.name = input('patch-name').value.trim() || 'Untitled';
  input('patch-name').value = patch.name;
  savePatch();
  renderPatchBar();
});

$('patch-save').addEventListener('click', () => {
  const name = input('patch-name').value.trim() || 'Untitled';
  if (name !== patch.name && name in library && !confirm(`Replace the saved patch "${name}"?`)) return;
  patch.name = name;
  library[name] = structuredClone(patch);
  saveLibrary();
  savePatch();
  renderPatchBar();
  message(`Saved "${name}".`);
});

select('patch-list').addEventListener('change', () => {
  const name = select('patch-list').value;
  if (!name || !library[name]) return;
  if (isModified() && !confirm(`Discard the unsaved changes to "${patch.name}"?`)) {
    renderPatchBar();
    return;
  }
  applyPatch(library[name]);
});

$('patch-delete').addEventListener('click', () => {
  const name = select('patch-list').value;
  if (!name) return message('Choose a saved patch to delete.');
  if (!confirm(`Delete the saved patch "${name}"? This can't be undone (unless you exported it).`)) return;
  delete library[name];
  saveLibrary();
  renderPatchBar();
});

$('patch-export').addEventListener('click', () => {
  download(`${safeFilename(patch.name)}.lanes.json`, { format: FILE_FORMAT, version: 1, patches: [patch] });
});

$('patch-backup').addEventListener('click', () => {
  const patches = Object.values(library);
  if (patches.length === 0) return message('No saved patches to back up yet.');
  download(`lanes-patches-${new Date().toISOString().slice(0, 10)}.json`, { format: FILE_FORMAT, version: 1, patches });
});

$('patch-import').addEventListener('click', () => input('patch-file').click());

input('patch-file').addEventListener('change', async () => {
  const file = input('patch-file').files?.[0];
  input('patch-file').value = '';
  if (!file) return;
  let data: unknown;
  try {
    data = JSON.parse(await file.text());
  } catch {
    return message(`${file.name} is not a patch file.`);
  }
  const list = Array.isArray((data as { patches?: unknown[] })?.patches) ? (data as { patches: unknown[] }).patches : [data];
  const imported: Patch[] = [];
  for (const raw of list) {
    const p = sanitize(raw, file.name.replace(/\.(lanes\.)?json$/i, ''));
    if (!p) continue;
    let name = p.name;
    for (let i = 2; name in library; i++) name = `${p.name} (${i})`;
    p.name = name;
    library[name] = p;
    imported.push(p);
  }
  if (imported.length === 0) return message(`No patches found in ${file.name}.`);
  saveLibrary();
  if (isModified() && !confirm(`Imported ${imported.length} patch(es). Open "${imported[0].name}" now and discard unsaved changes to "${patch.name}"?`)) {
    renderPatchBar();
    return;
  }
  applyPatch(imported[0]);
  message(`Imported ${imported.length} patch${imported.length > 1 ? 'es' : ''}.`);
});

function newLaneId(): string {
  const used = new Set(patch.lanes.map((l) => l.id));
  for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') if (!used.has(c)) return c;
  let i = 27;
  while (used.has(`L${i}`)) i++;
  return `L${i}`;
}

// ───────────────────────── tuning ─────────────────────────

let tuning: Tuning = buildTuning();

function buildTuning(): Tuning {
  if (patch.tuning === 'scala' && patch.scala) {
    try {
      return scalaTuning(patch.scala.text, patch.base, patch.scala.name);
    } catch {
      /* fall back below */
    }
  }
  const preset = TUNING_PRESETS.find((p) => p.id === patch.tuning);
  if (preset) return preset.make(patch.base);
  return edo(Math.max(1, Math.round(patch.edo)), patch.base);
}

function tuningChanged(): void {
  tuning = buildTuning();
  $('edo-wrap').hidden = patch.tuning !== 'edo';
  $('scl-wrap').hidden = patch.tuning !== 'scala';
  $('tuning-name').textContent = `${tuning.name} · ${tuning.size} degrees per ${+tuning.period.toFixed(2)}¢`;
  savePatch();
  renderPreview();
}

// ───────────────────────── engine, player, outputs ─────────────────────────

const engine = new LanesEngine(patch.lanes);
const player = new LanesPlayer(engine, () => patch.lanes, {
  beat: () => patch.beatMs / 1000,
  pitch: (degree) => tuning.pitch(degree),
});
const transport = new Transport();
const rig = new Rig();

function voiceSink(): Sink | null {
  return setup.voice === 'u' ? rig.midi1u : setup.voice === 'm' ? rig.mother32 : null;
}

/** Configure the internal synth (envelope, reverb) from the setup controls. */
function applySynthEnvelope(): void {
  document.querySelectorAll<HTMLElement>('label.ad').forEach((el) => (el.hidden = setup.synthEnv === 'follow'));
  if (!rig.synth) return;
  rig.synth.envelope = {
    mode: setup.synthEnv === 'follow' ? 'gate' : 'trigger',
    line: setup.synthEnv,
    attack: setup.attackMs / 1000,
    decay: setup.decayMs / 1000,
  };
  rig.synth.setReverb(setup.reverb);
}

async function play(): Promise<void> {
  await rig.ensureAudio();
  applySynthEnvelope();
  transport.stop();
  const voice = voiceSink();
  const synth = setup.monitor && rig.audioRunning ? rig.synth : null;
  const jacks = rig.midi1u; // CLK, MOD and CC are MIDI 1U jacks
  if (!voice && !synth && !jacks) {
    message('Nothing to play on: connect MIDI, or tick Internal synth.');
    return;
  }
  const split = new SplitSink((ev) => {
    switch (ev.kind) {
      case 'note':
        return [voice, synth]; // the synth takes its pitch (and, if following the gate, its envelope) from notes
      case 'trigger':
        return [synth]; // fires the synth's AD envelope
      case 'pulse':
      case 'control':
        return [jacks];
      default:
        return [];
    }
  }, [voice, synth, jacks]);
  player.rewind();
  streamLog.clear();
  transport.play([{ pattern: player, sinks: [split] }]);
  pill('transport-status', 'Playing', 'live');
}

function stop(): void {
  transport.stop();
}

const cues = new Set<number>();

transport.onStop = () => {
  cues.forEach(clearTimeout);
  cues.clear();
  document.querySelectorAll('.now').forEach((el) => el.classList.remove('now'));
  // Leave MOD/CC gates low.
  const usesJack = (d: Destination) => patch.lanes.some((l) => l.kind === 'rhythm' && l.dest === d);
  const t = now() + transport.lookahead;
  if (usesJack('mod')) rig.midi1u?.sendControl(t, 1, 0);
  if (usesJack('cc')) rig.midi1u?.sendControl(t, 2, 0);
  pill('transport-status', 'Stopped');
};

/** Every beat generated so far (recent ones only), for the stream view. */
const streamLog = new Map<number, Step>();
const STREAM_PAST = 32;
const STREAM_FUTURE = 16;

player.onStep = (k, time, step) => {
  streamLog.set(k, step);
  streamLog.delete(k - STREAM_PAST - 8);
  const id = window.setTimeout(() => {
    cues.delete(id);
    showStep(k, step);
  }, (transport.origin + time - now()) * 1000);
  cues.add(id);
};

function showStep(k: number, step: Step): void {
  document.querySelectorAll('.now').forEach((el) => el.classList.remove('now'));
  step.ids.forEach((id, i) => {
    document.querySelector(`.lane[data-id="${id}"] .cell[data-cell="${step.cell[i]}"]`)?.classList.add('now');
  });
  const col = previewIndex(k);
  if (col >= 0) document.querySelectorAll(`#preview [data-k="${col}"]`).forEach((el) => el.classList.add('now'));
  renderStream(k);
  const p = tuning.pitch(step.degree);
  const n = Math.round(p);
  pill('transport-status', `Playing · beat ${k + 1} · degree ${step.degree} · ${noteName(n)}${p !== n ? ` ${p > n ? '+' : ''}${Math.round((p - n) * 100)}¢` : ''}`, 'live');
}

// ───────────────────────── setup controls ─────────────────────────

rig.onChange = () => {
  const sel = select('port');
  const outputs = rig.outputs();
  sel.replaceChildren(new Option('— none —', ''), ...outputs.map((o) => new Option(o.name ?? o.id, o.id)));
  sel.value = rig.out?.port.id ?? '';
  if (rig.out) pill('midi-status', `MIDI: ${rig.out.name}`, 'ok');
  else pill('midi-status', rig.access ? 'MIDI: no port' : 'MIDI: not connected', rig.access ? 'bad' : '');
  if (rig.synth) pill('audio-status', rig.audioRunning ? 'Synth: on' : 'Synth: blocked, click Play', rig.audioRunning ? 'ok' : 'bad');
};

$('connect').addEventListener('click', async () => {
  try {
    await rig.connect();
  } catch (err) {
    message(err instanceof Error ? err.message : String(err));
  }
});

select('port').addEventListener('change', async () => {
  const wasPlaying = transport.running;
  stop();
  try {
    await rig.openPort(select('port').value);
  } catch {
    message('Could not open the port. Is another program (or the test bench in another tab) using it?');
  }
  if (wasPlaying) void play();
});

select('voice').value = setup.voice;
input('monitor').checked = setup.monitor;
select('synth-env').value = setup.synthEnv;
input('env-a').value = String(setup.attackMs);
input('env-d').value = String(setup.decayMs);

function saveSetup(): void {
  localStorage.setItem(SETUP_KEY, JSON.stringify(setup));
}

// Changing where things are routed restarts playback with the new routing.
for (const id of ['voice', 'monitor', 'synth-env']) {
  $(id).addEventListener('change', () => {
    setup.voice = select('voice').value;
    setup.monitor = input('monitor').checked;
    setup.synthEnv = select('synth-env').value;
    saveSetup();
    applySynthEnvelope();
    if (transport.running) void play();
  });
}
// Envelope times apply live.
for (const id of ['env-a', 'env-d']) {
  $(id).addEventListener('change', () => {
    setup.attackMs = Math.min(2000, Math.max(1, parseFloat(input('env-a').value) || 5));
    setup.decayMs = Math.min(5000, Math.max(10, parseFloat(input('env-d').value) || 300));
    input('env-a').value = String(setup.attackMs);
    input('env-d').value = String(setup.decayMs);
    saveSetup();
    applySynthEnvelope();
  });
}
input('reverb').value = String(setup.reverb);
input('reverb').addEventListener('input', () => {
  setup.reverb = parseFloat(input('reverb').value) || 0;
  saveSetup();
  rig.synth?.setReverb(setup.reverb);
});
applySynthEnvelope();

for (const type of ['pointerdown', 'keydown']) {
  document.addEventListener(type, () => void rig.ensureAudio(), { capture: true, once: true });
}

input('beat').value = String(patch.beatMs);
input('base').value = String(patch.base);
input('edo').value = String(patch.edo);
select('tuning').replaceChildren(
  new Option('Equal divisions', 'edo'),
  ...TUNING_PRESETS.map((p) => new Option(p.name, p.id)),
  new Option('Scala file…', 'scala'),
);
select('tuning').value = patch.tuning;

function showBpm(): void {
  $('bpm').textContent = `${+(60000 / patch.beatMs).toFixed(1)} beats/min`;
}

input('beat').addEventListener('change', () => {
  patch.beatMs = Math.min(5000, Math.max(20, parseFloat(input('beat').value) || 250));
  input('beat').value = String(patch.beatMs);
  showBpm();
  savePatch();
  renderPreview();
});
input('base').addEventListener('change', () => {
  patch.base = Math.min(127, Math.max(0, parseFloat(input('base').value) || 60));
  tuningChanged();
});
select('tuning').addEventListener('change', () => {
  patch.tuning = select('tuning').value;
  if (patch.tuning === 'scala' && !patch.scala) input('scl').click();
  tuningChanged();
});
input('edo').addEventListener('change', () => {
  patch.edo = Math.min(96, Math.max(1, Math.round(parseFloat(input('edo').value) || 12)));
  input('edo').value = String(patch.edo);
  tuningChanged();
});
input('scl').addEventListener('change', async () => {
  const file = input('scl').files?.[0];
  if (!file) return;
  const text = await file.text();
  try {
    scalaTuning(text);
  } catch (err) {
    message(`${file.name}: ${err instanceof Error ? err.message : err}`);
    return;
  }
  patch.scala = { name: file.name.replace(/\.(scl|txt)$/i, ''), text };
  tuningChanged();
});

$('play').addEventListener('click', () => void play());
$('stop').addEventListener('click', stop);
$('panic').addEventListener('click', () => {
  stop();
  rig.panic();
});
document.addEventListener('keydown', (e) => {
  const tag = (e.target as HTMLElement).tagName;
  if (e.key === 'Escape') stop();
  if (e.key === ' ' && tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA') {
    e.preventDefault();
    if (transport.running) stop();
    else void play();
  }
});

// ───────────────────────── lanes ─────────────────────────

const PITCH_OPS: [string, string][] = [
  ['add', 'add'],
  ['mul', 'multiply by'],
  ['set', 'set to'],
  ['wrap', 'wrap into'],
  ['atMost', 'at most'],
  ['atLeast', 'at least'],
];
const DESTINATIONS: [string, string][] = [
  ['gate', 'voice gate'],
  ['clk', 'CLK'],
  ['mod', 'MOD'],
  ['cc', 'CC'],
];
const CONTROL_OPS: [string, string][] = [
  ['reset', 'reset'],
  ['mute', 'mute'],
  ['freeze', 'freeze'],
];

function options(list: [string, string][], value: string): string {
  return list.map(([v, label]) => `<option value="${v}"${v === value ? ' selected' : ''}>${esc(label)}</option>`).join('');
}

function actionHtml(lane: Lane): string {
  switch (lane.kind) {
    case 'pitch':
      return `<select data-field="op">${options(PITCH_OPS, lane.op)}</select>
        <input data-field="value" type="number" step="any" value="${lane.value}" />`;
    case 'rhythm':
      return `→ <select data-field="dest">${options(DESTINATIONS, lane.dest)}</select>
        <label class="check"><input data-field="tie" type="checkbox"${lane.tie ? ' checked' : ''} /> tie</label>`;
    case 'control': {
      const targets = patch.lanes.filter((l) => l.id !== lane.id).map((l): [string, string] => [l.id, `lane ${l.id}`]);
      const missing = !targets.some(([id]) => id === lane.target);
      return `<select data-field="op">${options(CONTROL_OPS, lane.op)}</select>
        <select data-field="target">${missing ? '<option value="" selected>— pick a lane —</option>' : ''}${options(targets, lane.target)}</select>`;
    }
  }
}

function renderLanes(): void {
  $('lanes').innerHTML = patch.lanes
    .map(
      (lane) => `<div class="lane kind-${lane.kind}" data-id="${esc(lane.id)}">
        <span class="lane-name" title="${lane.kind} lane">${esc(lane.id)}</span>
        <span class="lane-len"><button data-act="shorter" title="Remove the last cell">−</button><span>${lane.cells.length}</span><button data-act="longer" title="Add a cell">+</button></span>
        <span class="cells">${lane.cells
          .map((on, c) => `<button class="cell${on ? ' on' : ''}" data-cell="${c}" title="cell ${c + 1}"></button>`)
          .join('')}</span>
        <span class="lane-action">${actionHtml(lane)}</span>
        <span class="lane-tools"><button data-act="up" title="Move up">↑</button><button data-act="down" title="Move down">↓</button><button data-act="delete" title="Delete lane">✕</button></span>
      </div>`,
    )
    .join('');
}

/** After any edit: save, update the engine live, redraw. */
function lanesChanged(redrawLanes: boolean): void {
  savePatch();
  engine.setLanes(patch.lanes);
  if (redrawLanes) renderLanes();
  renderPreview();
}

function laneFor(el: Element): { lane: Lane; index: number } | null {
  const id = el.closest<HTMLElement>('.lane')?.dataset.id;
  const index = patch.lanes.findIndex((l) => l.id === id);
  return index < 0 ? null : { lane: patch.lanes[index], index };
}

$('lanes').addEventListener('mousedown', (e) => {
  // keep focus off cell buttons, so Space stays play/stop
  if ((e.target as HTMLElement).classList.contains('cell')) e.preventDefault();
});

$('lanes').addEventListener('click', (e) => {
  const button = (e.target as HTMLElement).closest('button');
  if (!button) return;
  const found = laneFor(button);
  if (!found) return;
  const { lane, index } = found;
  if (button.dataset.cell !== undefined) {
    const c = Number(button.dataset.cell);
    lane.cells[c] = !lane.cells[c];
    button.classList.toggle('on', lane.cells[c]);
    return lanesChanged(false);
  }
  const lanes = [...patch.lanes];
  switch (button.dataset.act) {
    case 'shorter':
      if (lane.cells.length > 1) lane.cells.pop();
      break;
    case 'longer':
      if (lane.cells.length < 64) lane.cells.push(false);
      break;
    case 'up':
      if (index > 0) [lanes[index - 1], lanes[index]] = [lanes[index], lanes[index - 1]];
      break;
    case 'down':
      if (index < lanes.length - 1) [lanes[index + 1], lanes[index]] = [lanes[index], lanes[index + 1]];
      break;
    case 'delete':
      lanes.splice(index, 1);
      break;
    default:
      return;
  }
  patch.lanes = lanes;
  lanesChanged(true);
});

$('lanes').addEventListener('change', (e) => {
  const field = e.target as HTMLInputElement | HTMLSelectElement;
  const found = laneFor(field);
  const name = field.dataset.field;
  if (!found || !name) return;
  const lane = found.lane as Record<string, unknown>;
  if (name === 'value') {
    const v = parseFloat(field.value);
    lane.value = Number.isFinite(v) ? v : 0;
  } else if (name === 'tie') {
    lane.tie = (field as HTMLInputElement).checked;
  } else {
    lane[name] = field.value;
  }
  lanesChanged(false);
});

function addLane(lane: Lane): void {
  patch.lanes = [...patch.lanes, lane];
  lanesChanged(true);
}

$('add-pitch').addEventListener('click', () =>
  addLane({ id: newLaneId(), kind: 'pitch', cells: cells('x...'), op: 'add', value: 1 }),
);
$('add-rhythm').addEventListener('click', () =>
  addLane({ id: newLaneId(), kind: 'rhythm', cells: cells('x.'), dest: 'gate', tie: false }),
);
$('add-control').addEventListener('click', () =>
  addLane({ id: newLaneId(), kind: 'control', cells: cells('.......x'), op: 'reset', target: patch.lanes[0]?.id ?? '' }),
);
$('reset-patch').addEventListener('click', () => {
  if (isModified() && !confirm(`Replace "${patch.name}" with the starting example? Unsaved changes will be lost.`)) return;
  applyPatch(examplePatch());
});

// ───────────────────────── cycle preview ─────────────────────────

const PREVIEW_MAX = 128;
let cycle: CycleInfo = findCycle(patch.lanes);

function previewIndex(k: number): number {
  if (cycle.length === null) return k < PREVIEW_MAX ? k : -1;
  const i = k < cycle.leadIn ? k : cycle.leadIn + ((k - cycle.leadIn) % cycle.length);
  return i < PREVIEW_MAX ? i : -1;
}

function renderPreview(): void {
  cycle = findCycle(patch.lanes);
  const total = cycle.length === null ? cycle.steps.length : cycle.leadIn + cycle.length;
  const steps = cycle.steps.slice(0, total);
  const shown = steps.slice(0, PREVIEW_MAX);
  const used = [...new Set(steps.map((s) => s.degree))].sort((a, b) => a - b);

  const seconds = cycle.length === null ? null : (cycle.length * patch.beatMs) / 1000;
  $('cycle-info').textContent =
    (cycle.length === null
      ? 'Cycle: longer than 4096 beats'
      : `Cycle: ${cycle.length} beats (${seconds! < 60 ? `${+seconds!.toFixed(1)} s` : `${Math.floor(seconds! / 60)} min ${Math.round(seconds! % 60)} s`})`) +
    (cycle.leadIn ? ` after a ${cycle.leadIn}-beat lead-in` : '') +
    ` · degrees used: ${used.join(' ')}` +
    (shown.length < total ? ` · showing the first ${shown.length} beats` : '');

  previewRange = {
    lo: Math.min(...shown.map((s) => s.degree)),
    hi: Math.max(...shown.map((s) => s.degree)),
  };
  $('preview').innerHTML = stripHtml(shown, { ...previewRange, firstBeat: 0, dataK: true });
}

/** Degree range of the cycle preview, reused by the stream so both share a vertical scale. */
let previewRange = { lo: 0, hi: 0 };

interface StripOptions {
  lo: number;
  hi: number;
  /** Beat number of the first step (for tooltips). */
  firstBeat: number;
  /** Index of the step to highlight. */
  now?: number;
  /** Steps from this index on are drawn dimmed (not yet played). */
  futureFrom?: number;
  /** Tag columns with data-k for later highlighting (cycle preview). */
  dataK?: boolean;
}

/** Draw steps as columns: pitch, degree, and one row per rhythm destination in use. */
function stripHtml(steps: Step[], o: StripOptions): string {
  const height = (d: number) => (o.hi === o.lo ? 30 : 4 + ((d - o.lo) / (o.hi - o.lo)) * 56);
  const cls = (i: number) =>
    'pv-cell' + (i === o.now ? ' now' : '') + (o.futureFrom !== undefined && i >= o.futureFrom ? ' future' : '');
  const k = (i: number) => (o.dataK ? ` data-k="${i}"` : '');

  const pitchCells = steps
    .map((s, i) => {
      const p = tuning.pitch(s.degree);
      const title = `beat ${o.firstBeat + i + 1}: degree ${s.degree} → ${noteName(Math.round(p))} (${pitchToHz(p).toFixed(1)} Hz)`;
      return `<span class="${cls(i)}"${k(i)} title="${esc(title)}"><i class="pv-dot" style="bottom:${height(s.degree)}px"></i></span>`;
    })
    .join('');
  const degreeCells = steps.map((s, i) => `<span class="${cls(i)}"${k(i)}>${s.degree}</span>`).join('');

  const rows = [`<div class="pv-row pv-pitch"><span class="pv-label">pitch</span>${pitchCells}</div>`];
  rows.push(`<div class="pv-row"><span class="pv-label">degree</span>${degreeCells}</div>`);
  for (const [dest, label] of DESTINATIONS) {
    const lanes = patch.lanes.filter((l) => l.kind === 'rhythm' && l.dest === dest);
    if (lanes.length === 0) continue;
    const marks = steps
      .map((s, i) => {
        let mark = '';
        s.ids.forEach((id, j) => {
          if (!lanes.some((l) => l.id === id) || !s.on[j]) return;
          if (s.start[j]) mark = '●';
          else if (!mark) mark = '━';
        });
        return `<span class="${cls(i)} pv-mark"${k(i)}>${mark}</span>`;
      })
      .join('');
    rows.push(`<div class="pv-row"><span class="pv-label">${label}</span>${marks}</div>`);
  }
  return rows.join('');
}

// ───────────────────────── stream ─────────────────────────

/** The live view: beats already heard, the one sounding now, and the next ones (dimmed). */
function renderStream(k: number): void {
  const past: Step[] = [];
  for (let i = Math.max(0, k - STREAM_PAST + 1); i <= k; i++) {
    const s = streamLog.get(i);
    if (s) past.push(s);
  }
  // Upcoming: beats already generated (scheduled ahead), then a look-ahead on a copy of the engine.
  const future: Step[] = [];
  for (let i = k + 1; future.length < STREAM_FUTURE && streamLog.has(i); i++) future.push(streamLog.get(i)!);
  future.push(...player.peek(STREAM_FUTURE - future.length));
  const steps = [...past, ...future];
  const degrees = steps.map((s) => s.degree);
  $('stream').innerHTML = stripHtml(steps, {
    lo: Math.min(previewRange.lo, ...degrees),
    hi: Math.max(previewRange.hi, ...degrees),
    firstBeat: k - past.length + 1,
    now: past.length - 1,
    futureFrom: past.length,
  });
}

// ───────────────────────── init ─────────────────────────

$('build').textContent = __BUILD__;

// Reconnect MIDI by itself when the browser already has permission (no prompt needed).
navigator.permissions
  ?.query({ name: 'midi' as PermissionName })
  .then((p) => {
    if (p.state === 'granted') void rig.connect().catch(() => {});
  })
  .catch(() => {});

showBpm();
tuningChanged();
renderLanes();
renderPreview();
renderPatchBar();
