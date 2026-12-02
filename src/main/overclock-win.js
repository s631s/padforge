// Applies or removes the hidusbf lower filter on a DualSense USB device.
// Nothing here runs unless the user confirms, and the registry edit itself runs
// only after Windows shows the administrator prompt. The patching hidusbf build
// (the one that rewrites USB host drivers in memory) is never installed.
const { execFile, spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { planApply, planRevert, ratePlan, targetInstances, classifyElevation } = require('../shared/overclock.mjs');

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
    if ($b -notin 1, 2, 4, 8, 16, 32) { Finish $false "Refusing interval $b." }
  } elseif ($action -ne 'revert') {
    Finish $false 'Unknown action.'
  }

  $kind = [string]$job.kind
  if (-not $kind) { $kind = 'nopatch' }
  $driverDir = [string]$job.driverDir
  $wantSha = ([string]$job.sysSha256).ToLower()
  $installed = $false
  $replaced = $false

  function Test-MemoryIntegrity {
    $on = $false
    try {
      $p = Get-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\DeviceGuard\Scenarios\HypervisorEnforcedCodeIntegrity' -Name Enabled -ErrorAction Stop
      if ([int]$p.Enabled -eq 1) { $on = $true }
    } catch {}
    try {
      $dg = Get-CimInstance -Namespace root\Microsoft\Windows\DeviceGuard -ClassName Win32_DeviceGuard -ErrorAction Stop
      foreach ($s in @($dg.SecurityServicesRunning)) { if ([int]$s -eq 2) { $on = $true } }
    } catch {}
    return $on
  }
  function Set-PatchLevel([int]$xhci, [int]$port) {
    foreach ($path in @(
      'HKLM:\SYSTEM\CurrentControlSet\Services\HIDUSBF\Parameters',
      'HKLM:\SYSTEM\CurrentControlSet\Control\HIDUSBF'
    )) {
      if (-not (Test-Path -LiteralPath $path)) { New-Item -Path $path -Force | Out-Null }
      New-ItemProperty -Path $path -Name PatchUSBXHCI -Value $xhci -PropertyType DWord -Force | Out-Null
      New-ItemProperty -Path $path -Name PatchUSBPort -Value $port -PropertyType DWord -Force | Out-Null
    }
  }
  function Install-NewService([string]$sysPath) {
    $stage = Join-Path $env:ProgramData 'PadForge\hidusbf-stage'
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
    New-Item -ItemType Directory -Path (Join-Path $stage 'amd64_as') -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $driverDir 'HIDUSBF_AS.INF') -Destination (Join-Path $stage 'HIDUSBF_AS.INF')
    Copy-Item -LiteralPath $sysPath -Destination (Join-Path $stage 'amd64_as\hidusbf.sys')
    $stagedInf = Join-Path $stage 'HIDUSBF_AS.INF'
    $arg = 'setupapi.dll,InstallHinfSection DefaultInstall.nt 132 "' + $stagedInf + '"'
    $p = Start-Process -FilePath rundll32.exe -ArgumentList $arg -Wait -PassThru -WindowStyle Hidden
    $q = & sc.exe query hidusbf 2>&1 | Out-String
    if ($q -notmatch 'STATE') { Finish $false "The hidusbf service did not install (rundll32 exit $($p.ExitCode)). Nothing else was changed." }
  }

  if ($action -eq 'apply' -and $kind -eq 'patch' -and (Test-MemoryIntegrity)) {
    Finish $false 'Memory Integrity (Core isolation) is on, so Windows blocks the driver that reaches 2000 Hz and above. PadForge did not change anything and will not turn Memory Integrity off. Open Windows Security, then Device security, then Core isolation, and turn Memory integrity Off. Restart Windows. Then click Apply this rate again.' @{ code = 'memory-integrity' }
  }

  if ($action -eq 'apply') {
    $arch = $env:PROCESSOR_ARCHITECTURE
    if ($arch -ne 'AMD64') { Finish $false "hidusbf's signed driver is 64-bit. This PC is $arch, so PadForge did not install it." }
    if (-not $driverDir -or -not $wantSha) { Finish $false 'PadForge''s copy of the overclock driver is missing. Reinstall PadForge. Nothing was changed.' }
    $src = Join-Path $driverDir (($job.sysRel -replace '/','\'))
    if (-not (Test-Path -LiteralPath $src)) { Finish $false 'PadForge''s copy of the overclock driver is missing. Reinstall PadForge. Nothing was changed.' }
    $got = (Get-FileHash -Algorithm SHA256 -LiteralPath $src).Hash.ToLower()
    if ($got -ne $wantSha) { Finish $false 'The bundled overclock driver failed its checksum. Nothing was installed.' }
    $dest = Join-Path $env:SystemRoot 'System32\drivers\hidusbf.sys'
    $svc = & sc.exe query hidusbf 2>&1 | Out-String
    $hasService = $svc -match 'STATE'
    if (-not $hasService) {
      Install-NewService $src
      $installed = $true
    } else {
      $current = ''
      if (Test-Path -LiteralPath $dest) { $current = (Get-FileHash -Algorithm SHA256 -LiteralPath $dest).Hash.ToLower() }
      if ($current -ne $wantSha) {
        & sc.exe stop hidusbf 1>$null 2>$null
        Start-Sleep -Milliseconds 700
        try { Copy-Item -LiteralPath $src -Destination $dest -Force } catch {
          Finish $false 'The overclock driver is in use, so Windows would not replace it. Restart Windows, then click Apply this rate again. Nothing else was changed.'
        }
        $replaced = $true
      }
    }
    & sc.exe config hidusbf start= demand | Out-Null
    Set-PatchLevel ([int]$job.patchUsbXhci) ([int]$job.patchUsbPort)
    & sc.exe stop hidusbf 1>$null 2>$null
    Start-Sleep -Milliseconds 400
    $start = & sc.exe start hidusbf 2>&1 | Out-String
    if ($start -match '193' -or $start -match '577') {
      Finish $false 'Windows blocked the high-rate driver. Memory Integrity (Core isolation) is usually why. PadForge will not turn it off. Open Windows Security, then Device security, then Core isolation, and turn Memory integrity Off. Restart Windows. Then click Apply this rate again.' @{ code = 'memory-integrity' }
    }
  }

  if ($action -eq 'revert') {
    Set-PatchLevel 0 0
    $nopatch = Join-Path $driverDir 'amd64_as\hidusbf.sys'
    $nopatchSha = ([string]$job.nopatchSha256).ToLower()
    $dest = Join-Path $env:SystemRoot 'System32\drivers\hidusbf.sys'
    if ($driverDir -and $nopatchSha -and (Test-Path -LiteralPath $nopatch) -and (Test-Path -LiteralPath $dest)) {
      $np = (Get-FileHash -Algorithm SHA256 -LiteralPath $nopatch).Hash.ToLower()
      $cur = (Get-FileHash -Algorithm SHA256 -LiteralPath $dest).Hash.ToLower()
      if ($np -eq $nopatchSha -and $cur -ne $nopatchSha) {
        & sc.exe stop hidusbf 1>$null 2>$null
        Start-Sleep -Milliseconds 700
        try { Copy-Item -LiteralPath $nopatch -Destination $dest -Force } catch {}
        & sc.exe start hidusbf 1>$null 2>$null
        $replaced = $true
      }
    }
  }

  function Restart-Controller([string]$id) {
    & pnputil.exe /restart-device $id 1>$null 2>$null
    if ($LASTEXITCODE -eq 0) { return $true }
    & pnputil.exe /disable-device $id 1>$null 2>$null
    Start-Sleep -Milliseconds 500
    & pnputil.exe /enable-device $id 1>$null 2>$null
    return ($LASTEXITCODE -eq 0)
  }
  $changed = New-Object System.Collections.Generic.List[string]
  $restarted = $true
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
    if (-not (Restart-Controller $id)) { $restarted = $false }
  }
  $replug = if ($restarted) { 'PadForge restarted the controller over USB, so you should not need to unplug it. Open the Test tab. If the rate is still the old one, unplug the USB-C cable once and plug it back in.' } else { 'Windows could not restart the controller from software. Unplug the USB-C cable and plug it back in, then open the Test tab.' }
  if ($action -eq 'apply') {
    $note = if ($kind -eq 'patch') { "Set $($job.hz) Hz with the patching driver. This patches Windows USB drivers in memory." } elseif ($installed) { 'Installed the included NoPatch driver and attached it only to this controller.' } else { 'Updated this controller. The driver file was already the right one.' }
    $extra = if ($replaced) { ' The driver file on this PC was replaced.' } else { '' }
    Finish $true "$note$extra $replug Open the Test tab for the measured rate." @{ installed = $installed; restarted = $restarted; count = $changed.Count; kind = $kind }
  } else {
    $undo = if ($replaced) { ' The patching driver was replaced with the NoPatch build, and the USB patch settings were turned off. Restart Windows once so any patches still in memory are gone. PadForge does not restart Windows for you.' } else { ' Any high-rate patch settings were turned off.' }
    Finish $true "Removed the overclock from this controller.$undo $replug The measured rate is on the Test tab." @{ restarted = $restarted; count = $changed.Count }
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

const DRIVER_FILES = ['HIDUSBF_AS.INF', 'amd64_as/hidusbf.sys', 'patch/hidusbf.sys'];
const MEMORY_INTEGRITY_MESSAGE = 'Memory Integrity (Core isolation) is on, so Windows blocks the driver that reaches 2000 Hz and above. PadForge will not turn it off. Open Windows Security, then Device security, then Core isolation, and turn Memory integrity Off. Restart Windows. Then click Apply this rate again.';

function bundledDriverDir() {
  const candidates = [
    process.resourcesPath && path.join(process.resourcesPath, 'hidusbf'),
    path.join(__dirname, '..', '..', 'third_party', 'hidusbf'),
  ].filter(Boolean);
  return candidates.find(dir => DRIVER_FILES.every(rel => fs.existsSync(path.join(dir, ...rel.split('/'))))) || null;
}

function readSums(dir) {
  const text = fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8');
  const map = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^([a-f0-9]{64})\s+\*?(\S+)\s*$/i);
    if (m) map[m[2]] = m[1].toLowerCase();
  }
  return map;
}

