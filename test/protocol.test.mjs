import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as DS from '../src/shared/dualsense.mjs';
import * as Edge from '../src/shared/edge.mjs';
import { describePnp, summarizePnp, diagnose } from '../src/shared/pnp.mjs';
import { classifyElevation, intervalForHz, planApply, planRevert, ratePlan, targetInstances } from '../src/shared/overclock.mjs';
import { secondRates } from '../src/shared/rate.mjs';
import { anticheatFromTasklist, writeFailureText } from '../src/shared/anticheat.mjs';

test('describePnp reads USB and Bluetooth instance IDs and drops serial numbers', () => {
  const usb = describePnp({ InstanceId: 'HID\\VID_054C&PID_0DF2&MI_03\\7&1A2B3C4D&0&0000', Status: 'OK' });
  assert.deepEqual(usb, { model: 'DualSense Edge', vid: '054C', pid: '0DF2', transport: 'USB', status: 'OK', sony: true, supported: true });
  const bt = describePnp({ InstanceId: 'HID\\{00001124-0000-1000-8000-00805f9b34fb}_VID&0002054c_PID&0ce6\\9&AABBCCDDEEFF&0&0000', Status: 'OK' });
  assert.equal(bt.model, 'DualSense'); assert.equal(bt.transport, 'Bluetooth');
  assert.ok(!JSON.stringify(bt).includes('AABBCC'));
  assert.equal(describePnp({ InstanceId: 'HID\\VID_054C&PID_09CC\\x', Status: 'OK' }).supported, false);
  assert.equal(describePnp({ InstanceId: 'HID\\VID_2DC8&PID_6012\\x', Status: 'OK' }).sony, false);
  assert.equal(describePnp({ InstanceId: 'ROOT\\SYSTEM\\0001' }), null);
});

test('diagnose names the cause of a missing controller', () => {
  const edge = summarizePnp([{ InstanceId: 'HID\\VID_054C&PID_0DF2&MI_03\\a', Status: 'OK' }, { InstanceId: 'HID\\VID_054C&PID_0DF2&MI_03&COL02\\b', Status: 'OK' }]);
  assert.equal(edge.length, 1);
  assert.equal(diagnose([], null).cause, 'not-visible');
  assert.equal(diagnose(edge, { apps: [{ name: 'Steam' }], services: {} }).cause, 'blocked');
  assert.match(diagnose(edge, { apps: [{ name: 'Steam' }], services: {} }).text, /Steam/);
  assert.equal(diagnose(summarizePnp([{ InstanceId: 'HID\\VID_054C&PID_0DF2\\a', Status: 'Error' }]), null).cause, 'device-error');
  assert.equal(diagnose(summarizePnp([{ InstanceId: 'HID\\VID_054C&PID_05C4\\a', Status: 'OK' }]), null).cause, 'unsupported');
  assert.equal(diagnose(summarizePnp([{ InstanceId: 'HID\\VID_2DC8&PID_6012\\a', Status: 'OK' }]), null).cause, 'not-sony');
});

const blankChunks = readId => [0, 1, 2].map(k => { const a = new Array(64).fill(0); a[0] = readId + k; return a; });
const asRead = (slot, bufs) => bufs.map((b, k) => { const a = Array.from(b); a[0] = slot.readId + k; return a; });
const SLOT = Edge.SLOTS[0];
const sample = () => ({
  label: 'Ranked FPS',
  map: Edge.identityMap(),
  sticks: [{ preset: 2, step: 7 }, { preset: 1, step: 3 }],
  triggers: [[20, 230], [0, 200]],
});

test('crc32 matches the standard check value', () => {
  assert.equal(DS.crc32([...Buffer.from('123456789')]), 0xcbf43926);
  assert.equal(DS.crc32([0x31, 0x32], [0x33, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39]), 0xcbf43926);
});

test('wire IDs match the onboard profile format', () => {
  assert.equal(DS.WIRE.UP, 0x00);
  assert.equal(DS.WIRE.RIGHT, 0x01);
  assert.equal(DS.WIRE.DOWN, 0x02);
  assert.equal(DS.WIRE.LEFT, 0x03);
  assert.equal(DS.WIRE.TRIANGLE, 0x07);
  assert.equal(DS.WIRE.L3, 0x0d);
  assert.equal(DS.WIRE.PADR, 0x0f);
  assert.equal(DS.WIRE.OPTIONS, 0x10);
  assert.equal(DS.WIRE.TOUCH, 0x11);
});

