# 14. Working at scale

**What you'll learn:** how to do everything you've done in the window from the command line, so you can check many
packages, repeat a diagnosis exactly, script it and keep the results. And how to use Package Lab from another device.

The desktop app is the best place to explore one course. When you have twenty courses, or the same check to run every
time a vendor sends an update, or a colleague who needs to repeat exactly what you did, the command line is better.

## Before you start: the command line

Everything else in this guide works in the app. The command line and the web interface in this chapter come with the
app, and need no source code. The WebKit runs in [chapter 11](11-browsers-devices-and-lmss.md) need a one-off download
of about 300 MB, which the app does for you ([Add WebKit](#add-webkit) below). If you don't want the command line, read
this chapter for interest. The app does most of it: **Check a folder…** does the same as `batch`, and the analyses have
buttons in the window. What only the command line can do: repeat a saved run exactly (`--options-from`), run under a
profile of your own LMS (`--profile-file`), print a macro (`macro show`), hash file names in a report
(`--redact-names`), and give results to scripts (`--json`, `--strict`). Each is marked *(command line)* where the guide
mentions it.

To install the command line, open Package Lab and choose **Settings…** (⌘, on the Mac, Ctrl+, on Windows, in the
**Package Lab** menu). Under **Command line**, choose **Install**.

- **On a Mac**, the command goes in `/usr/local/bin`. macOS asks for your administrator password. If you cancel, Package
  Lab offers your own folder, `~/.local/bin`, and says how to add it to your PATH. Package Lab never changes your shell
  files.
- **On Windows**, the command, `package-lab.cmd`, goes in your WindowsApps folder, which is on every user's PATH. If
  Windows won't allow that, Package Lab adds its own folder to your PATH instead.

Then open a new Terminal window (PowerShell on Windows) and type:

```bash
package-lab doctor
```

It ends with a **To do** list of anything missing, or says that everything is ready.

**Keep the command line pointing at this copy** is ticked by default. If the command runs another copy of Package Lab,
for example an older one, Package Lab points it at the copy you have open, and says so.

Keep Package Lab where it will stay: in Applications on the Mac, and in a folder you unzipped to on Windows. Package Lab
won't install the command from a copy run from Downloads, or from a zip opened in Explorer. It says where to move it
first.

The Windows zip also has `package-lab.cmd` beside `Package Lab.exe`. Run it from PowerShell or Command Prompt, in the
unzipped folder, with no install.

### Add WebKit

Only for the WebKit runs in [chapter 11](11-browsers-devices-and-lmss.md). Choose **WebKit** for **Browser** under
**Settings › Browser and device**. Package Lab explains what it needs and offers **Set up WebKit…**. That downloads
Playwright and Safari's engine, about 300 MB, into Package Lab's data folder, and changes nothing else on the computer.
**Settings › WebKit** shows what is installed and offers an update when a newer Package Lab needs one. **Remove** gets
the space back.

From the command line, `package-lab webkit install` does the same. `package-lab webkit update` and
`package-lab webkit remove` look after it later.

On Windows, Playwright's WebKit is not a browser anyone ships. Treat its results as a rough guide to Safari, not a test
of Safari.

### From the source code

This is for contributors, who work from the repository rather than the app. You need Node.js 20 or later. On the Mac,
open **Terminal** (Applications › Utilities), type `node --version` and press Return. On Windows, use PowerShell. Then,
in the repository folder, run these, one at a time:

```bash
npm install
```

```bash
npm link
```

The first installs what Package Lab needs, which takes a minute or two. The second makes the `package-lab` command work
in any folder. `package-lab doctor` checks that everything is in place. In a repository, `make webkit` also installs
WebKit. On Windows, `docs/windows.md` in the repository covers building and running Package Lab.

## The command line in five commands

Every command starts with `package-lab`. Add `--help` to any of them for its options.

```bash
package-lab analyze course.zip
```

The static findings, from the files only. Fast, and needs no browser.

```bash
package-lab run course.zip --wait 20 --out run.json
```

Runs the first SCO for 20 seconds and prints the milestones and findings. `--out` saves the run, which you can open in
the app with **File › Open Saved Run…**.

```bash
package-lab report course.zip --run --open
```

Runs it and opens an HTML report in your browser: findings, milestones, timeline, and code excerpts for each
`file:line`. Add `--redact` to take the course content out.

```bash
package-lab fix course.zip --out fixed.zip
```

Writes a corrected package, as **Export corrected package…** does.

```bash
package-lab batch ~/Downloads/vendor-exports --csv results.csv --out results.html
```

Checks every package in a folder: one row each, as a table, a CSV and an HTML report. Add `--run` to run each one too,
and get the furthest milestone of each.

### Try it

Give it the practice kit's folder. On a Mac that is:

```bash
package-lab batch ~/Library/Application\ Support/Package\ Lab/practice --run --wait 8
```

On Windows, use `%APPDATA%\Package Lab\practice`. **Show folder**, under the guide's contents, opens it if you're
not sure.

It takes a couple of minutes. Compare the **Furthest milestone** column with the **Verdict** column, and with what
you've learnt about each package. Which packages does `--run` catch that the plain batch in chapter 13 didn't?

## Every setting is a flag

Every setting in the inspector has a flag, so any run you did in the app can be repeated here:

| In the app | On the command line |
|---|---|
| Item | `--item 2` |
| API | `--api both` |
| Profile | `--profile moodle` |
| Frame depth, In a new window | `--depth 2`, `--window` |
| Stop after | `--wait 20` |
| Trace the code | `--trace` |
| Storage, Browser, Device size | `--storage blocked`, `--browser webkit`, `--viewport ipad` |
| Authoring tool | `--tool storyline` |
| Pins, Answers | `--pin previewMode=false`, `--answer '/api/config=200:{}'` |
| Changed files | `--override js/app.js=fixed-app.js` |
| Macro | `--macro macro.json` |
| Resume last run's data | `--resume-from run.json` |
| Record caught errors (off) | `--no-caught` |
| Keep typed text in runs | `--record-input` |
| Watch the course window | `--show` |

There's no flag for **Stop after: I stop it**: a command-line run always lasts `--wait` seconds. (`--live` lets another
program watch and drive a run.)

You don't need to remember them. **Copy as CLI command**, at the bottom of **Settings › Advanced**, copies the
`package-lab run` line for the current settings. The [command line reference](../cli.md#the-apps-settings-as-flags)
has the full list.

And the tools of the Deep dive and Tools groups are commands:

| In the app | Command |
|---|---|
| Experiments | `package-lab experiment course.zip --preset lms` |
| Server needs | `package-lab discover course.zip` |
| Drill-down | `package-lab drill course.zip` |
| Test saving | `package-lab cycle course.zip --macro macro.json` |
| Compare packages | `package-lab diff a.zip b.zip` (`--run` runs both) |
| Check a folder | `package-lab batch folder` (`--recursive` for subfolders, `--jobs n` to run several at once) |

Some of them do more on the command line than in the window:

- `experiment --variants file.json` runs *your own* variants: a list of `{ "name", "patch" }`, each changing one thing.
  The [recipe for one LMS and not another](../recipes.md#works-in-one-lms-not-another) shows it finding which field
  of a profile matters.
- `discover --request /api/player/config --rounds 3` works on one request, for at most three rounds.
- `items course.zip` lists a package's launchable items, numbered for `--item`.

## Options files: a diagnosis you can repeat

When a run needs several pins, answers and changed files, put them in an **options file**, a JSON file:

```json
{
  "expose": "both",
  "pins": [{ "path": "previewMode", "value": false }],
  "responses": [{ "match": "/api/player/config", "status": 200, "body": "{}" }]
}
```

```bash
package-lab run course.zip --options fix-test.json --wait 20
```

The names in the file aren't always the flags' names (the **API** setting is `expose`, for example). The easy way to
get them right is to set the run up in the app, then look at **The options as JSON** under **Settings › Advanced**, or
at `launch.options` in a saved run.

And because every saved run keeps its options, `--options-from run.json` repeats a saved run exactly. That is how you
hand a diagnosis to a colleague, or re-check it after the vendor's next export.

## Profiles of your own

Once you know how your real LMS hosts courses (ask its administrator), write it down as a profile file: any fields,
over a preset named in `base`.

```json
{ "base": "moodle", "contentOrigin": "other", "frames": { "depth": 2 }, "limits": { "suspend12": 4096 } }
```

```bash
package-lab run course.zip --profile-file our-lms.json --wait 20
```

Now “does it work in our LMS?” is a command you can run on every course before it's uploaded. The fields are in the
[command line reference](../cli.md#profiles).

## JSON output and scripting

Every command takes `--json` and prints its result as JSON, for scripts. Exit statuses tell a script what happened:

| Status | Means |
|---|---|
| 0 | The command worked (the findings may still include errors) |
| 1 | With `--strict`, the findings include at least one error |
| 2 | The command failed: bad arguments, an unreadable file, a run that didn't finish |

So `--strict` gates on *errors*. A run that only stops short of a milestone, with warnings, still exits 0. To gate on
how far a run got, read `furthest` from the JSON (`launched`, `scripts`, `shown`, `looked`, `found`, `initialised`,
`read`, `wrote`, `committed`, `finished`):

```bash
package-lab run course.zip --profile-file our-lms.json --wait 20 --json | jq -e '.furthest == "committed" or .furthest == "finished"'
```

`jq -e` exits 1 when the answer is false, so a vendor's package that doesn't reach **Committed** (or go past it to
**Finished**) under your LMS's profile can stop a pipeline before it's uploaded. `jq` is a separate download from
[jqlang.org](https://jqlang.org), on the Mac or Windows.

## The web interface: Package Lab from another device

Start it in the app: choose **File › Web Interface › Start**, on the Mac or on Windows. **Copy Address** puts its address
on the clipboard, for another device's browser, and **Open in Browser** opens it on this computer. Before another device
can reach it, turn on **Allow other devices on this network** in **Settings…**. The Mac's menu bar, or Windows' notification
area (beside the clock), shows an icon that is filled or coloured while the web interface is on.

From the command line, the same web interface starts with:

```bash
package-lab serve
```

This prints an address with a sign-in token, such as `http://127.0.0.1:4880/?token=…`. Open it in a browser: it's
nearly the whole app, plus a **Live** view of the course window that you can click and type into. Courses still run on
the computer running `serve`. The differences that matter:

- **Open package…** uploads a ZIP from the device you're on, and it replaces the package open on the Mac *for everyone*
  using it.
- There's no **Check a folder…** (use `package-lab batch` on that computer), no **Record** button and no menu bar. Record
  macros with **Record clicks** in the Live view.
- Settings, pins, answers and the macro are kept in that browser's page: reloading clears pins, answers and the macro.

Package Lab and `serve` can't both be open. With the app open, `serve` says why it can't run and what to do: start the
web interface from the app and run `package-lab serve --url` to print its address, or quit the app and run `serve`
again.

The [web interface guide](../web.md#using-it) lists every difference.

To reach it from an iPad or another computer, see [Reaching it from another device](../web.md#reaching-it-from-another-device).
Read the [security notes](../web.md#security) first: anyone with the address and token can use it, and the token
is in the address, so it can end up in a browser's history. Don't paste it into chat or a ticket.

## Check yourself

1. How do you repeat, on the command line, a run you set up in the app?
2. A colleague can't reproduce your result. What do you send them?
3. Write the command that runs a course under your own LMS profile and fails if it doesn't reach **Committed**.
4. Why might you run `batch --run` rather than plain `batch` on a vendor's delivery?

Next: [Thinking like an analyst](15-thinking-like-an-analyst.md).
