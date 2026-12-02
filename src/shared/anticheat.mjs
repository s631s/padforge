// Names from tasklist that are known to grab the controller or block feature writes.
const ANTICHEAT = [/^easyanticheat/i, /^beservice/i];

/** Process image names from `tasklist /fo csv` that match a known anti-cheat. */
export function anticheatFromTasklist(csv) {
  const names = [...String(csv || '').matchAll(/^"([^"]+)"/gm)].map(m => m[1]);
  return names.filter(name => ANTICHEAT.some(re => re.test(name)));
}

/** Shown after a profile write fails twice. */
export function writeFailureText(errorMessage, anticheatNames) {
  const tried = `Write failed: ${errorMessage}. PadForge tried the save twice.`;
  const names = (anticheatNames || []).filter(Boolean);
  if (names.length) return `${tried} ${names.join(' and ')} is running. Close the game, then try the save again.`;
  return `${tried} Restore backup can put the previous profile back. If it keeps happening, export a problem report from the Device tab.`;
}