test('default curve is the identity line', () => {
  assert.deepEqual(Edge.curveValues(0, 0), [128, 128, 196, 196, 225, 225]);
  for (let p = 0; p < Edge.CURVES.length; p++) for (let n = 0; n <= 10; n++) {
    const v = Edge.curveValues(p, n);
    assert.equal(v.length, 6);
    assert.ok(v.every(x => x >= 0 && x <= 255));
    assert.equal(Edge.curveStep(p, v) !== null, true);
  }
});

test('the built-in default profile is never written', async () => {
  const slot = Edge.SLOTS.find(s => s.selector === Edge.FIXED_SELECTOR);
  assert.equal(slot.readOnly, true);
  assert.equal(Edge.SAVE_SELECTOR, 0x60);
  let sent = false;
  await assert.rejects(
    () => Edge.writeProfile({ sendFeatureReport() { sent = true; } }, slot, sample()),
    /built-in default profile/,
  );
  assert.equal(sent, false);
  await assert.rejects(() => Edge.restoreSlot({}, { selector: 0x63, chunks: [new Array(64).fill(1), new Array(64).fill(1), new Array(64).fill(1)] }), /built-in default profile/);
});

test('a failed save names Easy Anti-Cheat or BattlEye when one is running', () => {
  const csv = '"EasyAntiCheat_EOS.exe","1234","Console","1","12,345 K"\n"BEService.exe","99","Services","0","1,000 K"\n"FortniteClient-Win64-Shipping.exe","50","Console","1","9 K"\n';
  assert.deepEqual(anticheatFromTasklist(csv), ['EasyAntiCheat_EOS.exe', 'BEService.exe']);
  assert.deepEqual(anticheatFromTasklist('"notepad.exe","1","Console","1","1 K"'), []);
  const text = writeFailureText('Failed to write the feature report.', ['EasyAntiCheat_EOS.exe']);
  assert.match(text, /tried the save twice/);
  assert.match(text, /Close the game/);
  assert.match(text, /EasyAntiCheat_EOS.exe/);
  assert.match(writeFailureText('nope', []), /Restore backup/);
  assert.match(Edge.switchHint({ key: 'SQUARE' }), /under the left thumbstick and tap Square once/);
  assert.match(Edge.switchHint({ key: 'SQUARE' }), /turn it off or unplug it/);
});

test('paddle to D-pad right and paddle to Square use the controller map indexes', () => {
  const slot = { ...SLOT, chunks: blankChunks(SLOT.readId) };
  const p = sample();
  p.map[DS.WIRE.PADL] = DS.WIRE.RIGHT;
  p.map[DS.WIRE.PADR] = DS.WIRE.SQUARE;
  const d = Edge.decode(asRead(slot, Edge.buildWrite(slot, p)));
  assert.equal(d.map[14], 1);
  assert.equal(d.map[15], 6);
  assert.equal(DS.KEYS[d.map[14]], 'RIGHT');
  assert.equal(DS.KEYS[d.map[15]], 'SQUARE');
});

test('buildWrite -> decode round trip', () => {
  const slot = { ...SLOT, chunks: blankChunks(SLOT.readId) };
  const p = sample();
  p.map[DS.WIRE.CROSS] = DS.WIRE.TRIANGLE;
  p.map[DS.WIRE.TRIANGLE] = DS.WIRE.CROSS;
  p.map[DS.WIRE.PADL] = DS.WIRE.SQUARE;
  const bufs = Edge.buildWrite(slot, p);
  assert.equal(bufs.length, 3);
  for (const b of bufs) { assert.equal(b.length, 64); assert.equal(b[0], SLOT.selector); }
  const d = Edge.decode(asRead(slot, bufs));
  assert.equal(d.label, 'Ranked FPS');
  assert.equal(d.map[DS.WIRE.CROSS], DS.WIRE.TRIANGLE);
  assert.equal(d.map[DS.WIRE.PADL], DS.WIRE.SQUARE);
  assert.deepEqual(d.sticks.map(s => [s.preset, s.step]), [[2, 7], [1, 3]]);
  assert.deepEqual(d.triggers, [[20, 230], [0, 200]]);
  assert.equal(d.crcOk, true);
});

test('per-chunk CRC is crc32(0xA3 + chunk with the CRC bytes zeroed)', () => {
  const bufs = Edge.buildWrite({ ...SLOT, chunks: blankChunks(SLOT.readId) }, sample());
  for (const b of bufs) {
    const copy = Uint8Array.from(b); copy.fill(0, 60, 64);
    assert.equal(DS.u32(b, 60), DS.crc32([0xa3], copy));
  }
});

