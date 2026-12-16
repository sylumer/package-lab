# Package Lab on Windows

Download the Windows app from the [latest release](https://github.com/sylumer/package-lab/releases/latest):
`Package-Lab-win-x64.zip` for Intel and AMD PCs, `Package-Lab-win-arm64.zip` for Windows on Arm.

Package Lab can also be built for Windows on a Mac. The result is a portable app: a folder you unzip and run. There is no
installer, and Package Lab doesn't register itself for `.zip` files. It writes to your user PATH in the registry only when
the command line can't go in WindowsApps (see [Run it](#run-it)).

## Build it

On the Mac, in the repository:

```bash
npm run package -- --platform win32            # this Mac's architecture
npm run package -- --platform win32 --arch x64 # or arm64
```

This makes two things in `dist/`:

- `Package Lab-win32-<arch>/`, the unpacked app, with `Package Lab.exe`;
- `Package-Lab-win-<arch>.zip`, the same folder zipped.

The first build downloads the Windows copy of Electron. The icon and version details are set on `Package Lab.exe`
with `resedit`, a pure-JavaScript editor, so no Wine is needed. `--platform darwin` (the default) builds the Mac app
as before, and `--install` is for the Mac only.

## Run it

1. Copy the zip to the Windows PC and unzip it. Any folder will do, including a USB stick.
2. Run `Package Lab.exe`. Windows may warn that the app is from an unknown publisher: it isn't code-signed. Choose **More info**, then
   **Run anyway**.
3. Open a package with Open, or drop a `.zip` on the window.

For the command line, run `package-lab.cmd` beside `Package Lab.exe` (from PowerShell or Command Prompt, in that folder), or choose
**Install** under **Command line** in Settings, which puts `package-lab` on your PATH. Unzip to a folder that will stay: a zip
opened in Explorer runs from the Temp folder, and Settings refuses to install from there. After you unzip a newer version
elsewhere, opening it points the command at the new copy (Settings can turn that off).

To check the command, run `package-lab doctor` in PowerShell. It says which copy the command runs, and whether that copy is
still there.

## Updating

Unzip the new version to a new folder, and open its `Package Lab.exe`. Package Lab sees that the `package-lab` command
on your PATH runs the old folder, points it at the new copy, and says so. This is on by default: turn off **Keep the
command line pointing at this copy** in Settings to keep the old one. Your data doesn't move: it stays in
`%APPDATA%\Package Lab`, or in the `Package Lab Data` folder if you use one. Once the command points at the new folder,
the old folder can be deleted. If you delete it first, `package-lab` stops working until you open Package Lab from the new
folder.

## Where the data goes

- **By default**, in `%APPDATA%\Package Lab`: saved runs, macros, settings and the web token.
- **Fully portable**: make a folder named `Package Lab Data` next to `Package Lab.exe`. If it is there when the app
  starts, the app uses it for everything above, and nothing is left on the PC.
- **`PACKAGE_LAB_DATA`** names a folder and wins over both. The command line run from the app (through its
  `Package Lab.exe`) uses the portable folder too, so the two share data; a command line run from the source doesn't.

To move from one to the other, close Package Lab and copy the folder: from `%APPDATA%\Package Lab` into a new
`Package Lab Data` next to the exe, or the other way round.

## What differs from the Mac

- No translucent sidebar (vibrancy), and no system accent colour. The window has its own frame and menu bar.
- Ctrl replaces ⌘ and Alt replaces ⌥ in shortcuts; the docs in the app show the Windows keys.
- WebKit runs work through Playwright, but WebKit on Windows is a weaker stand-in for Safari than on a Mac.
- No installer, code signing or auto-update. **Help › Check for Updates…** says whether there is a newer release.

## Trying it on Windows

For whoever has a Windows PC. Write down what you see at each step, and send the notes to the owner with the Windows
version. Step 7 needs the command line, installed from Settings › Command line (or run `package-lab.cmd` beside
`Package Lab.exe`). Nothing else needs installing. The repository also has a workflow, `.github/workflows/windows.yml`,
that runs the suite on a Windows runner once it is pushed.

1. **Unzip and run.** Unzip `Package-Lab-win-<arch>.zip` and run `Package Lab.exe`. Note: any unknown-publisher
   warning, whether the window opens, and whether the menu bar, toolbar and tabs fit.
2. **Open `good.zip` and run it.** Make it from the files inside `test/fixtures/base` (the files, not the folder): select
   them, right-click, Send to, Compressed (zipped) folder, and name it `good.zip`. These are the same files the test
   suite zips as its good package. Note: whether it opens, what the findings say, and any error about file names or paths.
3. **Record a macro.** On `good.zip`, open **Live**, choose **Record clicks**, click two or three things in the course,
   then **Save macro** (see [Macros](help/macros.md)). Run it again. Note: whether the clicks land where you made them.
4. **Test saving.** Use **Test saving** with that macro set up. It runs the course, plays the macro, then checks that the
   course saves and resumes (see [Macros](help/macros.md)). Note: whether it reports success, and where the saved runs go (expected: `%APPDATA%\Package Lab`).
5. **Settings → Appearance.** Try Light, Dark and System (see [Appearance](help/run-settings.md#appearance)). Note:
   whether the colours and the window frame follow, and whether anything is hard to read.
6. **The web interface from a phone.** In **Settings**, turn on **Allow other devices on this network**. Then choose
   **File › Web Interface › Start**, and **Copy Address**. Windows Defender Firewall may ask first: allow Package Lab on
   private networks. Open the address on a phone on the same Wi-Fi (see [Web interface](web.md)). If the address says
   `localhost`, `127.0.0.1` or `0.0.0.0`, replace that part with the PC's IPv4 address from `ipconfig`. Note: whether the
   page loads, whether the address's token gets you in, and whether the course opens.
7. **The command line's `doctor`.** Install the command from **Settings › Command line** (or run `package-lab.cmd`
   beside `Package Lab.exe`). Then, in PowerShell, run `package-lab doctor`. Note: each line of its output, especially
   the Electron, Playwright and WebKit lines and the data folder.

## How it is checked

Windows x64 and arm64 are checked in CI: the unit and UI tests, the packaged command line from PowerShell and Command
Prompt, WebKit set-up and a WebKit run. Both builds were also checked by hand on Windows 11 on Arm (the x64 build runs
there under emulation): unzipping a download, installing the command from Settings, the web interface reached from
another computer, the notification-area icon, a second copy taking over the command, and WebKit set-up. The steps above
are for checking it by hand.
