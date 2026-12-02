import { $, $$, esc, icon, batteryIcon, toast, openModal, confirmDialog, alertDialog, modalOpen } from './ui.js';
import { NAME, SHORT, glyphIcon } from './glyphs.js';
import { createDiagram, LOCKED, TARGETS } from './diagram.js';
import { curveSvg } from './curve.js';
import { PollMeter, drawIntervals, histogramSvg } from './meter.js';
import { Controller } from './device.js';
import { History } from './history.js';
import { KEYS, WIRE, formatHex32, formatUpdateVersion } from '../shared/dualsense.mjs';
import * as Edge from '../shared/edge.mjs';
import { diagnose } from '../shared/pnp.mjs';
import { writeFailureText } from '../shared/anticheat.mjs';
import { SAFE_HZ, ADVANCED_HZ, intervalForHz } from '../shared/overclock.mjs';
import { createMockHID } from './mock.js';
import { runSelfTest } from './selftest.js';

const api = window.api;
const SELFTEST = !!api.selftest;
const mock = SELFTEST ? createMockHID() : null;
const BENCH_MS = SELFTEST ? 2000 : 10000;

const log = (level, msg) => { try { api.log(level, msg); } catch { /* logging is best-effort */ } };
window.addEventListener('error', e => log('error', `renderer: ${e.message} (${e.filename}:${e.lineno})`));
window.addEventListener('unhandledrejection', e => log('error', `renderer: ${e.reason?.stack || e.reason}`));

