#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only. Copyright (C) 2026 Stephen Millard. Additional terms apply: see LINEAGE-AND-ATTRIBUTION.md.
// package-lab: the command-line interface. Static analysis runs here in Node; runs, the desktop window and the web
// interface start Electron (this repo's, or the installed Package Lab.app). See docs/cli.md.
import { readFileSync, writeFileSync, existsSync, statSync, mkdirSync, mkdtempSync, rmSync, openSync, closeSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { tmpdir, homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { appBinaries, executable, openCommand, installHint, runnerEnv, electronChoice, nodeEnv, cliDataDir, PORTABLE_DIR } from '../src/platform.js'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { unzip } from '../src/zip.js'
import { wrapperInfo, findOnPath, sameApp } from '../src/cli-install.js'
import { exportFixed, fixedName, FIX_IDS, FIXES } from '../src/fixes.js'
import { analyze } from '../src/analyze.js'
import { bootGraph } from '../src/bootpath.js'
import { staticFindings, sortFindings } from '../src/rules.js'
import { normaliseOptions, VIEWPORTS } from '../src/options.js'
import { PROFILE_NAMES } from '../src/profiles.js'
import { PACKS } from '../src/packs/index.js'
import { loadPlaywright } from '../src/webkit-runner.js'
import * as wk from '../src/webkit-setup.js'
import { createServer, connect as netConnect } from 'node:net'
import { readSettings, writeSettings } from '../src/settings.js'
import { parsePinFlag, parseAnswerFlag } from '../src/pins.js'
import { entryFor } from '../src/overlay.js'
import { furthest, strip } from '../src/milestones.js'
import { formatName } from '../src/cmi5.js'
import { statementSummary } from '../src/xapi.js'
import { stall } from '../src/stall.js'
import { PRESETS, planVariants, runResult, summarise, experimentFindings } from '../src/experiments.js'
import { discover, checkDiscover } from '../src/shape.js'
import { drill, watchPins } from '../src/drilldown.js'
import { overlayFiles } from '../src/overlay.js'
import { renderReport, verdict, counts, screens, experimentHtml } from '../src/report.js'
import { COMMANDS, zshCompletion } from '../src/completion.js'
import { launchPlan, runAnalysis, savedRun, WEBKIT_ORIGINS } from '../src/launch.js'
import { comparePackages, compareBehaviour } from '../src/pkgdiff.js'
import { macroRows, macroTable } from '../src/macros.js'
import { readMacro, withMacroSize, cycleFindings, cycleRows, resumeOptions } from '../src/cycle.js'
import { availableParallelism } from 'node:os'
import { batchFiles, staticRows, runRow, failedRun, batchSummary, summaryText, batchTable, batchCsv, batchHtml } from '../src/batch.js'

const APP_DIR = fileURLToPath(new URL('..', import.meta.url))
const VERSION = JSON.parse(readFileSync(join(APP_DIR, 'package.json'), 'utf8')).version
// Where the installed app might be (PACKAGE_LAB_APP first), and the data folder: src/platform.js.
const knownApps = () => appBinaries(process.platform, process.env, homedir(), APP_DIR, process.arch)
const installedApps = () => knownApps().filter(p => existsSync(p))   // doctor looks in all of them
// What electron() and open start: on a Mac only PACKAGE_LAB_APP and the first (system-wide) place, as before; the per-user Applications folder is for doctor alone.
// Off the Mac an unpacked build in dist/ is a fallback after the repo's Electron (isDist), so a stale build never wins.
const isDist = p => p.startsWith(join(APP_DIR, 'dist'))
const launchApps = () => (process.platform === 'darwin' ? knownApps().slice(0, (process.env.PACKAGE_LAB_APP ? 1 : 0) + 1) : knownApps()).filter(p => existsSync(p))
// Inside the app's program the data folder follows the app's rule, including the portable folder beside the exe (src/platform.js).
const isDir = p => { try { return statSync(p).isDirectory() } catch { return false } }
const exeDir = dirname(process.execPath)
const dataDir = () => cliDataDir(process.platform, process.env, homedir(), process.versions, exeDir, isDir(join(exeDir, PORTABLE_DIR)))
// This program as Node for a child: under Electron that needs ELECTRON_RUN_AS_NODE (the only way to spawn process.execPath; test/test.js lints it).
const nodeChild = (args, opts = {}) => [process.execPath, args, { ...opts, env: nodeEnv(opts.env ?? process.env, process.versions) }]
const npmElectron = () => { try { const bin = createRequire(import.meta.url)('electron'); return typeof bin === 'string' && existsSync(bin) ? bin : null } catch { return null /* not installed here */ } }

const HELP = `Package Lab ${VERSION}: find out why an e-learning package (SCORM, cmi5, xAPI) doesn't work.

Usage: package-lab <command> [options]

Commands
  analyze <package.zip>     Check the package without running it: manifest, scripts, launch path.
  doctor                    Check this Mac can run Package Lab: Node, Electron, Playwright and WebKit, the data folder, the web interface's port.
  fix <package.zip>         Write a corrected copy of the package: the mechanical fixes, plus any --override files.
  items <package.zip>       List the items that can be launched, with their numbers.
  run <package.zip>         Launch an item in a hidden browser, record it, and report what went wrong.
  experiment <package.zip>  Run the same launch several ways, one after another, and show how far each got.
  discover <package.zip>    Work out what the content wants from its server: the fields it reads, and a stand-in response.
  drill <package.zip>       Why it stopped: the decisions that led to the dead end, their values, and where each undefined came from.
  cycle <package.zip>       Test saving: leave the way a learner does, then resume, and check the content saved and read its place.
  diff <a.zip> <b.zip>      What changed between two packages: files (with text diffs), manifest, loading path and findings. --run also runs both.
  batch <folder | zips…>    Check every package in a folder (or the zips named): one row each, with its verdict. --run runs each one too.
  report <package.zip | run.json>
  webkit [install | update | remove]
                            Set up, update or remove what WebKit runs need (Playwright and WebKit, about 300 MB, kept in the data folder). With no word: show what is set up.
                            Write an HTML report: of the package (or, with --run, of a run), or of a saved run.
  open [package.zip]        Open the desktop app, optionally with a package.
  serve                     Start the web interface, to use Package Lab from another device.
  macro show <file.json>    Print a macro's steps as a table: when, action and where. The size it was recorded at is shown above it.
  settings [port [n]]       Show the settings and where they are kept; settings port prints the web interface's port, settings port <n> changes it.
  completion zsh            A zsh completion script: package-lab completion zsh > ~/.zfunc/_package-lab.
  help                      This help. Also: package-lab <command> --help.
  version                   The version.
  Every command takes --json, except serve, which takes it with --url only.

Options for analyze, run and report
  --item <n | id>           The item to check or launch (a number from 'items', or its identifier). Default: the first SCO.
  --json                    Print JSON instead of text (analyze, items, run).
  --strict                  Exit with status 1 if there are any errors in the findings.

Options for run (and report --run)
  --api <setting>           Which SCORM API the test LMS offers: manifest (default), both, 1.2, 2004 or none.
  --depth <n>               Empty LMS frames between the API and the content (0–5). Default 0.
  --window                  Open the content in a new window (it finds the API through window.opener).
  --resume-from <run.json>  Start with the data a previous run left (to test resuming).
  --wait <seconds>          How long to let it run. Default 10.
  --options <file.json>     Launch options as JSON, for anything a flag can't express. Flags override the file.
  --options-from <run.json> Use the launch options a saved run recorded (changed files included). Other options and flags override them.
  --override <path>=<file>  Run with a changed copy of a package file: the file's contents replace <path>. Repeatable.
  --pin <name>=<json>       Force a value the content reads, before its own code runs: --pin previewMode=false, --pin config.mode='"live"'.
                            navigator.userAgent can be pinned too. Repeatable.
  --answer <pattern>=<reply>  Answer matching requests yourself: --answer '/api/player/config=@config.json' (a file) or
                            --answer '/api/player/config=200:{}' (status:body). The pattern is a glob or a /regex/. Repeatable.
  --launch-params <a=1&b=2> Extra query parameters on the launch address.
  --tool <id>               Apply an authoring tool's rule pack even if the package doesn't show it: xyleme, storyline, rise, captivate, ispring, lectora, adapt, dominknow, evolve, scormdriver, pipwerks.
  --profile <name>          Host the content the way an LMS does: generic (default), moodle, scorm-cloud, cornerstone,
                            successfactors, docebo, totara, blackboard or canvas. Presets are approximations.
  --profile-file <x.json>   A custom profile: { "base": "moodle", "contentOrigin": "other", … } (see the user guide).
  --browser <name>          chromium (default, the app's own Chromium) or webkit (Safari's engine, through Playwright: no coverage, caught
                            errors or code tracing; needs package-lab webkit install first).
  --viewport <size>         A device size: iphone, ipad, android-phone, or WIDTHxHEIGHT like 390x844. Default: the window as it is.
  --storage <mode>          Storage in the content's frames: normal (default), blocked (what Safari does for content in another site's
                            page) or partitioned (empty at the start of the run).
  --macro <file.json>       Clicks, keys, typing and waits to play during the run, at their times, at the size they were recorded at (see docs/cli.md). Chromium only.
  --record-input            Keep the text typed in the content in the run (never from password fields), to make a macro from it.
  --trace                   Record which functions ran and which way each decision went (the saved run's trace.exec).
  --out <run.json>          Keep the full run (open it in the desktop app with Open saved…).
  --live <folder>           Write frames to <folder>/frame.jpg and read clicks and keys from <folder>/input/.
  --no-caught               Don't record errors the content catches itself.
  --show                    Show the content window while it runs.

Options for doctor
  --port <n>                The port to check is free. Default: the port in Settings (4880 unless changed).
  --json                    Print JSON instead of text: the checks, what this Mac can do, and the names the options accept.

Options for completion, help, version, open, macro
  --json                    Print JSON instead of text. open: which app it opened (installed or repo) and its path. macro show: { file, viewport, steps }.
  (completion takes the shell: package-lab completion zsh)

Options for fix
  --only <id,…>             Only these fixes (default: all): ${FIX_IDS.join(', ')}.
  --override <path>=<file>  Put a changed file in the corrected package (as for run). Repeatable.
  --out <fixed.zip>         Where to write it. Default: <package>-fixed.zip in the current folder.
  --json                    Print JSON instead of text.

Options for experiment (also the run options above, which set the default launch)
  --variants <file.json>    Your own variants: [{ "name": "deep", "patch": { "depth": 2 } }, …].
  --preset <name>           Built-in variants: standard (default), api, frames, lms (one per LMS profile), storage (normal and blocked), browsers (chromium and webkit).
  --out <folder>            Keep each run in <folder> as a saved run, the result as experiment.json, and an HTML report.html.
  --json                    Print JSON instead of a table.

Options for discover (also the run options above, which set every round's launch)
  --request <pattern>       The request to work on (a glob like /api/config or a /regex/). Default: every fetch or XHR
                            request the first run makes to the server's root or another site.
  --rounds <n>              At most this many rounds of answering and watching (1–10). Default 5.
  --out <folder>            Keep each round's run in <folder>, and the result as discovery.json.
  --json                    Print JSON instead of text.

Options for drill (also the run options above; the first run is always traced)
  --out <folder>            Keep both runs in <folder>, and the result as drill.json.
  --json                    Print JSON instead of text.

Options for cycle (also the run options above; --wait is the length of each of the two runs)
  --macro <file.json>       What to play in the first run before it leaves (without one, nothing is clicked).
  --out <folder>            Keep both runs in <folder> as saved runs.
  --json                    Print JSON instead of text.
  --strict                  Exit with status 1 if the findings include an error.

Options for diff (with --run, also the run options above, used for both runs)
  --run                     Run the same item with the same options on both, and compare how far each got.
  --item <n | id>           The item to compare (as for analyze), in both packages. Default: each one's first SCO.
  --out <report.html>       Also write the diff as an HTML report, with a collapsible diff per file.
  --json                    Print JSON instead of text.

Options for batch (also the run options above, for --run)
  --run                     Run each package too, and take the verdict, counts and furthest milestone from the run. One at a time; two with --jobs over 1.
  --recursive               Look in the folder's subfolders too.
  --jobs <n>                Packages checked at once (static checks in worker threads). Default 1.
  --csv <file.csv>          Also write the table as CSV (spreadsheet formulas are neutralised).
  --out <report.html>       Also write an HTML report: a summary table, and each package's report below it, collapsed.
  --json                    Print JSON instead of a table (docs/cli.md).

Options for report
  --out <file.html>         Where to write it. Default: print to standard output.
  --open                    Open the report in the browser (written to a temporary file if there's no --out).
  --fragment                An HTML fragment for embedding, not a whole page.
  --run                     Run the package first (with the run options) and report the run.
  --redact                  Take the course content out: page text, console text, API values, suspend data, bodies,
                            typed text, file contents and script text (vocabulary, numbers and element names stay).
  --redact-names            With --redact: hash the file names too. Needs --key-out (or --key) to keep the key.
  --key-out <file.json>     Write the key and the name table here (new file, mode 600). Keep it: it is the only way to
                            match hashes back to names, and --key <file.json> reuses it so the hashes stay the same.
  --key <file.json>         A key file from --key-out, to hash names the same way again.
  --json                    Print JSON instead of text: the verdict, counts and findings, and the HTML to --out (needs --out or
                            --open). With --redact the JSON has no findings or verdict title.

Options for webkit
  --json                    Print the status as JSON (what is installed, the version this Package Lab pins, whether an update is waiting).

Options for serve
  --port <n>                Default: the port in Settings (4880 unless changed).
  --host <address>          Default 127.0.0.1 (this Mac only). 0.0.0.0 makes it reachable on your network.
  --window                  Open the desktop window as well.
  --show-runs               Show content windows on this Mac while they run.
  --url                     Print the address (with its access token) and exit.
  --json                    With --url: print { url }. A running server has no JSON output (it runs until stopped).

Exit status: 0 done, 1 errors found with --strict, 2 the command failed.
`

// ---- Arguments ----
function parse(args) {
  const o = { _: [] }
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (!a.startsWith('--')) { o._.push(a); continue }
    const [k, v] = a.slice(2).split(/=(.*)/s)
    const takes = ['item', 'api', 'depth', 'resume-from', 'wait', 'options', 'options-from', 'override', 'pin', 'answer', 'launch-params', 'storage', 'browser', 'viewport', 'macro', 'profile', 'profile-file', 'tool', 'out', 'live', 'port', 'host', 'variants', 'preset', 'request', 'rounds', 'only', 'csv', 'jobs', 'key', 'key-out']
    const val = v !== undefined ? v : takes.includes(k) ? args[++i] : true
    if (k === 'override' || k === 'pin' || k === 'answer') (o[k] ??= []).push(val); else o[k] = val
  }
  return o
}
class Fail extends Error {}
// report --redact (P4.4): the options for redactRun. Names are hashed with a key from --key (a key file) or a new one, which --key-out writes.
function redactOptions(o) {
  if (!o.redact) { if (o['redact-names'] || o.key || o['key-out']) fail('--redact-names, --key and --key-out need --redact'); return null }
  if (!o['redact-names']) { if (o.key || o['key-out']) fail('--key and --key-out need --redact-names'); return { names: false } }
  if (!o.key && !o['key-out']) fail('--redact-names needs --key-out <file.json> to keep the key (or --key <file.json> to reuse one)')
  if (o['key-out'] && existsSync(resolve(o['key-out']))) fail(`${o['key-out']} exists: choose a new name, or reuse it with --key`)
  let key = randomBytes(32)
  if (o.key) {
    if (!existsSync(resolve(o.key))) fail(`No such key file: ${o.key}`)
    let k; try { k = JSON.parse(readFileSync(resolve(o.key), 'utf8')) } catch { k = null }
    if (k?.format !== 'package-lab-redaction-key' || typeof k.key !== 'string' || !/^[0-9a-f]{64}$/.test(k.key) || (k.names !== undefined && (!k.names || typeof k.names !== 'object' || Array.isArray(k.names)))) fail(`${o.key} isn’t a key file from --key-out (JSON with format "package-lab-redaction-key" and a 64-digit hex key).`)
    key = Buffer.from(k.key, 'hex')
  }
  return { names: true, key, map: new Map() }
}
const fail = msg => { throw new Fail(msg) }
const tty = process.stdout.isTTY && !process.env.NO_COLOR
// Text from a package (file names, diff lines, findings quoting them) may hold control characters: drop them before printing (tab stays).
const clean = s => String(s ?? '').replace(/[\x00-\x08\x0a-\x1f\x7f-\x9f]/g, '')
const paint = (code, s) => { s = String(s).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ''); return tty ? `\x1b[${code}m${s}\x1b[0m` : s }   // keeps the newlines of our own text; names go through clean() first
const SEV = { error: s => paint('31;1', s), warn: s => paint('33;1', s), info: s => paint('2', s), ok: s => paint('32;1', s) }

