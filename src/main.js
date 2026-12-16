// SPDX-License-Identifier: AGPL-3.0-only. Copyright (C) 2026 Stephen Millard. Additional terms apply: see LINEAGE-AND-ATTRIBUTION.md.
// Package Lab's main process: the window, the package server (lab://run/), runs and their recorders, and the three
// ways of driving them: the desktop window (IPC), the web interface (src/web.js) and headless runs for the CLI
// (--run=<job.json>). See docs/developer-guide.md.
//
// Command-line flags (all optional):
//   <file.zip>           open this package in the window
//   --run=<job.json>     headless: launch one item, wait, write the run to job.out, quit (used by bin/package-lab.js)
//   --serve[=port]       start the web interface (default: the port in Settings, 4880 unless changed); --host=<address> (default 127.0.0.1)
//                        (the desktop app also starts and stops it from File › Web Interface, the status icon and Settings)
//   --no-window          no desktop window (with --serve: a server only)
//   --show-runs          with --no-window: show the content windows anyway
import { app, BrowserWindow, ipcMain, dialog, net, protocol, session, Menu, Tray, Notification, clipboard, nativeImage, shell, systemPreferences, nativeTheme } from 'electron'
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, statSync, rmSync, renameSync, existsSync, unlinkSync, accessSync, lstatSync, constants } from 'node:fs'
import { spawn, spawnSync, execFile, execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { basename, dirname, extname, join, resolve, sep } from 'node:path'
import { shQuote, wrapper, wrapperInfo, sameApp, targets, isTemporary, temporaryMessage, launchAction, statusText, regQueryArgs, regAddArgs, parseRegQuery, userPathFrom, REG_KEY, pathWith, pathWithout, BROADCAST_PS } from './cli-install.js'
import { tmpdir, homedir } from 'node:os'
import { createHash } from 'node:crypto'
import { unzip } from './zip.js'
import { dataOverride, PORTABLE_DIR, runnerEnv } from './platform.js'
import { analyze } from './analyze.js'
import { Recorder, shiftTimes, markAnswers } from './recorder.js'
import { compare } from './diff.js'
import { staticFindings, compareFindings, sortFindings, runFindings, launchFindings } from './rules.js'
import { bootGraph, bootRun } from './bootpath.js'
import { runCounts, milestones as stepsReached } from './milestones.js'
import { startWeb, resetToken } from './web.js'
import { DEFAULT_PORT, readSettings, writeSettings } from './settings.js'
import { DOCS, GUIDE, inlineImages } from './docs.js'
import { buildKit, KIT } from './practice.js'
import * as webkit from './webkit-setup.js'
import { normaliseOptions, cliCommand, packagePath, optionsSummary } from './options.js'
import { overlayFiles, overrideList, entryBuffer, isText } from './overlay.js'
import { unified } from './textdiff.js'
import { comparePackages } from './pkgdiff.js'
import { batchFiles, staticRows, batchSummary } from './batch.js'
import { exportFixed, fixedName, applicable } from './fixes.js'
import { PRESETS, planVariants, runResult, summarise, experimentFindings } from './experiments.js'
import { cycleFindings, cycleRows, macroFromTrace, resumeOptions, macroDelays, quietFor, withMacroSize, macroSize, cleanTarget, readMacro, macroFile } from './cycle.js'
import { edit as editMacro, macroRows, macroName } from './macros.js'
import { STEPS } from './milestones.js'
import { discover, checkDiscover } from './shape.js'
import { drill, watchPins } from './drilldown.js'
import { PROFILES, launchProfile } from './profiles.js'
import { answerFor, buildAnswer } from './pins.js'
import { serveRequest, toLab, WEBKIT_ORIGINS, launchPlan, withProgress, runAnalysis, savedRun } from './launch.js'
import { renderReport, runVerdict } from './report.js'
import { codeViewAsync } from './codeview.js'
import { timelineView } from './timeline.js'
import { createLrs, maskTokens, MAX_BODY } from './lrs.js'
import { instrument, instrumentHtml, restoreTrace, lastEvents, eventCount, MAX_TRACED } from './instrument.js'
// Electron's own warning about pages without a CSP would show as an error of every run's content; it is about Package Lab, not the course.
process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true'

// Windows shows a toast only from an app with an identity: an unsigned portable exe has none until it sets one (no Start-menu shortcut needed).
// Without a registered display name, the toast's header shows the raw ID: name it under HKCU (no admin, harmless if it fails).
const AUMID = 'com.sylumer.package-lab'
if (process.platform === 'win32') {
  app.setAppUserModelId(AUMID)
  const key = `HKCU\\Software\\Classes\\AppUserModelId\\${AUMID}`, icon = join(app.getAppPath(), 'build', 'trayWinOn@2x.png')
  execFile('reg', ['add', key, '/v', 'DisplayName', '/t', 'REG_SZ', '/d', 'Package Lab', '/f'], () => {})
  execFile('reg', ['add', key, '/v', 'IconUri', '/t', 'REG_SZ', '/d', icon, '/f'], () => {})
}
protocol.registerSchemesAsPrivileged([{ scheme: 'lab', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }])

// ---- Flags ----
const argv = process.argv.slice(1)
const flag = name => argv.find(a => a === `--${name}` || a.startsWith(`--${name}=`))
const flagValue = (name, dflt) => { const a = flag(name); return a === undefined ? undefined : a.includes('=') ? a.slice(a.indexOf('=') + 1) : dflt }
const JOB = flagValue('run', '')
const SERVE = flag('serve') !== undefined
// let: a headless --serve that is opened as the app (second-instance, below) becomes a desktop app.
let WINDOW = !JOB && flag('no-window') === undefined
let SHOW_RUNS = WINDOW || flag('show-runs') !== undefined

// Headless runs use a throwaway profile, so they never touch the desktop app's saved runs or its lock.
if (JOB) app.setPath('userData', join(tmpdir(), `package-lab-run-${process.pid}`))
// PACKAGE_LAB_DATA moves everything else (saved runs, the web token, sign-ins for references): for tests and side-by-side setups.
// A Windows copy with a "Package Lab Data" folder beside Package Lab.exe keeps its data there (portable use).
else { const exeDir = dirname(process.execPath), isDir = p => { try { return statSync(p).isDirectory() } catch { return false } }, dir = dataOverride(process.platform, process.env, exeDir, process.platform === 'win32' && isDir(join(exeDir, PORTABLE_DIR))); if (dir) app.setPath('userData', dir) }
// The window's own icon off the Mac (the .exe carries one too); the Windows build keeps build/icon.ico for it.
const WIN_ICON = process.platform === 'darwin' || !existsSync(join(import.meta.dirname, '..', 'build', 'icon.ico')) ? {} : { icon: join(import.meta.dirname, '..', 'build', 'icon.ico') }

let ui = null, guideWin = null, web = null, webOpts = null, tray = null, pkg = null, config = {}, active = null, nextId = 1
let served = null   // the files the running content is served from: the package's, with any overrides on top
let pkgHeaders = {} // the run's LMS profile's headers on package files: its own, and its CSP
let lrs = null      // a cmi5 or Tin Can run's LRS (src/lrs.js): served at lab://run/__lrs/, and recorded in the trace
let answers = { responses: [], log: [] }   // the run's answers (pins.js) and the requests the https handler answered with them
let tracing = null  // a traced run (options.trace): { files: path → instrumented entry served in this run, untraced: path → why, sites }
const runs = new Map()
const runsDir = () => { const d = join(app.getPath('userData'), 'runs'); mkdirSync(d, { recursive: true }); return d }

// Everything the interfaces are told: the desktop window over IPC, web clients over server-sent events.
function emit(channel, data) {
  if (ui && !ui.isDestroyed()) ui.webContents.send(channel, data)
  web?.broadcast(channel, data)
}

// ---- The package server ----
// href: the lab:// address the request is served as (an https://lms.lab.invalid/ request is handled under its lab:// name).
async function serve(req, href = req.url) {
  const u = new URL(href)
  let path
  try { path = decodeURIComponent(u.pathname) } catch { path = u.pathname }
  // lab://run/ is the LMS's origin; lab://content/ serves the same package from another origin (a profile's contentOrigin: other).
  const isLrs = !!lrs && u.host === 'run' && path.startsWith('/__lrs/')
  // The LRS's body is read only if it is not over the cap (by its declared length, then by what arrived).
  let tooLarge = isLrs && +req.headers.get('content-length') > MAX_BODY, body = ''
  if (isLrs && !tooLarge && req.method !== 'GET' && req.method !== 'HEAD') { const buf = Buffer.from(await req.arrayBuffer()); tooLarge = buf.length > MAX_BODY; body = tooLarge ? '' : buf.toString('utf8') }
  const r = serveRequest({ path, lms: u.host === 'run', range: req.headers.get('Range') || '', config, files: served ?? pkg?.files ?? new Map(), headers: pkgHeaders, file: tracing ? traceFile : undefined,
    lrs: isLrs ? lrs : null, req: isLrs ? { method: req.method, search: u.search, headers: Object.fromEntries(req.headers.entries()), body, tooLarge } : undefined })
  return new Response([101, 204, 205, 304].includes(r.status) ? null : r.body, { status: r.status, headers: r.headers })
}

// A traced run gets scripts and pages instrumented (src/instrument.js), worked out once per package and file content.
// Site ids run on across the package's files (pkg.sites), so one table serves every run of it.
function traceFile(path, buf) {
  const ext = extname(path).slice(1).toLowerCase(), html = ext === 'html' || ext === 'htm'
  if (!html && ext !== 'js' && ext !== 'mjs') return buf
  const text = buf.length > MAX_TRACED ? null : buf.toString('utf8')
  const why = text === null ? `over ${MAX_TRACED / 1024 ** 2} MB` : !Buffer.from(text, 'utf8').equals(buf) ? 'not UTF-8 text' : null
  if (why) { tracing.untraced.set(path, why); return buf }
  const key = path + '\0' + createHash('sha1').update(buf).digest('hex')
  let e = pkg.traced.get(key)
  if (!e) {
    const opts = { file: path, base: pkg.sites.length }, r = html ? instrumentHtml(text, opts) : instrument(text, { ...opts, module: ext === 'mjs' })
    for (const s of r.sites) pkg.sites.push(s)
    const error = r.error ?? r.errors?.join('; ')
    e = { original: text, code: r.code, map: r.map, scripts: html ? r.scripts : undefined, buf: r.code === text ? buf : Buffer.from(r.code, 'utf8'),
      why: error && (html ? `${r.errors.length > 1 ? 'some inline scripts' : 'an inline script'} couldn’t be read as JavaScript (${error})` : `couldn’t be read as JavaScript (${error})`) }
    pkg.traced.set(key, e)
  }
  if (e.why) tracing.untraced.set(path, e.why)
  if (e.map.length) tracing.files.set(path, e)
  return e.buf
}

// ---- Runs ----
// What the interfaces get for a run: everything but the script sources and raw coverage, which can be large.
// Changed files go to the interfaces as paths and sizes only.
const slim = l => l?.options?.files && { ...l, options: { ...l.options, files: Object.fromEntries(Object.entries(l.options.files).map(([p, e]) => [p, { size: entryBuffer(e).length }])) } }
// A traced run's events are replaced by the last 500, described (the Execution tab).
const summary = r => ({ id: r.id, label: r.label, kind: r.kind, launch: slim(r.launch) ?? r.launch, findings: r.findings, milestones: r.milestones, file: r.file,
  verdict: r.milestones ? runVerdict(r.milestones, r.findings) : null,   // the banner at the top of Findings (E2.4)
  boot: r.boot && { ...r.boot, nodes: bootRun(r.boot, r.trace) },
  trace: { ...r.trace, sources: undefined, coverage: undefined, exec: undefined, sites: undefined, coveredScripts: r.trace.coverage?.length ?? 0,
    ...(r.trace.sites ? { execEvents: eventCount(r.trace), execTail: r.execTail ??= lastEvents(r.trace, 500) } : {}) } })

// The latest earlier run of the same item of this package that used no overrides.
function runBefore(launch) {
  if (!Object.keys(launch?.options?.files ?? {}).length) return null
  const r = [...runs.values()].reverse().find(r => r.kind === 'package' && r.package === pkg?.name && r.launch?.itemIndex === launch.itemIndex && r.milestones && !Object.keys(r.launch.options?.files ?? {}).length)
  return r && { milestones: r.milestones, counts: runCounts(r.trace) }
}

function addRun(kind, label, launch, trace, boot) {
  const id = nextId++
  const { findings, milestones } = runAnalysis({ kind, launch, trace, boot, analysis: pkg?.analysis, before: runBefore(launch) })
  const run = { id, kind, label, launch, trace, findings, milestones, file: '', boot, package: pkg && kind === 'package' ? pkg.name : null }
  if (!JOB) {
    const file = join(runsDir(), `${new Date().toISOString().replace(/[:.]/g, '-')}-${label.replace(/[^\w.-]+/g, '_').slice(0, 60)}.json`)
    try { writeFileSync(file, JSON.stringify(savedRun(run))); run.file = file } catch { /* not saved */ }
  }
  runs.set(id, run)
  emit('run', summary(run))
  return run
}
// Popups (window-opener profiles, or content that opens itself in a new window) get their own recorder, merged at the end.
function watchPopups(wc, extra, ropts, wins, top = true) {
  wc.on('did-create-window', child => {
    const rec = new Recorder(child.webContents, { ...ropts, dark: courseDark() })   // the setting now, not the run's start
    if (ropts.viewport) child.setContentSize(ropts.viewport.width, ropts.viewport.height)
    rec.onProbe = p => emit('probe', p)
    extra.push(rec); wins.push(child)
    // The LMS page opens the content's window blank, and goes on to the content once the recorder is attached: a window
    // that starts loading at once is half loaded before the debugger is there, so its requests and probe are missed.
    // Only the run window holds Package Lab's LMS page; a window the content opens isn't scripted into.
    rec.start().catch(() => {}).then(() => top && wc.executeJavaScript('window.__labPopupReady?.()').catch(() => {}))
    watchPopups(child.webContents, extra, ropts, wins, false)
    child.on('close', e => { if (!rec.stopped) { e.preventDefault(); rec.stop().finally(() => child.destroy()) } })
  })
}

async function begin({ kind, label, url, launch, partition, lrs: lrsConfig, caught, boot, auto, files, pins, responses, trace, headers, storage = 'normal', viewport = null, leave = false, recordInput = false }) {
  await finish()
  // partitioned: the run's storage starts empty. (Otherwise it lasts from run to run while the app is open: it is one in-memory partition.)
  if (storage === 'partitioned') await session.fromPartition(partition).clearStorageData({ storages: ['cookies', 'localstorage', 'indexdb', 'websql', 'cachestorage', 'serviceworkers', 'filesystem'] })
  served = files ?? null   // only now: the previous run may have been using the old set
  pkgHeaders = headers ?? {}
  lrs = null
  answers = { responses: responses ?? [], log: [] }
  tracing = trace ? { files: new Map(), untraced: new Map(), sites: pkg.sites } : null
  const win = new BrowserWindow({ width: 1100, height: 800, show: SHOW_RUNS, ...WIN_ICON, title: `${kind === 'reference' ? 'Reference' : 'Run'}: ${label}`,
    webPreferences: { partition, sandbox: true, contextIsolation: true, backgroundThrottling: false } })
  // A device size (P2.3): the window is that size too, so the live view shows (and clicks land on) the emulated page.
  if (viewport) win.setContentSize(viewport.width, viewport.height)
  const ropts = { caught, pins, responses, trace: !!trace, storage, viewport, recordInput, dark: courseDark() }, rec = new Recorder(win.webContents, { label, ...ropts }), extra = [], wins = [win]
  rec.onProbe = p => emit('probe', p)
  rec.setWindow(...win.getContentSize()); win.on('resize', () => { if (!win.isDestroyed()) rec.setWindow(...win.getContentSize()) })   // trace.window: what a macro made from the run is recorded at
  if (lrsConfig) lrs = createLrs({ ...lrsConfig, now: () => rec.t() })   // its times are on the run's clock, like the probe's
  win.webContents.setWindowOpenHandler(() => ({ action: 'allow', overrideBrowserWindowOptions: { show: SHOW_RUNS, webPreferences: { partition, sandbox: true, backgroundThrottling: false } } }))
  watchPopups(win.webContents, extra, ropts, wins)
  active = { win, wins, rec, extra, answers: answers.log, kind, label, launch, boot, tracing, lrs, started: Date.now(), leave }
  win.on('close', e => { if (active?.win === win) { e.preventDefault(); finish() } })
  if (auto > 0) { const a = active; a.timer = setTimeout(() => { if (active === a) finish() }, auto * 1000) }
  // The debugger needs a renderer: start one on a blank page, attach, then go to the content.
  await win.loadURL('about:blank')
  await rec.start()
  emit('state', { running: kind, label, auto: auto || 0, started: active.started })   // Record (E1.3) keeps the clicks from this moment on
  live.restart()
  win.loadURL(url)
}

// The run is kept on the active object (a.run) and a.ended is set either way, so a waiting experiment can tell.
async function finish() {
  if (!active) return null
  const a = active
  try { return await finishActive(a) } finally { a.ended = true }
}
async function finishActive(a) {
  active = null
  clearTimeout(a.timer)
  live.restart()
  if (a.webkit) return (a.run = await finishWebkit(a))
  if (a.leave) await leaveLikeLearner(a)
  // The LMS page's data model; if that page is gone (the run window was navigated away), what it last reported.
  let cmi = null
  if (a.kind === 'package') cmi = (await a.rec.send('Runtime.evaluate', { expression: 'JSON.stringify(window.__labCmi?.() ?? null)', returnByValue: true }).then(r => JSON.parse(r.result.value)).catch(() => null)) ?? a.rec.lastCmi ?? null
  const trace = await a.rec.stop()
  for (const r of a.extra) {
    const t = await r.stop()
    // A popup's recorder started later: its times are moved onto the run's clock.
    const off = r.t0 - a.rec.t0
    for (const k of ['targets', 'scripts', 'requests', 'navigations', 'console', 'exceptions', 'caught', 'log', 'probe', 'exec', 'coverage']) trace[k].push(...shiftTimes(k, t[k], off).map(x => ({ ...x, sid: 'popup:' + (x.sid ?? '') })))
    Object.assign(trace.sources, t.sources); Object.assign(trace.truncated, t.truncated)
  }
  // A traced run: the site table, the files left as they were, and everything pointed back at the original files.
  if (a.tracing) {
    trace.sites = a.tracing.sites.slice()
    trace.untraced = [...a.tracing.untraced].map(([file, why]) => ({ file, why }))
    restoreTrace(trace, a.tracing.files)
  }
  markAnswers(trace, a.answers)
  trace.cmi = cmi
  if (a.lrs) { trace.lrs = a.lrs.snapshot(); maskTokens(trace) }
  if (a.kind === 'package' && cmi && pkg) pkg.lastCmi = cmi
  for (const w of a.wins) if (!w.isDestroyed()) w.destroy()
  emit('state', { running: null })
  return (a.run = addRun(a.kind, a.label, a.launch, trace, a.boot))
}

// Leaving the way a learner closing the window does (P2.4): the content window goes to about:blank, which runs beforeunload,
// pagehide and unload with the recorders attached, and is then closed (a popup now; the run window with the rest). In the run
// window the content is a frame of the test LMS's page, and a page that is itself leaving can't report to the recorder, so the
// content's own frame is the one sent to about:blank: the LMS page stays up to take the API calls the handlers make, and its
// data model is read afterwards. With no frame to find, the whole window goes.
async function leaveLikeLearner(a) {
  const w = a.wins.filter(x => !x.isDestroyed()).at(-1)
  if (!w) return
  // Only now do the recorders accept a beforeunload prompt and the windows let a prompt through: as a learner confirming would.
  a.rec.leaving = true; for (const r of a.extra) r.leaving = true
  for (const x of a.wins) if (!x.isDestroyed()) x.webContents.on('will-prevent-unload', e => e.preventDefault())
  a.rec.push('probe', { type: 'leave', t: a.rec.t(), sid: '' })   // where the leave starts in the trace (cycle.js)
  const wait = ms => new Promise(r => setTimeout(r, ms))
  const goBlank = () => Promise.race([w.webContents.loadURL('about:blank').catch(() => {}), wait(3000)])
  if (w !== a.win) await goBlank()
  else {
    const framed = await a.rec.send('Runtime.evaluate', { returnByValue: true, expression: `(() => { try { let el = document.querySelector('iframe, frame'); while (el && /\\/__lab\\/wrap\\.html$/.test(el.contentWindow.location.pathname)) el = el.contentDocument.querySelector('iframe, frame'); if (!el) return false; el.src = 'about:blank'; return true } catch (e) { return false } })()` })
      .then(r => r.result.value === true).catch(() => false)
    if (framed) await wait(800); else await goBlank()
  }
  await wait(400)   // the last reports
  if (w !== a.win && !w.isDestroyed()) w.destroy()
}

// ---- Live view: frames of the content window for remote viewers, and their clicks and keys sent back ----
// Frames are captured only while someone watches: a web client on /api/live, or a headless run with a live folder.
// The element under (x, y), 0–1 across the run window's top page (E1.2). The top page is Package Lab's own host page, which has no probe, so this
// follows same-origin frames down to the first one that has the probe's __labHit and asks that, with the point across that frame.
const HIT = (x, y) => `(function(w,x,y){try{var px=x*w.innerWidth,py=y*w.innerHeight;for(;;){if(w.__labHit)return w.__labHit(px/w.innerWidth,py/w.innerHeight);var e=w.document.elementFromPoint(px,py);if(!e||!/^i?frame$/.test(e.localName)||!e.contentDocument)return null;var r=e.getBoundingClientRect();px-=r.left+e.clientLeft;py-=r.top+e.clientTop;w=e.contentWindow}}catch(err){return null}})(window,${x},${y})`
// Where a click's element is now, as 0–1 across the run window (E1.2): { found, x, y }. found is how many elements the selector matched in the
// frame (0 also for one that can't be clicked: no size, or out of the window after scrolling it to the middle); x and y only when found is 1.
const FIND = target => `(function(sel,path){try{var w=window,i;for(i=0;i<path.length;i++)w=w.frames[path[i]];var l=w.document.querySelectorAll(sel);if(l.length!==1)return{found:l.length};var el=l[0];el.scrollIntoView({block:'center',inline:'center',behavior:'instant'});var r=el.getBoundingClientRect();if(!(r.width>0&&r.height>0))return{found:0};var x=r.left+r.width/2,y=r.top+r.height/2;for(var f=w;f!==window;f=f.parent){var b=f.frameElement.getBoundingClientRect();x+=b.left+f.frameElement.clientLeft;y+=b.top+f.frameElement.clientTop}if(x<0||y<0||x>window.innerWidth||y>window.innerHeight)return{found:0};return{found:1,x:x/window.innerWidth,y:y/window.innerHeight}}catch(err){return{found:0}}})(${JSON.stringify(target.sel)},${JSON.stringify(target.frame ?? [])})`
const live = {
  watchers: 0, uiOn: false, web: 0, dir: null, timer: null, last: null, busy: false,
  // The newest open window of the run: a popup the content opened, or the run's own window.
  target() { return active?.wins.filter(w => !w.isDestroyed()).at(-1) ?? null },
  // The desktop UI's Live view is one watcher while uiOn (E4.1); it is cleared when the window reloads or closes.
  setUi(on) { if (on === this.uiOn) return; this.uiOn = on; this.watchers += on ? 1 : -1; this.restart() },
  restart() {
    clearInterval(this.timer); this.timer = null; this.last = null
    if (active && (this.watchers > 0 || this.dir)) this.timer = setInterval(() => this.capture().catch(() => {}), 400)
  },
  async capture() {
    const w = this.target()
    if (!w || this.busy) return
    this.busy = true
    try {
      let img = await w.webContents.capturePage()
      if (img.isEmpty()) return
      if (img.getSize().width > 1280) img = img.resize({ width: 1280 })
      const jpeg = img.toJPEG(70)
      if (this.last && this.last.equals(jpeg)) return
      this.last = jpeg
      const [w0, h0] = w.getContentSize(), frame = { w: w0, h: h0, t: active ? Date.now() - active.started : 0 }
      const msg = { ...frame, jpeg: jpeg.toString('base64') }
      if (this.web > 0) web?.broadcastLive(msg)
      if (this.uiOn && ui && !ui.isDestroyed()) ui.webContents.send('live', msg)   // the desktop window's Live view (E4.1)
      if (this.dir) {
        writeFileSync(join(this.dir, 'frame.jpg.tmp'), jpeg); renameSync(join(this.dir, 'frame.jpg.tmp'), join(this.dir, 'frame.jpg'))
        writeFileSync(join(this.dir, 'frame.json'), JSON.stringify(frame))
      }
    } finally { this.busy = false }
  },
  // e: { type: 'click' | 'move' | 'wheel' | 'key' | 'text', x, y (0–1 across the frame), dy, key, text }. replay: an event of a macro (not recorded again).
  input(e, replay = false) {
    const w = this.target()
    if (!w || !e) return false
    const wc = w.webContents, [cw, ch] = w.getContentSize()
    const x = Math.round(Math.min(1, Math.max(0, +e.x || 0)) * cw), y = Math.round(Math.min(1, Math.max(0, +e.y || 0)) * ch)
    // The element under a recorded click is asked for before the click is sent, so a click that navigates or re-renders doesn't change the answer (E1.2).
    const hit = !replay && macro.recording && active && e.type === 'click' ? wc.executeJavaScript(HIT(Math.min(1, Math.max(0, +e.x || 0)), Math.min(1, Math.max(0, +e.y || 0)))).catch(() => null) : null
    if (e.type === 'click') {
      wc.sendInputEvent({ type: 'mouseMove', x, y })
      wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
      wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
    } else if (e.type === 'move') wc.sendInputEvent({ type: 'mouseMove', x, y })
    else if (e.type === 'wheel') wc.sendInputEvent({ type: 'mouseWheel', x, y, deltaX: 0, deltaY: -(+e.dy || 0), canScroll: true })
    else if (e.type === 'key' && /^(Enter|Tab|Escape|Backspace|Delete|Space|Up|Down|Left|Right|PageUp|PageDown|Home|End)$/.test(e.key)) {
      wc.sendInputEvent({ type: 'keyDown', keyCode: e.key })
      if (e.key === 'Enter' || e.key === 'Space') wc.sendInputEvent({ type: 'char', keyCode: e.key === 'Enter' ? '\r' : ' ' })
      wc.sendInputEvent({ type: 'keyUp', keyCode: e.key })
    } else if (e.type === 'text' && typeof e.text === 'string') wc.insertText(e.text.slice(0, 2000))
    else return false
    if (!replay && macro.recording && active && e.type !== 'move') {   // moves are not recorded: they would fill the limit
      const text = e.type === 'text' ? e.text.slice(0, 2000) : ''
      if (macro.events.length >= MACRO_MAX || macro.text + text.length > MACRO_TEXT_MAX) {
        macro.recording = false
        emit('macro', { state: 'full', message: `Recording stopped: a macro holds at most ${MACRO_MAX} events and ${MACRO_TEXT_MAX / 1024} KB of text. Save what was recorded, or start again.` })
      } else if (e.type !== 'text' || text) {
        const clamp = n => Math.min(1, Math.max(0, +n || 0)); macro.text += text.length
        if (!macro.events.length) macro.viewport = { width: cw, height: ch }   // the size the positions are across
        const ev = { t: Date.now() - active.started, type: e.type, ...(e.type === 'click' || e.type === 'wheel' ? { x: clamp(e.x), y: clamp(e.y) } : {}), ...(e.type === 'wheel' ? { dy: Math.max(-10000, Math.min(10000, +e.dy || 0)) } : {}), ...(e.type === 'key' ? { key: e.key } : {}), ...(e.type === 'text' ? { text } : {}) }
        macro.events.push(ev)
        if (hit) hit.then(t => { const c = cleanTarget(t); if (c) ev.target = c })   // the element under the click (E1.2), added when the page answers
      }
    }
    if (this.watchers > 0 || this.dir) setTimeout(() => this.capture().catch(() => {}), 150)
    return true
  },
}

// Macros (P2.4): "Record clicks" keeps what comes in through live-input, with its time into the run; Save macro hands the events
// to the interface, which keeps them with its other launch options (like pins). Recording stops when saved.
const macro = { recording: false, events: [], text: 0, viewport: null }
const MACRO_MAX = 2000, MACRO_TEXT_MAX = 100 * 1024   // as options.js

// ---- Packages ----
function loadPackage(path) { const info = loadPackageData(basename(path), readFileSync(path), path); app.addRecentDocument(path); return info }
function loadPackageData(name, buf, path = '') {
  const files = unzip(buf), analysis = analyze(files)
  served = null
  pkg = { name, path, files, zip: buf, analysis, lastCmi: null, boots: new Map(), overrides: Object.create(null), loaded: Date.now(), traced: new Map(), sites: [] }
  const info = pkgInfo()
  emit('package', info)
  return info
}
// The paths of the last Check a folder… result (see the handlers): the only packages open-batch-row will open.
let batchPaths = new Set()
// Compare packages…: the open package (A) against another (B), from the files alone. The other one isn't opened.
function comparePackageData(name, buf) {
  if (!pkg) throw new Error('Open a package first, then choose the one to compare it with.')
  if (active || experiment) throw new Error('Stop the run first.')
  return comparePackages(pkg, { name, files: unzip(buf) })
}
// The package as the interfaces see it: its analysis, findings before running, and launchable items.
function pkgInfo() {
  if (!pkg) return null
  const m = pkg.analysis.manifest, first = m?.items.find(i => i.type === 'sco' && i.res?.path) ?? m?.items.find(i => i.res?.path)
  const findings = sortFindings([...staticFindings(pkg.analysis), ...(first ? bootFor(first.res.path).risks : [])])
  return { name: pkg.name, loaded: pkg.loaded, analysis: pkg.analysis, overrides: overrideList(pkg.files, pkg.overrides), findings, fixes: applicable(findings),
    items: (m?.items ?? []).filter(i => i.res).map(i => ({ index: m.items.indexOf(i), title: i.title || i.id, type: i.type, depth: i.depth, href: i.res.path ?? i.res.href })) }
}
// The boot graph of a launch page, worked out once per package.
function bootFor(path, files = pkg.files) {
  if (files !== pkg.files) return bootGraph(files, path)   // with overrides: worked out again for this run
  if (!pkg.boots.has(path)) pkg.boots.set(path, bootGraph(pkg.files, path))
  return pkg.boots.get(path)
}

// o: { item, cmi?, ...launch options } (see options.js). Unknown options throw.
// macroSize: the window size the macro was recorded at, { width, height } (a macro file's viewport); see withMacroSize.
async function launchItem({ item: itemIndex, cmi: givenCmi, leave = false, macroSize: recorded = null, ...rest }) {
  if (!pkg?.analysis.manifest) throw new Error('Open a package with a manifest first.')
  const sized = withMacroSize(normaliseOptions({ ...rest, files: rest.files ?? pkg?.overrides }), macroSize(recorded)), norm = sized.options
  if ((norm.tool ?? null) !== (pkg.analysis.tool ?? null)) pkg.analysis = analyze(pkg.files, { tool: norm.tool })   // the Authoring tool setting changes the pack findings
  const cmi = givenCmi ?? (norm.resume && pkg.lastCmi ? pkg.lastCmi : null)
  const plan = launchPlan({ pkg, item: itemIndex, cmi, options: { ...norm, ...(process.env.PACKAGE_LAB_FORCE_TRACE === '1' && norm.browser === 'chromium' ? { trace: true } : {}) },   // tests: every Electron run traced
    origins: WEBKIT_ORIGINS })   // https in Electron too: content that reads its own address must see a real one (lab:// hid a hang)
  const { o, res, files, config: cfg, launch, headers, label } = plan
  if (o.browser === 'webkit') { if (o.macro.length || leave) throw webkitMacro(); return beginWebkit({ plan, itemIndex, cmi }) }
  config = { ...cfg, snapshots: leave }   // the test LMS page reports its data model as it changes only for a run that will leave (host.js)
  await begin({ kind: 'package', label, url: WEBKIT_ORIGINS.lms + '/__lab/host.html', launch, partition: 'lab', lrs: plan.lrs, caught: o.caught, boot: res.path ? bootFor(res.path, files) : null, auto: o.auto, files, pins: o.pins, responses: o.responses, trace: o.trace, headers, storage: launch.storage, viewport: o.viewport, leave, recordInput: o.recordInput })
  // The macro's events at their times into the run, through the same input as the live view; they stop if the run ends first.
  // A click in a frame of another origin was only placed approximately (approx): it is skipped, and the trace says so.
  const a = active, skipped = o.macro.filter(e => e.approx).length
  if (skipped) a.rec.push('probe', { type: 'macro-skipped', count: skipped, message: `${skipped} click${skipped === 1 ? ' was' : 's were'} made in a frame of another origin, so ${skipped === 1 ? 'its' : 'their'} position is approximate: not replayed.`, t: a.rec.t(), sid: '' })
  if (sized.note) a.rec.push('probe', { ...sized.note, t: a.rec.t(), sid: '' })
  playMacro(a, o.macro).catch(() => {})
  return true
}
// Plays a macro's events from index `from` up to (not including) `to` into the run `a` (E1.1): through the same input as the live view,
// each after the sleep macroDelays gives (kept to the clock, so a long macro doesn't drift). A wait event blocks until what it names
// has happened; if it hasn't by its timeout, a macro-wait note goes in the trace and the macro stops. It also stops when the run ends.
const sleep = ms => new Promise(r => setTimeout(r, ms))
async function playMacro(a, events, from = 0, to = events.length) {
  a.playing = true
  try { await playEvents(a, events, from, to) } finally { a.playing = false }
}
async function playEvents(a, events, from, to) {
  const delays = macroDelays(events)
  let due = Date.now()
  for (let i = from; i < to; i++) {
    const e = events[i]
    due += i === from && from > 0 ? 0 : delays[i]   // a part played from the middle starts at once, not after the gap before it
    await sleep(due - Date.now())
    if (active !== a) return
    if (e.type === 'click' && e.target && !e.approx) {
      const w = live.target(), at = w ? await w.webContents.executeJavaScript(FIND(e.target)).catch(() => null) : null
      if (active !== a) return
      if (at?.found === 1) { live.input({ ...e, x: at.x, y: at.y }, true); continue }
      a.rec.push('probe', { type: 'macro-anchor', event: i, found: at?.found ?? 0, used: 'position', t: a.rec.t(), sid: '' })
    }
    if (e.type !== 'wait') { if (!e.approx) live.input(e, true); continue }
    const start = Date.now(), timeout = e.timeout ?? 30000
    if (e.ms) await sleep(e.ms)
    else while (!(await waitMet(a, e))) {
      if (active !== a) return
      if (Date.now() - start >= timeout) {
        a.rec.push('probe', { type: 'macro-wait', event: i, waited: Math.min(Date.now() - start, timeout),   // the last check can run past the timeout on a busy machine; the wait was for the timeout
           for: e.text !== undefined ? { text: e.text } : e.milestone ? { milestone: e.milestone } : { quiet: e.quiet }, t: a.rec.t(), sid: '' })
        return
      }
      await sleep(Math.min(250, start + timeout - Date.now()))
    }
    if (active !== a) return
    due = Date.now()
  }
}
// Whether a wait event's condition holds now. The text is looked for in the document of every attached session and in the
// same-origin frames of each (contentDocument is null for another origin's frame, so nothing is thrown or recorded as caught).
const TEXT_IN = `(function f(d,t){try{if(d.body&&d.body.innerText.indexOf(t)>=0)return true;var l=d.querySelectorAll('iframe,frame');for(var i=0;i<l.length;i++){var c=l[i].contentDocument;if(c&&f(c,t))return true}}catch(e){}return false})`
async function waitMet(a, e) {
  if (e.milestone) return stepsReached(a.rec.trace, a.boot).some(s => s.id === e.milestone && s.reached)
  if (e.quiet) return quietFor([...a.rec.req.values()], a.rec.t()) >= e.quiet
  const expression = `typeof document!=='undefined'&&${TEXT_IN}(document,${JSON.stringify(e.text)})`
  for (const r of [a.rec, ...a.extra]) for (const sid of r.sessions)
    if (await r.send('Runtime.evaluate', { expression, returnByValue: true, silent: true }, sid).then(x => x.result.value === true, () => false)) return true
  return false
}
const webkitMacro = () => new Error('Macros and the save-and-resume test run in Chromium only: WebKit runs have no input to replay. Choose Chromium.')

// ---- WebKit runs (P2.3): the CLI's Node process drives Playwright's WebKit (src/webkit-runner.js); this process waits for it ----
// ponytail: no live view for WebKit; the Live tab stays empty. Stream Playwright screenshots when it matters.
async function beginWebkit({ plan, itemIndex, cmi }) {
  await finish()
  const { o, label, launch, res, files } = plan, dir = mkdtempSync(join(tmpdir(), 'package-lab-webkit-')), zip = join(dir, 'package.zip'), job = join(dir, 'job.json')
  writeFileSync(zip, pkg.zip)
  writeFileSync(job, JSON.stringify({ zip, name: pkg.name, item: itemIndex, options: o, cmi, out: join(dir, 'run.json'), stop: join(dir, 'stop'), ready: join(dir, 'ready'), wait: o.auto || 3600 }))
  // This binary as plain Node: the Electron it is, with ELECTRON_RUN_AS_NODE.
  const child = spawn(process.execPath, [join(import.meta.dirname, 'webkit-runner.js'), job], { env: { ...runnerEnv(process.env), PACKAGE_LAB_DATA: app.getPath('userData') }, stdio: ['ignore', 'ignore', 'pipe'] })   // the data folder as this app has it (portable copies too): where WebKit was set up
  let err = ''
  child.stderr.on('data', d => { err = (err + d).slice(-4000) })
  const exited = new Promise(r => child.on('exit', code => { r(code); a.webkit && (a.webkit.done = true) })), ready = join(dir, 'ready')
  const a = active = { wins: [], extra: [], kind: 'package', label, launch, boot: res.path ? bootFor(res.path, files) : null, started: Date.now(), webkit: { child, dir, stop: join(dir, 'stop'), exited, err: () => err, out: join(dir, 'run.json') } }
  // The run is under way once WebKit is up. If the child ends before that (no Playwright, no WebKit), say why.
  for (let n = 0; !existsSync(ready); n++) {
    if (a.webkit.done || n > 600) { active = null; try { child.kill() } catch { /* gone */ } const why = err.split('\n').filter(l => l.trim()).slice(-3).join('\n'); try { rmSync(dir, { recursive: true, force: true }) } catch { /* temp */ } throw new Error(why || 'WebKit didn’t start.') }
    await new Promise(r => setTimeout(r, 100))
  }
  exited.then(() => { a.webkit.done = true; if (active === a) finish().catch(() => {}) })   // it stops by itself after its wait
  emit('state', { running: 'package', label, auto: o.auto || 0, started: a.started })
  return true
}
// The run once the child has exited: its trace, put through the same findings as any run. A refusal (no Playwright, no WebKit) is the child's message.
async function finishWebkit(a) {
  const { dir, stop, exited, err, out, child } = a.webkit
  try { writeFileSync(stop, '') } catch { /* folder gone */ }
  const killer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* gone */ } }, 8000)   // it should end within a few seconds of Stop
  await exited
  clearTimeout(killer)
  try {
    if (!existsSync(out)) throw new Error(err().split('\n').filter(l => l.trim()).slice(-3).join('\n') || 'The WebKit run didn’t finish.')
    const { trace } = JSON.parse(readFileSync(out, 'utf8'))
    if (a.kind === 'package' && trace.cmi && pkg) pkg.lastCmi = trace.cmi
    emit('state', { running: null })
    return addRun(a.kind, a.label, a.launch, trace, a.boot)
  } catch (e) {
    emit('state', { running: null })
    throw e
  } finally { try { rmSync(dir, { recursive: true, force: true }) } catch { /* temp folder */ } }
}

