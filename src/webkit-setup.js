// SPDX-License-Identifier: AGPL-3.0-only. Copyright (C) 2026 Stephen Millard. Additional terms apply: see LINEAGE-AND-ATTRIBUTION.md.
// WebKit setup (W1): Playwright and its WebKit are not bundled with the app (about 300 MB), so they are downloaded into the
// data folder on request: <data>/webkit/playwright-core (the library, from the npm registry at the version this build pins,
// checked against its published sha512), <data>/webkit/browsers (Playwright's own installer puts WebKit there) and
// <data>/webkit/installed.json (what is installed). The app, the command line and the WebKit runner all read the same place.
// Node built-ins and the global fetch only. The pin is src/webkit-pin.json, written from package-lock.json by
// scripts/webkit-pin.js (the lock isn't reliably in the packaged app); test/test.js fails when they drift.
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync, rmSync, renameSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, dirname, sep } from 'node:path'
import { dataDir as platformDataDir } from './platform.js'

export const PIN = JSON.parse(readFileSync(new URL('./webkit-pin.json', import.meta.url), 'utf8'))
export const MAX_TAR = 400 * 1024 ** 2   // inflated bytes of the library (it is about 15 MB)
export const SIZE = '300 MB'   // what the explanation says (measured: 275–319 MB per WebKit revision)

// The data folder as the CLI finds it; the apps pass theirs through PACKAGE_LAB_DATA (main.js beginWebkit).
export const dataFolder = (env = process.env) => env.PACKAGE_LAB_DATA ?? platformDataDir(process.platform, env, homedir())
export const paths = data => { const dir = join(data, 'webkit'); return { dir, lib: join(dir, 'playwright-core'), browsers: join(dir, 'browsers'), record: join(dir, 'installed.json') } }

// A tar archive as a Map of name → Buffer, with the leading folder ("package/") removed. Files only: links, devices and the
// like are refused, as are absolute paths, "..", backslashes, drive letters and control characters (as src/zip.js's names are).
export function untar(buf) {
  const files = new Map()
  let p = 0, longName = null
  const text = (a, n) => buf.toString('utf8', a, a + n).replace(/\0.*$/s, '')
  while (p + 512 <= buf.length) {
    if (buf.subarray(p, p + 512).every(b => b === 0)) break   // the end: a block of zeros
    const type = String.fromCharCode(buf[p + 156] || 48), sizeField = buf.subarray(p + 124, p + 136)
    if (sizeField[0] & 0x80) throw new Error('A file in the archive is too big.')
    const size = parseInt(text(p + 124, 12).trim() || '0', 8)
    if (!Number.isInteger(size) || size < 0 || p + 512 + size > buf.length) throw new Error('The archive is damaged.')
    const body = buf.subarray(p + 512, p + 512 + size)
    let name = text(p, 100)
    if (/ustar/.test(text(p + 257, 6)) && text(p + 345, 155)) name = text(p + 345, 155) + '/' + name
    p += 512 + Math.ceil(size / 512) * 512
    if (type === 'g') continue   // a global header: nothing we use
    if (type === 'x') { const m = /(?:^|\n)\d+ path=([^\n]*)/.exec(body.toString('utf8')); longName = m?.[1] ?? null; continue }
    name = longName ?? name; longName = null
    if (type === '5') continue   // a folder: made by the files in it
    if (type !== '0') throw new Error(`The archive holds something that isn’t a plain file (${JSON.stringify(name)}), so it wasn’t used.`)
    const parts = name.split('/')
    if (!name || /^[/\\]|^[a-z]:|\\|[\x00-\x1f\x7f]/i.test(name) || parts.includes('..') || parts.length < 2 || parts[0] !== 'package') throw new Error(`The archive holds an unsafe path (${JSON.stringify(name)}), so it wasn’t used.`)
    files.set(parts.slice(1).join('/'), Buffer.from(body))
  }
  return files
}

// The package's tarball, downloaded and checked against the pinned integrity before anything is unpacked.
export async function download({ fetchFn = fetch, onProgress = () => {}, pin = PIN } = {}) {
  const res = await fetchFn(pin.tarball)
  if (!res.ok) throw new Error(`Couldn’t download Playwright ${pin.version} (${res.status} from the npm registry).`)
  const total = +res.headers?.get?.('content-length') || 0, chunks = []
  let got = 0
  for await (const c of res.body) { chunks.push(c); got += c.length; onProgress(`Downloading Playwright ${pin.version}… ${total ? Math.round(got * 100 / total) + '%' : (got / 1024 ** 2).toFixed(1) + ' MB'}`) }
  const buf = Buffer.concat(chunks)
  if ('sha512-' + createHash('sha512').update(buf).digest('base64') !== pin.integrity) throw new Error('What was downloaded doesn’t match Playwright’s published checksum, so it wasn’t used.')
  return buf
}

