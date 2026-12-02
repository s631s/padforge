// Connection to a Sony controller over WebHID: pick the interface that actually
// serves profile feature reports, then read input, battery, firmware and rumble.
import { SONY_VID, PID, parseInput, buildOutput, parseFirmwareInfo, normalizeFeature } from '../shared/dualsense.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

function reportIds(dev, kind) {
  const ids = [];
  for (const c of dev.collections || []) for (const r of c[kind] || []) ids.push(r.reportId);
  return ids;
}

export class Controller extends EventTarget {
  constructor(hid, log = () => {}) {
    super();
    this.hid = hid;
    this.log = log;
    this.featureDev = null;
    this.inputDev = null;
    this.transport = null;      // 'usb' | 'bt' | null (unknown until the first report)
    this.firmware = null;
    this.battery = null;
    this.state = null;
    this.link = null;
    this.lastRaw = null;
    this.outSeq = 0;
    this.onInput = null;        // fast path: (parsedReport, timestamp) => void
    this.onTrace = null;        // { dir, kind, id, bytes, at, error? }
    this.onReject = null;       // (deviceId) => void  — ask the host to skip a bad interface next time
    this.hold = false;           // true while an overclock restart must not reopen the device
    hid.addEventListener('disconnect', e => {
      if (e.device === this.featureDev || e.device === this.inputDev) this.lost();
    });
    hid.addEventListener('connect', () => { if (!this.dev) setTimeout(() => this.connect(false).catch(() => {}), 300); });
  }

  get dev() { return this.featureDev || this.inputDev; }
  get connected() { return !!this.dev; }
  get isEdge() { return this.dev?.productId === PID.DUALSENSE_EDGE; }
  get model() {
    if (!this.dev) return '';
    if (this.isEdge) return 'DualSense Edge';
    if (this.dev.productId === PID.DUALSENSE) return 'DualSense';
    return this.dev.productName || 'Sony controller';
  }

  async connect(interactive = true) {
    if (this.hold) return !!this.dev;
    if (this.connecting) return !!this.dev;
    this.connecting = true;
    try { return await this.doConnect(interactive); } finally { this.connecting = false; this.emit(); }
  }

  async probe(dev) {
    const featureIds = reportIds(dev, 'featureReports');
    const inputIds = reportIds(dev, 'inputReports');
    let openedByUs = false;
    try {
      if (!dev.opened) { await dev.open(); openedByUs = true; }
    } catch (e) {
      return { dev, score: -1, error: e.message, openedByUs, featureIds, inputIds, firmware: false, profile: false, input: false };
    }
    let score = 0;
    if (dev.productId === PID.DUALSENSE_EDGE) score += 10;
    else if (dev.productId === PID.DUALSENSE) score += 5;
    else score -= 100;
    if (featureIds.includes(0x73) || featureIds.includes(0x70)) score += 100;
    if (featureIds.includes(0x20)) score += 40;
    const input = inputIds.includes(0x01) || dev.collections == null;
    if (input) score += 20;
    let firmware = false, profile = false;
    try { await dev.receiveFeatureReport(0x20); firmware = true; score += 50; }
    catch { /* this interface has no firmware report */ }
    if (dev.productId === PID.DUALSENSE_EDGE) {
      try { await dev.receiveFeatureReport(0x73); profile = true; score += 80; }
      catch { /* profile reports are on another interface, or this is not an Edge */ }
    }
    return { dev, score, openedByUs, featureIds, inputIds, firmware, profile, input };
  }

  async pick(devs) {
    const ranked = [];
    for (const dev of devs) ranked.push(await this.probe(dev));
    ranked.sort((a, b) => b.score - a.score);
    const usable = ranked.filter(r => r.score >= 0);
    if (!usable.length) return null;
    const feature = usable.find(r => r.profile || r.firmware) || usable[0];
    const input = usable.find(r => r.input) || feature;
    const keep = new Set([feature.dev, input.dev]);
    for (const r of usable) {
      if (!keep.has(r.dev) && r.openedByUs) { try { await r.dev.close(); } catch { /* unused interface */ } }
    }
    return { feature, input };
  }