function readRun(file) {
  const d = JSON.parse(readFileSync(file, 'utf8'))
  if (!d.trace) throw new Error(`${basename(file)} isn’t a Package Lab run.`)
  const id = nextId++
  const run = { id, kind: d.kind, label: (d.label ?? basename(file)) + ' (saved)', launch: d.launch, trace: d.trace, file, boot: d.boot, package: d.package,
    ...withProgress(d.kind, d.trace, d.boot, [...launchFindings(d.trace, d.boot), ...runFindings(d.trace, { kind: d.kind, ...d.launch }), ...(d.boot?.risks ?? []),
      // The package isn't here to analyse again, so the pack findings saved with the run are kept.
      ...(d.findings ?? []).filter(f => f.pack)], d.launch) }
  runs.set(id, run)
  return summary(run)
}

// ---- Experiments: the same launch run several ways, one after another (see src/experiments.js) ----
// Progress goes out as 'experiment' events: { state: 'start', names } · { state: 'result', index, row } · { state: 'done', rows, findings } · { state: 'error', message }.
let experiment = null
async function experimentStart({ item, preset = 'standard', variants, ...rest }) {
  rest = { ...rest, files: rest.files ?? pkg?.overrides }
  if (experiment || active) throw new Error('Something is already running. Stop it first.')
  if (!variants && !Object.hasOwn(PRESETS, preset)) throw new Error(`No preset “${preset}”. Presets: ${Object.keys(PRESETS).join(', ')}.`)
  const plan = planVariants({ base: rest, variants: variants ?? PRESETS[preset], dedupe: !variants }), job = experiment = { stop: false }, results = [], failed = new Map()
  emit('experiment', { state: 'start', names: plan.map(p => p.name) })
  ;(async () => {
    try {
      for (const [index, v] of plan.entries()) {
        if (job.stop) break
        const run = await runToEnd(item, v.options)
        if (job.stop) break   // a run cut short by Stop is left out
        if (!run) {           // it ended without being recorded: say so and carry on
          if (!index) throw new Error('The default run didn’t finish, so there is nothing to compare with.')
          failed.set(v.name, { name: v.name, failed: true, progress: 'the run didn’t finish' })
          emit('experiment', { state: 'result', index, row: failed.get(v.name) })
          continue
        }
        results.push(runResult(v.name, v.options, run, { runId: run.id }))
        emit('experiment', { state: 'result', index, row: summarise(results).at(-1) })
      }
      const rows = new Map([...summarise(results), ...failed.values()].map(r => [r.name, r]))
      emit('experiment', { state: 'done', rows: plan.map(p => rows.get(p.name) ?? null), findings: experimentFindings(results), stopped: job.stop })
    } catch (e) { emit('experiment', { state: 'error', message: e.message }) } finally { experiment = null }
  })()
  return plan.map(p => p.name)
}