test('read-modify-write keeps unknown bytes and stamps the save time', () => {
  const chunks = blankChunks(SLOT.readId);
  chunks[2][28] = 0xc0; chunks[2][40] = 0x1c; chunks[0][3] = 0x42;
  const savedAt = 0x010203040506;
  const bufs = Edge.buildWrite({ ...SLOT, chunks }, sample(), { savedAt });
  assert.equal(bufs[2][28], 0xc0);
  assert.equal(bufs[2][40], 0x1c);
  assert.equal(bufs[0][3], 0x42);
  assert.deepEqual(Array.from(bufs[2].slice(34, 40)), [0x06, 0x05, 0x04, 0x03, 0x02, 0x01]);
  assert.equal(Edge.decode(asRead(SLOT, bufs)).crcOk, true);
});

test('an empty slot can be turned into a profile', () => {
  const chunks = blankChunks(SLOT.readId);
  chunks[0][1] = 16;
  const bufs = Edge.buildWrite({ ...SLOT, chunks }, sample(), { savedAt: 1000 });
  assert.equal(bufs[0][1], 0);
  assert.ok(bufs[1].slice(28, 44).some(b => b !== 0));
  const d = Edge.decode(asRead(SLOT, bufs));
  assert.equal(d.crcOk, true);
  assert.equal(d.label, 'Ranked FPS');
  assert.equal(d.map[DS.WIRE.LEFT], DS.WIRE.LEFT);
});

test('names are UTF-16LE, up to 40 units, across two chunks', () => {
  const slot = { ...SLOT, chunks: blankChunks(SLOT.readId) };
  const long = 'Café ☆ ' + 'x'.repeat(60);
  const bufs = Edge.buildWrite(slot, { ...sample(), label: long });
  const d = Edge.decode(asRead(slot, bufs));
  assert.equal(d.label.length, 40);
  assert.ok(d.label.startsWith('Café ☆ '));
  assert.equal(bufs[0][6], 'C'.charCodeAt(0));
  assert.equal(bufs[0][7], 0);
  const star = 'Café ☆'.indexOf('☆');
  assert.equal(bufs[0][6 + 2 * star] | (bufs[0][7 + 2 * star] << 8), 0x2606);
});

test('sanitizeLabel strips control characters and never splits surrogate pairs', () => {
  assert.equal(Edge.sanitizeLabel('  a\u0007b\n '), 'ab');
  const s = 'x'.repeat(39) + '😀';
  assert.equal(Edge.sanitizeLabel(s), 'x'.repeat(39));
});

test('custom stick curves from the controller are preserved when untouched', () => {
  const chunks = blankChunks(SLOT.readId);
  chunks[2][30] = 2; chunks[1][44] = 4;
  [11, 22, 33, 44, 55, 66].forEach((v, i) => { chunks[1][47 + i] = v; });
  const d0 = Edge.decode(chunks);
  assert.equal(d0.sticks[0].step, null);
  const bufs = Edge.buildWrite({ ...SLOT, chunks }, { ...sample(), sticks: [d0.sticks[0], { preset: 0, step: 0 }] });
  assert.deepEqual(Array.from(bufs[1].slice(47, 53)), [11, 22, 33, 44, 55, 66]);
});

test('validation rejects bad input', () => {
  const slot = { ...SLOT, chunks: blankChunks(SLOT.readId) };
  assert.throws(() => Edge.buildWrite(slot, { ...sample(), label: '   ' }), /name/);
  assert.throws(() => Edge.buildWrite(slot, { ...sample(), map: [1, 2, 3] }), /button map/);
  assert.throws(() => Edge.buildWrite(slot, { ...sample(), map: Array(16).fill(0x12) }), /button map/);
  assert.throws(() => Edge.buildWrite(slot, { ...sample(), triggers: [[200, 100], [0, 255]] }), /trigger/);
  assert.throws(() => Edge.buildWrite(slot, { ...sample(), sticks: [{ preset: 9, step: 1 }, { preset: 0, step: 0 }] }), /sensitivity/);
});

test('whole-profile CRC detects corrupted data', () => {
  const slot = { ...SLOT, chunks: blankChunks(SLOT.readId) };
  const chunks = asRead(slot, Edge.buildWrite(slot, sample()));
  assert.equal(Edge.decode(chunks).crcOk, true);
  chunks[2][12] ^= 1;
  assert.equal(Edge.decode(chunks).crcOk, false);
});