  async doConnect(interactive) {
    let devs = (await this.hid.getDevices()).filter(d => d.vendorId === SONY_VID);
    if (!devs.length && interactive) devs = await this.hid.requestDevice({ filters: [{ vendorId: SONY_VID }] });
    if (!devs.length) return false;
    const supported = devs.some(d => d.productId === PID.DUALSENSE_EDGE || d.productId === PID.DUALSENSE);
    let picked = await this.pick(devs);
    if (interactive && picked && picked.feature.dev.productId === PID.DUALSENSE_EDGE && !picked.feature.profile) {
      for (const d of devs) this.onReject?.(d.deviceId);
      this.log('warn', 'The first HID interface did not return Edge profile report 0x73. Asking Windows for another.');
      try {
        const more = await this.hid.requestDevice({ filters: [{ vendorId: SONY_VID, productId: PID.DUALSENSE_EDGE }] });
        const extra = more.filter(d => !devs.includes(d));
        if (extra.length) {
          const again = await this.pick([...devs, ...extra]);
          if (again && again.feature.score > picked.feature.score) {
            const keep = new Set([again.feature.dev, again.input.dev]);
            for (const d of [picked.feature.dev, picked.input.dev]) {
              if (!keep.has(d)) { try { await d.close(); } catch { /* unused interface */ } }
            }
            picked = again;
          }
        }
      } catch (e) { this.log('warn', `Could not open another interface: ${e.message}`); }
    }
    if (!picked) {
      if (!supported) throw new Error(`${devs[0].productName || 'This Sony controller'} isn't supported. PadForge works with the PS5 DualSense and DualSense Edge.`);
      throw new Error('Windows would not let PadForge open the controller. Close Steam, DSX or DS4Windows (or turn off HidHide) and try again.');
    }
    this.featureDev = picked.feature.dev;
    this.inputDev = picked.input.dev;
    this.traceWrap(this.featureDev);
    if (this.inputDev !== this.featureDev) this.traceWrap(this.inputDev);
    this.transport = null; this.firmware = null; this.battery = null; this.state = null; this.lastRaw = null;
    this.link = {
      productName: this.inputDev.productName || this.featureDev.productName || '',
      productId: this.featureDev.productId,
      featureScore: picked.feature.score,
      featureReports: picked.feature.featureIds,
      inputReports: picked.input.inputIds,
      profileInterface: picked.feature.profile,
      firmwareInterface: picked.feature.firmware,
      split: this.inputDev !== this.featureDev,
    };
    this.inputDev.oninputreport = e => this.report(e);
    this.emit();
    for (let i = 0; i < 6 && !this.transport; i++) await sleep(50);
    if (!this.transport) { await this.enhance(); await sleep(250); }
    await this.readFirmware();
    const split = this.link.split ? ' (input and profiles are on different HID interfaces)' : '';
    const profiles = this.isEdge ? (this.link.profileInterface ? ', profile reports ok' : ', profile report 0x73 was not on this interface') : '';
    this.log('info', `Connected ${this.model} over ${this.transport || 'unknown link'}${split}${profiles}${this.firmware ? `, firmware ${this.firmware.firmware.toString(16)}` : ''}`);
    return true;
  }