// ---- Packages ----
// The rule pack to apply whatever the package shows: --tool, else the options file's or saved run's tool.
function toolOf(o = {}) {
  const t = o.tool ?? (o.options !== undefined ? optionsFile(o.options).tool : undefined) ?? (o['options-from'] !== undefined ? optionsFromRun(o['options-from']).tool : undefined) ?? null
  try { return normaliseOptions({ tool: t }).tool } catch (e) { fail(e.message) }
}
function openZip(path, o) {
  if (!path) fail('Name a package: package-lab <command> <package.zip>')
  if (!existsSync(path)) fail(`No such file: ${path}`)
  let files
  try { files = unzip(readFileSync(path)) } catch (e) { fail(`${basename(path)} isn’t a readable ZIP: ${e.message}`) }
  return { name: basename(path), path: resolve(path), files, analysis: analyze(files, { tool: toolOf(o) }) }
}
const launchable = a => (a.manifest?.items ?? []).map((it, index) => ({ ...it, index })).filter(i => i.res)
function pickItem(a, want) {
  const list = launchable(a)
  if (!list.length) fail('The package has no item with something to launch.')
  if (want === undefined) return list.find(i => i.type === 'sco') ?? list[0]
  const n = /^\d+$/.test(String(want)) ? list[+want - 1] : list.find(i => i.id === want)
  return n ?? fail(`No item ${want}. Items: ${list.map((i, k) => `${k + 1} (${i.id})`).join(', ')}`)
}
function check(pkg, want) {
  const item = pickItem(pkg.analysis, want), boot = item.res.path ? bootGraph(pkg.files, item.res.path) : null
  return { item, boot, findings: sortFindings([...staticFindings(pkg.analysis), ...(boot?.risks ?? [])]) }
}
const itemJson = (i, k) => ({ number: k + 1, id: i.id, title: i.title, type: i.type, launch: i.res.path ?? i.res.href, parameters: i.params })