/** Check the bundled NoPatch driver against SHA256SUMS. Returns the sys hash. */
function verifyBundledDriver(dir = bundledDriverDir()) {
  if (!dir) throw new Error('PadForge’s copy of the overclock driver is missing. Reinstall PadForge. Nothing was changed.');
  const sums = readSums(dir);
  for (const rel of DRIVER_FILES) {
    const file = path.join(dir, ...rel.split('/'));
    const got = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    if (!sums[rel] || got !== sums[rel]) {
      throw new Error('The bundled overclock driver failed its checksum. Reinstall PadForge. Nothing was changed.');
    }
  }
  return { dir, sums, sysSha256: sums['amd64_as/hidusbf.sys'], patchSha256: sums['patch/hidusbf.sys'] };
}

async function memoryIntegrity() {
  if (process.platform !== 'win32') return { on: false, unknown: true };
  const { out } = await run('reg.exe', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\DeviceGuard\\Scenarios\\HypervisorEnforcedCodeIntegrity', '/v', 'Enabled']);
  const enabled = /Enabled\s+REG_DWORD\s+0x0*1\b/i.test(out);
  const ps = "(Get-CimInstance -Namespace root\\Microsoft\\Windows\\DeviceGuard -ClassName Win32_DeviceGuard -ErrorAction SilentlyContinue).SecurityServicesRunning -contains 2";
  const wmi = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], 15000);
  const running = /^\s*True\s*$/im.test(wmi.out);
  return { on: enabled || running, enabled, running };
}