// One launch, stopped after its wait; the recorded run, or null if it ended without one. Experiments and discovery use it.
async function runToEnd(item, options, leave = false, cmi, recorded = null) {
  await launchItem({ ...options, auto: options.auto || options.wait, item, leave, ...(cmi ? { cmi } : {}), ...(recorded ? { macroSize: recorded } : {}) })
  const a = active
  while (a && !a.ended) await new Promise(r => setTimeout(r, 200))
  return a?.run ?? null
}

// ---- Discovery: what the content wanted from its server (see src/shape.js) ----
// It shares the experiment slot (one at a time; experiment-stop stops it too). Events 'discover': { state: 'start' } ·
// { state: 'round', index, row } · { state: 'done', result } · { state: 'error', message }. The result is also saved
// in <userData>/discoveries/.
async function discoverStart({ item, request, rounds = 5, ...rest }) {
  rest = { ...rest, files: rest.files ?? pkg?.overrides }
  if (experiment || active) throw new Error('Something is already running. Stop it first.')
  if (!pkg?.analysis.manifest) throw new Error('Open a package with a manifest first.')
  rounds = +rounds; request = request || undefined
  checkDiscover({ request, rounds })
  const base = normaliseOptions(rest), job = experiment = { stop: false }
  emit('discover', { state: 'start', request: request ?? null })
  ;(async () => {
    try {
      const result = await discover({ base, request, rounds, onRound: (row, index) => emit('discover', { state: 'round', index, row }),
        run: async (name, options) => {
          const r = job.stop ? null : await runToEnd(item, options)
          if (job.stop) throw new Error('Stopped.')
          if (!r) throw new Error(`The ${name} run didn’t finish.`)
          return r
        } })
      try {
        const dir = join(app.getPath('userData'), 'discoveries'); mkdirSync(dir, { recursive: true })
        result.file = join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${pkg.name.replace(/[^\w.-]+/g, '_').slice(0, 60)}.json`)
        writeFileSync(result.file, JSON.stringify({ format: 'package-lab-discovery', version: 1, package: pkg.name, item, base, request: request || null, ...result }))
      } catch { result.file = '' }
      emit('discover', { state: 'done', result })
    } catch (e) { emit('discover', { state: 'error', message: e.message }) } finally { experiment = null }
  })()
  return true
}

// ---- Drill-down: why a run stopped (see src/drilldown.js) ----
// For a package run: traced again first if it wasn't, then (if the drill-down asks to watch values) a run with watch
// pins. It shares the experiment slot. Events 'drill': { state: 'start', run } · { state: 'step', run, note } ·
// { state: 'done', run, result } · { state: 'error', run, message }. result also has traceRun and watchRun (run ids).
async function drillStart({ run: id }) {
  const r = runs.get(+id)
  if (!r || r.kind !== 'package') throw new Error('Choose a run of a package.')
  if (experiment || active) throw new Error('Something is already running. Stop it first.')
  if (!pkg || r.package !== pkg.name) throw new Error('Open that run’s package first.')
  const base = normaliseOptions({ ...(r.launch.options ?? {}), trace: true }), item = r.launch.itemIndex, job = experiment = { stop: false }
  emit('drill', { state: 'start', run: r.id })
  ;(async () => {
    try {
      const step = async (note, options) => {
        emit('drill', { state: 'step', run: r.id, note })
        const x = job.stop ? null : await runToEnd(item, options)
        if (job.stop) throw new Error('Stopped.')
        if (!x) throw new Error('The run didn’t finish.')
        return x
      }
      const traced = r.trace.sites ? r : await step('Running it again with tracing…', base)
      const input = { trace: traced.trace, milestones: traced.milestones, files: overlayFiles(pkg.files, base.files), launch: traced.launch }
      let result = drill(input), watched = null
      if (result.watch.length) {
        watched = await step(`Watching ${result.watch.join(', ')}…`, normaliseOptions({ ...base, pins: watchPins(base, result.watch) }))
        result = drill({ ...input, watch: watched.trace })
      }
      emit('drill', { state: 'done', run: r.id, result: { ...result, traceRun: traced.id, watchRun: watched?.id ?? null } })
    } catch (e) { emit('drill', { state: 'error', run: r.id, message: e.message }) } finally { experiment = null }
  })()
  return true
}

// ---- Save and resume (P2.4): leave the way a learner does, then resume from what was left (see src/cycle.js) ----
// Two runs through the experiment runner's path, sharing its slot. Run 1 plays the macro (options.macro) and then leaves: the content
// window goes to about:blank and is closed with the recorder attached. Run 2 resumes from run 1's data. Events 'cycle':
// { state: 'start' } · { state: 'run', index, run (id) } · { state: 'done', runs: [ids], rows, findings } · { state: 'error', message }.
async function cycleStart({ item, macroSize: recorded = null, ...rest }) {
  rest = { ...rest, files: rest.files ?? pkg?.overrides }
  if (experiment || active) throw new Error('Something is already running. Stop it first.')
  if (!pkg?.analysis.manifest) throw new Error('Open a package with a manifest first.')
  if (pkg.analysis.format !== 'scorm') throw new Error('The save-and-resume test is for SCORM packages: a cmi5 or Tin Can package saves through its LRS.')
  const base = withMacroSize(normaliseOptions(rest), macroSize(recorded)).options, job = experiment = { stop: false }
  try { if (base.browser === 'webkit') throw webkitMacro() } catch (e) { experiment = null; throw e }
  emit('cycle', { state: 'start' })
  ;(async () => {
    try {
      const first = await runToEnd(item, base, true, undefined, recorded)
      if (job.stop) throw new Error('Stopped.')
      if (!first) throw new Error('The first run didn’t finish.')
      emit('cycle', { state: 'run', index: 0, run: first.id })
      const second = await runToEnd(item, { ...resumeOptions(base), resume: true }, false, first.trace.cmi)
      if (job.stop) throw new Error('Stopped.')
      if (!second) throw new Error('The second run didn’t finish.')
      emit('cycle', { state: 'run', index: 1, run: second.id })
      emit('cycle', { state: 'done', runs: [first.id, second.id], rows: cycleRows([first, second]), findings: cycleFindings({ runs: [first, second], macro: base.macro }) })
    } catch (e) { emit('cycle', { state: 'error', message: e.message }) } finally { experiment = null }
  })()
  return true
}

// The override for a path, if there is one of its own (not something inherited like “constructor”).
const override = path => Object.hasOwn(pkg.overrides, path) ? pkg.overrides[path] : undefined
// A file of the open package (not an override), after checking the path. Undefined for a new file.
function ownFile(path) {
  if (!pkg) throw new Error('Open a package first.')
  if (!packagePath(path)) throw new Error(`That path isn’t inside the package: ${JSON.stringify(path)}`)
  return pkg.files.get(path)
}

// The corrected package (P3.1): the open package with its changed files and the autofixes. zip is null when nothing changed.
function buildExport({ only } = {}) {
  if (!pkg) throw new Error('Open a package first.')
  const r = exportFixed(pkg.files, { only, overrides: pkg.overrides, version: app.getVersion(), name: pkg.name })
  return { zip: r.zip, file: fixedName(pkg.name), summary: { file: r.zip ? fixedName(pkg.name) : null, changes: r.applied.reduce((n, f) => n + f.changes.length, 0) + r.overridden.length, applied: r.applied.map(f => f.id),
    gone: r.proof.gone.length, remaining: r.proof.remaining.length, added: r.proof.added.length } }
}

// ---- What the interfaces can ask for. The desktop window calls these over IPC, web clients over HTTP. ----
// A package file's text (a changed file as changed), or null when it isn't there or isn't text.
function packageText(path) {
  const ov = pkg && override(path), buf = ov ? entryBuffer(ov) : pkg?.files.get(path)
  return buf && isText(buf) ? buf.toString('utf8') : null
}
// A script's source from a run, by address or package path (see the source handler).
function sourceOf({ run, url, path }) {
  const r = runs.get(run), src = r?.trace.sources ?? {}
  if (url !== undefined) return src[url] ?? ''
  const pathOf = u => { try { const x = new URL(u); return x.protocol === 'lab:' && x.pathname.startsWith('/pkg/') ? decodeURIComponent(x.pathname.slice(5)) : null } catch { return null } }
  const hit = !/\.html?$/i.test(path) && Object.keys(src).find(u => pathOf(u) === path)
  if (hit) return src[hit]
  const files = r?.launch?.options?.files
  if (files && Object.hasOwn(files, path)) return entryBuffer(files[path]).toString('utf8')
  return (r?.package && r.package === pkg?.name && pkg.files.get(path)?.toString('utf8')) || ''
}

// A run's report as HTML (P4.4): with redact, the course content is taken out (report.js, redact.js). The desktop saves it with a dialog;
// the web interface downloads it (report-html).
function runReport({ run, redact }) {
  const r = runs.get(+run); if (!r) throw new Error('Choose a run.')
  const base = String(r.package ?? 'run').replace(/\.zip$/i, '').replace(/[^\w.-]+/g, '_').slice(0, 60)
  return { name: `${base}${redact ? '-redacted' : ''}-report.html`, html: renderReport({ title: `Package Lab: ${r.package ?? r.label}`, subtitle: r.label, run: savedRun(r), redact: !!redact,
    ...(redact && pkg && r.package === pkg.name && { analysis: pkg.analysis, files: pkg.files }) }) }   // the open package's analysis lets the static findings be redacted at the source too
}

// Can this port be listened on right now? The web interface of this process counts as free (it is the one using it).
const portFree = port => web?.server.address()?.port === port ? Promise.resolve(true) : new Promise(r => { const s = createServer().once('error', e => r(e.code !== 'EADDRINUSE')).listen(port, '127.0.0.1', () => s.close(() => r(true))) })

// Where a package's named macros live: <data folder>/macros/<package id>/. The id is the package's file name, as the runs list groups by it.
function macrosDir() {
  if (!pkg) throw new Error('Open a package first: macros are kept for each package.')
  const d = join(app.getPath('userData'), 'macros', pkg.name.replace(/[^\w.-]+/g, '_').replace(/^\.+/, '_').slice(0, 60)); mkdirSync(d, { recursive: true }); return d
}
// The file of a named macro. The name is checked, and the path must stay inside the package's macros folder.
function macroPath(name) {
  const d = macrosDir(), p = resolve(d, macroName(name) + '.json')
  if (!p.startsWith(d + sep)) throw new Error('A macro name can’t reach outside the macros folder.')
  return p
}
// Setting up, updating or removing WebKit under a WebKit run would pull the library out from under it.
const noWebkitRun = () => { if (active?.webkit) throw new Error('A WebKit run is under way. Stop it first, then set up, update or remove WebKit.') }
const handlers = {
  settings: () => ({ ...readSettings(app.getPath('userData')), defaults: { port: DEFAULT_PORT }, path: join(app.getPath('userData'), 'settings.json') }),
  // Any of them alone is fine: the appearance applies at once (E3.4); the port and network access restart the web interface if it is on (error: why it didn't come back).
  'settings-set': async ({ port, theme, network, autoStart }) => {
    const dir = app.getPath('userData')
    // The first time network access is turned on, the warning comes first; Cancel leaves it off (D4).
    if (network === true && !readSettings(dir).network && !readSettings(dir).networkWarned) {
      const { response } = await dialog.showMessageBox(ui ?? undefined, { type: 'warning', message: 'Allow other devices on this network?', buttons: ['Allow', 'Cancel'], defaultId: 1, cancelId: 1,
        detail: 'Anyone on your network who has the web interface’s address can use Package Lab, and can run courses on this computer. Share the address only with people you trust.\n\nmacOS or Windows may ask whether to allow incoming connections: choose Allow, or other devices can’t reach it.' })
      if (response !== 0) return { settings: readSettings(dir), free: true }
      network = true; writeSettings(dir, { networkWarned: true })
    }
    const settings = writeSettings(dir, { ...(port !== undefined && { port: +port }), ...(theme !== undefined && { theme }), ...(network !== undefined && { network }), ...(autoStart !== undefined && { autoStart }) })
    applyTheme()
    let error = null
    // Only a change to the port or network access moves the server, and only if it differs from where it runs now: a theme change, or a server started with --serve=<port> / --host, stays put.
    if (web && (port !== undefined || network !== undefined) && (webOptions().host !== webOpts.host || settings.port !== webOpts.port)) try { await restartWebInterface() } catch (e) { error = webError(e, settings.port) }
    return { settings, free: await portFree(settings.port), error }
  },
  'web-copy': () => { if (web) clipboard.writeText(web.url) },   // the toolbar's Web on indicator (desktop only: web.js DESKTOP_ONLY)
  // WebKit setup (W1, src/webkit-setup.js). Also in the web interface: they take nothing from the page (a fixed, pinned download into the data folder),
  // and someone who chooses WebKit there would otherwise be stuck, so they aren't DESKTOP_ONLY.
  'webkit-status': () => ({ ...webkit.status(app.getPath('userData')), explain: webkit.EXPLAIN, windows: process.platform === 'win32' }),
  'webkit-install': async () => { noWebkitRun(); await webkit.install({ data: app.getPath('userData'), onProgress: text => emit('webkit-progress', text) }); return handlers['webkit-status']() },
  'webkit-remove': () => { noWebkitRun(); webkit.remove(app.getPath('userData')); return handlers['webkit-status']() },
  docs: () => DOCS,
  guide: () => GUIDE,
  doc: ({ name }) => {   // name comes from a browser in the web interface: only the bundled docs. Their PNG images come inline (docs.js inlineImages).
    if (!DOCS.some(d => d.name === name) && !GUIDE.some(d => d.name === name)) throw new Error('No such document.')
    const docs = join(import.meta.dirname, '..', 'docs')
    return inlineImages(readFileSync(join(docs, name), 'utf8'), name, p => { try { return readFileSync(join(docs, p)) } catch { return null } })
  },
  'open-package': async () => {
    const r = await dialog.showOpenDialog(ui, { title: 'Open a SCORM package', filters: [{ name: 'SCORM package', extensions: ['zip'] }], properties: ['openFile'] })
    return r.canceled ? null : loadPackage(r.filePaths[0])
  },
  // A .zip dropped on the window (E2.5): the preload gives its path (lab.pathFor). The path comes from the window, so it is checked: a string, an existing .zip file.
  // Desktop only (web.js DESKTOP_ONLY): the web interface can't name a path on this Mac.
  'open-path': ({ path }) => {
    if (typeof path !== 'string' || !path) throw new Error('Drop the file from Finder: Package Lab needs its place on the disk')
    // The real path (symlinks followed) is what is checked and read, so a link can't point the check at one file and the read at another.
    let p
    try { p = realpathSync(resolve(path)) } catch { throw new Error(`${basename(path)} isn’t a file, so it can’t be opened`) }
    if (extname(p).toLowerCase() !== '.zip') throw new Error('Only .zip packages can be opened')
    if (!statSync(p).isFile()) throw new Error(`${basename(p)} isn’t a file, so it can’t be opened`)
    return loadPackage(p)   // as open-package does: a load error reaches the window's status line (openPath would show a dialog and return nothing)
  },
  // Export corrected package…: a save dialog, then the file. Returns the summary (file is null if nothing needed changing or the dialog was cancelled).
  'export-fixed': async o => {
    const { zip, file, summary } = buildExport(o)
    if (!zip) return summary
    const r = await dialog.showSaveDialog(ui, { title: 'Export corrected package', defaultPath: join(pkg.path ? join(pkg.path, '..') : app.getPath('documents'), file), filters: [{ name: 'SCORM package', extensions: ['zip'] }] })
    if (r.canceled || !r.filePath) return { ...summary, file: null, cancelled: true }
    writeFileSync(r.filePath, zip)
    return { ...summary, file: basename(r.filePath), path: r.filePath }
  },
  'report-html': o => runReport(o),
  'export-report': async o => {
    const { name, html } = runReport(o)
    const r = await dialog.showSaveDialog(ui, { title: 'Save report', defaultPath: join(app.getPath('documents'), name), filters: [{ name: 'HTML report', extensions: ['html'] }] })
    if (r.canceled || !r.filePath) return { file: null, cancelled: true }
    writeFileSync(r.filePath, html)
    return { file: basename(r.filePath) }
  },
  'compare-packages': async () => {
    if (!pkg) throw new Error('Open a package first, then choose the one to compare it with.')
    if (active || experiment) throw new Error('Stop the run first.')
    const r = await dialog.showOpenDialog(ui, { title: `Compare ${pkg.name} with…`, filters: [{ name: 'SCORM package', extensions: ['zip'] }], properties: ['openFile'] })
    return r.canceled ? null : comparePackageData(basename(r.filePaths[0]), readFileSync(r.filePaths[0]))
  },
  // Check a folder… (P4.3): every package in a folder, from the files alone (no runs), one row each. A row opens its package; only the
  // rows of the last check can be opened. Static checks in worker threads, two at a time.
  'check-folder': async () => {
    const r = await dialog.showOpenDialog(ui, { title: 'Check the SCORM packages in a folder', properties: ['openDirectory'] })
    if (r.canceled) return null
    const results = await staticRows(batchFiles([r.filePaths[0]]), { jobs: 2 })
    batchPaths = new Set(results.map(x => x.row.path))
    const rows = results.map(x => x.row)
    return { folder: basename(r.filePaths[0]), rows, summary: batchSummary(rows) }
  },
  'open-batch-row': ({ path }) => {
    if (!batchPaths.has(path)) throw new Error('Check the folder again to open its packages.')
    return loadPackage(path)
  },
  state: () => ({ pkg: pkgInfo(), runs: [...runs.values()].map(summary), running: active ? { running: active.kind, label: active.label } : null, web: web ? { url: web.url } : null, liveWatchers: live.watchers }),
  boot: ({ item }) => { const res = pkg?.analysis.manifest?.items[item]?.res; return res?.path ? bootFor(res.path) : null },
  launch: o => launchItem(o),
  // The normalised options for the current controls, and the CLI line that repeats the launch.
  options: ({ item, ...o }) => { const options = normaliseOptions({ ...o, files: o.files ?? pkg?.overrides }); return { options, command: cliCommand(options, { zip: pkg?.name, item }), summary: optionsSummary(options) } },
  reference: async o => {
    const u = new URL(o.url)
    if (!/^https?:$/.test(u.protocol)) throw new Error('A reference is a web address (http or https).')
    await begin({ kind: 'reference', label: `Reference · ${u.host}${u.pathname.length > 1 ? u.pathname.slice(0, 40) : ''}`, url: u.href, launch: { url: u.href }, partition: 'persist:reference', caught: o.caught !== false, auto: +o.auto || 0 })
    return true
  },
  // Overrides (the Files tab). Paths are checked here, whatever the interface: no traversal, nothing outside the package.
  files: () => {
    if (!pkg) return []
    return [...new Set([...pkg.files.keys(), ...Object.keys(pkg.overrides)])].sort().map(path => { const buf = override(path) ? entryBuffer(override(path)) : pkg.files.get(path)
      return { path, size: buf.length, text: isText(buf), overridden: !!override(path) } })
  },
  file: ({ path }) => {
    const orig = ownFile(path), ov = override(path), now = ov ? entryBuffer(ov) : orig
    if (!now) throw new Error(`${path} isn’t in the package.`)
    const text = isText(now), big = now.length > 1024 ** 2
    return { path, size: now.length, text, tooBig: text && big, overridden: !!ov, content: text && !big ? now.toString('utf8') : null, crlf: text && now.includes('\r\n'),
      original: ov && orig && isText(orig) && orig.length <= 1024 ** 2 ? orig.toString('utf8') : null }
  },
  'override-set': ({ path, content, base64 }) => {
    if (!pkg) throw new Error('Open a package first.')
    if (!packagePath(path)) throw new Error(`That path isn’t inside the package: ${JSON.stringify(path)}`)
    const entry = normaliseOptions({ files: { [path]: base64 !== undefined ? { base64 } : { content } } }).files[path], orig = pkg.files.get(path)
    delete pkg.overrides[path]
    if (!(orig && entryBuffer(entry).equals(orig))) Object.defineProperty(pkg.overrides, path, { value: entry, enumerable: true, writable: true, configurable: true })   // the same as the original is not a change; defineProperty so a path called __proto__ is just a key
    return overrideList(pkg.files, pkg.overrides)
  },
  'override-revert': ({ path }) => {
    if (!pkg) throw new Error('Open a package first.')
    if (path === undefined) pkg.overrides = Object.create(null); else delete pkg.overrides[path]
    return overrideList(pkg.files, pkg.overrides)
  },
  'override-diff': ({ path }) => {
    const orig = ownFile(path), e = override(path)
    if (!e) throw new Error(`${path} hasn’t been changed.`)
    const now = entryBuffer(e)
    if (e.base64 !== undefined || (orig && !isText(orig))) return { binary: true, before: orig?.length ?? null, after: now.length }
    return { binary: false, diff: unified(orig?.toString('utf8') ?? '', now.toString('utf8')) || '(no differences)', added: !orig }
  },
  'experiment-presets': () => Object.keys(PRESETS),
  profiles: () => PROFILES,
  'experiment-start': o => experimentStart(o),
  'experiment-stop': async () => { if (experiment) experiment.stop = true; await finish(); return true },
  'cycle-start': o => cycleStart(o),
  'cycle-stop': async () => { if (experiment) experiment.stop = true; await finish(); return true },
  'discover-start': o => discoverStart(o),
  'discover-stop': async () => { if (experiment) experiment.stop = true; await finish(); return true },
  'drill-start': o => drillStart(o),
  'drill-stop': async () => { if (experiment) experiment.stop = true; await finish(); return true },
  stop: async () => { const r = await finish(); return r ? r.id : null },
  compare: ({ ref, run }) => {
    const a = runs.get(ref), b = runs.get(run)
    if (!a || !b) throw new Error('Choose two runs.')
    const cmp = compare(a.trace, b.trace)
    return { cmp, findings: sortFindings(compareFindings(cmp)) }
  },
  'open-run': async () => {
    const r = await dialog.showOpenDialog(ui, { title: 'Open a saved run', defaultPath: runsDir(), filters: [{ name: 'Package Lab run', extensions: ['json'] }], properties: ['openFile', 'multiSelections'] })
    return r.canceled ? [] : r.filePaths.map(readRun)
  },
  // Saved runs by name, newest first, for web clients (which can't use the file dialog).
  'saved-runs': () => readdirSync(runsDir()).filter(f => f.endsWith('.json')).map(f => { const s = statSync(join(runsDir(), f)); return { file: f, size: s.size, mtime: s.mtimeMs } })
    .sort((a, b) => b.mtime - a.mtime).slice(0, 500),
  'load-run': ({ file }) => {
    const name = basename(String(file ?? ''))
    if (!name.endsWith('.json') || !existsSync(join(runsDir(), name))) throw new Error('No such saved run.')
    return [readRun(join(runsDir(), name))]
  },
  // A script's source from a run, by address; or by package path (the Execution tab): the script as the run recorded it,
  // or for a page, the file the run was served (a changed file from its options, else the open package's, if it is that package).
  source: o => sourceOf(o),
  // The shared code view (P4.1): one file as written, formatted or from its source map, with the run's coverage and trace markers,
  // at a line. With no run, the open package's file (a changed file as changed). See src/codeview.js.
  // The package's own files (the text of a page, a script the run didn't record, a map file) are used only for a run of the open package, as `source` does.
  'code-view': async ({ run, path, line, col, mode, source }) => {
    path = String(path ?? '')
    const r = run === undefined || run === null ? null : runs.get(run), own = !r || (!!r.package && r.package === pkg?.name)
    let text = sourceOf({ run, path })
    if (!text && !r) text = packageText(path) ?? ''
    if (!text) return { path, empty: true, otherPackage: !own }
    return codeViewAsync({ text, path, line, col, mode, source, trace: r?.trace, readFile: own ? packageText : () => null })
  },
  // The Timeline tab (P4.2): one run's lanes in the window asked for (from, to in ms; default the whole run). See src/timeline.js.
  timeline: ({ run, from, to }) => {
    const r = runs.get(+run); if (!r) throw new Error('Choose a run.')
    const win = {}
    for (const [k, v] of [['from', from], ['to', to]]) if (v != null) { win[k] = Number(v); if (!Number.isFinite(win[k])) throw new Error('The window needs numbers of milliseconds.') }
    return timelineView(r.trace, r.milestones ?? undefined, win)
  },
  'live-input': e => live.input(e),
  // The desktop UI's Live view counts as one watcher while it is open (E4.1); frames go out as the 'live' channel.
  'live-watch': ({ on }) => { live.setUi(!!on); return live.watchers },
  // The element under (x, y), 0–1 across the run window, as the probe describes it ({ sel, text, role }), or null. x and y come from the UI: clamped to numbers before they are put in the expression.
  'live-hit': async ({ x, y }) => {
    const w = live.target(), c = n => Math.min(1, Math.max(0, +n || 0))
    const r = w ? await w.webContents.executeJavaScript(HIT(c(x), c(y))).catch(() => null) : null
    return r && typeof r.sel === 'string' ? { sel: r.sel.slice(0, 300), text: String(r.text ?? '').slice(0, 60), role: String(r.role ?? '').slice(0, 40) } : null
  },
  // Macros: Record clicks starts keeping live-input events; Save macro stops and returns { events, viewport } (the window size at the first event). 'macro-from-run' returns the clicks and keys the probe saw in a run's content frames, with the run window's size.
  'macro-record': ({ on = true }) => { macro.recording = !!on; if (macro.recording) { macro.events = []; macro.text = 0; macro.viewport = null } return macro.recording },
  'macro-save': () => { macro.recording = false; return { events: normaliseOptions({ macro: macro.events }).macro, viewport: (() => { try { return macroSize(macro.viewport) } catch { return null } })() } },
  // The macro editor (E4.2). macro-edit: one edit of a list ({ events, viewport, op, … } as macros.js edit), with the table's rows and the step ids a wait can name.
  'macro-edit': ({ events = [], viewport = null, ...o }) => { const e = editMacro(events, o), v = macroSize(viewport); return { events: e, rows: macroRows(e, v), steps: STEPS.map(x => x[0]) } },
  // Plays events[from, to) into the run that is running. One part at a time (the launch's own macro counts).
  'macro-play': ({ events = [], from = 0, to }) => {
    if (!active) throw new Error('Launch first: a macro plays into a running course.')
    if (active.playing) throw new Error('A macro is already playing. Wait for it to finish.')
    if (!Number.isInteger(from) || (to != null && !Number.isInteger(to))) throw new Error('from and to need to be whole step numbers, counted from 0.')
    const list = normaliseOptions({ macro: events }).macro, f = Math.max(0, from), t = Math.min(list.length, to ?? list.length)
    if (f >= t) throw new Error('Choose a step to play.')
    active.playing = true   // set now: the handler returns before playMacro has started
    playMacro(active, list, f, t).catch(e => emit('macro', { state: 'error', message: `The macro stopped: ${e.message}` }))
    return true
  },
  // Named macros, kept per package in <data folder>/macros/<package id>/<name>.json (version 2 files).
  'macro-list': () => { const d = macrosDir(); return readdirSync(d).filter(f => f.endsWith('.json')).sort().flatMap(f => { try { const m = readMacro(JSON.parse(readFileSync(join(d, f), 'utf8'))); return [{ name: f.slice(0, -5), size: m.viewport, steps: m.events.length }] } catch { return [] } }) },
  'macro-load': ({ name }) => { const p = macroPath(name); if (!existsSync(p)) throw new Error(`There is no macro called ${name} for this package.`); return readMacro(JSON.parse(readFileSync(p, 'utf8'))) },
  'macro-store': ({ name, events = [], viewport = null }) => { const p = macroPath(name), m = readMacro(macroFile(events, viewport)); writeFileSync(p + '.tmp', JSON.stringify(macroFile(m.events, m.viewport))); renameSync(p + '.tmp', p); return { name, size: m.viewport, steps: m.events.length } },
  'macro-delete': ({ name }) => { const p = macroPath(name); if (!existsSync(p)) throw new Error(`There is no macro called ${name} for this package.`); rmSync(p); return true },
  // Import and Export: the web interface builds and reads the file in the browser (macro-file, macro-parse); the desktop app uses the dialogs (macro-export, macro-import).
  'macro-file': ({ events = [], viewport = null }) => { const m = readMacro(macroFile(events, viewport)); return macroFile(m.events, m.viewport) },
  'macro-parse': ({ text }) => { let j; try { j = JSON.parse(text) } catch { throw new Error('That file isn’t a macro: it isn’t JSON.') } return readMacro(j) },
  'macro-export': async ({ events = [], viewport = null }) => {
    const m = readMacro(macroFile(events, viewport)), r = await dialog.showSaveDialog(ui, { title: 'Export macro', defaultPath: join(app.getPath('documents'), `${(pkg?.name ?? 'macro').replace(/\.zip$/i, '')}-macro.json`), filters: [{ name: 'Package Lab macro', extensions: ['json'] }] })
    if (r.canceled || !r.filePath) return { cancelled: true }
    writeFileSync(r.filePath, JSON.stringify(macroFile(m.events, m.viewport), null, 2)); return { file: r.filePath }
  },
  'macro-import': async () => {
    const r = await dialog.showOpenDialog(ui, { title: 'Import macro', filters: [{ name: 'Package Lab macro', extensions: ['json'] }], properties: ['openFile'] })
    if (r.canceled || !r.filePaths[0]) return { cancelled: true }
    if (statSync(r.filePaths[0]).size > 5 * 1024 ** 2) throw new Error('That file is too big to be a macro (over 5 MB).')
    return { ...handlers['macro-parse']({ text: readFileSync(r.filePaths[0], 'utf8') }), file: basename(r.filePaths[0]) }
  },
  // The User Guide (src/ui/guide.html): its window, and the practice kit it builds into the data folder's practice/.
  'open-guide': ({ name, anchor } = {}) => { openGuide(name, anchor); return true },
  'practice-kit': ({ build } = {}) => {
    const dir = practiceDir(), have = existsSync(dir) ? readdirSync(dir) : []
    const files = build || !KIT.every(f => have.includes(f)) ? buildKit(dir) : KIT
    return { dir, files, built: !!build || files !== KIT }
  },
  'practice-open': ({ file }) => {   // one of the kit's packages, by name: the guide's “Open” on 08-forgets-its-place.zip
    if (!KIT.includes(file) || !file.endsWith('.zip')) throw new Error('That isn’t one of the practice packages.')
    handlers['practice-kit']()
    const info = loadPackage(join(practiceDir(), file))
    if (ui && !ui.isDestroyed()) { ui.show(); ui.focus() }
    return info
  },
  'practice-macro': ({ file }) => {   // one of the kit's macro files, loaded into the window's Macro segment
    if (!KIT.includes(file) || !file.endsWith('.macro.json')) throw new Error('That isn’t one of the practice macros.')
    handlers['practice-kit']()
    const m = handlers['macro-parse']({ text: readFileSync(join(practiceDir(), file), 'utf8') })
    emit('guide-macro', { ...m, file })
    return { steps: m.events.length }
  },
  'practice-folder': () => { handlers['practice-kit'](); return shell.openPath(practiceDir()) },
  'macro-from-run': ({ run }) => { const r = runs.get(+run); if (!r) throw new Error('Choose a run.'); return { events: macroFromTrace(r.trace), viewport: r.trace.window ?? null } },
}
Object.assign(handlers, {   // Settings › Command line (desktop only: web.js DESKTOP_ONLY)
  'cli-status': () => cliStatus(),
  'cli-install': () => cliInstall(), 'cli-update': () => cliInstall(),
  'cli-uninstall': () => cliUninstall(),
  'cli-keep': ({ keep }) => writeSettings(app.getPath('userData'), { keepCli: !!keep }),
})
for (const [name, fn] of Object.entries(handlers)) ipcMain.handle(name, (_e, arg) => fn(arg ?? {}))

// ---- The command line, installed from Settings (src/cli-install.js) ----
// A wrapper script runs the CLI inside this app: Mac in /usr/local/bin (an administrator prompt if the folder isn't the user's), else ~/.local/bin;
// Windows in WindowsApps, else the app folder's own package-lab.cmd on the user PATH. Only a file with the marker line is ever replaced or removed.
const cliWin = process.platform === 'win32', useReg = cliWin && !process.env.PACKAGE_LAB_CLI_DIR, cliExe = () => process.execPath, cliScript = () => join(app.getAppPath(), 'bin', 'package-lab.js')
const readText = p => { try { return readFileSync(p, 'utf8') } catch { return null } }
// Something is there, readable or not (a dangling symlink, a file we can't open): never a free slot, so never overwritten.
const taken = p => { try { lstatSync(p); return true } catch (e) { return e.code !== 'ENOENT' } }
const writable = d => { try { accessSync(d, constants.W_OK); return true } catch { return false } }
// Throws when the user PATH can't be read (userPathFrom): a caller that writes must never fall back to an empty one. A key listing says "no Path value" in any language.
const reg = args => { const r = spawnSync('reg', args, { encoding: 'utf8', windowsHide: true }); return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` } }
const winUserPath = () => { const q = reg(regQueryArgs); return userPathFrom(q, q.status === 0 ? null : reg(['query', REG_KEY])) }
const winSetPath = value => { execFileSync('reg', regAddArgs(value), { windowsHide: true, stdio: 'ignore' }); try { execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', BROADCAST_PS], { windowsHide: true, stdio: 'ignore', timeout: 20000 }) } catch { /* new windows read the registry anyway */ } }
// The folder on the user PATH whose package-lab.cmd is ours: { dir, info }, or null (also when the PATH can't be read: this only looks). value: a PATH already read.
const winPathEntry = value => {
  try { value ??= winUserPath() } catch { return null }
  for (const dir of value.split(';').filter(Boolean)) { const t = readText(join(dir, 'package-lab.cmd')), info = t && wrapperInfo('win32', t); if (info) return { dir, info } }
  return null
}

// Where the command is now: state none, this (runs this copy) or other; foreign is a package-lab of someone else's at a place Package Lab would use (left alone).
function cliStatus() {
  const settings = readSettings(app.getPath('userData')), slots = targets(process.platform, process.env, app.getPath('home')).map(path => ({ path, text: readText(path) }))
  const ours = slots.map(s => ({ ...s, info: s.text === null ? null : wrapperInfo(process.platform, s.text) })), hit = ours.find(s => s.info)
  const foreign = ours.find(s => !s.info && taken(s.path))?.path ?? null, base = { foreign, keep: settings.keepCli, declined: settings.cliDeclined, note: settings.cliNote, version: app.getVersion(), temporary: isTemporary(process.platform, cliExe(), process.env) }
  let found = hit && { path: hit.path, runs: hit.info.exe, viaPath: false }
  if (!found && useReg) { const e = winPathEntry(); if (e) found = { path: join(e.dir, 'package-lab.cmd'), runs: e.info.relative ? join(e.dir, 'Package Lab.exe') : e.info.exe, viaPath: true } }   // the folder's own wrapper says which exe it runs
  if (!found) return { ...base, state: 'none', text: statusText({ state: 'none', foreign }) }
  const state = sameApp(process.platform, found.runs, cliExe()) ? 'this' : 'other', s = { state, path: found.path, runs: found.runs, runsExists: existsSync(found.runs), foreign }
  return { ...base, ...s, viaPath: found.viaPath, needsAdmin: state === 'other' && process.platform === 'darwin' && !writable(dirname(found.path)), text: statusText(s) }
}

// Runs a shell line as administrator on the Mac (the system's password prompt). Rejects with cancelled: true if the user cancels it.
const asAdmin = cmd => new Promise((ok, no) => execFile('osascript', ['-e', `do shell script "${cmd.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}" with administrator privileges`], e => e ? no(Object.assign(e, { cancelled: /-128|User canceled/i.test(`${e.message}`) })) : ok()))
// Writes the wrapper to dest: through a temp file and a rename where the folder is the user's, else (Mac) with install(1) as administrator.
async function writeCommand(dest, text) {
  const dir = dirname(dest)
  let direct = true; try { mkdirSync(dir, { recursive: true }); accessSync(dir, constants.W_OK) } catch { direct = false }
  if (direct) { writeFileSync(dest + '.tmp', text, { mode: 0o755 }); renameSync(dest + '.tmp', dest); return false }
  if (cliWin) throw new Error(`Package Lab can’t write to ${dir}.`)
  const tmp = mkdtempSync(join(tmpdir(), 'package-lab-cli-')), file = join(tmp, 'package-lab')
  try { writeFileSync(file, text, { mode: 0o755 }); await asAdmin(`mkdir -p ${shQuote(dir)} && install -m 755 ${shQuote(file)} ${shQuote(dest)}`) } finally { rmSync(tmp, { recursive: true, force: true }) }
  return true
}
const ownFolderCmd = () => basename(cliExe()) === 'Package Lab.exe' && (() => { const t = readText(join(dirname(cliExe()), 'package-lab.cmd')); return !!t && !!wrapperInfo('win32', t) })()

// Install, or update to this copy. quiet: at launch (D8), so no dialog afterwards. Returns { path, ... } or { cancelled: true }.
async function cliInstall({ quiet = false } = {}) {
  if (isTemporary(process.platform, cliExe(), process.env)) throw new Error(temporaryMessage(process.platform))
  const st = cliStatus(), places = targets(process.platform, process.env, app.getPath('home')), text = wrapper(process.platform, cliExe(), cliScript())
  const free = places.find(p => !taken(p))
  let dest = st.viaPath ? null : st.path ?? free ?? null, viaPath = false, admin = false
  if (!dest && !useReg) throw new Error(`There is already a package-lab at ${st.foreign} that Package Lab didn’t install, so Package Lab leaves it alone. Remove it yourself, then install again.`)
  try { if (dest) admin = await writeCommand(dest, text) }
  catch (e) {
    if (e.cancelled && !quiet && places[1] && dest === places[0]) {   // the Mac's password prompt was cancelled: offer the user's own folder
      const { response } = await dialog.showMessageBox(ui ?? undefined, { message: 'Install the command in your own folder instead?', detail: `Without the administrator password, Package Lab can put it in ${dirname(places[1])}. You would then add that folder to your PATH yourself.`, buttons: ['Install There', 'Cancel'], defaultId: 0, cancelId: 1 })
      if (response !== 0) return { cancelled: true }
      dest = places[1]; admin = await writeCommand(dest, text)
    } else if (e.cancelled) return { cancelled: true }
    else if (useReg && !st.viaPath) dest = null   // WindowsApps wasn't writable (policy): the user PATH instead
    else throw e
  }
  if (useReg && !dest) {   // the app folder's own package-lab.cmd, put on the user PATH in place of any other copy's
    if (!ownFolderCmd()) throw new Error('Package Lab couldn’t write to WindowsApps, and this copy has no package-lab.cmd beside Package Lab.exe to put on the PATH. Use a copy from the downloaded zip.')
    const cur = winUserPath(), old = winPathEntry(cur)?.dir, mine = dirname(cliExe())   // throws if the PATH can't be read: nothing has been written yet
    winSetPath(pathWith(old ? pathWithout(cur, old) : cur, mine)); viaPath = true; dest = join(mine, 'package-lab.cmd')
  }
  writeSettings(app.getPath('userData'), { cliDeclined: '', cliNote: '' })
  const r = { path: dest, viaPath, admin, runs: cliExe(), replaced: st.state === 'other' ? st.runs : null, fallback: !viaPath && dest === places[1], reference: false }
  if (!quiet) { r.reference = await cliInstalledDialog(r) }
  return r
}
// After installing: where it went, what to try, and (Mac) completion. Resolves true when the user wants the command line reference.
async function cliInstalledDialog(r) {
  const mac = process.platform === 'darwin', where = r.viaPath ? `${dirname(r.path)} (the Package Lab folder), which is now on your PATH` : r.path
  const detail = [`The package-lab command is at ${where}, and runs this copy of Package Lab.`,
    r.viaPath ? 'Open a new PowerShell or Command Prompt window so it sees the changed PATH.' : mac ? 'Open a new Terminal window.' : 'Open a new PowerShell window.',
    r.fallback ? `${dirname(r.path)} isn’t on your PATH yet. In zsh, add it with:\n  echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zprofile\nthen open a new Terminal window. Package Lab doesn’t change your shell files.` : '',
    'Try:\n  package-lab doctor', mac ? 'Tab completion for zsh:\n  package-lab completion zsh' : ''].filter(Boolean).join('\n\n')
  const { response } = await dialog.showMessageBox(ui ?? undefined, { message: 'The command line is installed.', detail, buttons: ['OK', 'Command Line Reference'], defaultId: 0, cancelId: 0 })
  return response === 1
}
// Removes the command: only a file with the marker (the Windows PATH entry too: the file in the app folder stays).
async function cliUninstall() {
  const places = targets(process.platform, process.env, app.getPath('home')).filter(p => { const t = readText(p); return t !== null && wrapperInfo(process.platform, t) })
  for (const p of places) {
    if (writable(dirname(p))) unlinkSync(p)
    else if (process.platform === 'darwin') { try { await asAdmin(`rm -f ${shQuote(p)}`) } catch (e) { if (e.cancelled) return { cancelled: true }; throw e } }
    else throw new Error(`Package Lab can’t remove ${p}.`)
  }
  if (useReg) { const cur = winUserPath(), dir = winPathEntry(cur)?.dir; if (dir) winSetPath(pathWithout(cur, dir)) }
  return { removed: places }
}
// At launch (D8): a command that runs another copy follows this one, if Settings says so. On the Mac an update that needs the administrator password is asked about first.
async function keepCommand() {
  if (!app.isPackaged && !process.env.PACKAGE_LAB_CLI_DIR) return   // a source checkout's Electron never takes over the user's command
  const st = cliStatus()
  if (st.temporary) return
  const act = launchAction(st), version = app.getVersion()
  if (act === 'none') return
  if (act === 'ask') {
    const { response } = await dialog.showMessageBox(ui ?? undefined, { message: 'Point the package-lab command at this copy of Package Lab?', detail: `The command at ${st.path} runs another copy (${st.runs}). Updating it needs your administrator password.`, buttons: ['Update', 'Not Now'], defaultId: 0, cancelId: 1 })
    if (response !== 0) return void writeSettings(app.getPath('userData'), { cliDeclined: version })
  }
  try {
    const r = await cliInstall({ quiet: true })
    if (r.cancelled) return void writeSettings(app.getPath('userData'), { cliDeclined: version })
    // A toast may not show for an unsigned portable app on Windows, so Settings › Command line says it too (cliNote).
    const body = `The package-lab command now runs this copy of Package Lab (${cliExe()}). It ran ${r.replaced}. You can turn this off in Settings.`
    writeSettings(app.getPath('userData'), { cliNote: body }); new Notification({ title: 'Package Lab', body }).show()
  } catch (e) {   // don't ask or fail silently again every launch: Settings shows why
    console.error(e); writeSettings(app.getPath('userData'), { cliDeclined: version, cliNote: `Couldn’t point the package-lab command at this copy: ${e.message}` })
  }
}

const practiceDir = () => join(app.getPath('userData'), 'practice')

// The User Guide's window: one, reused; name and anchor go to the chapter and heading asked for.
function openGuide(name, anchor) {
  if (guideWin && !guideWin.isDestroyed()) {
    if (name) guideWin.webContents.send('guide-go', { name, anchor })
    guideWin.show(); guideWin.focus(); return
  }
  guideWin = new BrowserWindow({ width: 1180, height: 880, minWidth: 520, minHeight: 400, title: 'Package Lab User Guide', ...WIN_ICON,
    webPreferences: { preload: join(import.meta.dirname, 'preload.cjs'), contextIsolation: true, sandbox: true } })
  guideWin.loadFile(join(import.meta.dirname, 'ui', 'guide.html'), name ? { hash: encodeURIComponent(name) + (anchor ? '#' + encodeURIComponent(anchor) : '') } : {})
  guideWin.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' } })
  guideWin.webContents.on('will-navigate', (e, url) => { if (url.split('#')[0] === guideWin.webContents.getURL().split('#')[0]) return; e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url) })
  guideWin.on('closed', () => { guideWin = null })
}

// ---- Start-up ----
let pendingOpen = argv.find(a => /\.zip$/i.test(a) && !a.startsWith('--')) ?? null
function openPath(p) {
  try { const info = loadPackage(p); if (ui) { ui.show(); ui.focus() } return info } catch (e) { if (ui) dialog.showErrorBox('Package Lab', `Couldn’t open ${basename(p)}: ${e.message}`); else console.error(e) }
}
// macOS hands files to the app this way (Finder's Open With, `open -a`, Alfred), before or after it's ready.
app.on('open-file', (e, p) => { e.preventDefault(); if (app.isReady() && (ui || web)) openPath(p); else pendingOpen = p })

// D7: one Package Lab shares one data folder. A second desktop window just brings the first forward (exit 0); `serve` is told why it can't run (exit 1).
const IN_USE = `Package Lab is already open, and only one copy can use its data folder at a time.
Either:
  • start the web interface from the app: File › Web Interface › Start (or the Package Lab icon in the menu bar / notification area), then run  package-lab serve --url  to print its address; or
  • quit Package Lab (Mac: Package Lab › Quit, ⌘Q. Windows: Package Lab › Exit, or right-click the notification-area icon › Quit) and run  package-lab serve  again.`
// A headless serve keeps the lock too, so the app (or another serve) opened beside it is caught. Opening the app then hands over to it (below).
if ((WINDOW || SERVE) && !app.requestSingleInstanceLock()) { if (SERVE) console.error(IN_USE); app.exit(SERVE ? 1 : 0) }
app.on('second-instance', (_e, args) => {
  if (args.some(a => /^--(serve|run)(=|$)/.test(a))) return   // `package-lab serve` beside us prints IN_USE and exits: no window for that
  const zip = args.find(a => /\.zip$/i.test(a) && !a.startsWith('--'))
  if (!WINDOW) {   // headless serve, and the app is opened: this process becomes the desktop app, with the web interface still running
    WINDOW = true; SHOW_RUNS = true; app.dock?.show()
    if (zip) pendingOpen = zip
    buildMenu(); buildTray(); createWindow(); return
  }
  if (!ui) createWindow()
  if (zip) openPath(zip)
  if (ui.isMinimized()) ui.restore()
  ui.show(); ui.focus()
})

// The system accent colour as #rrggbb ('' where the platform has none). The window asks for it, and hears when it changes.
const accent = () => { try { const c = systemPreferences.getAccentColor(); return /^[0-9a-f]{6}/i.test(c) ? '#' + c.slice(0, 6) : '' } catch { return '' } }
ipcMain.handle('accent', accent)
if (process.platform === 'darwin') systemPreferences.on('accent-color-changed', () => { if (ui && !ui.isDestroyed()) ui.webContents.send('accent', accent()) })
// Appearance (E3.4): the window follows the setting through nativeTheme.themeSource (PACKAGE_LAB_THEME, for the screenshots, wins). That would also
// change what a course in a run window sees, so while the setting isn't 'system' the run windows are told the real system appearance.
// ponytail: off macOS the system appearance is read once at startup, so a change while the app is open isn't followed (use nativeTheme 'updated' if it matters).
const osDark0 = nativeTheme.shouldUseDarkColors
const osDark = () => { try { return process.platform === 'darwin' ? systemPreferences.getUserDefault('AppleInterfaceStyle', 'string') === 'Dark' : osDark0 } catch { return osDark0 } }
const courseDark = () => nativeTheme.themeSource === 'system' ? undefined : osDark()
const syncCourseTheme = () => { if (active) for (const r of [active.rec, ...active.extra]) r.setDark(courseDark()) }
function applyTheme() {
  nativeTheme.themeSource = ['light', 'dark'].includes(process.env.PACKAGE_LAB_THEME) ? process.env.PACKAGE_LAB_THEME : readSettings(app.getPath('userData')).theme
  syncCourseTheme()
}
if (process.platform === 'darwin') systemPreferences.subscribeNotification('AppleInterfaceThemeChangedNotification', () => setTimeout(syncCourseTheme, 200))
// macOS only: the toolbar is the title bar (E2.1), with the traffic lights inset and the sidebar's translucency showing the desktop.
const MAC_WINDOW = process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 14 }, vibrancy: 'sidebar', visualEffectState: 'followWindow', backgroundColor: '#00000000' } : {}
let noticed = false   // the close notification, once a session
function createWindow() {
  ui = new BrowserWindow({ width: 1400, height: 900, title: 'Package Lab', ...MAC_WINDOW, ...WIN_ICON, webPreferences: { preload: join(import.meta.dirname, 'preload.cjs'), contextIsolation: true, sandbox: true } })
  ui.loadFile(join(import.meta.dirname, 'ui', 'index.html'))
  // Links in the docs panel open in the user's browser; the window never navigates away from the app page.
  ui.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' } })
  ui.webContents.on('will-navigate', (e, url) => { if (url === ui.webContents.getURL()) return; e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url) })
  ui.webContents.on('did-start-navigation', (_e, _url, _inPlace, isMainFrame) => { if (isMainFrame) live.setUi(false) })   // a reload sends no live-watch off
  ui.on('closed', () => {
    live.setUi(false); ui = null
    if (!web && process.platform !== 'darwin') app.quit()
    // Windows: the web interface keeps the app running in the notification area; say so once (the Mac keeps it in the Dock).
    else if (web && process.platform === 'win32' && !noticed) { noticed = true; const body = 'Package Lab is still running the web interface. Use its notification-area icon to open it or quit.'; new Notification({ title: 'Package Lab', body }).show(); tray?.displayBalloon({ title: 'Package Lab', content: body }) }   // the balloon, for when a toast doesn't show
  })
  ui.webContents.once('did-finish-load', () => { if (pendingOpen) { openPath(pendingOpen); pendingOpen = null } })
}

// Help › Check for Updates…: asks GitHub for the latest release only when chosen (nothing is checked on its own) and
// offers its download page. ponytail: tells you and links; no auto-update (needs a Windows installer, see developer guide).
const RELEASES = 'https://github.com/sylumer/package-lab/releases/latest'
const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false }
async function checkForUpdates() {
  const win = BrowserWindow.getFocusedWindow() ?? undefined, current = app.getVersion()
  try {
    const r = await net.fetch('https://api.github.com/repos/sylumer/package-lab/releases/latest', { headers: { accept: 'application/vnd.github+json' } })
    if (!r.ok) throw new Error(`GitHub answered ${r.status}.`)
    const latest = String((await r.json()).tag_name || '').replace(/^v/, '')
    if (!newer(latest, current)) return dialog.showMessageBox(win, { message: 'Package Lab is up to date.', detail: `You have version ${current}, the latest release.` })
    const { response } = await dialog.showMessageBox(win, { message: `Package Lab ${latest} is available.`, detail: `You have version ${current}.`, buttons: ['Open Download Page', 'Later'], defaultId: 0, cancelId: 1 })
    if (response === 0) shell.openExternal(RELEASES)
  } catch (e) { dialog.showMessageBox(win, { type: 'warning', message: 'Couldn’t check for updates.', detail: `${e.message}\n\nThe latest release is always at ${RELEASES}`, buttons: ['Open Releases Page', 'OK'], defaultId: 1 }).then(({ response }) => response === 0 && shell.openExternal(RELEASES)) }
}