test('parseInput: USB report', () => {
  const d = new Uint8Array(63);
  d[0] = 10; d[1] = 20; d[4] = 99; d[6] = 7;
  d[7] = 0x08 | 0x20;           // hat released, Cross
  d[8] = 0x01 | 0x20;           // L1, Options
  d[9] = 0x40 | 0x10;           // left back button, left Fn
  new DataView(d.buffer).setUint32(27, 123456, true);
  d[52] = 0x18;                 // charging, level 8
  const p = DS.parseInput(0x01, new DataView(d.buffer));
  assert.equal(p.transport, 'usb');
  assert.deepEqual([...p.buttons].sort(), ['CROSS', 'FNL', 'L1', 'OPTIONS', 'PADL']);
  assert.equal(p.lx, 10); assert.equal(p.l2, 99); assert.equal(p.seq, 7);
  assert.equal(p.sensorTs, 123456);
  assert.deepEqual(p.battery, { percent: 85, charging: true, full: false, error: false });
});

test('parseInput: Bluetooth enhanced and simple reports', () => {
  const d = new Uint8Array(77);
  d[1 + 7] = 0x00;              // hat up
  d[1 + 52] = 0x23;
  const p = DS.parseInput(0x31, new DataView(d.buffer));
  assert.equal(p.transport, 'bt');
  assert.ok(p.buttons.has('UP'));
  assert.equal(p.battery.full, true);
  const s = DS.parseInput(0x01, new DataView(new Uint8Array([1, 2, 3, 4, 0x48, 0, 0, 5, 6]).buffer));
  assert.equal(s.simple, true);
  assert.ok(s.buttons.has('CIRCLE'));
  assert.equal(s.r2, 6);
});

test('buildOutput: USB rumble and Bluetooth CRC', () => {
  const u = DS.buildOutput('usb', 0, { left: 100, right: 200 });
  assert.equal(u.reportId, 0x02);
  assert.equal(u.data.length, 47);
  assert.equal(u.data[2], 200); assert.equal(u.data[3], 100);
  const b = DS.buildOutput('bt', 3, { left: 1, right: 2 });
  assert.equal(b.reportId, 0x31);
  assert.equal(b.data.length, 77);
  assert.equal(b.data[0], 0x30);
  assert.equal(DS.u32(b.data, 73), DS.crc32([0xa2, 0x31], b.data.subarray(0, 73)));
});

test('normalizeFeature handles reports with and without the ID byte', () => {
  const withId = new Uint8Array(64); withId[0] = 0x20; withId[5] = 9;
  assert.equal(DS.normalizeFeature(0x20, new DataView(withId.buffer))[5], 9);
  const noId = new Uint8Array(63); noId[4] = 9;
  const a = DS.normalizeFeature(0x20, new DataView(noId.buffer));
  assert.equal(a[0], 0x20); assert.equal(a[5], 9);
  assert.throws(() => DS.normalizeFeature(0x20, new DataView(new Uint8Array(10).buffer)));
});

test('parseFirmwareInfo reads versions and build date', () => {
  const a = new Array(64).fill(0);
  a[0] = 0x20;
  [...'Jun 15 2024'].forEach((c, i) => { a[1 + i] = c.charCodeAt(0); });
  DS.le32(0x0110002a).forEach((v, i) => { a[28 + i] = v; });
  a[44] = 0x19; a[45] = 0x02;
  const f = DS.parseFirmwareInfo(a);
  assert.equal(f.buildDate, 'Jun 15 2024');
  assert.equal(DS.formatHex32(f.firmware), '0x0110002A');
  assert.equal(DS.formatUpdateVersion(f.updateVersion), '2.25');
});

test('1000 Hz stays on the NoPatch plan, and 2000–8000 use the patching plan', () => {
  assert.equal(intervalForHz(1000), 1);
  assert.equal(intervalForHz(500), 2);
  assert.equal(intervalForHz(250), 4);
  assert.equal(intervalForHz(125), 8);
  assert.equal(ratePlan(1000).kind, 'nopatch');
  assert.equal(ratePlan(1000).patchUsbXhci, 0);
  assert.deepEqual(ratePlan(2000), { hz: 2000, bInterval: 32, kind: 'patch', patchUsbXhci: 2, patchUsbPort: 1 });
  assert.equal(ratePlan(4000).bInterval, 16);
  assert.equal(ratePlan(4000).patchUsbXhci, 2);
  assert.equal(ratePlan(8000).patchUsbXhci, 3);
  assert.equal(ratePlan(8000).bInterval, 16);
  assert.throws(() => ratePlan(3000), /not a rate/);
  assert.throws(() => intervalForHz(2000), /1000/);
});