const store = {
  get(k, d) { try { const v = localStorage.getItem('pf:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('pf:' + k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
  del(k) { try { localStorage.removeItem('pf:' + k); } catch { /* storage unavailable */ } },
};

const ctl = new Controller(mock ? mock.hid : navigator.hid, log);
ctl.onTrace = e => { S.trace.unshift(e); if (S.trace.length > 12) S.trace.length = 12; if (S.view === 'test') renderTest(); };
ctl.onReject = id => { try { api.rejectHid(id); } catch { /* older host */ } };
const meter = new PollMeter();
const history = new History();
const S = {
  work: Edge.defaultProfile(), baseline: null, slots: null, selector: null, presets: [],
  busy: false, busyLabel: null, view: 'customize', lastDirty: null,
  bench: null, benchBase: null, benchRunning: false, trace: [], advanced: false,
  settings: { closeToTray: true, openAtLogin: false },
};

const snap = () => JSON.stringify(S.work);
const clone = o => JSON.parse(JSON.stringify(o));
const isDirty = () => S.baseline !== null && snap() !== S.baseline;
const canOnboard = () => ctl.connected && ctl.isEdge && ctl.transport === 'usb';
const curSlot = () => S.slots?.find(s => s.selector === S.selector) || null;

function msg(text, kind = '') {
  const el = $('#edgeMsg');
  el.className = 'msg ' + kind;
  el.innerHTML = text ? `${kind === 'good' ? icon('check', 15) : kind === 'bad' ? icon('alert', 15) : ''}<span>${esc(text)}</span>` : '';
}

/* ======================= editor ======================= */
const diagram = createDiagram($('#pad'), { onPick: openPicker });

const CURVE_HELP = [
  'Linear: the game gets exactly how far you push. A good all-round choice.',
  'Reacts strongly to small movements. Fast turns and snappy aim.',
  'Slower near the center for small, careful adjustments. Good for aiming.',
  'Smooths out small movements to reduce shaky aim and accidental drift.',
  'Almost on/off: a small push counts as a big one. Like a D-pad.',
  'Slow near the center, fast near the edge: precise aim plus quick turns.',
];

// One-click setups: real stick and trigger settings for a play style (button map and name are kept).
const SETUPS = [
  { id: 'competitive', icon: 'bolt', name: 'Competitive', desc: 'Hair triggers (full press at 40%), quick movement, and aim that is steady in the center but turns fast.', sticks: [[1, 5], [5, 5]], triggers: [[0, 102], [0, 102]] },
  { id: 'precision', icon: 'crosshair', name: 'Precision aim', desc: 'Normal movement and a slower right stick near the center for small, careful aim.', sticks: [[0, 0], [2, 5]], triggers: [[0, 255], [0, 255]] },
  { id: 'racing', icon: 'flag', name: 'Racing', desc: 'Smooth, steady steering and the full trigger range for gentle throttle and braking.', sticks: [[3, 5], [0, 0]], triggers: [[0, 255], [0, 255]] },
  { id: 'balanced', icon: 'sliders', name: 'Balanced', desc: 'Back to normal: straight-line sticks and the full trigger range.', sticks: [[0, 0], [0, 0]], triggers: [[0, 255], [0, 255]] },
];
const setupMatches = (s, w) => w.sticks.every((x, i) => x.preset === s.sticks[i][0] && x.step === s.sticks[i][1])
  && w.triggers.flat().join() === s.triggers.flat().join();
function renderSetups() {
  $$('#setups .setup').forEach(b => {
    const on = setupMatches(SETUPS.find(x => x.id === b.dataset.setup), S.work);
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
}
function applySetup(id) {
  const s = SETUPS.find(x => x.id === id);
  S.work.sticks = s.sticks.map(([preset, step]) => ({ preset, step, values: Edge.curveValues(preset, step) }));
  S.work.triggers = s.triggers.map(t => [...t]);
  commit();
  toast(`${s.name} setup applied. Click Save to controller to use it.`);
}

function renderEditor() {
  const w = S.work;
  const name = $('#pname');
  if (document.activeElement !== name && name.value !== w.label) name.value = w.label;
  $('#nameCount').textContent = `${w.label.length}/${Edge.LABEL_MAX}`;
  w.sticks.forEach((s, i) => {
    const p = i ? 'r' : 'l', known = !!Edge.CURVES[s.preset];
    const sel = $(`#${p}Preset`);
    sel.value = known ? String(s.preset) : 'custom';
    const step = $(`#${p}Step`);
    step.disabled = !known || s.preset === 0;
    step.value = String(s.step ?? 5);
    $(`#${p}StepV`).textContent = s.preset === 0 ? 'Linear' : s.step == null ? 'Custom' : `${s.step} of 10`;
    $(`#${p}Curve`).innerHTML = curveSvg(s.values);
    $(`#${p}Desc`).textContent = known ? CURVE_HELP[s.preset] : 'A custom curve set by another app. PadForge keeps it unless you pick a preset.';
  });
  [['l2', 0], ['r2', 1]].forEach(([p, i]) => {
    const [a, z] = w.triggers[i];
    $(`#${p}Min`).value = String(a);
    $(`#${p}Max`).value = String(z);
    $(`#${p}V`).textContent = a === 0 && z === 255 ? 'Full range (default)' : `Starts at ${Math.round(a / 2.55)}% · full at ${Math.round(z / 2.55)}%`;
    Object.assign($(`#${p}Fill`).style, { left: `${a / 2.55}%`, width: `${(z - a) / 2.55}%` });
  });
  diagram.render(w.map);
  renderSetups();
  renderActions();
}

function commit() { history.push(snap()); renderEditor(); }
function applySnapshot(s) { if (s) { S.work = JSON.parse(s); renderEditor(); } }
const undo = () => applySnapshot(history.undo());
const redo = () => applySnapshot(history.redo());

function openPicker(k) {
  if (LOCKED.has(k)) { toast(`${NAME[k]} can't be remapped. The controller keeps it fixed.`); return; }
  const cur = KEYS[S.work.map[WIRE[k]]];
  const paddle = k === 'PADL' || k === 'PADR';
  const body = document.createElement('div');
  body.innerHTML = `${paddle ? `<div class="note warn">${icon('alert', 15)}<span>Back paddles are saved with the other buttons. After you save, hold the Fn button under the left thumbstick and tap the profile's face button once.</span></div>` : ''}
    <div class="opts">${TARGETS.map(t => `<button class="opt${cur === t ? ' sel' : ''}" data-t="${t}">${glyphIcon(t, 24)}<span>${esc(SHORT[t])}</span></button>`).join('')}</div>`;
  const m = openModal({
    title: `${NAME[k]} acts as…`, body, className: 'picker', initialFocus: '.opt.sel, .opt',
    actions: [{ text: paddle ? 'Back button (default)' : 'Use default', value: k, role: 'default' }, { text: 'Cancel', value: null, role: 'cancel' }],
    onClose: v => { if (v) { S.work.map[WIRE[k]] = WIRE[v]; commit(); } },
  });
  body.querySelectorAll('.opt').forEach(b => { b.onclick = () => m.close(b.dataset.t); });
}

/* ======================= slots ======================= */
function setNote(kind, text) {
  const el = $('#slotNote');
  el.className = 'slot-note ' + kind;
  el.innerHTML = text ? `${icon(kind === 'ok' ? 'shield' : kind === 'warn' ? 'alert' : 'info', 15)}<span>${esc(text)}</span>` : '';
}

function renderSlots() {
  const sel = $('#slot');
  if (!S.slots) {
    const why = !ctl.connected ? 'No controller connected' : !ctl.isEdge ? 'Onboard profiles need a DualSense Edge'
      : ctl.transport !== 'usb' ? 'Connect with a USB cable to edit profiles' : 'Reading profiles…';
    sel.innerHTML = `<option>${esc(why)}</option>`;
    setNote('', '');
  } else {
    sel.innerHTML = S.slots.map(s => {
      const title = s.readOnly ? 'Default (locked)' : s.name;
      return `<option value="${s.selector}">${esc(title)}  ·  ${s.assigned ? esc(s.label || 'Untitled') : 'Empty'}</option>`;
    }).join('');
    sel.value = String(S.selector);
    const s = curSlot();
    const fold = $('#extraProfiles');
    if (fold && s && s.selector !== Edge.SAVE_SELECTOR) fold.open = true;
    const help = $('#profileHelp');
    if (help) help.textContent = s?.readOnly
      ? 'This is the controller’s built-in default. It cannot be changed.'
      : s && s.selector !== Edge.SAVE_SELECTOR
        ? 'This is an extra profile. Saving writes only this profile.'
        : 'Save stores these buttons on the controller. The built-in default profile stays as it is.';
    if (s?.readOnly) setNote('info', 'The controller rejects changes to this profile. Your buttons are saved to the first custom profile.');
    else if (!s.assigned) setNote('info', 'This extra profile is empty. Name it and click Create on controller.');
    else if (s.crcOk === false) setNote('warn', 'This profile failed PadForge’s checksum check, so its format may differ from what PadForge expects. Writing it isn’t recommended.');
    else setNote('ok', 'Profile data verified.');
  }
  renderActions();
  if (S.view === 'device') renderDevice();
}

function renderActions() {
  const s = curSlot(), dirty = isDirty();
  const w = $('#writeEdge');
  w.disabled = S.busy || !canOnboard() || !s || s.readOnly;
  const writeLabel = s?.readOnly ? 'Default profile is locked' : !s?.assigned ? 'Create on controller' : 'Save to controller';
  w.innerHTML = S.busy && S.busyLabel ? `<span class="spin"></span><span>${esc(S.busyLabel)}</span>` : `${icon('upload', 17)}<span>${writeLabel}</span><kbd>Ctrl+S</kbd>`;
  $('#readEdge').disabled = S.busy || !canOnboard();
  $('#restoreEdge').disabled = S.busy || !canOnboard();
  $('#slot').disabled = S.busy || !S.slots;
  $('#undo').disabled = !history.canUndo;
  $('#redo').disabled = !history.canRedo;
  $('#dirty').classList.toggle('show', dirty);
  if (dirty !== S.lastDirty) { S.lastDirty = dirty; api.setDirty(dirty); }
}

function setBusy(on, label = null) { S.busy = on; S.busyLabel = on ? label : null; renderSlots(); }

function remapSummary(map) {
  const bits = [];
  for (let i = 0; i < map.length; i++) if (map[i] !== i) bits.push(`${NAME[KEYS[i]] || KEYS[i]} acts as ${NAME[KEYS[map[i]]] || KEYS[map[i]]}`);
  return bits.length ? bits.join('. ') + '.' : 'Buttons are unchanged from the controller defaults.';
}

function updatePaddle(p) {
  const el = $('#paddleNow');
  if (!el || !p) return;
  const held = [...p.buttons];
  el.textContent = held.length ? held.map(k => NAME[k] || k).join(', ') : 'No buttons held.';
  const hint = $('#paddleHint');
  if (!hint) return;
  const native = held.some(k => k === 'PADL' || k === 'PADR');
  hint.hidden = !native;
  if (native) {
    const slot = curSlot();
    hint.textContent = Edge.switchHint(slot && !slot.readOnly ? slot : { key: 'SQUARE' });
  }
}

const slotProfile = s => (s?.assigned
  ? { label: s.label, map: [...s.map], sticks: s.sticks.map(x => ({ preset: x.preset, step: x.step, values: [...x.values] })), triggers: s.triggers.map(t => [...t]) }
  : Edge.defaultProfile());

function loadSlot(s, { preserve = false } = {}) {
  const fresh = JSON.stringify(slotProfile(s));
  if (!preserve) { S.work = JSON.parse(fresh); history.reset(fresh); }
  S.baseline = fresh;
  renderSlots();
  renderEditor();
}

async function readEdge({ silent = false } = {}) {
  if (!canOnboard() || S.busy) return;
  const preserve = isDirty();
  setBusy(true);
  try {
    const slots = await Edge.readProfiles(ctl.dev);
    S.slots = slots;
    if (!slots.some(s => s.selector === S.selector && !s.readOnly)) S.selector = Edge.SAVE_SELECTOR;
    S.busy = false;
    loadSlot(curSlot(), { preserve });
    if (!silent) msg(preserve ? 'Profiles reloaded. Your unsaved edits were kept.' : 'Profiles loaded from the controller.');
    log('info', `Read profiles: ${slots.map(s => `${s.name}=${s.assigned ? (s.crcOk ? 'ok' : 'checksum-mismatch') : 'empty'}`).join(', ')}`);
  } catch (e) {
    S.slots = null;
    msg(`Couldn't read profiles: ${e.message}. Unplug the controller, plug it back in and click Reload. If it keeps happening, export a problem report from the Device tab.`, 'bad');
    log('error', `Read profiles failed: ${e.message}`);
  } finally { setBusy(false); }
}

$('#slot').addEventListener('change', async e => {
  const next = Number(e.target.value);
  if (next === S.selector) return;
  if (isDirty() && !(await confirmDialog({
    title: 'Discard unsaved changes?', message: `Your edits haven't been written to the controller.`,
    confirmText: 'Discard changes', danger: true,
  }))) { e.target.value = String(S.selector); return; }
  S.selector = next;
  loadSlot(curSlot());
  msg('');
});

async function writeToController() {
  const s = curSlot();
  if (!s || s.readOnly || !canOnboard() || S.busy) return;
  let profile;
  try {
    profile = Edge.validateProfile(S.work);
    if (!profile.label) throw new Error('Give the profile a name first.');
  } catch (e) { msg(e.message, 'bad'); $('#pname').focus(); return; }
  if (s.crcOk === false && !(await confirmDialog({
    title: 'Unrecognized profile data', danger: true, confirmText: 'Write anyway',
    message: `The data in ${s.name} didn't pass PadForge's checksum check, so its layout may differ from what PadForge expects.`,
    detail: 'A backup is saved first either way. Only continue if you know this slot is fine.',
  }))) return;
  if (!(await confirmDialog({
    title: 'Save your buttons?', confirmText: 'Save',
    message: `"${profile.label}" will be stored on the controller.`,
    detail: 'A backup of all four slots is saved first, so you can put the old profile back with Restore backup. The built-in default profile is not changed.',
  }))) return;
  setBusy(true, 'Writing…');
  try {
    const file = await api.saveBackup({ format: 'padforge-backup', when: Date.now(), firmware: ctl.firmware, slots: S.slots.map(({ selector, name, chunks }) => ({ selector, name, chunks })) });
    log('info', `Backup saved: ${file}`);
    let saved = false, lastError = null;
    for (let attempt = 0; attempt < 2 && !saved; attempt++) {
      try {
        await Edge.writeProfile(ctl.dev, s, profile);
        saved = true;
      } catch (e) {
        lastError = e;
        if (attempt === 0) log('warn', `Write failed, trying once more: ${e.message}`);
      }
    }
    if (!saved) throw lastError;
    log('info', `Wrote "${profile.label}" to ${s.name}`);
    S.busy = false;
    await readEdge({ silent: true });
    const summary = remapSummary(profile.map);
    const hint = Edge.switchHint(s);
    const first = !store.get('toldSwitch', false);
    msg(`Saved and verified. ${summary}${first ? ` ${hint}` : ''}`, 'good');
    toast('Saved on the controller.', 'success');
    if (first) {
      store.set('toldSwitch', true);
      await alertDialog({ title: 'One step on the controller', message: hint, okText: 'Got it' });
    }
  } catch (e) {
    let anticheat = [];
    try { anticheat = (await api.conflicts())?.anticheat || []; } catch { /* scan is optional */ }
    msg(writeFailureText(e.message, anticheat), 'bad');
    log('error', `Write failed: ${e.message}${anticheat.length ? ` (anti-cheat: ${anticheat.join(', ')})` : ''}`);
    toast('Write failed', 'error');
  } finally { setBusy(false); }
}

async function restoreBackup() {
  const b = await api.openBackup();
  if (!b) return;
  const usable = (Array.isArray(b.slots) ? b.slots : []).filter(s => Edge.SLOTS.some(x => x.selector === s.selector && !x.readOnly)
    && Array.isArray(s.chunks) && s.chunks.length === 3 && s.chunks.every(c => Array.isArray(c) && c.length === 64) && s.chunks[0][1] !== 16);
  if (!usable.length) { await alertDialog({ title: 'Nothing to restore', message: 'That file doesn’t contain any PadForge profile backups.' }); return; }
  if (!(await confirmDialog({
    title: 'Restore backup?', danger: true, confirmText: 'Restore',
    message: `This rewrites ${usable.length} profile slot${usable.length > 1 ? 's' : ''} on the controller with the backup from ${new Date(b.when).toLocaleString()}.`,
    detail: 'The current profiles are backed up first.',
  }))) return;
  setBusy(true, 'Restoring…');
  try {
    if (S.slots) await api.saveBackup({ format: 'padforge-backup', when: Date.now(), firmware: ctl.firmware, slots: S.slots.map(({ selector, name, chunks }) => ({ selector, name, chunks })) });
    for (const s of usable) await Edge.restoreSlot(ctl.dev, s);
    log('info', `Restored ${usable.length} slot(s) from backup ${b.when}`);
    S.busy = false;
    await readEdge({ silent: true });
    msg('Backup restored.', 'good');
    toast('Backup restored', 'success');
  } catch (e) {
    msg(`Restore failed: ${e.message}`, 'bad');
    log('error', `Restore failed: ${e.message}`);
  } finally { setBusy(false); }
}

/* ======================= presets ======================= */
function renderPresets() {
  $('#preset').innerHTML = S.presets.length
    ? S.presets.map((p, i) => `<option value="${i}">${esc(p.label || 'Untitled')}</option>`).join('')
    : '<option value="">No saved presets yet</option>';
  ['#loadPreset', '#exportPreset', '#delPreset'].forEach(id => { $(id).disabled = !S.presets.length; });
}
async function loadPresets() {
  const list = await api.loadPresets();
  S.presets = (Array.isArray(list) ? list : []).map(p => { try { return Edge.validateProfile(p); } catch { return null; } }).filter(Boolean);
  renderPresets();
}
const selectedPreset = () => S.presets[Number($('#preset').value)];
async function savePreset() {
  let p;
  try { p = Edge.validateProfile(S.work); } catch (e) { toast(e.message, 'error'); return; }
  if (!p.label) p.label = `Preset ${S.presets.length + 1}`;
  const i = S.presets.findIndex(x => x.label === p.label);
  if (i >= 0 && !(await confirmDialog({ title: 'Replace preset?', message: `A preset named "${p.label}" already exists.`, confirmText: 'Replace' }))) return;
  if (i >= 0) S.presets[i] = p; else S.presets.push(p);
  await api.savePresets(S.presets);
  renderPresets();
  $('#preset').value = String(i >= 0 ? i : S.presets.length - 1);
  toast(`Saved preset "${p.label}"`, 'success');
}
function loadPreset() {
  const p = selectedPreset();
  if (!p) return;
  S.work = clone(p);
  commit();
  toast(`Loaded "${p.label}". Write it to the controller to use it.`);
}
async function deletePreset() {
  const p = selectedPreset();
  if (!p || !(await confirmDialog({ title: 'Delete preset?', message: `"${p.label}" will be removed from this PC.`, confirmText: 'Delete', danger: true }))) return;
  S.presets.splice(S.presets.indexOf(p), 1);
  await api.savePresets(S.presets);
  renderPresets();
}
async function exportPreset() {
  const p = selectedPreset();
  if (!p) return;
  const f = await api.exportPreset(p);
  if (f) toast('Preset exported', 'success');
}
async function importPreset() {
  const r = await api.importPreset();
  if (!r) return;
  if (r.error) { await alertDialog({ title: 'Import failed', message: r.error }); return; }
  let p;
  try { p = Edge.validateProfile(r.data?.format === 'padforge-preset' ? r.data.profile : r.data); }
  catch (e) { await alertDialog({ title: 'Not a PadForge preset', message: `This file can't be imported (${e.message}).` }); return; }
  const base = p.label || 'Imported preset';
  let name = base, n = 2;
  while (S.presets.some(x => x.label === name)) name = Edge.sanitizeLabel(`${base.slice(0, 34)} (${n++})`);
  p.label = name;
  S.presets.push(p);
  await api.savePresets(S.presets);
  renderPresets();
  $('#preset').value = String(S.presets.length - 1);
  toast(`Imported "${p.label}"`, 'success');
}

/* ======================= header, banner, device ======================= */
function renderStatus() {
  const el = $('#status');
  if (!ctl.connected) {
    el.className = 'status';
    el.innerHTML = '<i class="dot"></i><span>No controller</span>';
  } else {
    const t = ctl.transport, b = ctl.battery;
    el.className = 'status ' + (canOnboard() || (!ctl.isEdge && t) ? 'ok' : 'warn');
    el.innerHTML = `<i class="dot"></i><span>${esc(ctl.model)}</span><span class="sep"></span>`
      + (t ? `${icon(t === 'usb' ? 'usb' : 'bluetooth', 14)}<span>${t === 'usb' ? 'USB' : 'Bluetooth'}</span>` : '<span>Connecting…</span>')
      + (S.liveRate ? `<span class="sep"></span><span class="speed" title="Measured polling rate: fresh input ${S.liveRate} times a second">${icon('bolt', 13)}${S.liveRate} Hz</span>` : '')
      + (b?.percent != null ? `<span class="sep"></span>${batteryIcon(b)}<span>${b.percent}%</span>` : '');
  }
  $('#connect').textContent = ctl.connected ? 'Reconnect' : 'Connect';
}

function renderBanner() {
  const el = $('#banner');
  let t = null, kind = 'info';
  if (!ctl.connected) t = ['No controller connected.', 'Plug in your DualSense Edge with a USB cable. PadForge connects automatically.'];
  else if (!ctl.isEdge) t = [`${ctl.model} connected.`, 'Onboard profiles need a DualSense Edge. You can still design profiles and save them as presets.'];
  else if (ctl.transport === 'bt') { t = ['Connected over Bluetooth.', 'Plug in a USB cable to read and write onboard profiles.']; kind = 'warn'; }
  el.hidden = !t;
  if (t) {
    el.className = 'banner ' + kind;
    el.innerHTML = `${icon(kind === 'warn' ? 'bluetooth' : 'gamepad', 19)}<span><b>${esc(t[0])}</b> ${esc(t[1])}</span>`
      + (!ctl.connected ? '<button class="btn sm ghost" data-action="help">Not connecting?</button><button class="btn sm" data-action="connect">Connect</button>' : '');
  }
}

/**
 * "Controller not connecting" help: asks Windows what it sees and which apps could hold the controller,
 * then names the most likely cause. Closes itself as soon as the controller connects.
 */
let helpModal = null;
function showConnectHelp() {
  if (helpModal) return;
  const body = document.createElement('div');
  body.innerHTML = `<div class="diag-box info" data-x="diag">${icon('refresh', 16)}<div><b>Checking what Windows sees…</b></div></div>
    <p>These steps fix almost every case:</p>
    <ol class="steps">
      <li><div><b>Use a USB data cable.</b> Some cables only charge. Use the one that came with the controller, plugged straight into the PC rather than a hub or keyboard port.</div></li>
      <li><div><b>Close apps that take over the controller.</b> <span data-x="apps">Checking this PC…</span></div></li>
      <li><div><b>Unplug the controller, wait 3 seconds, and plug it back in.</b> PadForge connects by itself when it appears.</div></li>
      <li><div><b>Still nothing?</b> Export a problem report from the <b>Device</b> tab (Export diagnostics) and send it with a screenshot.</div></li>
    </ol>`;
  const m = helpModal = openModal({
    title: 'Controller not connecting', body,
    actions: [{ text: 'Close', value: false, role: 'cancel' }, { text: 'Try again', value: true, role: 'confirm', kind: 'primary' }],
    onClose: retry => { helpModal = null; if (retry) connect(); },
  });
  Promise.all([api.usbScan().catch(() => []), api.conflicts().catch(() => null)]).then(([devices, r]) => {
    const d = diagnose(devices, r);
    S.lastDiag = { devices, conflicts: r, diagnosis: d, when: new Date().toISOString() };
    log('info', `Troubleshooter: ${d.cause}; Windows sees ${devices.map(x => `${x.model}/${x.transport}/${x.status}`).join(', ') || 'no controller'}`);
    const diag = $('[data-x=diag]', m.body);
    if (diag) {
      diag.className = `diag-box ${d.kind}`;
      diag.innerHTML = `${icon(d.kind === 'info' ? 'info' : 'alert', 16)}<div><b>${esc(d.title)}</b><span>${esc(d.text)}</span></div>`;
    }
    const el = $('[data-x=apps]', m.body);
    if (!el) return;
    const found = [...(r?.apps || []).map(a => a.name), ...(r?.services?.HidHide && r.services.HidHide !== 'not-installed' ? ['HidHide (it can hide the controller from apps)'] : [])];
    el.innerHTML = found.length
      ? `Found on this PC: <b>${found.map(esc).join(', ')}</b>. Close them fully, including from the system tray, then try again.`
      : 'None found running right now (Steam, DSX, DS4Windows, reWASD, HidHide), so this is probably not the cause.';
  });
}

function renderDevice() {
  const info = $('#devInfo');
  if (!ctl.connected) {
    info.innerHTML = `<div class="empty">${icon('gamepad', 30)}<p>No controller connected</p><p class="muted">Plug it in with a USB cable, or pair it over Bluetooth, then click Connect.</p></div>`;
  } else {
    const f = ctl.firmware, b = ctl.battery, t = ctl.transport;
    const rows = [
      ['Model', esc(ctl.model)],
      ['Connection', t ? `${icon(t === 'usb' ? 'usb' : 'bluetooth', 15)}${t === 'usb' ? 'USB' : 'Bluetooth'}` : 'Detecting…'],
      ['Battery', b?.percent != null ? `<span class="batt">${batteryIcon(b, 20)}${b.percent}%${b.full ? ' · Full' : b.charging ? ' · Charging' : ''}</span>` : b?.error ? 'Charging error' : '—'],
      ['Firmware', f ? `${formatHex32(f.firmware)}${f.buildDate ? ` <span class="muted">built ${esc(f.buildDate)}</span>` : ''}` : '—'],
      ['Hardware', f ? formatHex32(f.hardware) : '—'],
      ['Feature version', f ? formatUpdateVersion(f.updateVersion) : '—'],
      ['Onboard profiles', !ctl.isEdge ? 'Not available on this model' : S.slots ? `${S.slots.filter(s => s.assigned).length} of 4 slots in use` : t === 'usb' ? 'Reading…' : 'Connect with USB'],
    ];
    info.innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
  }
  $('#rumble').disabled = !ctl.connected || !ctl.transport;
}

const TESTER_KEYS = ['L2', 'L1', 'R1', 'R2', 'UP', 'LEFT', 'DOWN', 'RIGHT', 'TRIANGLE', 'CIRCLE', 'CROSS', 'SQUARE',
  'CREATE', 'OPTIONS', 'PS', 'TOUCH', 'MUTE', 'L3', 'R3', 'FNL', 'FNR', 'PADL', 'PADR'];
let testerChips = {};
function buildTester() {
  $('#tester').innerHTML = `
    <div class="chips">${TESTER_KEYS.map(k => `<div class="chip" data-k="${k}" title="${esc(NAME[k])}">${glyphIcon(k, 20)}<span>${esc(SHORT[k])}</span></div>`).join('')}</div>
    <div class="analog">
      ${['L', 'R'].map(s => `<div class="stickpad"><svg viewBox="-50 -50 100 100" aria-hidden="true"><circle class="ring" r="44"/><circle class="ring faint" r="22"/><path class="axis" d="M-44 0H44M0 -44V44"/><circle class="sdot" id="t${s}" r="6"/></svg><span>${s === 'L' ? 'Left' : 'Right'} stick <b id="t${s}v">0%</b></span></div>`).join('')}
      <div class="tbars">${['l2', 'r2'].map(t => `<div class="tbar"><span>${t.toUpperCase()}</span><div class="bar"><i id="t-${t}"></i></div><b id="t-${t}v">0%</b></div>`).join('')}</div>
    </div>`;
  testerChips = Object.fromEntries($$('#tester .chip').map(el => [el.dataset.k, el]));
}
function updateTester(p) {
  for (const k of TESTER_KEYS) testerChips[k].classList.toggle('on', p.buttons.has(k));
  const pos = v => ((v - 128) / 128) * 44;
  const mag = (x, y) => Math.min(100, Math.round(Math.hypot(x - 128, y - 128) / 1.28));
  for (const [s, x, y] of [['L', p.lx, p.ly], ['R', p.rx, p.ry]]) {
    $(`#t${s}`).setAttribute('cx', pos(x).toFixed(1));
    $(`#t${s}`).setAttribute('cy', pos(y).toFixed(1));
    $(`#t${s}v`).textContent = `${mag(x, y)}%`;
  }
  for (const [t, v] of [['l2', p.l2], ['r2', p.r2]]) {
    $(`#t-${t}`).style.width = `${(v / 2.55).toFixed(1)}%`;
    $(`#t-${t}v`).textContent = `${Math.round(v / 2.55)}%`;
  }
}

/* ======================= live input ======================= */
let latest = null, livePending = false;
ctl.onInput = (p, t) => {
  meter.push(t, p.seq, p.sensorTs);
  latest = p;
  if (!livePending) { livePending = true; requestAnimationFrame(flushLive); setTimeout(flushLive, 50); }
};
function flushLive() {
  if (!livePending) return;
  livePending = false;
  const p = latest;
  if (!p) return;
  updatePaddle(p);
  if (S.view === 'customize') {
    diagram.setPressed(p.buttons);
    diagram.setAnalog(p);
    $('#l2Live').style.width = `${(p.l2 / 2.55).toFixed(1)}%`;
    $('#r2Live').style.width = `${(p.r2 / 2.55).toFixed(1)}%`;
  } else if (S.view === 'device') updateTester(p);
}

ctl.addEventListener('change', () => {
  renderStatus(); renderBanner();
  if (ctl.connected && helpModal) { helpModal.close(false); toast(`${ctl.model} connected`, 'success'); }
  if (!ctl.connected) {
    meter.reset(); diagram.clearLive(); latest = null; S.ocAtTarget = null;
    S.liveRate = null; renderSpeed(); renderStatus();
    $('#l2Live').style.width = '0'; $('#r2Live').style.width = '0';
    S.slots = null; renderSlots(); renderDevice();
    return;
  }
  if (canOnboard() && !S.slots && !S.busy && !ctl.connecting) readEdge({ silent: true });
  else if (!canOnboard() && S.slots) { S.slots = null; renderSlots(); }
  renderDevice();
});
ctl.addEventListener('battery', () => { renderStatus(); if (S.view === 'device') renderDevice(); });

async function connect() {
  try {
    S.slots = null;
    renderSlots();
    if (!(await ctl.connect(true))) { toast('No Sony controller found.', 'error'); showConnectHelp(); }
  } catch (e) {
    toast(e.message, 'error', 6000);
    log('warn', `Connect failed: ${e.message}`);
    showConnectHelp();
  }
}

/* ======================= measured speed (header chip + badge) ======================= */
// Round to a standard rate when within ~12% (timing jitter), otherwise to the nearest 50 Hz.
const nominalRate = v => [250, 500, 1000, 2000, 4000, 8000].find(s => Math.abs(v - s) / s <= 0.12) ?? Math.round(v / 50) * 50;
// Shown only when the rate is measured, and it uses the lower of "received" and "fresh data", so it never overstates.
function renderSpeed() {
  const r = S.liveRate;
  $('#speedBadge').hidden = !r;
  if (!r) return;
  const times = r / 250, ms = 1000 / r;
  $('#sbIcon').innerHTML = icon('bolt', 24);
  $('#sbTitle').textContent = `Full speed: ${r} Hz`;
  $('#sbText').textContent = `${Number.isInteger(times) ? times : times.toFixed(1)}× faster than a standard DualSense (250 Hz). Your controller sends fresh input every ${ms >= 1 ? ms.toFixed(0) : String(Number(ms.toFixed(2)))} ms.`;
}
setInterval(() => { if (S.view === 'test') renderTest(); }, 500);
setInterval(() => {
  const st = ctl.connected ? meter.stats(2000) : null;
  const fresh = st && (st.ctrlHz ?? st.hz);
  const low = st && Math.min(st.hz, fresh);
  const rate = st && st.hz >= 900 && fresh >= 900 ? nominalRate(low) : null;
  if (rate !== S.liveRate) { S.liveRate = rate; renderStatus(); renderSpeed(); }
}, 1000);

// Keep looking for the controller while none is connected. Windows sends no "plugged in" event when
// another app (Steam, DS4Windows…) lets go of a controller, so retry quietly every few seconds.
let retryNoted = false;
setInterval(() => {
  if (ctl.connected || ctl.connecting || ctl.hold) return;
  ctl.connect(false).catch(e => { if (!retryNoted) { retryNoted = true; log('warn', `Background connect failed: ${e.message}`); } });
}, 2500);

/* ======================= overclock ======================= */
// Once the controller is measured at the target rate over USB, the overclock steps are folded away.
function renderOcGuide() {
  const at = S.ocAtTarget;
  $('#ocOk').hidden = !at;
  if (at) $('#ocOkTitle').textContent = `Your controller already runs at ${at} Hz. No overclock needed.`;
  $('#ocSteps').hidden = !!at && !S.ocShowSteps;
  $('#ocSteps').classList.toggle('below', !!at);
  $('#ocShowSteps').textContent = S.ocShowSteps ? 'Hide steps' : 'Show steps anyway';
}

setInterval(() => {
  if (S.view !== 'overclock') return;
  const st = meter.stats(2000);
  const target = Number($('#target').value);
  if (st && ctl.transport === 'usb' && st.hz >= target * 0.9 && (st.ctrlHz == null || st.ctrlHz >= target * 0.9)) S.ocAtTarget = Math.round(st.hz / 50) * 50;
  renderOcGuide();
  const set = (id, v) => { $(id).textContent = v; };
  if (!st) {
    ['#hz', '#ctrlHz', '#sAvg', '#sP99', '#sMax', '#sJit', '#sStale', '#sDrops'].forEach(id => set(id, '—'));
    drawIntervals($('#chart'), [], 1000 / target);
    set('#verdict', ctl.connected ? 'Waiting for input reports…' : 'Connect a controller to measure.');
    return;
  }
  set('#hz', Math.round(st.hz));
  set('#ctrlHz', st.ctrlHz ? Math.round(st.ctrlHz) : '—');
  set('#sAvg', `${st.mean.toFixed(2)} ms`);
  set('#sP99', `${st.p99.toFixed(2)} ms`);
  set('#sMax', `${st.max.toFixed(2)} ms`);
  set('#sJit', `${st.sd.toFixed(2)} ms`);
  set('#sStale', st.stalePct == null ? '—' : `${st.stalePct.toFixed(1)}%`);
  set('#sDrops', String(st.drops));
  drawIntervals($('#chart'), meter.recentIntervals(400), 1000 / target);
  const now = nominalRate(st.hz), driverOn = S.ocDriver === 'running';
  let v;
  if (ctl.transport === 'bt') v = 'Over Bluetooth the controller sets its own rate. Overclocking only applies over USB. Plug in a USB-C cable, then apply a rate.';
  else if (st.hz >= target * 0.9) v = `Running at your ${target} Hz target. The Test tab shows the minimum, average and maximum.`;
  else if (target > 1000 && !S.advanced) v = `Your controller is at ${now} Hz. ${target} Hz is above the 1000 Hz full-speed USB limit, so PadForge will not apply it until you turn on Advanced rates. Most DualSense Edge controllers cannot produce new data faster than 1000 Hz.`;
  else if (target > 1000) v = `Advanced ${target} Hz patches Windows USB drivers in memory. Apply asks you to confirm that. Memory Integrity usually has to be off, and PadForge will not turn it off. The Test tab shows the measured rate.`;
  else if (!driverOn && st.hz >= 900) v = `Your controller is at ${now} Hz, its normal top speed over USB. Apply ${target} Hz below if you want to try to raise it, then confirm it on the Test tab.`;
  else if (!driverOn) v = `Stock rate (about ${now} Hz). Apply ${target} Hz below. PadForge asks for administrator approval and changes only this controller.`;
  else if (st.hz >= 900) v = `The overclock driver is running, but the controller still reports about ${now} Hz. Unplug the USB-C cable and plug it back in. If it stays here, that is the controller's limit.`;
  else v = `The overclock driver is running, but the rate is only about ${now} Hz. Unplug the USB-C cable and plug it back in so the new interval is used.`;
  if (st.ctrlHz && st.hz > 320 && st.ctrlHz < st.hz * 0.8) v += ` Only about ${Math.round(st.ctrlHz)} reports a second carry new data.`;
  set('#verdict', v);
}, 250);

function renderBenchButton() {
  $('#benchRun').disabled = S.benchRunning;
  $('#benchRun').innerHTML = S.benchRunning ? '<span class="spin"></span><span>Measuring…</span>' : `${icon('play', 14)}<span>Run ${BENCH_MS / 1000}-second test</span>`;
}

async function runBenchmark() {
  if (!ctl.connected) { toast('Connect a controller first.', 'error'); return; }
  if (S.benchRunning) return;
  S.benchRunning = true;
  renderBenchButton();
  const bar = $('#benchProgress'), fill = bar.firstElementChild;
  bar.hidden = false;
  fill.style.transition = 'none'; fill.style.width = '0';
  void fill.offsetWidth;
  fill.style.transition = `width ${BENCH_MS}ms linear`; fill.style.width = '100%';
  const r = await meter.record(BENCH_MS);
  S.benchRunning = false;
  bar.hidden = true;
  renderBenchButton();
  if (!r) { toast('Not enough input to measure. Is the controller still connected?', 'error'); return; }
  S.bench = { ...r, when: Date.now(), transport: ctl.transport, model: ctl.model };
  store.set('bench', S.bench);
  renderBench();
  log('info', `Benchmark: ${r.hz.toFixed(1)} Hz received, ${r.ctrlHz ? r.ctrlHz.toFixed(1) : '?'} Hz fresh, p99 ${r.p99.toFixed(2)} ms`);
}

function renderBench() {
  const r = S.bench, base = S.benchBase, out = $('#benchOut');
  if (!r) {
    out.innerHTML = `<div class="bench-empty">${icon('gauge', 26)}<p>Run a test before and after overclocking to see the difference. Keep the controller still or moving; it doesn't matter.</p></div>`;
    return;
  }
  const isBase = base && base.when === r.when;
  const cmp = base && !isBase
    ? `<span class="compare">Baseline ${Math.round(base.hz)} Hz → <b>${Math.round(r.hz)} Hz</b><span class="${r.hz >= base.hz ? 'up' : 'down'}">${r.hz >= base.hz ? '+' : ''}${Math.round((r.hz / base.hz - 1) * 100)}%</span></span>` : '';
  out.innerHTML = `
    <div class="bench-grid">
      <div class="bstat big" title="Average reports your PC received per second during the test."><span>${Math.round(r.hz)}</span><small>Hz received</small></div>
      <div class="bstat big" title="Reports per second that carried new data, by the controller's own clock."><span>${r.ctrlHz ? Math.round(r.ctrlHz) : '—'}</span><small>Hz fresh data</small></div>
      <div class="bstat" title="The typical time between reports. Half were faster, half slower."><b>${r.p50.toFixed(2)} ms</b><small>Median interval</small></div>
      <div class="bstat" title="99% of reports arrived faster than this. It shows how bad the occasional slow report is."><b>${r.p99.toFixed(2)} ms</b><small>99th percentile</small></div>
      <div class="bstat" title="How uneven the timing was. Lower means smoother input."><b>${r.sd.toFixed(2)} ms</b><small>Jitter (σ)</small></div>
      <div class="bstat" title="Share of reports that repeated old data instead of sending new data."><b>${r.stalePct == null ? '—' : `${r.stalePct.toFixed(1)}%`}</b><small>Repeated data</small></div>
    </div>
    ${histogramSvg(r.histogram)}
    <div class="bench-foot">${cmp}<span class="muted">${esc(r.model)} · ${r.transport === 'usb' ? 'USB' : 'Bluetooth'} · ${esc(new Date(r.when).toLocaleString())}</span>
      <button class="btn sm ghost" id="benchBase" ${isBase ? 'disabled' : ''}>${isBase ? `${icon('check', 14)}<span>Baseline</span>` : 'Set as baseline'}</button></div>`;
  $('#benchBase').onclick = () => {
    S.benchBase = S.bench;
    store.set('benchBase', S.benchBase);
    renderBench();
    toast('Saved as baseline. Run another test after overclocking to compare.', 'success');
  };
}

async function refreshOc() {
  const s = await api.ocStatus();
  S.ocDriver = s;
  const el = $('#ocState');
  el.className = 'pill ' + (s === 'running' ? 'ok' : s === 'installed' ? 'warn' : '');
  el.innerHTML = s === 'running' ? `${icon('check', 13)}<span>Driver running</span>` : s === 'installed' ? 'Driver installed, not running' : 'Driver not installed';
}

function renderTest() {
  const el = $('#testConn');
  if (!el) return;
  let kind = '', title = 'No controller', detail = 'Plug the DualSense Edge into a USB-C port with a data cable.';
  if (ctl.connected && ctl.transport === 'usb') {
    kind = 'usb'; title = 'USB';
    detail = 'Connected through the controller’s USB-C port. Overclocking applies to this connection.';
  } else if (ctl.connected && ctl.transport === 'bt') {
    kind = 'bt'; title = 'Bluetooth';
    detail = 'Overclocking does not apply over Bluetooth. Plug in a USB-C cable to change the polling rate or edit profiles.';
  } else if (ctl.connected) {
    title = 'Detecting…';
    detail = 'Waiting for the first input report, which tells USB from Bluetooth.';
  }
  el.className = 'conn ' + kind;
  el.innerHTML = `<div><b>${esc(title)}</b><span>${esc(detail)}</span></div>`;
  $('#testModel').textContent = ctl.connected ? ctl.model : 'No controller';
  const st = ctl.connected ? meter.stats(2000) : null;
  const rates = ctl.connected ? meter.rates(5) : null;
  $('#testHz').textContent = st ? String(Math.round(st.hz)) : '—';
  $('#testFresh').textContent = st?.ctrlHz ? String(Math.round(st.ctrlHz)) : '—';
  $('#testMin').textContent = rates ? String(rates.min) : '—';
  $('#testAvg').textContent = rates ? String(Math.round(rates.avg)) : '—';
  $('#testMax').textContent = rates ? String(rates.max) : '—';
  $('#testGaps').textContent = st
    ? `Gap between reports over the last 2 seconds: min ${st.min.toFixed(2)} ms, average ${st.mean.toFixed(2)} ms, max ${st.max.toFixed(2)} ms.`
    : 'Gap between reports: —';
  let verdict = 'Connect a controller. Move a stick if the numbers stay blank.';
  if (ctl.connected && !st) verdict = 'Waiting for input reports…';
  else if (ctl.transport === 'bt') verdict = 'These numbers are the Bluetooth rate. They will not change when you apply a USB overclock.';
  else if (st && !rates) verdict = 'Collecting a few seconds of input for the minimum, average and maximum.';
  else if (ctl.transport === 'usb' && st) {
    const asked = Number($('#target')?.value);
    verdict = `Measured USB rate: about ${Math.round(st.hz)} reports a second.`;
    if (asked) verdict += ` The Overclock tab is set to ${asked} Hz.`;
  }
  $('#testVerdict').textContent = verdict;
  const link = ctl.link;
  const rows = ctl.connected ? [
    ['Model', esc(ctl.model)],
    ['Connection', ctl.transport === 'usb' ? 'USB (USB-C)' : ctl.transport === 'bt' ? 'Bluetooth' : 'Detecting…'],
    ['Product id', ctl.dev?.productId != null ? `0x${ctl.dev.productId.toString(16).padStart(4, '0')}` : '—'],
    ['Profile reports', link ? (link.profileInterface ? 'Report 0x73 answered on this interface' : 'Report 0x73 did not answer on this interface') : '—'],
    ['HID interfaces', link?.split ? 'Input and profiles are on different interfaces' : 'One interface'],
    ['Feature report ids', link?.featureReports?.length ? link.featureReports.map(n => '0x' + n.toString(16)).join(' ') : 'Not listed by Windows'],
  ] : [['Controller', 'Not connected']];
  $('#testInfo').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
  $('#testRaw').textContent = ctl.lastRaw ? `report 0x${ctl.lastRaw.id.toString(16)}  ${ctl.lastRaw.hex}` : '—';
  const oc = $('#testOc');
  if (oc) oc.textContent = S.lastOc || 'No overclock attempt yet.';
  $('#testTrace').innerHTML = S.trace.length
    ? S.trace.map(t => `<li>${esc(new Date(t.at).toLocaleTimeString())}  ${esc(t.dir)} ${esc(t.kind)} 0x${t.id.toString(16)}  ${t.bytes} bytes${t.error ? `  FAILED ${esc(t.error)}` : ''}</li>`).join('')
    : '<li>None yet. A profile read or write will show up here.</li>';
  const tray = $('#setTray'), login = $('#setLogin');
  if (tray && document.activeElement !== tray) tray.checked = !!S.settings.closeToTray;
  if (login && document.activeElement !== login) login.checked = !!S.settings.openAtLogin;
}

async function applyRate() {
  if (ctl.transport !== 'usb') {
    await alertDialog({
      title: 'Use the USB-C cable',
      message: 'Overclocking only changes the USB connection. Plug the controller in with a USB-C data cable. Bluetooth keeps its own rate.',
    });
    return;
  }
  const hz = Number($('#target').value);
  if (!SAFE_HZ.includes(hz) && !ADVANCED_HZ.includes(hz)) {
    await alertDialog({ title: 'PadForge will not set that rate', message: `${hz} Hz is not a rate PadForge can set.` });
    return;
  }
  if (hz > 1000 && !S.advanced) {
    await alertDialog({
      title: 'PadForge will not set that rate',
      message: `${hz} Hz is above 1000 Hz. Turn on Advanced rates if you accept the warning.`,
      detail: 'Advanced rates patch Windows USB drivers in memory and usually need Memory Integrity off. PadForge will not turn it off. Most Edge controllers cannot produce new data faster than 1000 Hz. The Test tab shows the measured rate.',
    });
    return;
  }
  if (hz > 1000) {
    let mi = { on: false };
    try { mi = await api.memoryIntegrity(); } catch { mi = { on: false }; }
    if (mi.on) {
      await alertDialog({
        title: 'Turn off Memory Integrity first',
        message: `${hz} Hz patches Windows USB drivers in memory. Core isolation is on, so Windows will block that driver. Nothing was changed.`,
        detail: 'PadForge will not turn it off. Open Windows Security, then Device security, then Core isolation, and turn Memory integrity Off. Restart Windows. Then click Apply this rate again.',
      });
      return;
    }
    if (!(await confirmDialog({
      title: `Set ${hz} Hz? This patches Windows`,
      danger: true,
      confirmText: 'I understand, ask for administrator approval',
      message: `${hz} Hz uses the included patching driver. It changes the Windows USB drivers in memory. Some anti-cheat games may refuse to run while that is on.`,
      detail: 'Memory Integrity is off right now. PadForge will not turn it on or off. One administrator prompt installs the driver if needed, sets the rate, and restarts the controller. Revert to default removes the filter, turns the patches off, and puts the NoPatch driver back. Restart Windows after that so patches still in memory are gone. The Test tab shows the measured rate.',
    }))) return;
  } else {
    let ms;
    try { ms = intervalForHz(hz); } catch (e) { await alertDialog({ title: 'Cannot apply that rate', message: e.message }); return; }
    if (!(await confirmDialog({
      title: `Set the USB rate to ${hz} Hz?`,
      confirmText: 'Ask for administrator approval',
      message: `PadForge will ask Windows for administrator permission, then set this controller's USB polling interval to ${ms} ms (${hz} reports a second on full-speed USB).`,
      detail: 'This uses the included NoPatch driver. It does not patch Windows, does not turn off Memory Integrity, and does not change controller firmware. Only your DualSense is affected.',
    }))) return;
  }
  const pid = ctl.dev?.productId ?? 0x0df2;
  ctl.hold = true;
  let result;
  try {
    if (ctl.connected) { try { await ctl.release(); } catch (e) { log('warn', `Release before overclock failed: ${e.message}`); } }
    result = await api.applyRate({ hz, pid });
  } finally { ctl.hold = false; }
  S.lastOc = `${new Date().toLocaleTimeString()}  ${result.ok ? 'ok' : 'failed'}${result.code ? ` [${result.code}]` : ''}  ${result.message || ''}`;
  log(result.ok ? 'info' : 'warn', `Apply ${hz} Hz: ${S.lastOc}`);
  if (S.view === 'test') renderTest();
  if (!result.ok && (result.code === 'memory-integrity' || /Memory Integrity/i.test(result.message || ''))) {
    toast('Memory Integrity blocked the high-rate driver', 'error', 7000);
    await alertDialog({ title: 'Turn off Memory Integrity, then try again', message: result.message });
  } else if (result.ok) {
    toast('Rate set. Check the Test tab.', 'success', 6000);
    await alertDialog({ title: 'Polling rate requested', message: result.message });
  } else {
    toast(result.message, 'error', 7000);
    await alertDialog({ title: 'Polling rate was not changed', message: result.message });
  }
  setTimeout(() => ctl.connect(false).catch(() => {}), 1200);
}

async function revertRate() {
  if (ctl.transport !== 'usb') {
    await alertDialog({
      title: 'Use the USB-C cable',
      message: 'Plug the controller in with a USB-C data cable so PadForge can remove the filter from that USB device.',
    });
    return;
  }
  if (!(await confirmDialog({
    title: 'Revert to the controller’s own rate?',
    confirmText: 'Ask for administrator approval',
    message: 'PadForge will remove the hidusbf filter from your DualSense USB device and delete the polling interval it set.',
    detail: 'This also turns off a 2000 Hz or faster patch and puts the NoPatch driver back. Restart Windows once after that so patches still in memory are gone. PadForge does not restart Windows for you. The driver service stays installed. Controller firmware is not changed.',
  }))) return;
  const pid = ctl.dev?.productId ?? 0x0df2;
  ctl.hold = true;
  let result;
  try {
    if (ctl.connected) { try { await ctl.release(); } catch (e) { log('warn', `Release before revert failed: ${e.message}`); } }
    result = await api.revertRate({ pid });
  } finally { ctl.hold = false; }
  S.lastOc = `${new Date().toLocaleTimeString()}  ${result.ok ? 'ok' : 'failed'}${result.code ? ` [${result.code}]` : ''}  ${result.message || ''}`;
  log(result.ok ? 'info' : 'warn', `Revert rate: ${S.lastOc}`);
  if (S.view === 'test') renderTest();
  toast(result.ok ? 'Reverted. Check the Test tab.' : result.message, result.ok ? 'success' : 'error', 6000);
  await alertDialog({ title: result.ok ? 'Controller set back to its own rate' : 'Nothing was reverted', message: result.message });
  setTimeout(() => ctl.connect(false).catch(() => {}), 1200);
}

/* ======================= fresh start ======================= */
async function scanConflicts() {
  const list = $('#conflictList');
  list.innerHTML = '<li class="info">Checking your PC…</li>';
  let r = null;
  try { r = await api.conflicts(); } catch (e) { log('warn', `Conflict scan failed: ${e.message}`); }
  if (!r) { list.innerHTML = `<li class="warn">${icon('alert', 16)}<div><b>Couldn't check this PC</b>Try Check again.</div></li>`; return; }
  S.conflicts = r;
  const items = [];
  const svc = r.services;
  if (svc.hidusbf !== 'not-installed') {
    items.push({ kind: 'warn', title: `USB overclock driver (hidusbf) is ${svc.hidusbf === 'running' ? 'active' : 'installed'}`,
      text: 'An overclock from PadForge or another tool is set up on this PC. Revert to default on this page puts your controller back to its own rate.',
      button: '<button class="btn sm" data-fresh="driver">How to remove</button>' });
  } else items.push({ kind: 'ok', title: 'No USB overclock driver installed', text: 'Your controller runs at its stock polling rate.' });
  for (const a of r.apps) {
    items.push({ kind: 'warn', title: `${a.name} is running`,
      text: 'It can take over the controller or change its settings while it runs. Close it fully (also from the system tray) before using PadForge.' });
  }
  if (!r.apps.length) items.push({ kind: 'ok', title: 'No other controller apps running', text: 'Nothing else is competing for your controller.' });
  if (svc.HidHide !== 'not-installed') {
    items.push({ kind: 'warn', title: 'HidHide is installed',
      text: "It can hide your controller from other apps, including PadForge. If PadForge can't find your controller, turn hiding off in HidHide or allow PadForge there." });
  }
  if (svc.ViGEmBus !== 'not-installed') {
    items.push({ kind: 'info', title: 'ViGEmBus is installed', text: 'A virtual-controller driver used by DS4Windows and DSX. Harmless while those apps are closed.' });
  }
  items.sort((a, b) => (a.kind === 'warn' ? 0 : 1) - (b.kind === 'warn' ? 0 : 1));
  list.innerHTML = items.map(i => `<li class="${i.kind}">${icon(i.kind === 'ok' ? 'check' : i.kind === 'warn' ? 'alert' : 'info', 16)}<div><b>${esc(i.title)}</b>${esc(i.text)}</div>${i.button || ''}</li>`).join('');
}

function showDriverRemoval() {
  const body = document.createElement('div');
  body.innerHTML = `<p>Click <b>Revert to default</b> on this page and approve the administrator prompt. PadForge removes the filter from your DualSense and restarts it. The driver service stays installed so another device that already uses it is not broken.</p>
    <p class="muted">That puts the controller back to its own rate. It does not uninstall the driver from Windows, and it does not change controller firmware. Then open the Test tab.</p>`;
  openModal({ title: 'Remove the overclock from this controller', body, actions: [{ text: 'Done', value: true, role: 'confirm', kind: 'primary' }], onClose: () => scanConflicts() });
}

function resetEverything() {
  const profilesOk = canOnboard() && S.slots?.some(s => s.assigned && s.crcOk && !s.readOnly);
  const body = document.createElement('div');
  body.innerHTML = `<p>Choose what to reset. This can't be undone, except controller profiles, which are backed up first.</p>
    <div class="opt-list">
      <label class="opt-check"><input type="checkbox" id="rsSettings" checked><span><b>PadForge settings</b><small>Benchmark results, baseline, and target rate.</small></span></label>
      <label class="opt-check"><input type="checkbox" id="rsPresets"><span><b>Presets saved on this PC</b><small>Deletes every saved preset. Preset files you exported are not touched.</small></span></label>
      <label class="opt-check${profilesOk ? '' : ' disabled'}"><input type="checkbox" id="rsProfiles" ${profilesOk ? '' : 'disabled'}><span><b>Controller profiles back to default</b><small>${profilesOk
        ? 'Each custom profile gets default buttons, linear sticks and the full trigger range. Names are kept. The built-in default profile is left alone. All four slots are backed up first.'
        : 'Connect a DualSense Edge with a USB cable to include this.'}</small></span></label>
    </div>
    <p class="muted">To remove an overclock driver, use <b>How to remove</b> in the Fresh start list.</p>`;
  openModal({
    title: 'Reset everything?', body, className: 'narrow', initialFocus: '[data-dialog=cancel]',
    actions: [{ text: 'Cancel', value: false, role: 'cancel' }, { text: 'Reset', value: true, role: 'confirm', kind: 'danger' }],
    onClose: ok => { if (ok) doReset({ settings: $('#rsSettings', body).checked, presets: $('#rsPresets', body).checked, profiles: $('#rsProfiles', body).checked }); },
  });
}

async function doReset({ settings, presets, profiles }) {
  const done = [];
  if (settings) {
    ['bench', 'benchBase', 'ocTool', 'target'].forEach(k => store.del(k));
    S.bench = null; S.benchBase = null;
    $('#target').value = '1000';
    meter.reset();
    renderBench();
    S.settings = await api.updateSettings({ closeToTray: true, openAtLogin: false, toldTray: false });
    renderTest();
    done.push('PadForge settings');
  }
  if (presets) {
    S.presets = [];
    await api.savePresets([]);
    renderPresets();
    done.push('saved presets');
  }
  if (profiles && canOnboard() && S.slots) {
    const targets = S.slots.filter(s => s.assigned && s.crcOk && !s.readOnly);
    setBusy(true, 'Resetting profiles…');
    try {
      await api.saveBackup({ format: 'padforge-backup', when: Date.now(), firmware: ctl.firmware, slots: S.slots.map(({ selector, name, chunks }) => ({ selector, name, chunks })) });
      for (const s of targets) await Edge.writeProfile(ctl.dev, s, Edge.defaultProfile(s.label || s.name));
      S.busy = false;
      await readEdge({ silent: true });
      done.push(`${targets.length} controller profile${targets.length === 1 ? '' : 's'}`);
      const skipped = S.slots.filter(s => s.assigned && !s.crcOk).length;
      if (skipped) toast(`${skipped} profile${skipped > 1 ? 's' : ''} with unrecognized data ${skipped > 1 ? 'were' : 'was'} left untouched.`);
    } catch (e) {
      toast(`Resetting controller profiles failed: ${e.message}. Restore backup can undo it.`, 'error', 7000);
      log('error', `Profile reset failed: ${e.message}`);
    } finally { setBusy(false); }
  }
  if (done.length) { toast(`Reset ${done.join(', ')}.`, 'success'); log('info', `Fresh start: reset ${done.join(', ')}`); }
}

/* ======================= about & diagnostics ======================= */
async function renderAbout() {
  const i = await api.info();
  $('#about').innerHTML = `
    <div class="about"><img src="assets/icon.png" alt="" width="54" height="54">
      <div><div class="about-title">PadForge <span class="muted">${esc(i.version)}</span></div>
      <div class="muted">Electron ${esc(i.electron)} · Chromium ${esc(i.chrome)} · ${esc(i.os)}</div></div></div>
    <ul class="credits">
      <li>Profiles are stored on the controller itself, so they work on PS5, PC and anywhere else, even when PadForge is closed.</li>
      <li>DualSense Edge profile format reverse-engineered by <a class="link" data-link="protocol">steffalon/dualsense-edge-profile-web-application</a> (MIT license).</li>
      <li>USB overclocking uses the included <a class="link" data-link="hidusbf">hidusbf</a> NoPatch driver by SweetLow (public domain). Recent builds are signed with help from Battle Beaver Customs.</li>
      <li>PadForge is an independent tool, not affiliated with or endorsed by Sony Interactive Entertainment. DualSense and PlayStation are trademarks of Sony Interactive Entertainment Inc.</li>
    </ul>
    <div class="btn-row"><button class="btn sm" id="diag">${icon('file', 15)}<span>Export diagnostics…</span></button>
      <button class="btn sm ghost" id="dataFolder">${icon('folder', 15)}<span>Open data folder</span></button></div>
    <p class="hint">If something doesn't work with your controller, the diagnostics file contains the raw profile data and recent log. It's useful for troubleshooting and contains no personal information.</p>`;
  $('#diag').onclick = exportDiagnostics;
  $('#dataFolder').onclick = () => api.openDataFolder();
}

async function exportDiagnostics() {
  const payload = {
    format: 'padforge-diagnostics', generated: new Date().toISOString(), app: await api.info(),
    device: ctl.connected ? { model: ctl.model, productId: ctl.dev.productId, productName: ctl.dev.productName, transport: ctl.transport, firmware: ctl.firmware, battery: ctl.battery } : null,
    slots: S.slots?.map(s => ({ name: s.name, selector: s.selector, readId: s.readId, assigned: s.assigned, crcOk: s.crcOk, label: s.label, map: s.map, sticks: s.sticks, triggers: s.triggers, chunks: s.chunks })) ?? null,
    polling: meter.stats(2000), benchmark: S.bench,
    windowsSees: await api.usbScan().catch(() => null),
    conflicts: await api.conflicts().catch(() => null),
    troubleshooter: S.lastDiag ?? null,
  };
  const f = await api.saveDiagnostics(payload);
  if (f) toast('Diagnostics saved', 'success');
}

/* ======================= navigation & shortcuts ======================= */
function showView(v) {
  S.view = v;
  $$('.tabs [role=tab]').forEach(b => {
    const on = b.dataset.view === v;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  });
  $$('.view').forEach(el => el.classList.toggle('active', el.id === `view-${v}`));
  if (v === 'overclock') { refreshOc(); scanConflicts(); }
  if (v === 'device') renderDevice();
  if (v === 'test') renderTest();
}

document.addEventListener('keydown', e => {
  if (modalOpen()) return;
  if (e.target.closest?.('.tabs') && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
    const tabs = $$('.tabs [role=tab]'), i = tabs.findIndex(t => t.classList.contains('active'));
    const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    showView(next.dataset.view); next.focus();
    return;
  }
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const k = e.key.toLowerCase(), typing = e.target.matches?.('input[type=text], textarea');
  if (k === 'z' && !e.shiftKey && !typing) { e.preventDefault(); undo(); }
  else if ((k === 'y' || (k === 'z' && e.shiftKey)) && !typing) { e.preventDefault(); redo(); }
  else if (k === 's') { e.preventDefault(); if (!$('#writeEdge').disabled) writeToController(); }
  else if (k === '1' || k === '2' || k === '3' || k === '4') { e.preventDefault(); showView(['customize', 'overclock', 'test', 'device'][Number(k) - 1]); }
});

/* ======================= wiring ======================= */
$$('.tabs [role=tab]').forEach(b => { b.onclick = () => showView(b.dataset.view); });
$$('[data-icon]').forEach(el => el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon, 15)));
$('#setups').innerHTML = SETUPS.map(s => `<button class="setup" data-setup="${s.id}" aria-pressed="false">`
  + `<span class="st-head">${icon(s.icon, 15)}${esc(s.name)}<span class="on">${icon('check', 14)}</span></span><small>${esc(s.desc)}</small></button>`).join('');
$('#setups').addEventListener('click', e => { const b = e.target.closest('[data-setup]'); if (b) applySetup(b.dataset.setup); });
$('#undo').innerHTML = icon('undo', 18);
$('#redo').innerHTML = icon('redo', 18);
$('#resetAll').innerHTML = icon('reset', 18);
$('#undo').onclick = undo;
$('#redo').onclick = redo;
$('#resetAll').onclick = () => { S.work = Edge.defaultProfile(S.work.label); commit(); toast('Everything reset to default. Use Undo to go back.'); };
$('#connect').onclick = connect;
$('#banner').addEventListener('click', e => {
  if (e.target.closest('[data-action=connect]')) connect();
  else if (e.target.closest('[data-action=help]')) showConnectHelp();
});
$('#about').addEventListener('click', e => { const a = e.target.closest('[data-link]'); if (a) { e.preventDefault(); api.openLink(a.dataset.link); } });
$('#writeEdge').onclick = writeToController;
$('#readEdge').onclick = async () => {
  if (isDirty() && !(await confirmDialog({ title: 'Reload from the controller?', message: 'Your edits are kept, and the slot list is refreshed from the controller.', confirmText: 'Reload' }))) return;
  readEdge();
};
$('#restoreEdge').onclick = restoreBackup;
$('#backupFolder').onclick = () => api.openBackupFolder();
$('#savePreset').onclick = savePreset;
$('#loadPreset').onclick = loadPreset;
$('#delPreset').onclick = deletePreset;
$('#exportPreset').onclick = exportPreset;
$('#importPreset').onclick = importPreset;
$('#rumble').onclick = async () => {
  try { await ctl.rumble(); } catch (e) { toast(`Vibration test failed: ${e.message}`, 'error'); log('warn', `Rumble failed: ${e.message}`); }
};
$('#benchRun').onclick = runBenchmark;
$('#scanConflicts').onclick = scanConflicts;
$('#resetAllData').onclick = resetEverything;
$('#conflictList').addEventListener('click', e => { if (e.target.closest('[data-fresh=driver]')) showDriverRemoval(); });
function syncAdvanced() {
  S.advanced = !!$('#advRates').checked;
  $$('#target [data-advanced]').forEach(o => { o.disabled = !S.advanced; });
  if (!S.advanced && Number($('#target').value) > 1000) $('#target').value = '1000';
  store.set('advanced', S.advanced);
  store.set('target', Number($('#target').value));
}
$('#advRates').onchange = () => { syncAdvanced(); S.ocAtTarget = null; };
$('#copyDiag').onclick = async () => {
  try { await api.copyDiagnostics(); toast('Diagnostics copied', 'success'); }
  catch (e) { toast(`Couldn't copy diagnostics: ${e.message}`, 'error'); }
};
$('#target').onchange = e => { store.set('target', Number(e.target.value)); S.ocAtTarget = null; renderOcGuide(); };
$('#ocApply').onclick = () => applyRate();
$('#ocRevert').onclick = () => revertRate();
$('#ocShowSteps').onclick = () => { S.ocShowSteps = !S.ocShowSteps; renderOcGuide(); };

$('#pname').addEventListener('input', e => {
  S.work.label = e.target.value;
  $('#nameCount').textContent = `${e.target.value.length}/${Edge.LABEL_MAX}`;
  renderActions();
});
$('#pname').addEventListener('change', () => { S.work.label = Edge.sanitizeLabel(S.work.label); commit(); });
[0, 1].forEach(i => {
  const p = i ? 'r' : 'l';
  $(`#${p}Preset`).innerHTML = Edge.CURVES.map(([n], k) => `<option value="${k}">${n}</option>`).join('') + '<option value="custom" disabled hidden>Custom</option>';
  $(`#${p}Preset`).addEventListener('change', e => {
    const preset = Number(e.target.value), step = preset === 0 ? 0 : 5;
    S.work.sticks[i] = { preset, step, values: Edge.curveValues(preset, step) };
    commit();
  });
  $(`#${p}Step`).addEventListener('input', e => {
    const s = S.work.sticks[i];
    if (!Edge.CURVES[s.preset] || s.preset === 0) return;
    const step = Number(e.target.value);
    S.work.sticks[i] = { preset: s.preset, step, values: Edge.curveValues(s.preset, step) };
    renderEditor();
  });
  $(`#${p}Step`).addEventListener('change', commit);
});
[['l2', 0], ['r2', 1]].forEach(([p, i]) => {
  $(`#${p}Min`).addEventListener('input', e => { const t = S.work.triggers[i]; t[0] = Math.min(Number(e.target.value), t[1] - 1); renderEditor(); });
  $(`#${p}Max`).addEventListener('input', e => { const t = S.work.triggers[i]; t[1] = Math.max(Number(e.target.value), t[0] + 1); renderEditor(); });
  $(`#${p}Min`).addEventListener('change', commit);
  $(`#${p}Max`).addEventListener('change', commit);
});

/* ======================= start ======================= */
(async function init() {
  $('#ver').textContent = `v${api.version}`;
  try { S.settings = await api.settings(); } catch { /* settings are optional until the host is ready */ }
  renderTest();
  api.onNav?.(v => showView(v));
  $('#setTray').onchange = async e => { S.settings = await api.updateSettings({ closeToTray: e.target.checked }); };
  $('#setLogin').onchange = async e => { S.settings = await api.updateSettings({ openAtLogin: e.target.checked }); };
  buildTester();
  S.bench = store.get('bench', null);
  S.benchBase = store.get('benchBase', null);
  S.advanced = !!store.get('advanced', false);
  $('#advRates').checked = S.advanced;
  const savedTarget = Number(store.get('target', 1000));
  $('#target').value = String(!S.advanced && savedTarget > 1000 ? 1000 : savedTarget);
  syncAdvanced();
  S.baseline = snap();
  history.reset(S.baseline);
  await loadPresets();
  renderEditor(); renderSlots(); renderStatus(); renderBanner(); renderDevice();
  renderBench(); renderBenchButton(); renderAbout(); refreshOc();
  try { await ctl.connect(false); } catch (e) { msg(e.message, 'bad'); }
  if (SELFTEST) runSelfTest({ S, ctl, meter, mock, api, Edge, showView });
})();