// ---- The web interface, started and stopped from --serve, File › Web Interface, the status icon and Settings ----
const webOptions = () => { const s = readSettings(app.getPath('userData')); return { host: s.network ? '0.0.0.0' : '127.0.0.1', port: s.port } }
async function startWebInterface({ host, port }) {
  if (web) return web
  // ponytail: two quick Starts race to the same port and the second is told it is in use; a lock if that ever shows.
  const self = web = await startWeb({ host, port, uiDir: join(import.meta.dirname, 'ui'), dataDir: app.getPath('userData'), handlers, accept: role => { if (role === 'compare') { if (!pkg) throw new Error('Open a package first, then choose the one to compare it with.'); if (active || experiment) throw new Error('Stop the run first.') } },
    upload: (name, buf, role) => role === 'compare' ? comparePackageData(name, buf) : loadPackageData(name, buf),
    download: o => { const { zip, file, summary } = buildExport(o); if (!zip) throw new Error('Nothing to change: no autofix found anything to correct, and no file has been changed.'); return { name: file, buf: zip, summary } },
    onLive: n => { if (web !== self) return; live.watchers += n - live.web; live.web = n; live.restart() } })   // a closed server's late disconnects don't count
  webOpts = { host, port }
  webChanged()
  return web
}
async function stopWebInterface() {
  const w = web
  if (!w) return
  web = null; webOpts = null
  await w.close()
  live.watchers -= live.web; live.web = 0; live.restart()
  webChanged()
}
const restartWebInterface = async () => { await stopWebInterface(); await startWebInterface(webOptions()) }
// The interfaces and menus follow the state: the toolbar's indicator hears 'web' (the run state's own channel is for runs).
function webChanged() { emit('web', web && { url: web.url }); if (WINDOW) { buildMenu(); refreshTray() } }
const webError = (e, port) => e.code === 'EADDRINUSE' ? `Port ${port} is already in use, so the web interface is off. Choose another port in Settings.` : `The web interface couldn’t start: ${e.message}`
function showSettings() {
  if (!ui) createWindow()
  ui.show(); ui.focus()
  const go = () => ui.webContents.send('menu', { action: 'settings' })
  ui.webContents.getURL() && !ui.webContents.isLoading() ? go() : ui.webContents.once('did-finish-load', go)
}
// Start from a menu or at launch: a failure is a dialog that names the port and can open Settings.
async function webStart() {
  const o = webOptions()
  try { await startWebInterface(o) } catch (e) {
    const busy = e.code === 'EADDRINUSE'
    const { response } = await dialog.showMessageBox(ui ?? undefined, { type: 'error', message: busy ? `Port ${o.port} is already in use.` : 'The web interface couldn’t start.', detail: busy ? 'Another program is using it. Choose another port in Settings, then start the web interface again.' : e.message,
      buttons: busy ? ['Open Settings', 'Cancel'] : ['OK'], defaultId: 0, cancelId: busy ? 1 : 0 })
    if (busy && response === 0) showSettings()
  }
}
const webStop = () => stopWebInterface()
const webCopy = () => { if (web) clipboard.writeText(web.url) }
async function webReset() {
  const { response } = await dialog.showMessageBox(ui ?? undefined, { type: 'warning', message: 'Reset the web interface’s address?', buttons: ['Reset Address', 'Cancel'], defaultId: 1, cancelId: 1,
    detail: 'This makes a new address. Every browser that is signed in, and every saved or shared address, stops working. The web interface restarts.' })
  if (response !== 0) return
  resetToken(app.getPath('userData'))
  if (web) try { await restartWebInterface() } catch (e) { dialog.showErrorBox('Package Lab', webError(e, webOpts?.port ?? webOptions().port)) }
}
const webItems = () => web ? [{ label: 'Stop', click: webStop }, { label: 'Copy Address', click: webCopy }, { label: 'Open in Browser', click: () => shell.openExternal(web.url) }, { label: 'Reset Address…', click: webReset }] : [{ label: 'Start', click: webStart }]