function psQuote(s) { return `'${String(s).replace(/'/g, "''")}'`; }

function powershellExe() {
  const root = process.env.SystemRoot || 'C:\\Windows';
  return path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

// Ask Windows for an administrator token with ShellExecute "runas".
// The launcher must NOT be started with windowsHide, and the elevated process must NOT
// use -WindowStyle Hidden. Either of those makes Windows skip the UAC dialog and return
// immediately, which used to be reported as "you dismissed the prompt".
function ensureSharedRoot() {
  const root = path.join(process.env.ProgramData || 'C:\\ProgramData', 'PadForge', 'work');
  fs.mkdirSync(root, { recursive: true });
  // The elevated identity on Windows Administrator protection is not the user, so it cannot
  // read %TEMP%. Everyone can read and write this folder; it only holds the helper script.
  spawnSync('icacls.exe', [root, '/inheritance:e', '/grant:r', '*S-1-1-0:(OI)(CI)M', '*S-1-5-32-544:(OI)(CI)F', '*S-1-5-18:(OI)(CI)F', '/C'], { windowsHide: true });
  return root;
}

function stageJob(job) {
  const dir = fs.mkdtempSync(path.join(ensureSharedRoot(), 'job-'));
  const staged = { ...job };
  if (job.driverDir && fs.existsSync(job.driverDir)) {
    const driver = path.join(dir, 'driver');
    fs.mkdirSync(path.join(driver, 'amd64_as'), { recursive: true });
    fs.mkdirSync(path.join(driver, 'patch'), { recursive: true });
    for (const rel of ['HIDUSBF_AS.INF', 'amd64_as/hidusbf.sys', 'patch/hidusbf.sys']) {
      const from = path.join(job.driverDir, ...rel.split('/'));
      if (fs.existsSync(from)) fs.copyFileSync(from, path.join(driver, ...rel.split('/')));
    }
    staged.driverDir = driver;
  }
  return { dir, job: staged };
}

function elevate(job) {
  const { dir, job: staged } = stageJob(job);
  const script = path.join(dir, 'apply.ps1');
  const jobPath = path.join(dir, 'job.json');
  const resultPath = path.join(dir, 'result.json');
  const elevatedLog = path.join(dir, 'elevated.log');
  const launchLog = path.join(dir, 'launch.log');
  const launcher = path.join(dir, 'launch.ps1');
  fs.writeFileSync(script, SCRIPT, 'utf8');
  fs.writeFileSync(jobPath, JSON.stringify(staged), 'utf8');
  const ps = powershellExe();
  const bootstrap = `
$ErrorActionPreference = 'Continue'
$log = ${psQuote(elevatedLog)}
function Note([string]$m) { try { Add-Content -LiteralPath $log -Value $m -Encoding utf8 } catch {} }
Note ('elevated as ' + [Security.Principal.WindowsIdentity]::GetCurrent().Name)
try {
  & ${psQuote(script)} -Job ${psQuote(jobPath)} -Result ${psQuote(resultPath)}
  Note ('script finished exit ' + $LASTEXITCODE)
  if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} catch {
  Note $_.Exception.ToString()
  exit 1
}
`;
  const encoded = Buffer.from(bootstrap, 'utf16le').toString('base64');
  fs.writeFileSync(launcher, `
$ErrorActionPreference = 'Stop'
$log = ${psQuote(launchLog)}
function Note([string]$m) { Add-Content -LiteralPath $log -Value $m -Encoding utf8 }
try {
  Note 'requesting administrator approval'
  $p = Start-Process -FilePath ${psQuote(ps)} -Verb RunAs -PassThru -Wait -ArgumentList @(
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', ${psQuote(encoded)}
  )
  if ($null -eq $p) { Note 'Start-Process returned no process'; exit 1223 }
  Note ('elevated exit ' + $p.ExitCode)
  exit [int]$p.ExitCode
} catch {
  Note $_.Exception.ToString()
  if ($_.Exception.Message -match 'cancell?ed by the user') { exit 1223 }
  exit 1
}
`, 'utf8');
  return new Promise(resolve => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp dir */ }
      resolve(value);
    };
    let child;
    try {
      child = spawn(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', launcher], {
        windowsHide: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      return finish(classifyElevation({ code: null, stderr: err.message }));
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      finish({ ok: false, code: 'uac-launch-failed', message: 'The administrator step was not finished in time. Nothing was changed.' });
    }, 180000);
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('error', err => {
      clearTimeout(timer);
      finish(classifyElevation({ code: null, stderr: err.message, stdout, logText: '' }));
    });
    child.on('close', code => {
      clearTimeout(timer);
      let result = null;
      let logText = '';
      try { result = JSON.parse(fs.readFileSync(resultPath, 'utf8')); } catch { /* script never wrote a result */ }
      for (const f of [launchLog, elevatedLog]) {
        try { logText += fs.readFileSync(f, 'utf8') + '\n'; } catch { /* missing log */ }
      }
      if (result && typeof result.ok === 'boolean') return finish(result);
      finish(classifyElevation({ code, stdout, stderr, logText }));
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

function driverFields(files, plan) {
  const sysRel = plan.kind === 'patch' ? 'patch/hidusbf.sys' : 'amd64_as/hidusbf.sys';
  return {
    driverDir: files.dir,
    sysRel,
    sysSha256: files.sums[sysRel],
    nopatchSha256: files.sums['amd64_as/hidusbf.sys'],
  };
}

async function applyOverclock({ hz, pid }) {
  if (process.platform !== 'win32') return { ok: false, message: 'Polling-rate changes run on Windows only. Nothing was changed.' };
  let plan;
  try { plan = ratePlan(hz); } catch (e) { return { ok: false, message: e.message }; }
  if (plan.kind === 'patch') {
    const mi = await memoryIntegrity();
    if (mi.on) return { ok: false, code: 'memory-integrity', message: MEMORY_INTEGRITY_MESSAGE };
  }
  let files;
  try { files = verifyBundledDriver(); } catch (e) { return { ok: false, message: e.message }; }
  return runJob(pid, instances => ({ ...planApply(instances, hz), ...driverFields(files, plan) }));
}

async function revertOverclock({ pid }) {
  if (process.platform !== 'win32') return { ok: false, message: 'Polling-rate changes run on Windows only. Nothing was changed.' };
  let files = null;
  try { files = verifyBundledDriver(); } catch { files = null; }
  return runJob(pid, instances => ({
    ...planRevert(instances),
    driverDir: files?.dir || '',
    nopatchSha256: files?.sums?.['amd64_as/hidusbf.sys'] || '',
  }));
}

module.exports = { applyOverclock, revertOverclock, listInstanceIds, bundledDriverDir, verifyBundledDriver, memoryIntegrity, MEMORY_INTEGRITY_MESSAGE };