function printFindings(findings) {
  for (const f of findings) {
    console.log(`\n${SEV[f.sev](f.sev === 'warn' ? 'WARNING' : f.sev.toUpperCase())}  ${clean(f.title)}`)
    if (f.detail) console.log(`  ${clean(f.detail)}`)
    for (const e of f.evidence ?? []) console.log(paint('2', `  · ${clean(e)}`))
    if (f.fix) console.log(`  Try: ${clean(f.fix)}`)
  }
}
function printHeader(pkg, item) {
  const a = pkg.analysis, m = a.manifest
  console.log(paint('1', `Package Lab · ${pkg.name}`))
  console.log(`${m ? formatName(a) : a.format === 'scorm' ? 'No manifest' : 'No readable course file'} · ${launchable(a).length} items · ${a.fingerprints.length ? 'made with ' + a.fingerprints.join(', ') : 'authoring tool not recognised'} · ${a.files} files (${(a.size / 1048576).toFixed(1)} MB)`)
  if (item) console.log(`Item: ${item.title || item.id} (${item.type || '?'}) → ${item.res.path ?? item.res.href}`)
}
// The statements a cmi5 or Tin Can run sent (trace.lrs), one line each with the problems found in it.
function printXapi(x) {
  const n = k => x.statements.filter(s => s.status === k).length
  console.log(paint('1', '\nxAPI') + `  ${x.statements.length} statements (${n('stored')} stored, ${n('rejected')} rejected) · ${x.calls.length} requests to the LRS${x.format === 'cmi5' ? ` · token fetched ${x.fetches.length} time${x.fetches.length === 1 ? '' : 's'}` : ''}`)
  for (const s of x.statements.slice(0, 60)) {
    console.log(`  #${s.n} ${String(((s.t ?? 0) / 1000).toFixed(1)).padStart(5)} s  ${s.by === 'lms' ? 'LMS      ' : s.status === 'rejected' ? SEV.error('rejected ') : 'content  '} ${clean(statementSummary(s))}`)
    for (const p of s.problems ?? []) console.log(paint('2', `        ${p.sev} ${clean(p.path || 'statement')}: ${clean(p.text)}`))
  }
  if (x.documents.length) console.log(paint('2', `  documents: ${x.documents.map(d => `${d.kind} ${clean(d.id)}`).join(', ')}`))
}
function printVerdict(findings) {
  const v = verdict(findings), c = counts(findings)
  console.log(`\n${SEV[v.sev === 'ok' ? 'ok' : v.sev](v.sev === 'ok' ? 'OK' : v.sev === 'warn' ? 'WARNING' : 'ERROR')}  ${v.title}  ${paint('2', `(${c.errors} errors, ${c.warnings} warnings, ${c.info} notes)`)}`)
}