test('overclock plans only touch a DualSense USB device', () => {
  const edge = 'USB\\VID_054C&PID_0DF2\\5&abc&0&1';
  const iface = 'USB\\VID_054C&PID_0DF2&MI_03\\6&abc&0&0000';
  const mouse = 'USB\\VID_046D&PID_C52B\\1&x&0';
  const hid = 'HID\\VID_054C&PID_0DF2&MI_03\\7&x&0&0000';
  assert.deepEqual(targetInstances([iface, edge, mouse, hid], 0x0df2), [edge]);
  assert.deepEqual(targetInstances([iface, mouse], 0x0df2), [iface]);
  assert.deepEqual(targetInstances([edge], 0x0ce6), []);
  const plan = planApply([edge], 1000);
  assert.equal(plan.bInterval, 1);
  assert.equal(plan.kind, 'nopatch');
  assert.deepEqual(plan.instances, [edge]);
  const fast = planApply([edge], 4000);
  assert.equal(fast.kind, 'patch');
  assert.equal(fast.patchUsbXhci, 2);
  assert.equal(fast.bInterval, 16);
  assert.equal(planRevert([edge]).action, 'revert');
  assert.throws(() => planApply([mouse], 1000), /Refusing/);
  assert.throws(() => planApply([hid], 1000), /Refusing/);
  assert.throws(() => planRevert([mouse]), /Refusing/);
});

test('polling min/avg/max uses complete seconds and ignores the second still filling', () => {
  const times = [];
  const perSecond = [100, 0, 200, 50];
  perSecond.forEach((n, s) => { for (let i = 0; i < n; i++) times.push(s * 1000 + 10); });
  for (let i = 0; i < 7; i++) times.push(4300);
  const r = secondRates(times, { seconds: 5, now: 4500 });
  assert.deepEqual(r.buckets, [100, 0, 200, 50]);
  assert.equal(r.min, 0);
  assert.equal(r.max, 200);
  assert.equal(r.avg, (100 + 0 + 200 + 50) / 4);
  const early = [];
  for (let i = 0; i < 80; i++) early.push(2500);
  const warm = secondRates(early, { seconds: 5, now: 4000 });
  assert.deepEqual(warm.buckets, [80]);
  assert.equal(warm.min, 80);
  assert.equal(warm.max, 80);
  assert.equal(secondRates([], { seconds: 5, now: 1000 }), null);
});

test('elevation failures are not reported as a dismissed prompt', () => {
  const declined = classifyElevation({ code: 1223, stderr: 'The operation was canceled by the user.' });
  assert.equal(declined.code, 'uac-declined');
  assert.match(declined.message, /closed the administrator prompt/);
  assert.doesNotMatch(declined.message, /could not open/);
  const ran = classifyElevation({ code: 1, logText: 'requesting administrator approval elevated exit 1' });
  assert.equal(ran.code, 'elevated-failed');
  assert.match(ran.message, /ran and failed/);
  assert.doesNotMatch(ran.message, /could not open/);
  const launched = classifyElevation({ code: 1, stderr: 'Start-Process : Parameter set cannot be resolved.' });
  assert.equal(launched.code, 'uac-launch-failed');
  assert.match(launched.message, /could not open the administrator prompt/);
  assert.match(launched.message, /Parameter set cannot be resolved/);
  assert.doesNotMatch(launched.message, /dismissed/);
  const empty = classifyElevation({ code: 1, stdout: '', stderr: '' });
  assert.equal(empty.code, 'uac-launch-failed');
  assert.match(empty.message, /Exit code 1/);
});

test('the bundled NoPatch driver matches its published checksum', () => {
  const require = createRequire(import.meta.url);
  const { verifyBundledDriver, bundledDriverDir } = require('../src/main/overclock-win.js');
  const dir = bundledDriverDir();
  const found = verifyBundledDriver(dir);
  assert.equal(found.sysSha256, '2f82cdeb36bdaa42ea1933a9b11f3b8e1bdb28e6d3e3da7e65b4631b3375412d');
  assert.equal(found.patchSha256, 'db73a8c259e16a0d02f138650497c1bdec81add66d928f3cf3ff39fad4eb421b');
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'third_party', 'hidusbf');
  const notice = fs.readFileSync(path.join(root, 'NOTICE.txt'), 'utf8');
  assert.match(notice, /Public Domain/);
  assert.match(notice, /NoPatch/);
  assert.match(notice, /Battle Beaver/);
  const sys = fs.readFileSync(path.join(root, 'amd64_as', 'hidusbf.sys'));
  const patch = fs.readFileSync(path.join(root, 'patch', 'hidusbf.sys'));
  assert.equal(createHash('sha256').update(sys).digest('hex'), found.sysSha256);
  assert.equal(createHash('sha256').update(patch).digest('hex'), found.patchSha256);
  assert.ok(sys.length > 10000 && patch.length > 10000);
});