// The status icon (D6). Windows: the app icon, in colour when the web interface is on and grey when off. Mac: a flask, outlined when off and filled when on, as a
// template image so the menu bar tints it. globalThis.__plTray is for the UI test, which can't see a status icon.
const TRAY = process.platform === 'darwin' ? { on: 'trayMacOnTemplate.png', off: 'trayMacOffTemplate.png' } : { on: 'trayWinOn.png', off: 'trayWinOff.png' }
function showWindow() { if (!ui) createWindow(); if (ui.isMinimized()) ui.restore(); ui.show(); ui.focus() }
function buildTray() {
  tray = new Tray(nativeImage.createEmpty())
  if (process.platform === 'win32') tray.on('click', showWindow)   // the Mac shows the menu on a click; Windows on a right click
  refreshTray()
}
function refreshTray() {
  if (!tray) return
  const img = nativeImage.createFromPath(join(import.meta.dirname, '..', 'build', TRAY[web ? 'on' : 'off']))
  const menu = Menu.buildFromTemplate([{ label: 'Open Package Lab', click: showWindow }, web ? { label: 'Stop Web Interface', click: webStop } : { label: 'Start Web Interface', click: webStart },
    ...(web ? [{ label: 'Copy Address', click: webCopy }] : []), { type: 'separator' }, { label: 'Quit', click: () => app.quit() }])
  if (process.platform === 'darwin') img.setTemplateImage(true)
  tray.setImage(img); tray.setContextMenu(menu); tray.setToolTip(web ? `Web interface on: ${web.url}` : 'Web interface off')
  globalThis.__plTray = { icon: web ? 'on' : 'off', tooltip: web ? `Web interface on: ${web.url}` : 'Web interface off', menu, size: img.getSize() }
}