// The version of an installed app, from its Info.plist (plutil ships with macOS). null if it can't be read.
function appVersion(app) {
  if (process.platform !== 'darwin') return null   // no plutil elsewhere
  const r = spawnSync('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', join(app, 'Contents', 'Info.plist')], { encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() || null : null
}

// ---- Electron ----
// Starts a program and leaves it running; if it can't start, say so (the error arrives after this returns).
function detach(bin, args) {
  const child = spawn(bin, args, { detached: true, stdio: 'ignore' })
  child.on('error', e => { console.error(`Couldn’t start ${bin}: ${e.message}`); process.exit(2) })   // after the command returned, so not fail()
  child.unref()
}
function electron() {
  delete process.env.ELECTRON_RUN_AS_NODE   // inherited, it would start the Electron below as plain Node (this CLI may itself run that way)
  const chosen = electronChoice(process.env, process.versions, process.execPath, npmElectron(), APP_DIR)   // inside the app: that app
  if (chosen) return chosen
  const app = launchApps()[0]
  if (app) return [executable(process.platform, app), []]
  fail(`Electron isn’t installed: run npm install in the package-lab folder, or install the app: ${installHint(process.platform)}`)
}

// Launch options from --options <file.json>, and from the flags that were given (flags win).
function jsonFile(path, what) {
  if (typeof path !== 'string' || !path) fail('Name a JSON file.')
  if (!existsSync(path)) fail(`No such file: ${path}`)
  let j
  try { j = JSON.parse(readFileSync(path, 'utf8')) } catch (e) { fail(`${basename(path)} isn’t valid JSON: ${e.message}`) }
  if (!j || typeof j !== 'object' || Array.isArray(j)) fail(`${basename(path)} must hold one JSON object of ${what}.`)
  return j
}
function optionsFile(path) {
  if (!path) return {}
  const j = jsonFile(path, 'options, like { "depth": 1 }')
  // A response's bodyFile is read here, relative to the options file, and its content goes into body: the options never carry paths.
  if (Array.isArray(j.responses)) j.responses = j.responses.map(r => {
    if (!r || typeof r !== 'object' || r.bodyFile === undefined) return r
    if (r.body !== undefined) fail(`A response for ${JSON.stringify(r.match)} has both body and bodyFile. Use one.`)
    const { bodyFile, ...rest } = r
    const dir = resolve(dirname(path)), file = resolve(dir, String(bodyFile))
    if (isAbsolute(String(bodyFile)) || file !== dir && !file.startsWith(dir + sep)) fail(`bodyFile ${JSON.stringify(bodyFile)} must be inside the folder of ${basename(path)}: a relative path without “..”.`)
    return { ...rest, body: readText(file) }
  })
  return j
}
function readText(file) {
  if (!existsSync(file)) fail(`No such file: ${file}`)
  try { return readFileSync(file, 'utf8') } catch (e) { fail(`Can’t read ${file}: ${e.code === 'EISDIR' ? 'it is a folder' : e.message}`) }
}
// --options-from run.json: the launch options a saved run recorded.
function optionsFromRun(path) {
  if (!path) return {}
  if (typeof path !== 'string') fail('--options-from needs a saved run file.')
  if (!existsSync(path)) fail(`No such file: ${path}`)
  let j
  try { j = JSON.parse(readFileSync(path, 'utf8')) } catch (e) { fail(`${basename(path)} isn’t valid JSON: ${e.message}`) }
  if (!j?.launch?.options) fail(`${basename(path)} has no recorded launch options (it is a saved run from before they were kept, or isn’t a saved run).`)
  return j.launch.options
}
// --override path=local file, repeatable: text files are kept as text, anything else as base64.
function overrideFiles(list = []) {
  const files = []
  for (const spec of list) {
    const at = typeof spec === 'string' ? spec.indexOf('=') : -1
    if (at < 1) fail('--override needs <path in the package>=<local file>, like --override js/app.js=fixed-app.js')
    const path = spec.slice(0, at), local = spec.slice(at + 1)
    if (!existsSync(local)) fail(`No such file: ${local}`)
    let buf
    try { buf = readFileSync(local) } catch (e) { fail(`Can’t read ${local}: ${e.code === 'EISDIR' ? 'it is a folder' : e.message}`) }
    files.push([path, entryFor(buf)])
  }
  return Object.fromEntries(files)
}
// --macro file.json: a list of events, or { events, viewport? } (format 1 or 2). Returns { events, viewport }; each file is read once.
const macroFiles = new Map()
function macroFile(path) {
  if (!macroFiles.has(path)) macroFiles.set(path, readMacroFile(path))
  return macroFiles.get(path)
}
function readMacroFile(path) {
  if (typeof path !== 'string' || !path) fail('--macro needs a JSON file of events.')
  if (!existsSync(path)) fail(`No such file: ${path}`)
  let j
  try { j = JSON.parse(readFileSync(path, 'utf8')) } catch (e) { fail(`${basename(path)} isn’t valid JSON: ${e.message}`) }
  try { return readMacro(j) } catch (e) { fail(`${basename(path)}: ${e.message}`) }
}
function flagOptions(o) {
  const f = {}
  if (o.api !== undefined) f.expose = o.api
  if (o.depth !== undefined) f.depth = o.depth
  if (o.window) f.opener = true
  if (o['no-caught']) f.caught = false
  if (o.wait !== undefined) f.wait = o.wait
  if (o['launch-params'] !== undefined) f.launchParams = o['launch-params']
  if (o.trace) f.trace = true
  if (o.storage !== undefined) f.storage = o.storage
  if (o.browser !== undefined) f.browser = o.browser
  if (o.viewport !== undefined) f.viewport = o.viewport
  if (o.macro !== undefined) f.macro = macroFile(o.macro).events
  if (o['record-input']) f.recordInput = true
  if (o.tool !== undefined) f.tool = o.tool
  // --profile-file holds a custom profile: { base?, …fields }. With --profile too, that name is its base unless it names one.
  if (o['profile-file'] !== undefined) {
    const p = jsonFile(o['profile-file'], 'a profile, like { "base": "moodle", "contentOrigin": "other" }')
    f.profile = o.profile !== undefined && p.base === undefined ? { base: o.profile, ...p } : p
  } else if (o.profile !== undefined) f.profile = o.profile
  return f
}

function buildOptions(o) {
  const f = { ...optionsFromRun(o['options-from']), ...optionsFile(o.options) }, flags = flagOptions(o)
  // --override adds to (and wins over) the files from the options file or saved run.
  if (o.override) flags.files = { ...(f.files ?? {}), ...overrideFiles(o.override) }
  // --pin and --answer add to the options file's pins and responses.
  const asFail = fn => { try { return fn() } catch (e) { fail(e.message) } }
  if (o.pin) flags.pins = [...(f.pins ?? []), ...o.pin.map(x => asFail(() => parsePinFlag(x)))]
  if (o.answer) flags.responses = [...(f.responses ?? []), ...o.answer.map(x => {
    const a = asFail(() => parseAnswerFlag(x))
    return a.file !== undefined ? { match: a.match, body: readText(a.file) } : a
  })]
  let options
  try { options = normaliseOptions({ ...f, ...flags }) } catch (e) { fail(e.message) }
  // A macro recorded at a size plays at that size unless --viewport (or the options file) says otherwise.
  const size = o.macro !== undefined && !options.viewport && options.macro.length ? macroFile(o.macro).viewport : null
  if (size) { options = withMacroSize(options, size).options; if (!o.json) process.stderr.write(`Playing the macro at ${options.viewport.width}x${options.viewport.height}, the size it was recorded at.\n`) }
  return options
}

// Runs one item headless and returns the saved run. Options as for the run command.
function runPackage(pkg, o, options) {
  const item = pickItem(pkg.analysis, o.item), dir = mkdtempSync(join(tmpdir(), 'package-lab-cli-'))
  const out = o.out ? resolve(o.out) : join(dir, 'run.json')
  try { options ??= buildOptions(o) } catch (e) { rmSync(dir, { recursive: true, force: true }); throw e }
  const wait = options.wait
  if (options.browser === 'webkit' && (options.macro.length || o.close)) { rmSync(dir, { recursive: true, force: true }); fail('Macros and the save-and-resume test run in Chromium only: WebKit runs have no input to replay.') }
  if (options.browser === 'webkit') return runWebkit(pkg, item, o, options, dir, out)
  const job = { zip: pkg.path, item: item.index, options, macroSize: o.macro !== undefined ? macroFile(o.macro).viewport : null, resumeFrom: o['resume-from'] ? resolve(o['resume-from']) : null, close: !!o.close, out, live: o.live ? resolve(o.live) : null }
  writeFileSync(join(dir, 'job.json'), JSON.stringify(job))
  const [bin, pre] = electron(), log = join(dir, 'electron.log'), fd = openSync(log, 'w')
  const r = spawnSync(bin, [...pre, `--run=${join(dir, 'job.json')}`, ...(o.show ? ['--show-runs'] : [])], { stdio: ['ignore', 'ignore', fd], timeout: (wait + 120) * 1000 })
  closeSync(fd)
  if (!existsSync(out)) {
    const why = (existsSync(log) ? readFileSync(log, 'utf8') : '').split('\n').filter(l => /Error|error:/.test(l)).slice(0, 3).join('\n')
    rmSync(dir, { recursive: true, force: true })
    fail(`The run didn’t finish${r.error ? `: ${r.error.message}` : r.status ? ` (exit ${r.status})` : ''}.${why ? '\n' + why : ''}`)
  }
  const run = JSON.parse(readFileSync(out, 'utf8'))
  rmSync(dir, { recursive: true, force: true }) // the job folder; --out is outside it
  return { run, item, out: o.out ? out : null }
}
// A WebKit run (P2.3): Playwright in a plain Node process (src/webkit-runner.js), then the same findings as any run.
function runWebkit(pkg, item, o, options, dir, out) {
  if (o.live) { rmSync(dir, { recursive: true, force: true }); fail('--live isn’t available for WebKit runs.') }
  const cmi = o['resume-from'] ? JSON.parse(readFileSync(resolve(o['resume-from']), 'utf8')).trace?.cmi ?? null : null
  options = { ...options, resume: options.resume || !!cmi }
  const traceFile = join(dir, 'webkit-trace.json'), jobFile = join(dir, 'webkit-job.json')
  writeFileSync(jobFile, JSON.stringify({ zip: pkg.path, item: item.index, options, cmi, out: traceFile, wait: options.wait }))
  const r = spawnSync(process.execPath, [join(APP_DIR, 'src', 'webkit-runner.js'), jobFile], { encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'], timeout: (options.wait + 20) * 1000, killSignal: 'SIGKILL',   // it ends itself soon after its wait
    env: { ...runnerEnv(process.env), PACKAGE_LAB_DATA: dataDir() } })   // the data folder where WebKit was set up
  if (!existsSync(traceFile)) {
    rmSync(dir, { recursive: true, force: true })
    fail((r.stderr ?? '').split('\n').filter(l => l.trim()).slice(-3).join('\n') || `The WebKit run didn’t finish${r.error ? `: ${r.error.message}` : r.status ? ` (exit ${r.status})` : ''}.`)
  }
  const { trace } = JSON.parse(readFileSync(traceFile, 'utf8'))
  const plan = launchPlan({ pkg, item: item.index, cmi, options, origins: WEBKIT_ORIGINS }), boot = plan.res.path ? bootGraph(plan.files, plan.res.path) : null
  const run = savedRun({ kind: 'package', label: plan.label, package: pkg.name, launch: plan.launch, trace, boot, ...runAnalysis({ kind: 'package', launch: plan.launch, trace, boot, analysis: pkg.analysis }) })
  if (o.out) writeFileSync(out, JSON.stringify(run))
  rmSync(dir, { recursive: true, force: true })
  return { run, item, out: o.out ? out : null }
}
// What the content was waiting for (src/stall.js), without the full evidence lines of the finding.
const waitingFor = run => { const { pollers, unanswered, listeners, pending, last, stalled } = stall(run.trace, run.milestones); return { stalled, pollers, unanswered, listeners, pending, last } }
const runJson = (pkg, item, run, out) => ({ package: pkg.name, item: itemJson(item, launchable(pkg.analysis).findIndex(i => i.index === item.index)), launch: run.launch,
  verdict: verdict(run.findings), counts: counts(run.findings, run.trace), milestones: run.milestones ?? null, waitingFor: run.milestones ? waitingFor(run) : null, furthest: run.milestones ? furthest(run.milestones)?.id ?? null : null, findings: run.findings,
  xapi: run.trace.lrs && { format: run.trace.lrs.format, endpoint: run.trace.lrs.endpoint, registration: run.trace.lrs.registration, tokenFetches: run.trace.lrs.fetches, calls: run.trace.lrs.calls, statements: run.trace.lrs.statements, documents: run.trace.lrs.documents },
  api: run.trace.probe.filter(p => p.type === 'api').slice(0, 200).map(({ call, el, value, result, err }) => ({ call, el, value, result, err })),
  screens: screens(run.trace).map(({ frame, readyState, text, visible, media, loader, hidden, sample }) => ({ frame, readyState, text, visible, media, loader, hidden, sample })),
  out })

// The experiment table (experiments.js summarise rows). first names the first column.
function printRows(rows, first = 'Variant', base = 'the default') {
  const cols = [first, 'Furthest', 'API calls', 'Errors', 'Verdict', `Against ${base}`], cell = r => [r.name, r.furthestLabel, r.apiCalls, r.errors, r.verdict.sev === 'ok' ? 'OK' : r.verdict.sev.toUpperCase(), r.progress].map(String)
  const table = [cols, ...rows.map(cell)], w = cols.map((_, c) => Math.max(...table.map(r => r[c].length)))
  console.log()
  for (const [i, r] of table.entries()) {
    console.log(r.map((c, k) => c.padEnd(w[k])).join('  ').trimEnd())
    if (i === 0) console.log(paint('2', w.map(n => '─'.repeat(n)).join('  ')))
  }
}

// Batch --run (P4.3): each package runs as `package-lab run --json --out` in a child process, so Electron stays out of this one. One at a
// time, or two with --jobs over 1. A run's row and report replace the static ones in results.
async function runBatch(results, { jobs, dir, wait, out, json }) {
  const limit = jobs > 1 ? 2 : 1, waitArgs = wait !== undefined ? ['--wait', wait] : [], cli = join(APP_DIR, 'bin', 'package-lab.js')
  const one = (path, file) => new Promise(done => {
    const child = spawn(...nodeChild([cli, 'run', path, '--json', '--out', file, ...waitArgs], { stdio: ['ignore', 'pipe', 'pipe'] }))
    let stdout = '', stderr = '', stopped = false
    // A run that is still going after its wait plus a minute is killed: its row fails rather than the batch hanging.
    const limit = setTimeout(() => { stopped = true; child.kill('SIGKILL') }, (Number.isFinite(+wait) ? +wait : 10) * 1000 + 60000)
    child.stdout.on('data', d => { stdout += d }); child.stderr.on('data', d => { stderr += d })
    child.on('error', e => { clearTimeout(limit); done({ error: e.message }) })
    child.on('close', code => {
      clearTimeout(limit)
      if (stopped) return done({ error: 'the run took too long and was stopped' })
      if (code !== 0) return done({ error: stderr.trim().split('\n').at(-1) || `exit ${code}` })
      try { done({ json: JSON.parse(stdout), run: JSON.parse(readFileSync(file, 'utf8')) }) } catch (e) { done({ error: e.message }) }
    })
  })
  let next = 0
  const lane = async () => {
    while (next < results.length) {
      const i = next++, r = results[i]
      if (r.row.verdict === 'failed') continue   // not a readable package: nothing to run
      if (!json) process.stderr.write(`Running ${r.row.package} for ${wait ?? 10} s…\n`)
      const got = await one(r.row.path, join(dir, `run-${i + 1}.json`))
      if (got.error) { r.row = failedRun(r.row, got.error); continue }
      r.row = runRow(r.row, got.json)
      if (out) r.fragment = renderReport({ title: `Package Lab: ${r.row.package}`, subtitle: got.run.label, run: got.run, fragment: true })
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, results.length) }, lane))
}
const printGrid = table => {
  const w = table[0].map((_, c) => Math.max(...table.map(r => clean(r[c]).length)))
  for (const [i, r] of table.entries()) {
    console.log(r.map((c, k) => clean(c).padEnd(w[k])).join('  ').trimEnd())
    if (i === 0) console.log(paint('2', w.map(n => '─'.repeat(n)).join('  ')))
  }
}

