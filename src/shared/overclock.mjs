// USB polling-rate plan for a DualSense / DualSense Edge.
//
// hidusbf (SweetLow) is a lower filter on one USB device. It replaces that device's
// endpoint bInterval. On a full-speed device the interval is in milliseconds:
// 1 ms = 1000 Hz, 2 ms = 500 Hz, 4 ms = 250 Hz, 8 ms = 125 Hz.
// DualSense and DualSense Edge enumerate as full-speed USB, so 1000 Hz is the top
// rate that does not require patching the Windows USB host driver. PadForge will
// not set a faster interval than that.

export const SAFE_RATES = Object.freeze([
  { hz: 125, bInterval: 8 },
  { hz: 250, bInterval: 4 },
  { hz: 500, bInterval: 2 },
  { hz: 1000, bInterval: 1 },
]);

export const SAFE_HZ = Object.freeze(SAFE_RATES.map(r => r.hz));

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

/** Throws if the instance is not a Sony DualSense USB node or the rate is not a safe one. */
export function assertSafeTarget(instanceId, hz) {
  if (!INSTANCE.test(String(instanceId))) {
    throw new Error('Refusing to change a device that is not a DualSense or DualSense Edge on USB.');
  }
  const bInterval = intervalForHz(hz);
  return { instanceId: String(instanceId), hz: Number(hz), bInterval };
}

export function planApply(instanceIds, hz) {
  const targets = (Array.isArray(instanceIds) ? instanceIds : [instanceIds]).map(id => assertSafeTarget(id, hz));
  if (!targets.length) throw new Error('No DualSense USB device to update.');
  return { action: 'apply', hz: targets[0].hz, bInterval: targets[0].bInterval, instances: targets.map(t => t.instanceId) };
}

export function planRevert(instanceIds) {
  const instances = (Array.isArray(instanceIds) ? instanceIds : [instanceIds]).map(id => {
    if (!INSTANCE.test(String(id))) throw new Error('Refusing to change a device that is not a DualSense or DualSense Edge on USB.');
    return String(id);
  });
  if (!instances.length) throw new Error('No DualSense USB device to revert.');
  return { action: 'revert', instances };
}
