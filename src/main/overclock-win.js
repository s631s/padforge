// Applies or removes the hidusbf lower filter on a DualSense USB device.
// Nothing here runs unless the user confirms, and the registry edit itself runs
// only after Windows shows the administrator prompt. The patching hidusbf build
// (the one that rewrites USB host drivers in memory) is never installed.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { planApply, planRevert, targetInstances } = require('../shared/overclock.mjs');

const SCRIPT = String.raw`
param([Parameter(Mandatory)][string]$Job, [Parameter(Mandatory)][string]$Result)
$ErrorActionPreference = 'Stop'
function Finish([bool]$Ok, [string]$Message, $Extra) {
  $obj = @{ ok = $Ok; message = $Message }
  if ($Extra) { foreach ($k in $Extra.Keys) { $obj[$k] = $Extra[$k] } }
  ($obj | ConvertTo-Json -Compress) | Set-Content -LiteralPath $Result -Encoding utf8
  if (-not $Ok) { exit 1 }
  exit 0
}
try {
  $job = Get-Content -LiteralPath $Job -Raw -Encoding utf8 | ConvertFrom-Json
  $instances = @($job.instances)
  if (-not $instances.Count) { Finish $false 'No controller was selected.' }
  foreach ($id in $instances) {
    if ($id -notmatch '^USB\\VID_054C&PID_0(DF2|CE6)(\&MI_[0-9A-F]{2})?\\') {
      Finish $false 'Refusing to change a device that is not a DualSense or DualSense Edge on USB.'
    }
  }
  $action = [string]$job.action
  if ($action -eq 'apply') {
    $b = [int]$job.bInterval
    if ($b -notin 1, 2, 4, 8) { Finish $false "Refusing interval $b. PadForge only sets 1, 2, 4 or 8 ms." }
  } elseif ($action -ne 'revert') {
    Finish $false 'Unknown action.'
  }

  $installed = $false
  $svc = & sc.exe query hidusbf 2>&1 | Out-String
  $hasService = $svc -match 'STATE'
  if ($action -eq 'apply' -and -not $hasService) {
    $arch = $env:PROCESSOR_ARCHITECTURE
    if ($arch -ne 'AMD64') { Finish $false "hidusbf's signed driver is 64-bit. This PC is $arch, so PadForge did not install it." }
    $driverDir = [string]$job.driverDir
    if (-not $driverDir) { Finish $false 'hidusbf is not installed. Locate Setup.exe from the hidusbf download, then apply again. PadForge does not download drivers.' }
    $inf = Join-Path $driverDir 'HIDUSBF_AS.INF'
    $sys = Join-Path $driverDir 'AMD64_AS\NoPatch\hidusbf.sys'
    if (-not (Test-Path -LiteralPath $inf) -or -not (Test-Path -LiteralPath $sys)) {
      Finish $false 'The hidusbf folder is missing HIDUSBF_AS.INF or AMD64_AS\NoPatch\hidusbf.sys. PadForge will not install a different driver.'
    }
    $stage = Join-Path $env:ProgramData 'PadForge\hidusbf-nopatch'
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
    New-Item -ItemType Directory -Path (Join-Path $stage 'amd64_as') -Force | Out-Null
    Copy-Item -LiteralPath $inf -Destination (Join-Path $stage 'HIDUSBF_AS.INF')
    Copy-Item -LiteralPath $sys -Destination (Join-Path $stage 'amd64_as\hidusbf.sys')
    $stagedInf = Join-Path $stage 'HIDUSBF_AS.INF'
    $arg = 'setupapi.dll,InstallHinfSection DefaultInstall.nt 132 "' + $stagedInf + '"'
    $p = Start-Process -FilePath rundll32.exe -ArgumentList $arg -Wait -PassThru -WindowStyle Hidden
    $svc = & sc.exe query hidusbf 2>&1 | Out-String
    if ($svc -notmatch 'STATE') { Finish $false "The hidusbf service did not install (rundll32 exit $($p.ExitCode)). Nothing else was changed." }
    $installed = $true
  }

  if ($action -eq 'apply') {
    & sc.exe config hidusbf start= demand | Out-Null
    $svc = & sc.exe query hidusbf 2>&1 | Out-String
    if ($svc -notmatch 'RUNNING') { & sc.exe start hidusbf | Out-Null }
  }

  $changed = New-Object System.Collections.Generic.List[string]
  foreach ($id in $instances) {
    $sub = 'SYSTEM\CurrentControlSet\Enum\' + $id
    $key = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey($sub, $true)
    if (-not $key) { Finish $false "Windows would not open the device key for $id. Replug the controller and try again." }
    $cur = @()
    $raw = $key.GetValue('LowerFilters')
    if ($raw -is [string]) { $cur = @($raw) } elseif ($null -ne $raw) { $cur = @($raw) }
    $cur = @($cur | Where-Object { $_ -and ($_ -ne 'hidusbf') })
    if ($action -eq 'apply') {
      $cur += 'hidusbf'
      $key.SetValue('LowerFilters', [string[]]$cur, [Microsoft.Win32.RegistryValueKind]::MultiString)
      $key.SetValue('bInterval', [int]$job.bInterval, [Microsoft.Win32.RegistryValueKind]::DWord)
    } else {
      if ($cur.Count) { $key.SetValue('LowerFilters', [string[]]$cur, [Microsoft.Win32.RegistryValueKind]::MultiString) }
      else { $key.DeleteValue('LowerFilters', $false) }
      $key.DeleteValue('bInterval', $false)
    }
    $key.Close()
    $changed.Add($id)
    & pnputil.exe /restart-device $id 1>$null 2>$null
  }
  if ($action -eq 'apply') {
    $note = if ($installed) { 'Installed the hidusbf NoPatch driver (the build that does not patch Windows USB drivers) and attached it only to this controller.' } else { 'Used the hidusbf service already on this PC. The driver file was not replaced.' }
    Finish $true "$note Set the USB polling interval to $($job.bInterval) ms ($($job.hz) Hz on full-speed USB). Unplug the USB-C cable and plug it back in, then check the Test tab." @{ installed = $installed; count = $changed.Count }
  } else {
    Finish $true 'Removed the overclock filter from this controller and deleted the interval PadForge set. The hidusbf service was left installed. Unplug the USB-C cable and plug it back in, then check the Test tab.' @{ count = $changed.Count }
  }
} catch {
  Finish $false $_.Exception.Message
}
`;