  traceWrap(dev) {
    if (!dev || dev.__padforgeTraced) return;
    const sendF = dev.sendFeatureReport?.bind(dev);
    const recvF = dev.receiveFeatureReport?.bind(dev);
    const sendR = dev.sendReport?.bind(dev);
    const note = entry => {
      try { this.onTrace?.(entry); } catch { /* the page may be closing */ }
      this.log('info', `HID ${entry.dir} ${entry.kind} 0x${entry.id.toString(16)} ${entry.bytes} bytes${entry.error ? ` FAILED ${entry.error}` : ''}`);
    };
    if (sendF) dev.sendFeatureReport = async (id, data) => {
      const bytes = data?.byteLength ?? data?.length ?? 0;
      try { const r = await sendF(id, data); note({ dir: 'out', kind: 'feature', id, bytes, at: Date.now() }); return r; }
      catch (e) { note({ dir: 'out', kind: 'feature', id, bytes, at: Date.now(), error: e.message }); throw e; }
    };
    if (recvF) dev.receiveFeatureReport = async (id) => {
      try {
        const r = await recvF(id);
        note({ dir: 'in', kind: 'feature', id, bytes: r?.byteLength ?? 0, at: Date.now() });
        return r;
      } catch (e) {
        note({ dir: 'in', kind: 'feature', id, bytes: 0, at: Date.now(), error: e.message });
        throw e;
      }
    };
    if (sendR) dev.sendReport = async (id, data) => {
      const bytes = data?.byteLength ?? data?.length ?? 0;
      try { const r = await sendR(id, data); note({ dir: 'out', kind: 'output', id, bytes, at: Date.now() }); return r; }
      catch (e) { note({ dir: 'out', kind: 'output', id, bytes, at: Date.now(), error: e.message }); throw e; }
    };
    dev.__padforgeTraced = true;
  }

  report(e) {
    const p = parseInput(e.reportId, e.data);
    if (!p) return;
    if (this.transport !== p.transport) { this.transport = p.transport; this.emit(); }
    if (p.simple && !this.enhancing) this.enhance();
    const b = p.battery;
    if (b && (!this.battery || b.percent !== this.battery.percent || b.charging !== this.battery.charging || b.full !== this.battery.full)) {
      this.battery = b;
      this.emit('battery');
    }
    this.state = p;
    if (!this.lastRaw || e.timeStamp - this.lastRaw.at > 100) {
      const raw = new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength);
      const n = Math.min(12, raw.length);
      let hex = '';
      for (let i = 0; i < n; i++) hex += (i ? ' ' : '') + raw[i].toString(16).padStart(2, '0');
      this.lastRaw = { id: e.reportId, hex, at: e.timeStamp };
    }
    this.onInput?.(p, e.timeStamp);
  }

  /** Bluetooth starts in a reduced "simple" mode; reading calibration (feature 0x05) enables full reports. */
  async enhance() {
    const dev = this.inputDev || this.featureDev;
    if (!dev) return;
    this.enhancing = true;
    try { await dev.receiveFeatureReport(0x05); } catch { /* not supported: stay in simple mode */ }
    setTimeout(() => { this.enhancing = false; }, 2000);
  }

  async readFirmware() {
    try { this.firmware = parseFirmwareInfo(normalizeFeature(0x20, await this.dev.receiveFeatureReport(0x20), 64)); }
    catch { this.firmware = null; }
  }

  async rumble(ms = 350, strength = 170) {
    const dev = this.inputDev || this.featureDev;
    if (!dev || !this.transport) throw new Error('No controller connected');
    const useV2 = this.isEdge || (this.firmware?.updateVersion ?? 0) >= 0x0215;
    const send = async v => {
      const { reportId, data } = buildOutput(this.transport, this.outSeq++, { left: v, right: v, useV2 });
      await dev.sendReport(reportId, data);
    };
    await send(strength);
    await sleep(ms);
    await send(0);
  }

  /** Close the HID devices so Windows can restart the USB device during an overclock change. */
  async release() {
    const name = this.model || 'controller';
    const devs = [...new Set([this.inputDev, this.featureDev].filter(Boolean))];
    this.featureDev = null; this.inputDev = null;
    for (const d of devs) {
      try { d.oninputreport = null; if (d.opened) await d.close(); } catch { /* already gone */ }
    }
    this.transport = null; this.state = null; this.battery = null; this.firmware = null; this.link = null;
    this.emit();
    this.log('info', `Released ${name} so Windows can restart it`);
  }

  lost() {
    const was = this.model || 'controller';
    if (this.inputDev) this.inputDev.oninputreport = null;
    if (this.featureDev && this.featureDev !== this.inputDev) this.featureDev.oninputreport = null;
    this.featureDev = null; this.inputDev = null;
    this.transport = null; this.state = null; this.battery = null; this.firmware = null; this.link = null;
    this.emit();
    this.log('info', `Disconnected ${was}`);
  }

  emit(type = 'change') { this.dispatchEvent(new Event(type)); }
}