function buildMenu() {
  const send = action => () => { if (ui && !ui.isDestroyed()) ui.webContents.send('menu', { action }) }
  const item = (label, accelerator, action) => ({ label, accelerator, click: send(action) })
  const docs = (label, name, accelerator) => ({ label, accelerator, click: () => { if (ui && !ui.isDestroyed()) ui.webContents.send('menu', { action: 'docs', name }) } })
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: app.name, submenu: [
      { role: 'about' }, { type: 'separator' }, item('Settings…', 'CmdOrCtrl+,', 'settings'), { type: 'separator' },
      ...(process.platform === 'darwin' ? [{ role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }] : []), { role: 'quit' } ] },
    { label: 'File', submenu: [
      item('Open Package…', 'CmdOrCtrl+O', 'open'),
      { role: 'recentDocuments', submenu: [{ role: 'clearRecentDocuments' }] },
      item('Compare Packages…', undefined, 'compare-pkg'), item('Check a Folder…', undefined, 'check-folder'), item('Open Saved Run…', undefined, 'open-run'), item('Record a Working Copy…', undefined, 'ref'),
      { type: 'separator' }, item('Export Corrected Package…', 'CmdOrCtrl+E', 'export'),
      { type: 'separator' }, { label: 'Web Interface', submenu: webItems() },
      { type: 'separator' }, { role: 'close' } ] },
    { role: 'editMenu' },
    { label: 'View', submenu: [   // viewMenu's reload would take ⌘R from Run, and its DevTools ⌥⌘I from Show Inspector
      item('Show Inspector', 'Alt+CmdOrCtrl+I', 'inspector'), { type: 'separator' },
      { role: 'reload', accelerator: 'Shift+CmdOrCtrl+Alt+R' }, { role: 'forceReload' }, { role: 'toggleDevTools', accelerator: 'Shift+CmdOrCtrl+Alt+I' }, { type: 'separator' },
      { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' } ] },
    { label: 'Run', submenu: [
      item('Run', 'CmdOrCtrl+R', 'launch'), item('Stop', 'CmdOrCtrl+.', 'stop'), item('Record Macro', 'Alt+CmdOrCtrl+R', 'record'),
      item('Test Saving', 'Shift+CmdOrCtrl+R', 'cycle') ] },
    { role: 'windowMenu' },
    { role: 'help', submenu: [
      { label: 'User Guide', accelerator: 'Shift+CmdOrCtrl+G', click: () => openGuide() }, { type: 'separator' },
      docs('Show Help', 'README.md', 'Shift+CmdOrCtrl+H'), docs('Help Topics', 'help.md'), docs('Recipes', 'recipes.md'), docs('Findings', 'findings.md'),
      { type: 'separator' }, { label: 'Check for Updates…', click: () => checkForUpdates() },
      { label: 'Show Data Folder', click: () => shell.openPath(app.getPath('userData')) } ] },
  ]))
}

