<p align="center"><img src="assets/icon.png" width="96" alt="PadForge icon"></p>

<h1 align="center">PadForge</h1>

<p align="center">
  Remap buttons, tune sticks and triggers, and overclock the polling rate of your <b>DualSense Edge</b>, all in one Windows app.
</p>

<p align="center">
  <a href="https://github.com/s631s/padforge/releases/latest"><img alt="Download" src="https://img.shields.io/github/v/release/s631s/padforge?label=download&style=for-the-badge&color=4b8bff"></a>
  <a href="https://github.com/s631s/padforge/actions/workflows/test.yml"><img alt="Tests" src="https://img.shields.io/github/actions/workflow/status/s631s/padforge/test.yml?label=tests&style=for-the-badge"></a>
  <img alt="Windows 10/11" src="https://img.shields.io/badge/Windows-10%20%7C%2011-0078d4?style=for-the-badge">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-green?style=for-the-badge"></a>
</p>

<p align="center"><img src="docs/screenshots/customize.png" alt="Button assignments screen" width="900"></p>

## Download

1. Open the **[latest release](https://github.com/s631s/padforge/releases/latest)**. If that page is empty, open the latest successful run of the **Tests** workflow and download the **PadForge-windows** artifact. It contains the same two files.
2. Download **`PadForge-1.5.4-Portable.exe`** to run it without installing, or **`PadForge-Setup-1.5.4.exe`** to add Start menu and desktop shortcuts.
3. Double-click it. Windows SmartScreen will say *"Windows protected your PC"* because the app isn't code-signed; click **More info → Run anyway**.
4. Plug the controller into a USB-C port with a data cable (not a charge-only cable). PadForge connects on its own.
5. To raise the polling rate: open **Overclock**, leave the target at **1000 Hz**, click **Apply this rate**, and approve the administrator prompt. Open **Test** and read the measured rate. For 2000, 4000 or 8000 Hz, turn on **Advanced rates**, read the warning, and approve it. If Memory Integrity is on, PadForge stops and tells you how to turn it off yourself (Windows Security → Device security → Core isolation). It will not turn that off for you.
6. Closing the window leaves PadForge in the system tray. Profiles already stored on the controller keep working if you quit. Use the tray icon to open it again, or **Quit** on that menu to exit. **Test → Start PadForge when Windows starts** turns on sign-in launch. That checkbox does not need administrator approval.

Requires Windows 10 or 11 (64-bit).

## Features

### Customize: profiles stored on the controller
- Remap the D-pad, face buttons, L1/R1/L2/R2, stick presses and both back paddles. The screen is labeled **Your buttons** and saves them to the first custom profile. The controller's built-in default profile cannot be changed. The other profiles are under **Advanced: extra profiles**. After the first save, hold the Fn button under the left thumbstick and tap Square once. An empty profile does not have to be created in PlayStation Accessories first.
- **Quick setups:** one click for **Competitive** (hair triggers, fast sticks), **Precision aim**, **Racing** or **Balanced**. These are real stick and trigger settings you can feel in game, and your button assignments stay the same.
- Rename profiles, pick a stick response curve (Default, Quick, Precise, Steady, Digital, Dynamic) with a live curve chart, and set L2/R2 trigger ranges.
- **Safe writes:**
  - The profile's checksum is verified first.
  - All four slots are backed up automatically.
  - The controller is read back to confirm the write.
  - **Restore backup** undoes any write.
- Undo and redo, unsaved-changes warnings, and presets you can export and share as files.
- Profiles live on the controller, so they work in any game, on PS5 and PC, even when PadForge is closed.

<p align="center"><img src="docs/screenshots/setups.png" alt="Quick setups" width="900"></p>
<p align="center"><img src="docs/screenshots/picker.png" alt="Choosing what a button does" width="700"></p>

### Test: prove the polling rate
- Shows **USB or Bluetooth**. Overclocking only changes USB. The Edge's cable is USB-C; a Bluetooth connection keeps its own rate.
- Live reports per second, plus **minimum, average and maximum** over the last few seconds, and the gap between reports.
- The controller that was opened, the last input bytes, a paddle check (the button the controller is actually sending), and the HID reports PadForge actually sent (profile reads, profile writes, vibration). This is the screen to use after Apply or after Save to controller.

### Overclock: measure and raise the USB polling rate
- Live polling rate measured two ways: reports received by your PC, and fresh data according to the controller's own clock. The second number reveals overclocks that only repeat old data.
- At 1000 Hz or more, a **Full speed** badge and a ⚡ rate in the header show the measured speed. It uses the lower of the two numbers, so it never overstates.
- **Apply this rate** for 125, 250, 500 or 1000 Hz uses the included [hidusbf](https://github.com/LordOfMice/hidusbf) NoPatch driver (SweetLow, public domain, signed with help from Battle Beaver Customs). One administrator step. If Windows is set to never show consent prompts, that step still runs. PadForge copies the driver and the helper into `C:\ProgramData\PadForge\work` so the administrator account can read them. Memory Integrity can stay on.
- **Advanced rates** unlocks 2000, 4000 and 8000 Hz. That uses the included patching build of the same driver. Before it runs, PadForge makes you confirm that this patches Windows USB drivers in memory, that some anti-cheat games may refuse to run, and how to undo it. If Memory Integrity (Core isolation) is on, PadForge refuses and tells you how to turn it off yourself. It never turns Memory Integrity off.
- **Revert to default** removes the filter, turns those USB patches off, puts the NoPatch driver back, and restarts the controller. Restart Windows once after a high rate so patches still in memory are gone. PadForge does not restart Windows for you.
- PadForge restarts the controller for you. Open the **Test** tab. Unplug the USB-C cable only if that screen still shows the old rate.
- **Fresh start:**
  - Finds leftovers and conflicts on your PC: an old overclock driver, apps that grab the controller (DSX, DS4Windows, reWASD, Steam) and HidHide.
  - **How to remove** points at **Revert to default**, which takes the overclock off this controller.
  - **Reset everything** wipes PadForge's settings and presets and puts the controller's profiles back to default. The profiles are backed up first.

<p align="center"><img src="docs/screenshots/overclock.png" alt="Polling rate and benchmark" width="900"></p>
<p align="center"><img src="docs/screenshots/fresh-start.png" alt="Fresh start: conflict check and reset" width="900"></p>

### Device
Model, connection, battery, firmware version, a vibration test, and a live tester for every button, stick and trigger.

<p align="center"><img src="docs/screenshots/device.png" alt="Device information and input tester" width="900"></p>

**Shortcuts:** `Ctrl+Z` / `Ctrl+Y` undo and redo · `Ctrl+S` write to controller · `Ctrl+1/2/3` switch tabs

## Good to know
- Options, Touch pad, Create and PS can't be remapped. The controller keeps them fixed.
- The picture updates as soon as you pick a button. **Save to controller** stores them on the first custom profile. The game keeps the old buttons until you hold the Fn button under the left thumbstick and tap Square once. The Test tab's paddle check shows the button the controller is actually sending.
- Editing profiles needs a USB-C data cable. Overclocking only applies over USB, and only after you approve the administrator prompt.
- The Edge profile format is reverse-engineered and unofficial. If a write ever misbehaves, use **Restore backup** and open an issue with the file from **Device → Export diagnostics**. It contains the raw profile data and recent log, and no personal information.

## Troubleshooting

| Problem | What to do |
|---|---|
| *"Windows protected your PC"* | Click **More info → Run anyway**. It appears because PadForge isn't code-signed yet. |
| The browser blocks the download | Choose **Keep** on the download. Unsigned apps are flagged as uncommon. |
| Antivirus deletes or blocks the file | It's a false positive that's common for unsigned apps. Restore it from quarantine or allow it, or use the installer instead of the portable file. |
| *"Smart App Control blocked an app"* (Windows 11) | Smart App Control blocks every app that isn't code-signed and has no Run anyway button, so PadForge can't run on that PC until it's signed. |
| Controller not found | Click **Not connecting?** in the app. It checks what Windows itself sees and tells you the cause: a charge-only cable or bad port, another app holding the controller (Steam, DSX, DS4Windows, reWASD, HidHide), or a controller PadForge doesn't support. PadForge keeps retrying, so it connects by itself once the cause is fixed. |
| The picture changed but the game did not | Click **Save to controller**. Then hold the small Fn button under the left thumbstick and tap Square once. Open **Test**, press the paddle, and read **Paddle check**: a paddle saved as Square shows Square. If it still says Left back button, do the Fn step again. If a save fails while a game with Easy Anti-Cheat or BattlEye is open, close the game and try again. |
| Can't edit profiles | Profiles need a **DualSense Edge** on **USB**. A regular DualSense or a Bluetooth connection can't store them. |
| Picked 2000/4000/8000 Hz but it stays at 1000 Hz | Turn on **Advanced rates** and confirm the warning. If Core isolation is on, turn Memory integrity off yourself and restart Windows, then Apply again. The **Test** tab shows the measured rate. The Edge may still be unable to produce new data that fast. **Revert to default** undoes it. |
| Apply did nothing | Approve the one administrator prompt. PadForge restarts the controller itself. If the **Test** tab still shows the old rate, unplug the USB-C cable once and plug it back in. Close Steam or DS4Windows first if they have the controller open. Memory Integrity can stay on: PadForge installs the NoPatch driver, not the patching one. |
| Anything else | **Device → Export diagnostics** saves a problem report (no personal information). [Open an issue](https://github.com/s631s/padforge/issues) with that file and a screenshot. |

## Build from source

Requires [Node.js](https://nodejs.org) 22 or newer.

```powershell
npm install
npm start            # run in development
npm test             # protocol unit tests
npm run selftest     # drive the real UI against a simulated DualSense Edge (40 checks)
npm run dist         # tests + self-test, then the installer and portable exe in dist/
```

```
src/shared/     dualsense.mjs (HID report codecs), edge.mjs (onboard profile protocol)
src/main/       Electron main process and the preload bridge
src/renderer/   UI: controller diagram, curve chart, polling meter, device, dialogs
scripts/        build (esbuild), self-test runner, icon renderer
test/           unit tests
```

The shipped app is hardened:
- context isolation, a sandboxed renderer and a strict Content Security Policy
- Electron fuses: no RunAsNode, asar integrity checking, and the app loads only from its asar archive
- no developer tools or reload shortcuts in release builds

## Credits
- The DualSense Edge profile format was reverse-engineered by [steffalon/dualsense-edge-profile-web-application](https://github.com/steffalon/dualsense-edge-profile-web-application) (MIT). See [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt).
- Input and output report layouts follow the Linux `hid-playstation` driver (used as a reference only).

PadForge is an independent project and is not affiliated with or endorsed by Sony Interactive Entertainment. DualSense and PlayStation are trademarks of Sony Interactive Entertainment Inc.

## License
[MIT](LICENSE)
