# Package Lab web interface

The web interface is the desktop app in a browser. Use it from another computer, an iPad or a phone. Courses still run
on the Mac, in Package Lab's own browser; the **Live** view shows them and sends your clicks and keys back.

The web interface gives you the whole app: every view, comparisons and saved runs.

- [Starting it](#starting-it)
- [Signing in](#signing-in)
- [Reaching it from another device](#reaching-it-from-another-device)
- [Using it](#using-it)
- [Live view](#live-view)
- [Security](#security)
- [Troubleshooting](#troubleshooting)

## Starting it

In the app, choose **File › Web Interface › Start**, on the Mac or on Windows. A **Web on** button appears in the toolbar:
click it to copy the address. **File › Web Interface** then also has Stop, Copy Address, Open in Browser and
**Reset Address…**, which makes a new address and signs every browser out. Reset asks first.

**Settings…** (⌘, on the Mac, Ctrl+, on Windows, in the **Package Lab** menu) has the port, **Allow other devices on this
network** (off: only this computer can use it) and **Start the web interface when Package Lab opens** (off by default).
Changing the port or network access while the web interface is running restarts it; changing anything else doesn't. If the
port is in use, Package Lab says so and offers to open Settings.

### The status icon

The status icon shows whether the web interface is on. On Windows it is in the notification area, by the clock (it may
be under the **^** arrow): the app icon in colour when on, dimmed grey when off. On the Mac it is in the menu bar: an
outline when off, filled when on. Its tooltip gives the address while it is on. Its menu has **Open Package Lab**,
**Start Web Interface** or **Stop Web Interface**, **Copy Address** (when on) and **Quit**.

Closing the last window keeps Package Lab running while the web interface is on. On Windows it stays in the notification
area, and a notice says so once. On the Mac it stays in the Dock, with the web interface on or off, as Mac apps do. On
Windows, with the web interface off, closing the last window quits Package Lab.

From the command line:

```bash
package-lab serve
```

Package Lab and `serve` can't both be open. With the app open, `serve` says why and exits, and says what to do: start the
web interface from the app and run `package-lab serve --url` to print its address, or quit the app and run `serve` again.
The other way round, opening the app while a `serve` is running turns that `serve` into the app: one Package Lab uses a
data folder, and the web interface carries on.

This prints an address like `http://127.0.0.1:4880/?token=3f9c…`. Open it in a browser. It runs until you press Ctrl-C.

Other ways to start it:

```bash
npm run serve
```
This runs it from the repo, without a window.

```bash
package-lab serve --window
```
This also opens the desktop window. The window and every browser share one session: the same package, runs and
running course.

The port is the one in **Package Lab › Settings…** (⌘,), 4880 unless you change it. To change it, enter a port from
1024 to 65535 there and save; it takes effect the next time the web interface starts. On the command line,
`package-lab settings port <n>` does the same. `--port` overrides the setting for one start. The default port is
recorded in `~/github/PORTS.md`.

The web interface's **Settings** button has only the **Appearance** choice (System, Light or Dark). It is kept in that
browser and doesn't change the desktop app's setting. It applies to the window only: a report you save or download
follows the device's own light or dark setting.

## Signing in

The address includes an access token. Opening it once sets a cookie (for a year) and drops the token from the
address, so you can bookmark the plain address afterwards. Without the cookie or token, every page answers "401" with
instructions.

The token is kept in Package Lab's data folder, as the file `web-token`: `~/Library/Application Support/Package Lab` on the
Mac, `%APPDATA%\Package Lab` on Windows. The address stays the same between starts.

```bash
package-lab serve --url
```
This prints the address again.

To change the token, delete that file and restart; every device then needs the new address.

## Reaching it from another device

By default it listens on `127.0.0.1`, so only this Mac can reach it. Choose one of these:

1. **SSH tunnel (recommended).** It stays private to this Mac. On the other computer, run:
   ```bash
   ssh -L 4880:127.0.0.1:4880 you@your-mac.local
   ```
   Then open `http://127.0.0.1:4880/?token=…` there. Remote Login must be on (System Settings › General › Sharing).
2. **Your network.** In the app, turn on **Allow other devices on this network** in **Settings…**, then start the web
   interface. Anyone on the network who has the address with its token can use it. On the command line, start it with
   `package-lab serve --host 0.0.0.0`, which prints an address with the Mac's network IP. The connection is plain HTTP,
   so use this only on a network you trust.

   The first time, the system firewall may ask whether to let Package Lab accept connections: choose **Allow**
   (**Allow access** on Windows). If it was declined, or no prompt came, other devices can't connect until you allow it:

   - **Mac:** System Settings › Network › Firewall › Options…, set Package Lab to **Allow incoming connections**.
   - **Windows:** Start › Settings › Privacy & security › Windows Security › Firewall & network protection › **Allow an
     app through firewall** › **Change settings**, then tick Package Lab for **Private** (and **Public** only if you
     must). This needs an administrator. Windows treats a network marked **Public** as untrusted: on your own network,
     set it to **Private** in Settings › Network & internet › (Wi-Fi or Ethernet) › **Network profile type**.

   Each copy of Package Lab in a different folder counts as a different app to the firewall.
3. **Tailscale or a VPN.** Use `--host 0.0.0.0` (or the VPN address) and the Mac's address on that network.
4. **Screen Sharing.** To use the desktop app itself from another Mac, use macOS Screen Sharing; nothing else is
   needed.

## Using it

Everything works as in the [help](help.md), except:

- **Open package…** uploads a `.zip` from the device you are on, with progress shown in the status line. It replaces
  the package open on the Mac for everyone.
- **Save report…** on the Findings view of a run downloads that run's HTML report, with **Take the course content out** ticked for a redacted one (see the [help](help/changing-and-exporting.md#sending-a-report-without-the-course-content)). The report comes from `POST /api/invoke/report-html`; the web interface has no file names option (that is in the CLI).
- **Export corrected package…** builds the corrected `.zip` on the Mac and your browser downloads it (it can't use a save dialog). It includes your changed files and the fixes; see the [help](help/changing-and-exporting.md#exporting-a-corrected-package). The package is built in memory, so it needs room for a second copy of the package on the Mac. The address is `GET /api/export` (`?only=case,http-to-https` limits the fixes; `?only=` with nothing after it means none, so only your changed files). Before downloading, the page shows the checklist of fixes that apply, as the desktop app does; with nothing to change it answers with an error that says so.
- **Check a folder…** isn't in the web interface: it needs a folder on the Mac, and the Folder check view is desktop only.
  To check a folder from another device, run `package-lab batch` on the Mac (in Terminal, or over SSH); see [cli.md](cli.md#batch).
- **Compare packages…** uploads a second `.zip` from the device you are on and shows the **Package diff** view: files and text diffs, manifest, loading path and findings, from the files alone. The second package is compared and not kept: the one open on the Mac stays as it is. See the [help](help/changing-and-exporting.md#comparing-two-packages); to compare how they run, use [`package-lab diff --run`](cli.md#diff).
- **Open saved…** lists the runs saved on the Mac, newest first; click one to open it.
- **Stop after** is the way to run a course unattended: launch, come back, and read the findings.
- The **Inspector** (Settings, Macro, Help) and **Copy as CLI command** (Settings, under Advanced) work as in the desktop app. Copying needs the page to be open on
  `localhost` or over https; if the browser refuses, select the command shown next to the button.
- The Findings view starts with the **Milestones** strip, as in the desktop app.
- The **Timeline** view works as in the desktop app: the lanes, the Zoom and Start sliders, hover details, and clicks that open the view.
- The **Files** view works as in the desktop app. **Replace from a file…** sends the file from the device you are on (up to about 15 MB). Changed files are kept on the Mac for the session and shared by everyone using the interface; paths outside the package are refused.
- Pins (Settings, under Advanced, and the **Lookups** view) and answers (the **Network** view's **Answer this request…**, listed under Advanced in the inspector's Settings) work as in the desktop app. They are kept in the page, so reloading it clears them; the CLI line under **Copy as CLI command** repeats them.
- The **Experiments** view works as in the desktop app. The runs happen one after another on the Mac, and the table fills in as each finishes. Open another browser and it shows the same events as they arrive; the table itself is not kept, so a page opened mid-experiment shows only the runs that finish after it joined.
- The **Server needs** view works as in the desktop app: its rounds run one after another on the Mac, and the result shows when the last one finishes. **Save as response** adds the stand-in to this page's answers. The result is also saved on the Mac (in the `discoveries` folder next to the saved runs); like the Experiments table, a page opened midway shows only what happens after it joined. One experiment or discovery runs at a time.
- **Trace the code** (in the inspector's Settings) and the **Execution** view work as in the desktop app. The page gets the last 500 events of a traced run, not the whole trace; **Code** shows a script as the run recorded it, and a page's code from the package open on the Mac (so open the run's package to see it).
- The **Drill-down** view works as in the desktop app: its runs (traced again if needed, then the watch run) happen on the Mac, in the same slot as experiments and discoveries, and the chain shows when they finish. It needs the run's package to be the one open on the Mac. Like the Experiments table, the result isn't kept in the page.
- The **code view** (every `file:line` in a finding, **Code**, **View code**) works as in the desktop app: formatting, source maps and coverage are worked out on the Mac and the page gets the one file it shows. A page's code, and a script with no run chosen, come from the package open on the Mac.
- **The content was waiting for…** appears in the Findings view as in the desktop app; nothing extra is needed.
- The **Profile** list and the **Profile fields** in the inspector's Settings work as in the desktop app. Changed fields are kept in the page, so reloading it clears them; the CLI line then says `--profile-file profile.json` (save the custom profile from the options JSON shown above it).
- **Storage** (in the inspector's Settings) and the **storage** experiment work as in the desktop app; the CLI line says `--storage blocked`.
- **Browser** and **Device size** (in the inspector's Settings) work as in the desktop app; the CLI line says `--browser webkit --viewport iphone`. A WebKit run happens on the Mac in a Node process, shows in the Runs list like any run, and has no live view. If Playwright isn't installed, the page shows the message that says how to install it. With a device size, the **Live** view shows the page at that size.
- **Test saving** (the toolbar button next to Run, and its view) works as in the desktop app: both runs happen on the Mac, in the same slot as experiments, and the view shows the two runs side by side with the findings when the second ends. Like the Experiments table, a page opened midway shows only what happens after it joined.
- **Macro** (the inspector's Macro segment) shows the macro the page holds, with **Clear** and **Use this run's clicks** (the clicks the probe saw in the selected run). The macro is kept in the page, so reloading clears it; the CLI line says `--macro macro.json`.
- The **xAPI** view works as in the desktop app, for a cmi5 or Tin Can run: the statements with their validation, the documents and the requests to the LRS. The LRS runs on the Mac (at `lab://run/__lrs/` inside the run's browser); the page only reads the run's record.
- A **Live** view shows the running course.
- Joining while a course is running shows it in progress, with the **Live** view selected.
- **Help** opens the docs in the same panel as the desktop app. The app menu is desktop only.
- Launch options are remembered in each browser, not on the Mac (see [Testing a theory](help/run-settings.md#testing-a-theory)).

## Live view

While a run is going, the **Live** view shows the course window, updated several times a second while it changes.

- **Click** the picture to click the course at that point.
- **The coordinates bar** under the picture follows the pointer: its position in the course window's pixels and as fractions across it (the same numbers a macro's click holds), and the element under it. **Crosshair** draws guide lines through the pointer, and **Copy** (or ⌘C with the picture focused) copies the position, with the element's selector on a second line when known.
- **Scroll** over the picture to scroll the course.
- **Keys:** click the picture to focus it, then type. Letters go to the course as text; Enter, Tab, Escape, Backspace,
  Delete, Space, the arrows, Page Up/Down, Home and End go as keys. ⌘ and Ctrl shortcuts stay with your browser.
- The text box and **Type** send a whole string, which is easier on a phone. The buttons send single keys.
- **Record clicks** keeps every click, key and piece of text you send through the picture, with its time into the run;
  **Save macro** stops recording and keeps them as the page's macro, which is played at the start of every launch and by
  **Test saving**. Recording starts fresh each time, drops pointer moves, and stops with a message at 2,000 events or 100 KB of text. Text typed here is kept in the macro, so don't type secrets.
- **Stop** in the toolbar (the Run button becomes Stop while a run goes) ends the run and analyses it.

The picture is a few hundred milliseconds behind, so wait for it to update before the next click. Courses that open a
popup are shown in the popup, since input goes to the newest window of the run.

## Security

- **Access:** the token, then an `HttpOnly`, `SameSite=Strict` cookie. Cross-site pages can't use your cookie to drive
  it.
- **No dialogs on the Mac:** the web interface can't open the Mac's file dialogs. It uploads instead, and
  **Open saved…** only lists and opens files in Package Lab's runs folder.
- **What a client can do:** with the address, someone can upload and run packages on the Mac, and read your saved runs
  (which contain package scripts and stored data). Treat the address like a password.
- **Courses run sandboxed:** in Package Lab's browser, with their own storage partition, never in the browser you view
  them from.
- **HTTP only:** for remote use, prefer the SSH tunnel.

## Troubleshooting

- **"401" page:** open the address with `?token=…` (see [Signing in](#signing-in)).
- **"address already in use":** something else is on the port. Use `--port` for one start, or change the port in Settings. Check with
  `lsof -nP -iTCP:<port> -sTCP:LISTEN`, and update PORTS.md if you change it for good.
- **"Lost the connection":** the server stopped or the network dropped; the page reconnects by itself when it's back.
- **The live picture doesn't change:** the course may be static; it is only sent when it changes. Click something.
- **Another device can't connect:** turn on **Allow other devices on this network** in Settings, and allow Package Lab
  through the firewall when it asks. See [Reaching it from another device](#reaching-it-from-another-device).