function run(cmd, args, timeout = 20000) {
  return new Promise(resolve => {
    execFile(cmd, args, { windowsHide: true, timeout }, (err, stdout, stderr) => {
      resolve({ err, out: String(stdout || ''), errText: String(stderr || '') });
    });
  });
}

async function listInstanceIds() {
  if (process.platform !== 'win32') return [];
  const ps = "Get-PnpDevice -PresentOnly | Where-Object { $_.InstanceId -match '^USB\\\\VID_054C&PID_0(DF2|CE6)' } | Select-Object -ExpandProperty InstanceId | ConvertTo-Json -Compress";
  const { out } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps]);
  if (!out.trim()) return [];
  try {
    const parsed = JSON.parse(out);
    return (Array.isArray(parsed) ? parsed : [parsed]).map(s => String(s));
  } catch { return []; }
}

function locateNoPatch(driverExe) {
  if (!driverExe || !fs.existsSync(driverExe)) return null;
  const dir = path.dirname(driverExe);
  const inf = path.join(dir, 'HIDUSBF_AS.INF');
  const sys = path.join(dir, 'AMD64_AS', 'NoPatch', 'hidusbf.sys');
  if (!fs.existsSync(inf) || !fs.existsSync(sys)) return null;
  return dir;
}

function elevate(job) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'padforge-oc-'));
  const script = path.join(dir, 'apply.ps1');
  const jobPath = path.join(dir, 'job.json');
  const resultPath = path.join(dir, 'result.json');
  fs.writeFileSync(script, SCRIPT, 'utf8');
  fs.writeFileSync(jobPath, JSON.stringify(job), 'utf8');
  const argList = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Job', jobPath, '-Result', resultPath]
    .map(a => `'${String(a).replace(/'/g, "''")}'`).join(',');
  const command = `Start-Process -FilePath powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList ${argList}`;
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-Command', command], { windowsHide: true, timeout: 180000 }, (err, stdout, stderr) => {
      let result = null;
      try { result = JSON.parse(fs.readFileSync(resultPath, 'utf8')); } catch { /* cancelled, or the script did not write */ }
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp dir */ }
      if (result) return resolve(result);
      const text = `${stderr || ''} ${stdout || ''} ${err?.message || ''}`;
      if (/cancel/i.test(text)) return resolve({ ok: false, message: 'Administrator approval was cancelled. Nothing was changed.' });
      resolve({ ok: false, message: 'Windows did not finish the change. Nothing may have been changed. If you dismissed the administrator prompt, that is why.' });
    });
  });
}

async function runJob(pid, build) {
  if (process.platform !== 'win32') {
    return { ok: false, message: 'Polling-rate changes run on Windows only. Nothing was changed.' };
  }
  const ids = await listInstanceIds();
  let instances;
  try { instances = targetInstances(ids, pid); }
  catch (e) { return { ok: false, message: e.message }; }
  if (!instances.length) {
    return { ok: false, message: 'Windows does not see a DualSense on USB. Plug the controller into a USB-C port with a data cable. Bluetooth cannot be overclocked.' };
  }
  let job;
  try { job = build(instances); }
  catch (e) { return { ok: false, message: e.message }; }
  return elevate(job);
}

async function serviceInstalled() {
  const { out } = await run('sc.exe', ['query', 'hidusbf']);
  return /STATE/.test(out);
}

async function applyOverclock({ hz, pid, driverExe }) {
  if (process.platform !== 'win32') return { ok: false, message: 'Polling-rate changes run on Windows only. Nothing was changed.' };
  const driverDir = locateNoPatch(driverExe);
  const has = await serviceInstalled();
  if (!has && driverExe && !driverDir) {
    return { ok: false, message: 'That folder does not contain the NoPatch hidusbf driver (AMD64_AS\\NoPatch\\hidusbf.sys and HIDUSBF_AS.INF). PadForge will not install a different build.' };
  }
  if (!has && !driverDir) {
    return { ok: false, message: 'hidusbf is not installed. Download it, unzip it, and locate Setup.exe. PadForge does not download a driver, and it does not install one until you approve the administrator prompt.' };
  }
  return runJob(pid, instances => {
    const plan = planApply(instances, hz);
    return { ...plan, driverDir: driverDir || '' };
  });
}

async function revertOverclock({ pid }) {
  if (process.platform !== 'win32') return { ok: false, message: 'Polling-rate changes run on Windows only. Nothing was changed.' };
  return runJob(pid, instances => planRevert(instances));
}

module.exports = { applyOverclock, revertOverclock, listInstanceIds, locateNoPatch };