// Windows won't delete or rename a folder a running program holds open (a WebKit run, a virus scanner): say so plainly instead of EBUSY.
export const inUse = (e, what) => ['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(e?.code) ? new Error(`Windows says ${what} is in use (a WebKit run, or another program, has it open). Stop any WebKit run, close whatever has it open, and try again.`) : e
export function guarded(what, fn) { try { return fn() } catch (e) { throw inUse(e, what) } }

// Unpack the tarball into lib (replacing what was there).
export function unpack(tgz, lib) {
  const files = untar(gunzipSync(tgz, { maxOutputLength: MAX_TAR })), tmp = lib + '.new', root = resolve(tmp) + sep
  rmSync(tmp, { recursive: true, force: true })
  for (const [name, data] of files) {
    const to = resolve(tmp, name)
    if (!to.startsWith(root)) throw new Error(`The archive holds an unsafe path (${JSON.stringify(name)}), so it wasn’t used.`)
    mkdirSync(dirname(to), { recursive: true }); writeFileSync(to, data)
  }
  guarded('Playwright’s folder', () => { rmSync(lib, { recursive: true, force: true }); renameSync(tmp, lib) })
}

// Playwright's own installer for WebKit, run as Node (this binary is Electron in the app: ELECTRON_RUN_AS_NODE), with its
// browsers kept in the data folder. Its progress lines go to onProgress.
export function installBrowser({ data, onProgress = () => {}, node = process.execPath }) {
  const { lib, browsers } = paths(data)
  return new Promise((done, fail) => {
    const child = spawn(node, [join(lib, 'cli.js'), 'install', 'webkit'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      env: { ...process.env, NO_COLOR: '1', PLAYWRIGHT_BROWSERS_PATH: browsers, ...(process.versions.electron && { ELECTRON_RUN_AS_NODE: '1' }) } })
    let tail = ''
    // Lines without terminal colour codes, which Playwright sends even into a pipe.
    const take = d => { for (const l of String(d).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').split(/[\r\n]+/)) if (l.trim()) { onProgress(l.trim()); tail = (tail + '\n' + l.trim()).slice(-800) } }
    child.stdout.on('data', take); child.stderr.on('data', take)
    child.on('error', fail)
    child.on('exit', code => code === 0 ? done() : fail(new Error(`WebKit’s download failed (exit ${code}).${tail ? '\n' + tail.trim().split('\n').slice(-3).join('\n') : ''}`)))
  })
}

let busy = false
// Set up, or update to this build's pinned version: the library, then WebKit, then the record. Throws with a plain reason.
export async function install({ data, onProgress = () => {}, fetchFn, node } = {}) {
  if (busy) throw new Error('WebKit setup is already running.')
  busy = true
  try {
    const { dir, lib, record } = paths(data)
    mkdirSync(dir, { recursive: true }); rmSync(record, { force: true })   // not "installed" until it all worked
    unpack(await download({ fetchFn, onProgress }), lib)
    onProgress('Downloading WebKit (about ' + SIZE + ')…')
    await installBrowser({ data, onProgress, node })
    writeFileSync(record, JSON.stringify({ version: PIN.version, installed: new Date().toISOString() }, null, 1))
    return status(data)
  } finally { busy = false }
}

// What is installed: the version (null when nothing), the version this build pins, and whether an update is waiting.
export function status(data) {
  const { lib, record } = paths(data)
  let installed = null
  try { const r = JSON.parse(readFileSync(record, 'utf8')); if (typeof r.version === 'string' && existsSync(join(lib, 'package.json'))) installed = r.version } catch { /* not set up */ }
  return { installed, pinned: PIN.version, update: !!installed && installed !== PIN.version, busy, size: SIZE, folder: paths(data).dir }
}

// Take it all away (the library and WebKit): the space comes back.
export function remove(data) {
  if (busy) throw new Error('WebKit setup is running: wait for it to finish.')
  guarded('WebKit’s folder', () => rmSync(paths(data).dir, { recursive: true, force: true }))
  return status(data)
}

// What the desktop and web interface say when WebKit is chosen and isn't set up.
export const EXPLAIN = `A WebKit run opens the course in WebKit, Safari’s engine and the engine of every browser on an iPhone or iPad, so you can see what works in Chrome and fails there. It needs Playwright and its WebKit, a download of about ${SIZE} into Package Lab’s data folder (nothing else on this computer is touched, and Remove gets the space back). On Windows, Playwright’s WebKit is not a browser anyone ships: treat it as a rough guide to Safari’s behaviour, not a test of Safari.`