app.whenReady().then(async () => {
  if (WINDOW) buildMenu()
  app.setAboutPanelOptions({ applicationName: 'Package Lab', applicationVersion: app.getVersion(), version: '', website: 'https://packagelab.thoughtasylum.com',
    copyright: 'Copyright © 2026 Stephen Millard. Free software under the GNU AGPL v3.0, with additional attribution terms (LINEAGE-AND-ATTRIBUTION.md). No warranty. Source: https://github.com/sylumer/package-lab' })
  applyTheme()   // the setting, or PACKAGE_LAB_THEME (the screenshots, scripts/screenshots.js)
  const lab = session.fromPartition('lab')
  lab.protocol.handle('lab', serve)
  // The content sees https://lms.lab.invalid/ and https://cdn.content.invalid/ (WEBKIT_ORIGINS); they are served as lab://run and lab://content. Any other
  // https address goes to the network. Both are answered here when a response of the run matches (the Fetch domain never sees these requests).
  lab.protocol.handle('https', req => {
    const u = new URL(req.url), to = u.origin === WEBKIT_ORIGINS.lms ? 'lab://run' : u.origin === WEBKIT_ORIGINS.content ? 'lab://content' : null
    const hit = answerFor(answers.responses, toLab(req.url), req.method), entry = hit && { method: req.method, url: toLab(req.url), index: hit.index }
    if (hit) try {
      const a = buildAnswer(hit.response)
      answers.log.push(entry)
      return new Response([101, 204, 205, 304].includes(a.status) ? null : Buffer.from(a.body, 'base64'), { status: a.status, headers: a.headers.map(h => [h.name, h.value]) })
    } catch (e) { answers.log.push({ ...entry, failed: String(e?.message ?? e).slice(0, 200), match: hit.response.match }) }   // the request goes on to the server, as unanswered
    return to ? serve(req, to + u.pathname + u.search) : net.fetch(req, { bypassCustomProtocolHandlers: true })
  })
  if (!WINDOW) app.dock?.hide()
  if (JOB) return headless(JOB).catch(e => { console.error(e); app.exit(1) })
  if (SERVE) {
    const port = flagValue('serve', '') === '0' ? 0 : +flagValue('serve', '') || readSettings(app.getPath('userData')).port
    await startWebInterface({ host: flagValue('host', '127.0.0.1'), port })
    console.log(`Package Lab web interface: ${web.url}`)
  }
  if (WINDOW) { buildTray(); createWindow(); keepCommand() }
  else if (pendingOpen) { openPath(pendingOpen); pendingOpen = null }
  if (WINDOW && !SERVE && readSettings(app.getPath('userData')).autoStart) webStart()   // D5: a failure is a dialog (port in use), never silent
})
// On macOS the app stays open with no window (like other Mac apps); the Dock icon brings the window back.
app.on('window-all-closed', () => { if (!web && !JOB && process.platform !== 'darwin') app.quit() })
app.on('activate', () => { if (WINDOW && !ui && app.isReady()) createWindow() })

