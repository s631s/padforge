// USB polling-rate plan for a DualSense / DualSense Edge.
//
// hidusbf (SweetLow) is a lower filter on one USB device. It replaces that device's
// endpoint bInterval. On a full-speed device the interval is in milliseconds:
// 1 ms = 1000 Hz, 2 ms = 500 Hz, 4 ms = 250 Hz, 8 ms = 125 Hz.
// DualSense and DualSense Edge enumerate as full-speed USB, so 1000 Hz is the top
// rate of the NoPatch driver. Faster rates use hidusbf's patching build.
// Its own 2 kHz–8 kHz note says the old 31 Hz and 62 Hz slots (bInterval 32 and 16)
// become 2000/4000 or 4000/8000 depending on the patch level. The 2025 note says
// those builds differ only by PatchUSBXHCI: 2 = 2k–4k, 3 = 4k–8k.

export const SAFE_RATES = Object.freeze([
  { hz: 125, bInterval: 8 },
  { hz: 250, bInterval: 4 },
  { hz: 500, bInterval: 2 },
  { hz: 1000, bInterval: 1 },
]);

export const ADVANCED_RATES = Object.freeze([
  { hz: 2000, bInterval: 32, patchUsbXhci: 2, patchUsbPort: 1 },
  { hz: 4000, bInterval: 16, patchUsbXhci: 2, patchUsbPort: 1 },
  { hz: 8000, bInterval: 16, patchUsbXhci: 3, patchUsbPort: 1 },
]);

export const SAFE_HZ = Object.freeze(SAFE_RATES.map(r => r.hz));
export const ADVANCED_HZ = Object.freeze(ADVANCED_RATES.map(r => r.hz));

export function ratePlan(hz) {
  const n = Number(hz);
  const safe = SAFE_RATES.find(r => r.hz === n);
  if (safe) return { hz: n, bInterval: safe.bInterval, kind: 'nopatch', patchUsbXhci: 0, patchUsbPort: 0 };
  const adv = ADVANCED_RATES.find(r => r.hz === n);
  if (!adv) throw new Error(`${n} Hz is not a rate PadForge can set.`);
  return { hz: n, bInterval: adv.bInterval, kind: 'patch', patchUsbXhci: adv.patchUsbXhci, patchUsbPort: adv.patchUsbPort };
}

// USB\VID_054C&PID_0DF2\<id>  or the interface node USB\VID_054C&PID_0DF2&MI_03\<id>
const INSTANCE = /^USB\\VID_054C&PID_(0DF2|0CE6)(?:&MI_[0-9A-F]{2})?\\/i;

export function intervalForHz(hz) {
  const row = SAFE_RATES.find(r => r.hz === Number(hz));
  if (!row) throw new Error(`${hz} Hz is above the full-speed USB limit PadForge will set. Choose 125, 250, 500 or 1000.`);
  return row.bInterval;
}

export function hzForInterval(bInterval) {
  return SAFE_RATES.find(r => r.bInterval === Number(bInterval))?.hz ?? null;
}

export function normPid(pid) {
  if (pid == null || pid === '') return null;
  if (typeof pid === 'number') return pid.toString(16).toUpperCase().padStart(4, '0');
  const hex = String(pid).replace(/^0x/i, '');
  if (!/^[0-9A-F]{4}$/i.test(hex)) throw new Error(`Not a USB product id: ${pid}`);
  return hex.toUpperCase();
}

export function sonyUsbInstances(ids, pid) {
  const want = normPid(pid);
  return (Array.isArray(ids) ? ids : []).map(id => String(id)).filter(id => {
    const m = id.match(INSTANCE);
    return !!m && (!want || m[1].toUpperCase() === want);
  });
}

/**
 * Devices hidusbf should attach to. The composite parent (no &MI_) owns the USB
 * endpoints. If Windows only lists an interface node, use the HID interface (MI_03).
 */
export function targetInstances(ids, pid) {
  const list = sonyUsbInstances(ids, pid);
  const parents = list.filter(id => !/&MI_/i.test(id));
  if (parents.length) return parents;
  const hid = list.filter(id => /&MI_03/i.test(id));
  if (hid.length) return hid;
  return list.slice(0, 1);
}

/** Throws if the instance is not a Sony DualSense USB node or the rate is not one PadForge can set. */
export function assertSafeTarget(instanceId, hz) {
  if (!INSTANCE.test(String(instanceId))) {
    throw new Error('Refusing to change a device that is not a DualSense or DualSense Edge on USB.');
  }
  return { instanceId: String(instanceId), ...ratePlan(hz) };
}

export function planApply(instanceIds, hz) {
  const targets = (Array.isArray(instanceIds) ? instanceIds : [instanceIds]).map(id => assertSafeTarget(id, hz));
  if (!targets.length) throw new Error('No DualSense USB device to update.');
  const { instanceId, ...plan } = targets[0];
  return { action: 'apply', ...plan, instances: targets.map(t => t.instanceId) };
}

/** Turn an elevation attempt into a message that does not call a failed launch a dismissed prompt. */
export function classifyElevation({ code = null, stdout = '', stderr = '', logText = '' } = {}) {
  const raw = [stdout, stderr, logText].map(s => String(s || '')
    .replace(/<S[^>]*>([^<]*)<\/S>/gi, '$1 ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/#<\s*CLIXML/gi, ' '))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 900);
  const declined = Number(code) === 1223 || /cancell?ed by the user/i.test(raw) || /\b1223\b/.test(raw);
  if (declined) {
    return { ok: false, code: 'uac-declined', message: 'You closed the administrator prompt. Nothing was changed.' };
  }
  // "elevated exit N" means RunAs started a process. Exit 1 here is the script failing, not a missing prompt.
  // ConsentPromptBehaviorAdmin=0 never shows a prompt; that is fine when the script succeeds.
  if (/elevated exit\b/i.test(raw) || /elevated as\b/i.test(raw)) {
    const detail = raw ? ` Details: ${raw}` : '';
    return { ok: false, code: 'elevated-failed', message: `The administrator step ran and failed. Nothing was changed.${detail}` };
  }
  const detail = raw ? ` Windows said: ${raw}` : ` Exit code ${code == null ? 'unknown' : code}.`;
  return {
    ok: false,
    code: 'uac-launch-failed',
    message: `PadForge could not open the administrator prompt. Nothing was changed.${detail}`,
  };
}

export function planRevert(instanceIds) {
  const instances = (Array.isArray(instanceIds) ? instanceIds : [instanceIds]).map(id => {
    if (!INSTANCE.test(String(id))) throw new Error('Refusing to change a device that is not a DualSense or DualSense Edge on USB.');
    return String(id);
  });
  if (!instances.length) throw new Error('No DualSense USB device to revert.');
  return { action: 'revert', instances };
}
