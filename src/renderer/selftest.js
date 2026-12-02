// End-to-end UI test against the simulated Edge (PADFORGE_SELFTEST=1). Drives the real UI through the DOM.
import { WIRE } from '../shared/dualsense.mjs';

export async function runSelfTest({ S, ctl, meter, mock, api, Edge, showView }) {
  const checks = [];
  const check = (name, pass, info) => checks.push({ name, pass: !!pass, ...(info === undefined ? {} : { info: String(info) }) });
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms = 5000) => {
    const t0 = performance.now();
    while (performance.now() - t0 < ms) { try { if (fn()) return true; } catch { /* keep polling */ } await wait(40); }
    return false;
  };
  const $ = s => document.querySelector(s);
  const dialog = role => document.querySelector(`.modal-backdrop [data-dialog="${role}"]`);
  const answer = async role => { await until(() => dialog(role)); dialog(role).click(); await until(() => !$('.modal-backdrop')); };
  const set = (sel, v, events = ['input', 'change']) => { const el = $(sel); el.value = String(v); events.forEach(t => el.dispatchEvent(new Event(t, { bubbles: true }))); };
  const shot = async name => {
    const toasts = $('#toasts');
    toasts.style.visibility = 'hidden';            // keep notifications out of screenshots
    await wait(300);
    await api.selftestCapture(name);
    toasts.style.visibility = '';
  };
  const slotData = readId => Edge.decode([0, 1, 2].map(k => mock.reports[readId + k]));
  const clickBubble = k => $(`.bubble[data-k="${k}"]`).dispatchEvent(new MouseEvent('click', { bubbles: true }));
  const pick = async (key, target, capture) => {
    clickBubble(key);
    await until(() => $(`.picker .opt[data-t="${target}"]`));
    if (capture) await shot(capture);
    $(`.picker .opt[data-t="${target}"]`).click();
    await until(() => !$('.modal-backdrop'));
  };

  try {
    await until(() => S.slots && !S.busy, 8000);
    check('connects to the Edge over USB', ctl.connected && ctl.isEdge && ctl.transport === 'usb', `${ctl.model} ${ctl.transport}`);
    await until(() => ctl.battery);
    check('reads battery level', ctl.battery?.percent === 55 && ctl.battery.charging, JSON.stringify(ctl.battery));
    check('reads firmware info', ctl.firmware?.firmware === 0x0110002a && ctl.firmware.buildDate === 'Jun 15 2024', JSON.stringify(ctl.firmware));
    check('hides the connection banner once connected', getComputedStyle($('#banner')).display === 'none');
    check('reads all four profile slots', S.slots?.length === 4 && S.slots.filter(s => s.assigned).length === 2);
    check('verifies profile checksums', S.slots.filter(s => s.assigned).every(s => s.crcOk === true));
    check('loads your buttons from the first custom profile', S.selector === 0x60 && S.work.label === 'Mock', `${S.selector} ${S.work.label}`);
    check('shows your buttons and hides the profile list', /Your buttons/.test($('#profileTitle').textContent) && !$('#extraProfiles').open && $('#slot').closest('#extraProfiles'), $('#profileTitle').textContent);
    const fps = [...$('#slot').options].find(o => o.textContent.includes('FPS'));
    check('escapes HTML in profile names', fps && fps.textContent.includes('<i>FPS</i>'), fps?.textContent);

    await wait(1500);
    const st = meter.stats(2000);
    check('measures ~250 Hz polling', st && st.hz > 150 && st.hz < 400, st?.hz?.toFixed(1));
    check('measures the controller clock', st && Math.abs(st.ctrlHz - 250) < 3, st?.ctrlHz?.toFixed(2));
    check('counts no missed reports', st && st.drops === 0, st?.drops);

    // Edit through the UI
    await pick('CROSS', 'TRIANGLE', 'picker');
    await pick('TRIANGLE', 'CROSS');
    await pick('PADL', 'SQUARE');
    check('marks remapped buttons', $('.bubble[data-k="CROSS"]').classList.contains('remapped'));
    check('shows the unsaved badge', $('#dirty').classList.contains('show'));
    $('#undo').click();
    check('undo reverts the last change', S.work.map[WIRE.PADL] === WIRE.PADL);
    $('#redo').click();
    check('redo reapplies it', S.work.map[WIRE.PADL] === WIRE.SQUARE);
    clickBubble('PS');
    await wait(200);
    check('fixed buttons cannot be remapped', !$('.modal-backdrop') && /PS button/.test($('#toasts').textContent));

    check('Balanced setup is active for a default profile', $('[data-setup=balanced]').classList.contains('active'));
    $('[data-setup=competitive]').click();
    check('Competitive setup applies hair triggers and fast sticks', S.work.triggers.flat().join() === '0,102,0,102' && S.work.sticks.map(s => `${s.preset}:${s.step}`).join() === '1:5,5:5', JSON.stringify(S.work.sticks.map(s => [s.preset, s.step])));
    check('setups keep button assignments and show as active', S.work.map[WIRE.CROSS] === WIRE.TRIANGLE && $('[data-setup=competitive]').classList.contains('active') && !$('[data-setup=balanced]').classList.contains('active'));
    await shot('setups');

    set('#pname', 'Café ☆ Pro');
    set('#lPreset', 2, ['change']);
    set('#lStep', 7);
    set('#rPreset', 1, ['change']);
    set('#rStep', 3);
    set('#l2Min', 20); set('#l2Max', 230); set('#r2Max', 200);
    check('draws stick response curves', $('#lCurve .cline') && $('#rCurve .cline'));
    check('explains the chosen curves', /careful adjustments/.test($('#lDesc').textContent) && /small movements/.test($('#rDesc').textContent));
    check('explains the trigger range', /Starts at 8% · full at 90%/.test($('#l2V').textContent) && document.querySelectorAll('.help').length >= 9, $('#l2V').textContent);
    await shot('customize');

    // Write, confirm, verify
    $('#writeEdge').click();
    await answer('confirm');
    await until(() => /verified|failed/i.test($('#edgeMsg').textContent), 8000);
    check('write is verified by read-back', /verified/i.test($('#edgeMsg').textContent), $('#edgeMsg').textContent);
    check('explains the one Fn press', /thumbstick/.test($('#edgeMsg').textContent) && /Square/.test($('#edgeMsg').textContent) && !/takes effect immediately/.test($('#edgeMsg').textContent), $('#edgeMsg').textContent);
    await until(() => /thumbstick/.test($('.modal-backdrop')?.textContent || ''), 3000);
    await answer('confirm');
    const d = slotData(0x73);
    check('controller has the remapped buttons', d.map[WIRE.CROSS] === WIRE.TRIANGLE && d.map[WIRE.TRIANGLE] === WIRE.CROSS && d.map[WIRE.PADL] === WIRE.SQUARE, d.map.join(','));
    check('controller has the Unicode name', d.label === 'Café ☆ Pro', d.label);
    check('controller has the stick curves', d.sticks[0].preset === 2 && d.sticks[0].step === 7 && d.sticks[1].preset === 1 && d.sticks[1].step === 3, JSON.stringify(d.sticks.map(s => [s.preset, s.step])));
    check('controller has the trigger ranges', d.triggers.flat().join() === '20,230,0,200', d.triggers.flat().join());
    check('profile checksum is valid after the write', d.crcOk);
    check('unknown bytes survive the write', mock.reports[0x75][28] === 0xc0);
    check('the built-in default profile is not written', slotData(0x70).label === '<i>FPS</i>');
    check('unsaved badge clears after the write', !$('#dirty').classList.contains('show'));

    // Unsaved-changes guard
    set('#pname', 'Unsaved edit');
    set('#slot', 0x61, ['change']);
    await answer('cancel');
    check('asks before discarding edits', S.selector === 0x60 && S.work.label === 'Unsaved edit', `${S.selector} ${S.work.label}`);
    set('#slot', 0x61, ['change']);
    await answer('confirm');
    check('discarding loads the other slot', S.selector === 0x61 && S.work.label === '', S.work.label);

    // Empty slot can be created on the controller, without PlayStation Accessories.
    set('#slot', 0x61, ['change']);
    await wait(100);
    check('empty slot can be created', !$('#writeEdge').disabled && /empty/i.test($('#slotNote').textContent), $('#slotNote').textContent);
    set('#pname', 'Created');
    $('#writeEdge').click();
    await answer('confirm');
    await until(() => /verified|failed/i.test($('#edgeMsg').textContent), 8000);
    check('writing an empty slot creates the profile', /verified/i.test($('#edgeMsg').textContent) && slotData(0x76).label === 'Created', $('#edgeMsg').textContent + ' / ' + slotData(0x76).label);

    // Corrupted data is flagged and needs explicit confirmation
    mock.corruptCrc(0x73);
    $('#readEdge').click();
    await until(() => !S.busy && S.slots?.find(s => s.selector === 0x60)?.crcOk === false);
    set('#slot', 0x60, ['change']);
    await wait(100);
    check('flags unrecognized profile data', /checksum/i.test($('#slotNote').textContent), $('#slotNote').textContent);
    const writes = mock.device.featureWrites;
    $('#writeEdge').click();
    await until(() => dialog('cancel'));
    check('warns before writing unrecognized data', /Unrecognized/i.test($('.modal-backdrop h2')?.textContent));
    await answer('cancel');
    check('cancel leaves the controller untouched', mock.device.featureWrites === writes);
    mock.corruptCrc(0x73);
    $('#readEdge').click();
    await until(() => !S.busy && S.slots?.find(s => s.selector === 0x60)?.crcOk === true);
    set('#slot', 0x63, ['change']);
    await wait(100);
    const lockedWrites = mock.device.featureWrites;
    check('will not write the locked default profile', $('#writeEdge').disabled && /rejects changes/i.test($('#slotNote').textContent), $('#slotNote').textContent + ' / disabled=' + $('#writeEdge').disabled);
    $('#writeEdge').click();
    await wait(150);
    check('a click on the locked profile sends nothing', mock.device.featureWrites === lockedWrites);

    // Presets
    set('#slot', 0x60, ['change']);
    await wait(100);
    set('#pname', 'Café ☆ Pro');
    $('#savePreset').click();
    await until(() => S.presets.length === 1);
    check('saves a preset', S.presets[0]?.label === 'Café ☆ Pro', S.presets[0]?.label);

    // Device tab
    showView('device');
    await wait(300);
    $('#rumble').click();
    await until(() => mock.outputs.length >= 2, 3000);
    const [on, off] = mock.outputs;
    check('vibration test sends rumble, then stop', on?.id === 0x02 && on.data.length === 47 && on.data[2] === 170 && on.data[3] === 170 && off?.data[2] === 0, JSON.stringify(on?.data.slice(0, 4)));
    check('input tester lights up', document.querySelectorAll('#tester .chip').length === 23);
    await shot('device');

    // Overclock tab
    showView('overclock');
    $('#benchRun').click();
    await until(() => $('#benchOut .hist'), 8000);
    check('benchmark measures ~250 Hz', S.bench && S.bench.hz > 150 && S.bench.hz < 400, S.bench?.hz?.toFixed(1));
    check('benchmark sees fresh data at 250 Hz', S.bench && Math.abs(S.bench.ctrlHz - 250) < 3, S.bench?.ctrlHz?.toFixed(2));
    await shot('overclock');
    check('shows overclock steps at the stock rate', $('#ocOk').hidden && !$('#ocSteps').hidden);
    S.ocAtTarget = 1000;
    await wait(400);
    check('folds the steps away when already at target', !$('#ocOk').hidden && $('#ocSteps').hidden && /1000 Hz/.test($('#ocOkTitle').textContent));
    $('#ocOk').scrollIntoView();
    await shot('at-target');
    $('#ocShowSteps').click();
    check('can still show the steps', !$('#ocSteps').hidden);
    $('#ocShowSteps').click();

    // Fresh start: conflicts, driver guide, reset everything
    await until(() => /DS4Windows is running/.test($('#conflictList').textContent));
    check('finds conflicting apps and overclock drivers', /DS4Windows is running/.test($('#conflictList').textContent) && /hidusbf/.test($('#conflictList').textContent), $('#conflictList').textContent);
    $('[data-fresh=driver]').click();
    await until(() => $('.modal-backdrop'));
    check('explains how to remove the overclock', /Revert to default/.test($('.modal-backdrop').textContent), $('.modal-backdrop').textContent);
    await answer('confirm');
    $('#fresh').scrollIntoView();
    await shot('fresh-start');
    $('#resetAllData').click();
    await until(() => $('#rsProfiles'));
    check('offers to reset controller profiles over USB', !$('#rsProfiles').disabled);
    $('#rsPresets').checked = true;
    $('#rsProfiles').checked = true;
    await shot('reset-dialog');
    await answer('confirm');
    await until(() => /Reset PadForge settings/.test($('#toasts').textContent), 10000);
    const reset = slotData(0x73);
    check('reset puts controller profiles back to default', reset.map.every((v, i) => v === i) && reset.triggers.flat().join() === '0,255,0,255' && reset.sticks.every(s => s.preset === 0) && reset.label === 'Café ☆ Pro', JSON.stringify({ map: reset.map, label: reset.label }));
    check('reset leaves the built-in default alone', slotData(0x70).label === '<i>FPS</i>');
    check('reset clears saved settings and presets', !S.bench && S.presets.length === 0 && /Run a test/.test($('#benchOut').textContent));

    // Full-speed badge (simulated controller switched to 1000 Hz)
    check('no speed badge at the stock rate', $('#speedBadge').hidden && !/Hz/.test($('#status').textContent));
    mock.setRate(1000);
    await until(() => !$('#speedBadge').hidden, 8000);
    check('shows the full-speed badge at 1000 Hz', /Full speed: 1000 Hz/.test($('#sbTitle').textContent) && /4× faster/.test($('#sbText').textContent) && /every 1 ms/.test($('#sbText').textContent), `${$('#sbTitle').textContent} | ${$('#sbText').textContent}`);
    showView('test');
    await until(() => /USB/.test($('#testConn').textContent) && Number($('#testHz').textContent) > 900, 5000);
    check('test screen shows USB and the live rate', /USB/.test($('#testConn').textContent) && /USB-C/.test($('#testConn').textContent) && Number($('#testHz').textContent) > 900, `${$('#testConn').textContent} ${$('#testHz').textContent}`);
    await until(() => Number($('#testMin').textContent) > 0 && Number($('#testMax').textContent) > 0, 6000);
    check('test screen shows min, average and max', Number($('#testMin').textContent) > 0 && Number($('#testAvg').textContent) > 0 && Number($('#testMax').textContent) > 0, [$('#testMin').textContent, $('#testAvg').textContent, $('#testMax').textContent].join('/'));
    check('test screen lists the HID reports that were sent', /feature/.test($('#testTrace').textContent), $('#testTrace').textContent.slice(0, 180));
    await until(() => !$('#paddleHint').hidden && /thumbstick/.test($('#paddleHint').textContent), 4000);
    check('paddle check explains the Fn press when a paddle is unchanged', /Square/.test($('#paddleHint').textContent), $('#paddleHint').textContent);
    await shot('test');
    check('shows the measured rate in the header', /1000 Hz/.test($('#status').textContent), $('#status').textContent);
    document.querySelector('#view-overclock .page').scrollTop = 0;
    await shot('full-speed');
    showView('overclock');
    set('#target', 4000, ['change']);
    await wait(700);
    check('explains that 4000 Hz is above the full-speed limit', /will not apply it/.test($('#verdict').textContent) && /1000 Hz/.test($('#verdict').textContent), $('#verdict').textContent);
    set('#target', 1000, ['change']);
    mock.setRate(250);
    await until(() => $('#speedBadge').hidden, 8000);
    check('removes the badge when the rate drops', $('#speedBadge').hidden && !/Hz/.test($('#status').textContent));

    // Disconnect
    showView('customize');
    set('#pname', 'Café ☆ Pro');
    mock.disconnect();
    await wait(400);
    check('handles a disconnect', !ctl.connected && $('#writeEdge').disabled && /No controller/.test($('#status').textContent));
    check('shows the connection banner when disconnected', getComputedStyle($('#banner')).display !== 'none');
    check('keeps unsaved edits across a disconnect', S.work.label === 'Café ☆ Pro');
    await shot('disconnected');
    $('#banner [data-action=help]').click();
    await until(() => /Windows sees your/.test($('.modal-backdrop')?.textContent || ''));
    const help = $('.modal-backdrop')?.textContent || '';
    check('troubleshooter checks what Windows sees', /Windows sees your DualSense Edge \(USB\), so the cable and port are fine/.test(help), help.slice(0, 200));
    check('troubleshooter names the app holding the controller', /holding or hiding it: DS4Windows/.test(help) && /USB data cable/.test(help));
    await shot('not-connecting');
    // The controller becomes free again without any plug-in event (like closing DS4Windows).
    mock.release();
    await until(() => ctl.connected && !$('.modal-backdrop'), 9000);
    check('reconnects by itself and closes the help', ctl.connected && !$('.modal-backdrop') && /connected/.test($('#toasts').textContent));
    await until(() => S.slots && !S.busy, 5000);
    check('reads profiles again after reconnecting', S.slots?.length === 4);
  } catch (e) {
    check('no exceptions', false, e.stack);
  }
  api.selftestDone({ ok: checks.every(c => c.pass), checks });
}