// ---- Commands ----
const commands = {
  analyze(o) {
    const pkg = openZip(o._[0], o), { item, boot, findings } = check(pkg, o.item), a = pkg.analysis
    if (o.json) console.log(JSON.stringify({ package: pkg.name, format: a.format, manifest: a.manifest && { version: a.manifest.version, edition: a.manifest.edition, schemaversion: a.manifest.schemaversion, title: a.manifest.title },
      apiUse: a.apiUse, fingerprints: a.fingerprints, files: a.files, size: a.size, items: launchable(a).map(itemJson), item: itemJson(item, launchable(a).findIndex(i => i.index === item.index)),
      verdict: verdict(findings), counts: counts(findings), findings, boot }, null, 1))
    else { printHeader(pkg, item); printFindings(findings); printVerdict(findings) }
    return o.strict && findings.some(f => f.sev === 'error') ? 1 : 0
  },
  fix(o) {
    const pkg = openZip(o._[0], o)
    for (const k of ['only', 'out']) if (Object.hasOwn(o, k) && (typeof o[k] !== 'string' || !o[k])) fail(`--${k} needs a value.`)
    let r
    try { r = exportFixed(pkg.files, { only: o.only, overrides: overrideFiles(o.override), version: VERSION, name: pkg.name }) } catch (e) { if (e instanceof Fail) throw e; fail(e.message) }
    const out = r.zip ? resolve(o.out ?? fixedName(pkg.name)) : null
    if (out) writeFileSync(out, r.zip)
    if (o.json) console.log(JSON.stringify({ package: pkg.name, out, applied: r.applied, notes: r.notes, overridden: r.overridden, proof: r.proof }, null, 1))
    else {
      console.log(paint('1', `Package Lab · fix · ${pkg.name}`))
      if (!r.zip) console.log('Nothing to change: none of the fixes found anything to correct, and no --override was given. No file written.')
      for (const f of r.applied) { console.log(`\n${f.label} ${paint('2', `[${f.id}]`)}`); for (const c of f.changes) console.log(`  · ${c}`) }
      if (r.notes.length) { console.log('\nNot done:'); for (const n of r.notes.flatMap(f => f.notes)) console.log(`  · ${n}`) }
      if (r.overridden.length) console.log(`\nChanged files: ${r.overridden.join(', ')}`)
      if (r.zip) {
        console.log(`\nFindings cleared: ${r.proof.gone.length} of ${r.proof.before}${r.proof.gone.map(t => `\n  ✓ ${t}`).join('')}`)
        if (r.proof.added.length) console.log(`New or reworded:${r.proof.added.map(t => `\n  + ${t}`).join('')}`)
        console.log(`Still there: ${r.proof.remaining.length}`)
        console.log(paint('2', `\nWrote ${out} (the changes are listed inside it, in PACKAGE-LAB-CHANGES.txt)`))
      }
    }
    return 0
  },
  // What this Mac can do (P5.1): the checks, then the names the options accept, so a program (the Concierge module) can build its forms.
  // P5.2 extends it. Exit status is 0 unless the command fails: a missing optional part is a finding, not a failure.
  async doctor(o) {
    if (o.port !== undefined && !(typeof o.port === 'string' && /^[0-9]+$/.test(o.port) && +o.port >= 1 && +o.port <= 65535)) fail(`--port needs a whole number from 1 to 65535, not “${o.port}”.`)
    const data = dataDir(), port = +(o.port ?? readSettings(data).port), checks = [], add = (id, label, ok, detail) => checks.push({ id, label, ok, detail })
    const major = +process.versions.node.split('.')[0]
    add('node', 'Node.js 20 or later', major >= 20, `Node ${process.versions.node}`)
    let app = null; try { app = electron()[0] } catch { /* shown below */ }
    const fromApp = !!process.versions.electron && !npmElectron()   // the app's own Electron as Node, with no repo behind it
    const runningFrom = fromApp ? { kind: 'app', path: process.execPath } : { kind: 'source', path: APP_DIR }
    add('electron', 'Electron, to run packages', !!app, app ? `${app}` : fromApp ? 'Not found. Checking packages still works.' : `Not installed: run npm install in the package-lab folder, or install the app: ${installHint(process.platform)} Checking packages still works.`)
    let webkit = false, wkDetail
    try { const pw = await loadPlaywright(); webkit = existsSync(pw.webkit.executablePath()); wkDetail = webkit ? 'Playwright and its WebKit are installed.' : 'Playwright is installed but not WebKit: package-lab webkit install' } catch (e) { wkDetail = e.message }
    add('webkit', 'Playwright and WebKit, for --browser webkit', webkit, wkDetail)
    add('data', 'Data folder', existsSync(data), existsSync(data) ? data : `${data} doesn’t exist yet: the desktop app or serve creates it.`)
    // Free on this Mac only (127.0.0.1) and on the network (0.0.0.0): a server bound to either one blocks `serve`.
    const bindable = host => new Promise(done => { const s = createServer(); s.once('error', () => done(false)); s.listen({ port, host, exclusive: true }, () => s.close(() => done(true))) })
    const free = (await bindable('127.0.0.1')) && (await bindable('0.0.0.0'))
    add('port', `Port ${port} free, for serve`, free, free ? `Nothing is listening on ${port}.` : `Something is already listening on ${port}: use serve --port.`)
    // The installed desktop app is reported as the top-level `app`, not as a check: packages run without it, and the Concierge module reads checks[].
    const installed = installedApps()[0] ?? null, version = installed ? appVersion(installed) : null
    const appDetail = installed ? `${installed}${version ? `, version ${version}` : ''}` : `Not installed: ${installHint(process.platform)} Packages run from this repo’s Electron without it.`
    // The package-lab command on the PATH (A2) is reported at the top level too, not as a check: a source checkout runs fine without it. Ours (Installed by
    // Package Lab) says which copy it runs; any other (npm link) only has to point at something that exists.
    const onPath = findOnPath(process.platform, process.env, existsSync), wrapperText = onPath && (() => { try { return readFileSync(onPath, 'utf8') } catch { return null } })(), info = wrapperText && wrapperInfo(process.platform, wrapperText)
    const runs = info ? (info.relative ? dirname(onPath) : info.exe) : null, runsExists = info ? existsSync(info.relative ? join(dirname(onPath), 'Package Lab.exe') : info.exe) : !!onPath   // a link that points nowhere isn't found at all (existsSync follows it)
    const command = onPath ? { path: onPath, runs, exists: runsExists, thisCopy: fromApp && sameApp(process.platform, info?.relative ? join(runs, 'Package Lab.exe') : runs, process.execPath) } : null
    const json = { version: VERSION, ok: checks.every(c => c.ok), checks, capabilities: { analyze: major >= 20, run: !!app, webkit }, runningFrom, command,
      profiles: PROFILE_NAMES, tools: PACKS.map(p => p.id), viewports: Object.keys(VIEWPORTS), presets: Object.keys(PRESETS), fixes: FIX_IDS.map(id => ({ id, label: FIXES[id].label })),
      app: installed ? { path: installed, version } : null }
    if (o.json) console.log(JSON.stringify(json, null, 1))
    else {
      console.log(paint('1', `Package Lab ${VERSION} · doctor`))
      console.log(paint('2', `Running from ${fromApp ? `Package Lab at ${runningFrom.path}` : `the source at ${runningFrom.path}`}`))
      for (const c of checks) console.log(`${c.ok ? SEV.ok('ok   ') : SEV.warn('check')} ${c.label}${paint('2', ` · ${clean(c.detail)}`)}`)
      console.log(`${installed ? SEV.ok('ok   ') : paint('2', 'no   ')} Package Lab${process.platform === 'darwin' ? '.app' : ''}, the installed desktop app${paint('2', ` · ${clean(appDetail)}`)}`)
      console.log(`${command?.exists ? SEV.ok('ok   ') : paint('2', 'no   ')} package-lab on the PATH${paint('2', ` · ${clean(!command ? 'Not found.' : !command.exists ? `${command.path} points at ${command.runs ?? 'something'} that is missing.` : `${command.path}${fromApp ? command.thisCopy ? ', runs this copy' : ', runs another copy' : ''}`)}`)}`)
      // What to do next, from the checks that failed.
      const tips = []
      if (!app) tips.push(fromApp ? 'Packages can’t be run: this copy of Package Lab has no Electron to start. Reinstall the app.' : 'Packages can’t be run yet: npm install in the package-lab folder (or npm run install-app for the desktop app).')
      if (!webkit) tips.push(fromApp ? 'WebKit runs are optional: package-lab webkit install (or Settings › WebKit in the desktop app) downloads what they need, about 300 MB.' : 'WebKit runs are optional: make webkit in the package-lab folder, or package-lab webkit install (about 300 MB).')
      if (!command && fromApp) tips.push('The package-lab command isn’t on your PATH: install it from Package Lab’s Settings, under Command line.')
      if (command && !command.exists) tips.push('The package-lab command points at a copy of Package Lab that is gone: open Package Lab and update it in Settings, under Command line.')
      if (!free) tips.push(`serve needs a free port: use serve --port with another number, or stop what is using ${port}.`)
      console.log(tips.length ? `\nTo do:\n${tips.map(t => `  · ${t}`).join('\n')}` : '\nReady: this Mac can check and run SCORM packages.')
    }
    return 0
  },
  items(o) {
    const pkg = openZip(o._[0], o), list = launchable(pkg.analysis)
    if (o.json) console.log(JSON.stringify(list.map(itemJson), null, 1))
    else for (const [k, i] of list.entries()) console.log(`${String(k + 1).padStart(3)}  ${'  '.repeat(i.depth)}${clean(i.title || i.id)}  ${paint('2', `${i.type || '?'} · ${i.id} · ${i.res.path ?? i.res.href}`)}`)
    return 0
  },
  run(o) {
    const pkg = openZip(o._[0], o), { wait } = buildOptions(o)
    if (!o.json) process.stderr.write(`Running ${pkg.name} for ${wait} s…\n`)
    const { run, item, out } = runPackage(pkg, o)
    if (o.json) console.log(JSON.stringify(runJson(pkg, item, run, out), null, 1))
    else {
      const c = counts(run.findings, run.trace)
      printHeader(pkg, item)
      console.log(`Ran for ${c.seconds} s · offered ${run.trace.lrs ? 'a test LRS (' + (run.trace.lrs.format === 'cmi5' ? 'cmi5' : 'Tin Can') + ')' : run.launch.expose === 'both' ? 'both APIs' : run.launch.expose === 'none' ? 'no API' : 'SCORM ' + run.launch.expose} · ${run.trace.lrs ? c.statements + ' statements' : c.apiCalls + ' API calls'} · ${c.requests} requests (${c.failedRequests} failed) · ${c.uncaught} uncaught errors`)
      for (const d of screens(run.trace)) console.log(paint('2', `Showing in ${d.frame.replace(/^lab:\/\/(?:run|content)\/pkg\//, '')}: ${d.visible} visible elements${d.loader ? ', loading indicator ' + d.loader : ''}, text “${(d.sample ?? '').slice(0, 80)}”`))
      if (run.milestones) console.log(`Milestones: ${strip(run.milestones)}`)
      if (run.trace.lrs) printXapi(run.trace.lrs)
      printFindings(run.findings); printVerdict(run.findings)
      if (out) console.log(paint('2', `\nRun saved to ${out}`))
    }
    return o.strict && run.findings.some(f => f.sev === 'error') ? 1 : 0
  },
  experiment(o) {
    const pkg = openZip(o._[0], o), options = buildOptions(o), item = pickItem(pkg.analysis, o.item)
    for (const k of ['variants', 'preset']) if (Object.hasOwn(o, k) && (typeof o[k] !== 'string' || !o[k])) fail(`--${k} needs a value.`)
    if (o.variants && o.preset) fail('Use --variants or --preset, not both.')
    if (o.preset !== undefined && !Object.hasOwn(PRESETS, o.preset)) fail(`No preset “${o.preset}”. Presets: ${Object.keys(PRESETS).join(', ')}.`)
    let variants = PRESETS[o.preset ?? 'standard']
    if (o.variants) {
      if (!existsSync(o.variants)) fail(`No such file: ${o.variants}`)
      try { variants = JSON.parse(readFileSync(o.variants, 'utf8')) } catch (e) { fail(`${basename(o.variants)} isn’t valid JSON: ${e.message}`) }
      if (variants?.variants) variants = variants.variants
    }
    let plan
    try { plan = planVariants({ base: options, variants, dedupe: !o.variants }) } catch (e) { fail(e.message) }
    const dir = o.out ? resolve(o.out) : null
    if (dir) mkdirSync(dir, { recursive: true })
    const results = []
    for (const [i, v] of plan.entries()) {
      if (!o.json) process.stderr.write(`Variant ${i + 1} of ${plan.length}: ${v.name} (${v.options.wait} s)…\n`)
      const file = dir ? join(dir, `${String(i + 1).padStart(2, '0')}-${v.name.replace(/[^\w.-]+/g, '_').slice(0, 60)}.json`) : undefined
      const { run } = runPackage(pkg, { ...o, out: file, live: undefined }, v.options)
      results.push(runResult(v.name, v.options, run, { out: file ?? null }))
    }
    const rows = summarise(results).map((r, i) => ({ ...r, options: results[i].options, out: results[i].out })), findings = experimentFindings(results)
    const json = { package: pkg.name, item: itemJson(item, launchable(pkg.analysis).findIndex(i => i.index === item.index)), base: options, variants: rows, findings }
    if (dir) {
      writeFileSync(join(dir, 'experiment.json'), JSON.stringify(json, null, 1))
      writeFileSync(join(dir, 'report.html'), renderReport({ title: `Package Lab: ${pkg.name}`, subtitle: `${item.title || item.id}: ${rows.length} variants, the default first`, findings, analysis: pkg.analysis, extra: experimentHtml(rows) }))
    }
    if (o.json) console.log(JSON.stringify(json, null, 1))
    else {
      printHeader(pkg, item)
      printRows(rows)
      printFindings(findings)
      if (dir) console.log(paint('2', `\nRuns saved in ${dir}, with report.html`))
    }
    return 0
  },
  async discover(o) {
    const pkg = openZip(o._[0], o), options = buildOptions(o), item = pickItem(pkg.analysis, o.item)
    for (const k of ['request', 'rounds']) if (Object.hasOwn(o, k) && (typeof o[k] !== 'string' || !o[k])) fail(`--${k} needs a value.`)
    const rounds = o.rounds === undefined ? 5 : /^\d+$/.test(o.rounds) ? +o.rounds : NaN
    try { checkDiscover({ request: o.request, rounds }) } catch (e) { fail(e.message) }
    const dir = o.out ? resolve(o.out) : null
    if (dir) mkdirSync(dir, { recursive: true })
    let i = 0
    const result = await discover({ base: options, request: o.request, rounds, run: async (name, opts) => {
      i++
      if (!o.json) process.stderr.write(`${name === 'no answer' ? 'Without an answer' : name[0].toUpperCase() + name.slice(1)} (${opts.wait} s)…\n`)
      const file = dir ? join(dir, `${String(i).padStart(2, '0')}-${name.replace(/[^\w.-]+/g, '_')}.json`) : undefined
      return runPackage(pkg, { ...o, out: file, live: undefined }, opts).run
    } })
    const json = { package: pkg.name, item: itemJson(item, launchable(pkg.analysis).findIndex(x => x.index === item.index)), base: options, request: o.request ?? null, ...result, out: dir }
    if (dir) writeFileSync(join(dir, 'discovery.json'), JSON.stringify(json, null, 1))
    if (o.json) { console.log(JSON.stringify(json, null, 1)); return 0 }
    printHeader(pkg, item)
    printRows(result.rows, 'Run', 'no answer')
    for (const r of result.requests) {
      console.log(`\n${paint('1', `${r.method} ${r.url.replace(/^lab:\/\/(?:run|content)(?=\/)/, '')}`)}${r.from ? paint('2', ` from ${r.from}`) : ''}`)
      if (!r.fields.length) { console.log(paint('2', '  Nothing read from the response.')); continue }
      for (const f of r.fields) console.log(`  ${f.path}: ${f.type}${paint('2', ` (${f.how}${f.at.length ? ', ' + f.at.join(', ') : ''})`)}`)
      console.log(`  Stand-in response: ${JSON.stringify(r.skeleton)}`)
    }
    printFindings(result.findings)
    if (dir) console.log(paint('2', `\nRuns and discovery.json saved in ${dir}`))
    return 0
  },
  // A traced run, then (if the drill-down asks to watch values) the same run with watch pins, then the chain.
  drill(o) {
    const pkg = openZip(o._[0], o), options = { ...buildOptions(o), trace: true }, item = pickItem(pkg.analysis, o.item), files = overlayFiles(pkg.files, options.files)
    const dir = o.out ? resolve(o.out) : null
    if (dir) mkdirSync(dir, { recursive: true })
    if (!o.json) process.stderr.write(`Tracing ${pkg.name} for ${options.wait} s…\n`)
    const first = runPackage(pkg, { ...o, out: dir ? join(dir, '01-traced.json') : undefined, live: undefined }, options).run
    const input = { trace: first.trace, milestones: first.milestones, files, launch: first.launch }
    let result = drill(input), second = null
    if (result.watch.length) {
      if (!o.json) process.stderr.write(`Watching ${result.watch.join(', ')}…\n`)
      let opts
      try { opts = normaliseOptions({ ...options, pins: watchPins(options, result.watch) }) } catch (e) { fail(e.message) }
      second = runPackage(pkg, { ...o, out: dir ? join(dir, '02-watched.json') : undefined, live: undefined }, opts).run
      result = drill({ ...input, watch: second.trace })
    }
    const json = { package: pkg.name, item: itemJson(item, launchable(pkg.analysis).findIndex(x => x.index === item.index)), base: options,
      furthest: first.milestones ? furthest(first.milestones)?.id ?? null : null, ...result, out: dir }
    if (dir) writeFileSync(join(dir, 'drill.json'), JSON.stringify(json, null, 1))
    if (o.json) { console.log(JSON.stringify(json, null, 1)); return 0 }
    printHeader(pkg, item)
    if (first.milestones) console.log(`Milestones: ${strip(first.milestones)}`)
    if (result.chain.length) { console.log(paint('1', '\nWhy it stopped')); for (const s of result.chain) console.log(`  ${s.n}. ${s.text}`) }
    const others = result.decisions.filter(d => !result.chain.some(s => s.at === d.at && s.decision === d.code))
    if (others.length) { console.log(paint('1', '\nOther decisions whose other branch never ran')); for (const d of others.slice(-10)) console.log(paint('2', `  ${d.at}  ${d.code} → ${d.said}${d.operands.length ? ', ' + d.operands.map(x => `${x.code} = ${x.value}`).join(', ') : ''}`)) }
    printFindings(result.findings)
    if (dir) console.log(paint('2', `\nRuns and drill.json saved in ${dir}`))
    return 0
  },
  // Test saving (P2.4): the first run plays the macro and leaves like a learner; the second resumes from what it left.
  cycle(o) {
    const pkg = openZip(o._[0], o)
    if (pkg.analysis.format !== 'scorm') fail('The save-and-resume test is for SCORM packages: a cmi5 or Tin Can package saves through its LRS, not the SCORM data model.')
    const options = buildOptions(o), item = pickItem(pkg.analysis, o.item), dir = mkdtempSync(join(tmpdir(), 'package-lab-cycle-')), keep = o.out ? resolve(o.out) : null
    if (options.browser === 'webkit') { rmSync(dir, { recursive: true, force: true }); fail('The save-and-resume test runs in Chromium only: WebKit runs have no input to replay.') }
    if (keep) mkdirSync(keep, { recursive: true })
    const f1 = join(keep ?? dir, '01-first.json'), f2 = join(keep ?? dir, '02-resumed.json')
    try {
      if (!o.json) process.stderr.write(`Run 1 of 2: ${options.macro.length ? `playing ${options.macro.length} events, then ` : ''}leaving (${options.wait} s)…\n`)
      const first = runPackage(pkg, { ...o, 'resume-from': undefined, out: f1, live: undefined, close: true }, options).run
      if (!o.json) process.stderr.write(`Run 2 of 2: resuming (${options.wait} s)…\n`)
      const second = runPackage(pkg, { ...o, 'resume-from': f1, out: f2, live: undefined, close: false }, resumeOptions(options)).run
      const findings = cycleFindings({ runs: [first, second], macro: options.macro }), rows = cycleRows([first, second])
      const one = (run, out) => ({ furthest: run.milestones ? furthest(run.milestones)?.id ?? null : null, verdict: verdict(run.findings), apiCalls: counts(run.findings, run.trace).apiCalls, out: keep ? out : null })
      const json = { package: pkg.name, item: itemJson(item, launchable(pkg.analysis).findIndex(i => i.index === item.index)), base: options, runs: [one(first, f1), one(second, f2)], rows, findings }
      if (o.json) console.log(JSON.stringify(json, null, 1))
      else {
        printHeader(pkg, item)
        const table = [['', 'Run 1: leaves', 'Run 2: resumes'], ...rows.map(r => [r.label, r.a, r.b])], w = [0, 1, 2].map(c => Math.max(...table.map(r => r[c].length)))
        console.log()
        for (const [i, r] of table.entries()) { console.log(r.map((c, k) => c.padEnd(w[k])).join('  ').trimEnd()); if (i === 0) console.log(paint('2', w.map(n => '─'.repeat(n)).join('  '))) }
        printFindings(findings)
        if (keep) console.log(paint('2', `\nRuns saved in ${keep}`))
      }
      return o.strict && findings.some(f => f.sev === 'error') ? 1 : 0
    } finally { rmSync(dir, { recursive: true, force: true }) }
  },
  // Package against package (P3.3). Files, manifest, loading path and findings come from the files alone; --run adds a
  // run of each (same item, same options) and compares the milestones and counts.
  diff(o) {
    const [pa, pb] = [openZip(o._[0], o), o._[1] ? openZip(o._[1], o) : fail('Name two packages: package-lab diff <a.zip> <b.zip>')]
    for (const k of ['item', 'out']) if (Object.hasOwn(o, k) && (typeof o[k] !== 'string' || !o[k])) fail(`--${k} needs a value.`)
    if (o.item !== undefined) { pickItem(pa.analysis, o.item); pickItem(pb.analysis, o.item) }
    const d = comparePackages(pa, pb, { item: o.item })
    if (o.run) {
      const options = buildOptions(o), runs = [pa, pb].map((pkg, i) => {
        if (!o.json) process.stderr.write(`Running ${pkg.name} (${i + 1} of 2) for ${options.wait} s…\n`)
        return runPackage(pkg, { ...o, out: undefined, live: undefined }, options).run
      })
      d.behaviour = compareBehaviour(runs[0], runs[1], [pa.name, pb.name])
    }
    if (o.out) writeFileSync(resolve(o.out), renderReport({ title: `Package Lab: ${pa.name} against ${pb.name}`, subtitle: 'Package diff. A is the first package, B the second; the findings and loading path below are B’s.', findings: d.b.findings, diff: d, analysis: pb.analysis }))
    if (o.json) { console.log(JSON.stringify(d, null, 1)); return 0 }
    const f = d.files, kb = n => n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`
    console.log(paint('1', `Package Lab · diff`))
    console.log(`A: ${clean(pa.name)}   B: ${clean(pb.name)}\n${d.summary}`)
    if (d.behaviour) { console.log(paint('1', '\nBehaviour')); console.log(clean(d.behaviour.summary)); console.log(`A: ${strip(d.behaviour.a.milestones)}\nB: ${strip(d.behaviour.b.milestones)}`); for (const [k, v] of Object.entries(d.behaviour.counts)) console.log(paint('2', `  ${k}: ${v.a} → ${v.b}`)) }
    console.log(paint('1', '\nFiles'))
    for (const x of f.added) console.log(`  + ${clean(x.path)} (${kb(x.size)})`)
    for (const x of f.removed) console.log(`  - ${clean(x.path)} (${kb(x.size)})`)
    for (const x of f.changed) console.log(`  ~ ${clean(x.path)} (${kb(x.before)} → ${kb(x.after)}${x.diff === null ? x.tooBig ? ', too large for a line diff' : ', not a text file' : ''})`)
    if (!f.added.length && !f.removed.length && !f.changed.length) console.log('  Identical.')
    if (d.manifest.length) { console.log(paint('1', '\nManifest')); for (const m of d.manifest) console.log(`  ${clean(m.where)}${m.field ? ' ' + clean(m.field) : ''}: ${m.a === null ? 'none' : clean(JSON.stringify(m.a))} → ${m.b === null ? 'none' : clean(JSON.stringify(m.b))}`) }
    const bt = d.boot
    if (bt.added.length || bt.removed.length || bt.changed.length) {
      console.log(paint('1', '\nLoading path'))
      for (const n of bt.added) console.log(`  + ${clean(n.path)} (${n.how}, ${n.status})`)
      for (const n of bt.removed) console.log(`  - ${clean(n.path)} (${n.how}, ${n.status})`)
      for (const n of bt.changed) console.log(`  ~ ${clean(n.path)}: ${n.a} → ${n.b}`)
    }
    if (d.findings.added.length) { console.log(paint('1', '\nNew findings (in B, not in A)')); printFindings(d.findings.added) }
    if (d.findings.gone.length) { console.log(paint('1', '\nFindings gone (in A, not in B)')); printFindings(d.findings.gone) }
    for (const x of f.changed.filter(x => x.diff)) {
      const lines = x.diff.split('\n')
      console.log(paint('1', `\n${x.path}`)); console.log(lines.slice(0, 200).map(l => l[0] === '+' ? paint('32', l) : l[0] === '-' ? paint('31', l) : paint('2', l)).join('\n'))
      if (lines.length > 200) console.log(paint('2', `… ${lines.length - 200} more lines (use --out to see all of them)`))
    }
    if (o.out) console.log(paint('2', `\nReport written to ${resolve(o.out)}`))
    return 0
  },
  // Batch checks (P4.3): one row per package from its files (worker threads, --jobs at a time); --run also runs each (runBatch).
  async batch(o) {
    if (!o._.length) fail('Name a folder or some packages: package-lab batch <folder | zips…>')
    for (const k of ['csv', 'out', 'jobs', 'wait']) if (Object.hasOwn(o, k) && (typeof o[k] !== 'string' || !o[k])) fail(`--${k} needs a value.`)
    const asked = o.jobs === undefined ? 1 : /^\d+$/.test(o.jobs) && +o.jobs >= 1 ? +o.jobs : fail('--jobs needs a whole number, 1 or more.')
    const jobs = Math.min(asked, availableParallelism())   // more threads than cores only slows the checks down
    const files = batchFiles(o._, { recursive: !!o.recursive, onSkip: p => process.stderr.write(`Skipped the symbolic link to a folder ${p} (links to folders are not followed).\n`) })
    if (!files.length) fail('No .zip packages found there.')
    if (!o.json) process.stderr.write(`Checking ${files.length} package${files.length === 1 ? '' : 's'}…\n`)
    const dir = mkdtempSync(join(tmpdir(), 'package-lab-batch-'))
    try {
      const results = await staticRows(files, { jobs, fragment: !!o.out })
      if (o.run) await runBatch(results, { jobs, dir, wait: o.wait, out: !!o.out, json: !!o.json })
      const rows = results.map(r => r.row), s = batchSummary(rows), run = !!o.run, folder = o._.join(', ')
      if (o.csv) writeFileSync(resolve(o.csv), batchCsv(rows, { run }))
      if (o.out) writeFileSync(resolve(o.out), batchHtml(results, { folder, run }))
      if (o.json) console.log(JSON.stringify({ folder, run, summary: s, rows, csv: o.csv ? resolve(o.csv) : null, out: o.out ? resolve(o.out) : null }, null, 1))
      else {
        console.log(paint('1', 'Package Lab · batch'))
        printGrid(batchTable(rows, run))
        console.log(`\n${summaryText(s)}`)
        if (o.csv) console.log(paint('2', `CSV written to ${resolve(o.csv)}`))
        if (o.out) console.log(paint('2', `HTML report written to ${resolve(o.out)}`))
      }
      return 0
    } finally { rmSync(dir, { recursive: true, force: true }) }
  },
  report(o) {
    const input = o._[0]
    if (!input) fail('Name a package or a saved run: package-lab report <package.zip | run.json>')
    // With --json the HTML goes to a file (--out, or the temporary one --open makes), and the JSON to standard output.
    if (o.json && !o.out && !o.open) fail('report --json needs --out or --open: the HTML report goes to a file, and the JSON to standard output.')
    const red = redactOptions(o)
    let html, findings = [], trace
    if (/\.json$/i.test(input)) {
      if (!existsSync(input)) fail(`No such file: ${input}`)
      const run = JSON.parse(readFileSync(input, 'utf8'))
      if (!run.trace) fail(`${basename(input)} isn’t a Package Lab run.`)
      html = renderReport({ title: `Package Lab: ${run.package ?? run.label}`, subtitle: run.label, run, fragment: !!o.fragment, redact: red })
      findings = run.findings ?? []; trace = run.trace
    } else {
      const pkg = openZip(input, o)
      if (o.run) {
        const { run } = runPackage(pkg, { ...o, out: undefined })
        html = renderReport({ title: `Package Lab: ${pkg.name}`, subtitle: run.label, run, analysis: pkg.analysis, files: pkg.files, fragment: !!o.fragment, redact: red })
        findings = run.findings; trace = run.trace
      } else {
        const checked = check(pkg, o.item)
        const { item, boot } = checked
        findings = checked.findings
        // The item's title is the package's own text: a redacted report ignores this subtitle and the findings, and works both out again from the redacted boot graph and analysis.
        html = renderReport({ title: `Package Lab: ${pkg.name}`, subtitle: `${item.title || item.id} (${item.res.path ?? item.res.href}), from the files only. Run it to see what actually happens.`, findings, boot, analysis: pkg.analysis, files: pkg.files, fragment: !!o.fragment,
          redact: red && { ...red, package: pkg.name } })
      }
    }
    const out = o.out ? resolve(o.out) : o.open ? join(mkdtempSync(join(tmpdir(), 'package-lab-report-')), 'report.html') : null
    if (out) { writeFileSync(out, html); if (!o.open && !o.json) console.error(`Report written to ${out}`) } else process.stdout.write(html)
    // The key goes last, and only once the report is out: a failed report leaves no key behind. A new file ('wx'), readable by the owner only.
    if (red?.names && o['key-out']) writeFileSync(resolve(o['key-out']), JSON.stringify({ format: 'package-lab-redaction-key', version: 1, key: red.key.toString('hex'), names: Object.fromEntries(red.map) }, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    if (o.open && out) { const [cmd, args] = openCommand(process.platform, out); spawnSync(cmd, args) }
    // A redacted report's JSON leaves out the findings and the verdict's title: they quote the course's own text.
    // With --redact-names the file names are hashed, so the paths (input and out) are left out of the JSON as well.
    const paths = red?.names ? {} : { input, out }
    if (o.json) console.log(JSON.stringify(red ? { ...paths, redacted: true, verdict: { sev: verdict(findings).sev }, counts: counts(findings, trace) }
      : { ...paths, verdict: verdict(findings), counts: counts(findings, trace), findings }, null, 1))
    return 0
  },
  open(o) {
    const zip = o._[0] ? resolve(o._[0]) : null
    if (zip && !existsSync(zip)) fail(`No such file: ${zip}`)
    let app, path
    const installed = process.env.PACKAGE_LAB_ELECTRON ? undefined : launchApps().find(p => !isDist(p))
    if (installed && process.platform === 'darwin') { spawnSync('open', ['-a', installed, ...(zip ? [zip] : [])]); app = 'installed'; path = installed }
    else if (installed) { detach(installed, zip ? [zip] : []); app = 'installed'; path = installed }
    else {
      const [bin, pre] = electron()
      detach(bin, [...pre, ...(zip ? [zip] : [])])
      app = 'repo'; path = bin
    }
    if (o.json) console.log(JSON.stringify({ app, path, package: zip }, null, 1))
    return 0
  },
  async serve(o) {
    if (o.json && !o.url) fail('serve --json needs --url: a running server has no JSON output (it runs until stopped). For the address as JSON, use serve --url --json.')
    if (o.url) {
      const t = join(dataDir(), 'web-token')
      if (!existsSync(t)) fail('The web interface hasn’t been started yet, so there is no address. Run package-lab serve.')
      const url = `http://${o.host && o.host !== '0.0.0.0' ? o.host : o.host ? 'localhost' : '127.0.0.1'}:${o.port ?? readSettings(dataDir()).port}/?token=${readFileSync(t, 'utf8').trim()}`
      console.log(o.json ? JSON.stringify({ url }, null, 1) : url)
      // The token is kept between starts, so the address prints even when nothing is serving: say so (stderr, so scripts still get the address).
      const port = +(o.port ?? readSettings(dataDir()).port), listening = await new Promise(done => { const c = netConnect({ port, host: '127.0.0.1' }, () => { c.end(); done(true) }); c.on('error', () => done(false)); c.setTimeout(1000, () => { c.destroy(); done(false) }) })
      if (!listening) console.error(`Nothing is serving on port ${port} right now: start the web interface (File › Web Interface › Start in Package Lab, or package-lab serve), then use this address.`)
      return 0
    }
    const [bin, pre] = electron()
    const args = [...pre, `--serve=${+(o.port ?? readSettings(dataDir()).port) || readSettings(dataDir()).port}`, `--host=${o.host ?? '127.0.0.1'}`, ...(o.window ? [] : ['--no-window']), ...(o['show-runs'] ? ['--show-runs'] : [])]
    const child = spawn(bin, args, { stdio: ['ignore', 'inherit', 'inherit'] })
    if (!o.host || o.host === '127.0.0.1') console.error('Only this computer can reach it. To reach it from another device: --host 0.0.0.0 (anyone on your network with the address can use it), or an SSH tunnel. Stop with Ctrl-C.')
    for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => child.kill())
    child.on('exit', code => process.exit(code ?? 0))
    return null
  },
  // macro show <file>: the steps as the editor's table (E5.1).
  macro(o) {
    if (o._[0] !== 'show') fail('Usage: package-lab macro show <file.json>')
    if (!o._[1]) fail('Name a macro file: package-lab macro show <file.json>')
    const { events, viewport } = macroFile(o._[1]), steps = macroRows(events, viewport)
    const n = `${steps.length} step${steps.length === 1 ? '' : 's'}`
    if (o.json) console.log(JSON.stringify({ file: resolve(o._[1]), viewport, steps }, null, 1))
    else {
      console.log(viewport ? `Recorded at ${viewport.width}x${viewport.height}; ${n}` : `No size recorded (positions are percentages); ${n}`)
      if (steps.length) { console.log(); printGrid(macroTable(steps)) }
    }
    return 0
  },
  // The settings kept in the data folder (src/settings.js): the web interface's port.
  settings(o) {
    const dir = dataDir(), [key, val] = o._
    if (key !== undefined && key !== 'port') fail(`No such setting “${key}”. The settings are: port.`)
    if (key && val !== undefined) {
      try { if (!/^[0-9]+$/.test(val)) throw new Error('The port must be a whole number from 1024 to 65535.'); writeSettings(dir, { port: +val }) }
      catch (e) { console.error(e.message); return 1 }
    }
    const s = readSettings(dir), path = join(dir, 'settings.json')
    if (key) console.log(o.json ? JSON.stringify({ port: s.port }, null, 1) : s.port)
    else if (o.json) console.log(JSON.stringify({ ...s, path }, null, 1))
    else console.log(`port: ${s.port}\n(kept in ${path})`)
    return 0
  },
  // WebKit's set-up (src/webkit-setup.js): status, install, update, remove. The same download the desktop app's Settings › WebKit makes.
  async webkit(o) {
    const data = dataDir(), [sub, extra] = o._
    if (extra !== undefined || (sub !== undefined && !['install', 'update', 'remove'].includes(sub))) fail('Usage: package-lab webkit [install | update | remove]')
    let s = wk.status(data)
    if (sub === 'update' && !s.installed) fail('WebKit isn’t set up yet: package-lab webkit install')
    if (sub === 'install' || (sub === 'update' && s.update)) {
      let last = 0   // Playwright reports every few kilobytes: show about one line a second
      s = await wk.install({ data, onProgress: l => { if (!o.json && (!/%/.test(l) || Date.now() - last > 1000)) { last = Date.now(); console.error(l) } } })
    } else if (sub === 'remove') s = wk.remove(data)
    else if (sub === 'update' && !o.json) console.log('WebKit is up to date.')
    if (o.json) console.log(JSON.stringify(s, null, 1))
    else console.log(!s.installed ? `WebKit isn’t set up. package-lab webkit install downloads about ${s.size} into ${s.folder}.`
      : `WebKit is set up: Playwright ${s.installed}, in ${s.folder}${s.update ? `\nAn update is available (${s.pinned}): package-lab webkit update` : ''}`)
    return 0
  },
  version(o) { console.log(o.json ? JSON.stringify({ version: VERSION }, null, 1) : VERSION); return 0 },
  help(o) {
    if (o.json) console.log(JSON.stringify({ version: VERSION, commands: COMMANDS.map(({ name, summary }) => ({ name, summary })) }, null, 1))
    else console.log(HELP)
    return 0
  },
  // The zsh completion script (src/completion.js): commands, flags, file completion for packages.
  completion(o) {
    const shell = o._[0]
    if (shell !== 'zsh') fail('Name the shell: package-lab completion zsh')
    const script = zshCompletion()
    if (o.json) console.log(JSON.stringify({ shell, script }, null, 1))
    else process.stdout.write(script)
    return 0
  },
}

const o = parse(process.argv.slice(2)), name = o._.shift() ?? 'help'
const cmd = o.help || o.h ? commands.help : name === '--version' || o.version ? commands.version : commands[name]
try {
  if (!cmd) fail(`Unknown command “${name}”. Try package-lab help.`)
  const code = await cmd(o)
  if (code !== null) process.exitCode = code
} catch (e) {
  console.error(e instanceof Fail ? e.message : e.stack ?? String(e))
  process.exitCode = 2
}