// ---- Headless runs (bin/package-lab.js run) ----
// The job file: { zip, item, options (see options.js), resumeFrom, close (leave like a learner at the end: the cycle's first run), macroSize ({ width, height } the macro was recorded at), out, live (folder) }. Writes
// the run to out in the saved-run format. With live: frames to live/frame.jpg, progress to live/status.json, and
// input (and { type: 'stop' }) read from live/input/*.json.
async function headless(jobFile) {
  const job = JSON.parse(readFileSync(jobFile, 'utf8'))
  const status = s => { if (job.live) try { writeFileSync(join(job.live, 'status.json'), JSON.stringify({ ...s, t: Date.now() })) } catch { /* folder gone */ } }
  loadPackage(job.zip)
  const m = pkg.analysis.manifest
  if (!m) throw new Error('The package has no readable imsmanifest.xml, so there is nothing to launch.')
  let item = job.item ?? m.items.findIndex(i => i.type === 'sco' && i.res)
  if (item < 0) item = m.items.findIndex(i => i.res)
  const cmi = job.resumeFrom ? JSON.parse(readFileSync(job.resumeFrom, 'utf8')).trace?.cmi ?? null : null
  if (job.live) { mkdirSync(join(job.live, 'input'), { recursive: true }); live.dir = job.live }
  status({ state: 'starting' })
  const options = normaliseOptions(job.options)
  await launchItem({ ...options, resume: options.resume || !!cmi, item, cmi, leave: !!job.close, macroSize: job.macroSize ?? null })
  const until = Date.now() + options.wait * 1000
  let stop = false
  while (!stop && Date.now() < until && active) {
    await new Promise(r => setTimeout(r, 200))
    if (!job.live) continue
    for (const f of readdirSync(join(job.live, 'input')).filter(f => f.endsWith('.json')).sort()) {
      const p = join(job.live, 'input', f)
      let e
      try { e = JSON.parse(readFileSync(p, 'utf8')) } catch { continue } // half-written: next time round
      try { unlinkSync(p) } catch { /* already gone */ }
      if (e?.type === 'stop') stop = true; else live.input(e)
    }
    const t = active?.rec.trace
    if (t) status({ state: 'running', until, api: t.probe.filter(p => p.type === 'api').length, requests: t.requests.length, errors: t.exceptions.length })
  }
  status({ state: 'analysing' })
  const r = await finish()
  writeFileSync(job.out + '.tmp', JSON.stringify(savedRun(r)))
  renameSync(job.out + '.tmp', job.out)
  status({ state: 'done' })
  try { rmSync(app.getPath('userData'), { recursive: true, force: true }) } catch { /* temp profile */ }
  app.exit(0)
}
