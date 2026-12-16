// SPDX-License-Identifier: AGPL-3.0-only. Copyright (C) 2026 Stephen Millard. Additional terms apply: see LINEAGE-AND-ATTRIBUTION.md.
// Installing the command line from the app (Settings › Command line): the wrapper that runs the CLI inside the app, where it goes,
// reading an installed wrapper back, and the Windows PATH helpers. Pure: platform, paths and environment come in as arguments,
// so the Mac can test the Windows answers (like src/platform.js). The file work is in src/main.js.
import { posix, win32 } from 'node:path'

// The second line of every wrapper. Uninstall and update touch only a file that has it.
export const MARKER = 'Installed by Package Lab'
const pathFor = platform => platform === 'win32' ? win32 : posix
const NOTE = what => `${MARKER}. Runs the command line inside the ${what} below; reinstall from Package Lab if the ${what} moves.`

// ---- The wrappers ----
// Mac (sh): single quotes keep spaces, $ and backticks literal; an apostrophe is closed out and escaped ('\'').
export const shQuote = s => `'${s.replace(/'/g, `'\\''`)}'`
export const macWrapper = (exe, script) => `#!/bin/sh\n# ${NOTE('app')}\nELECTRON_RUN_AS_NODE=1 exec ${shQuote(exe)} ${shQuote(script)} "$@"\n`

// Windows (.cmd, CRLF): inside double quotes & and ^ are literal; only % needs doubling (the batch parser expands it). A path can't hold a quote.
export const cmdQuote = s => `"${s.replace(/%/g, '%%')}"`
// cmd reads a batch file in the OEM code page, so a path with é or CJK would break: switch to UTF-8 (65001) for the run, and put the old page back after (the for /f
// reads "Active code page: 437"; a localised label still ends in the number). The file is written as UTF-8 (src/main.js). Line 2 stays the marker.
const winText = (exe, script) => ['@echo off', `rem ${NOTE('folder')}`, 'setlocal', 'set "PL_CP="', 'for /f "tokens=2 delims=:." %%a in (\'chcp\') do set "PL_CP=%%a"', '@chcp 65001 >nul', 'set ELECTRON_RUN_AS_NODE=1',
  `${exe} ${script} %*`, 'set PL_RC=%ERRORLEVEL%', 'if defined PL_CP @chcp %PL_CP% >nul', 'exit /b %PL_RC%', ''].join('\r\n')
export const winWrapper = (exe, script) => winText(cmdQuote(exe), cmdQuote(script))
// The one in the zip, beside Package Lab.exe: relative to itself, so it works from the unzipped folder with no install.
export const winRelativeWrapper = () => winText('"%~dp0Package Lab.exe"', '"%~dp0resources\\app\\bin\\package-lab.js"')
export const wrapper = (platform, exe, script) => platform === 'win32' ? winWrapper(exe, script) : macWrapper(exe, script)

// The words of a shell line made of 'quoted' pieces and \' (what shQuote writes), or the plain words around them.
function shWords(s) {
  const out = []; let cur = null
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "'") { const j = s.indexOf("'", i + 1); if (j < 0) return null; cur = (cur ?? '') + s.slice(i + 1, j); i = j }
    else if (s[i] === '\\' && s[i + 1] === "'") { cur = (cur ?? '') + "'"; i++ }
    else if (s[i] === ' ') { if (cur !== null) out.push(cur); cur = null }
    else cur = (cur ?? '') + s[i]
  }
  if (cur !== null) out.push(cur)
  return out
}
// What an installed wrapper runs: { exe, script }, with relative true (and no paths) for the one in the zip; null if the text isn't one of ours.
export function wrapperInfo(platform, text) {
  const lines = String(text).split(/\r?\n/)
  if (!lines[1]?.includes(MARKER)) return null
  if (platform === 'win32') {
    const m = /^"([^"]*)" "([^"]*)" %\*$/.exec(lines.find(l => l.startsWith('"')) ?? '')
    if (!m) return null
    return m[1].startsWith('%~dp0') ? { exe: null, script: null, relative: true } : { exe: m[1].replace(/%%/g, '%'), script: m[2].replace(/%%/g, '%'), relative: false }
  }
  const w = shWords((lines.find(l => l.startsWith('ELECTRON_RUN_AS_NODE=1 exec ')) ?? '').slice(28))
  return w?.length >= 3 ? { exe: w[0], script: w[1], relative: false } : null   // the third word is "$@"
}
// The same program? (Windows paths differ in case and in / against \.)
export const sameApp = (platform, a, b) => !!a && !!b && (platform === 'win32' ? win32.normalize(a).toLowerCase() === win32.normalize(b).toLowerCase() : a === b)

// ---- Where it goes ----
export const commandName = platform => platform === 'win32' ? 'package-lab.cmd' : 'package-lab'
// The places to put it, in order: Mac /usr/local/bin (an administrator password, if the folder isn't the user's), then ~/.local/bin (not on the
// default PATH: the app says how to add it); Windows: WindowsApps, which is on every user's PATH (the fallback is the user PATH: see pathWith).
// PACKAGE_LAB_CLI_DIR replaces them with one folder: for tests only.
export function targets(platform, env, home) {
  const p = pathFor(platform), name = commandName(platform)
  if (env.PACKAGE_LAB_CLI_DIR) return [p.join(env.PACKAGE_LAB_CLI_DIR, name)]
  if (platform === 'win32') return [p.join(env.LOCALAPPDATA || p.join(home, 'AppData', 'Local'), 'Microsoft', 'WindowsApps', name)]
  return [p.join('/usr/local/bin', name), p.join(home, '.local', 'bin', name)]
}

// A copy that won't stay where it is: a quarantined Mac app opened from Downloads runs from an AppTranslocation folder; a Windows exe run from a
// zip opened in Explorer (or 7-Zip) runs from the temp folder.
export function isTemporary(platform, exe, env) {
  if (platform !== 'win32') return exe.includes('/AppTranslocation/')
  const p = win32.normalize(exe).toLowerCase(), under = d => !!d && p.startsWith(win32.normalize(d).toLowerCase().replace(/\\+$/, '') + '\\')
  return under(env.TEMP) || under(env.TMP) || /\\appdata\\local\\temp\\/.test(p)
}
export const temporaryMessage = platform => platform === 'win32'
  ? 'This copy of Package Lab is running from a temporary folder (a zip opened in Explorer, or the Temp folder), which Windows will clear. Unzip it to a permanent folder first, run Package Lab from there, and install the command line again.'
  : 'This copy of Package Lab is running from a temporary place macOS made because the app was opened from Downloads. Move Package Lab to your Applications folder, open it from there, and install the command line again.'

// The first `package-lab` command on the PATH, or null (exists says whether a file is there).
export function findOnPath(platform, env, exists) {
  const p = pathFor(platform), names = platform === 'win32' ? ['package-lab.cmd', 'package-lab.bat', 'package-lab.exe'] : ['package-lab']
  for (const dir of (env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : ':').filter(Boolean)) for (const n of names) if (exists(p.join(dir, n))) return p.join(dir, n)
  return null
}

// ---- Keeping it pointing at this copy (D8) ----
// At launch: 'update' (do it and say so), 'ask' (needs the administrator password, so ask first) or 'none'. state is none, this or other;
// declined is the version whose question was cancelled, so it isn't asked again.
export const launchAction = ({ state, keep, declined, version, needsAdmin }) => state !== 'other' || !keep ? 'none' : !needsAdmin ? 'update' : declined === version ? 'none' : 'ask'

// What Settings says. s: { state, path, runs, runsExists, foreign }
export function statusText(s) {
  const other = s.foreign ? ` A different package-lab at ${s.foreign} was left alone.` : ''
  return s.state === 'none' ? `Not installed.${other}` : s.state === 'this' ? `Installed at ${s.path}, runs this copy.` : `Installed at ${s.path}, runs another copy (${s.runs}${s.runsExists ? '' : ', which is gone'}).`
}

// ---- The Windows user PATH (HKCU\Environment) ----
// Read with `reg query` (which keeps %VARIABLES% unexpanded, unlike [Environment]::GetEnvironmentVariable), written with `reg add` as
// REG_EXPAND_SZ, then announced to running programs with the PowerShell below. Never setx: it cuts a long PATH at 1024 characters.
export const REG_KEY = 'HKCU\\Environment'
export const regQueryArgs = ['query', REG_KEY, '/v', 'Path']
export const regAddArgs = value => ['add', REG_KEY, '/v', 'Path', '/t', 'REG_EXPAND_SZ', '/d', value, '/f']
// The value out of `reg query`'s text, or null when the text has no Path line.
export const parseRegQuery = out => /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*?)\s*$/im.exec(String(out))?.[1] ?? null
// The user PATH from what `reg query ... /v Path` did ({ status, out }, stdout and stderr together), and when it failed a listing of the whole key. '' only when
// the Path value is really absent (the key lists, without one; or the English "unable to find"): then adding to it loses nothing. Anything else throws, so
// a failed read is never taken for an empty PATH and written back over the user's entries.
export function userPathFrom(q, listing) {
  const v = parseRegQuery(q.out)
  if (q.status === 0 && v !== null) return v
  if (q.status !== 0 && (/unable to find/i.test(q.out) || (listing?.status === 0 && /HKEY_CURRENT_USER/i.test(listing.out) && parseRegQuery(listing.out) === null))) return ''
  throw new Error('Package Lab couldn’t read your user PATH, so it left the PATH alone and changed nothing.')
}
const same = (a, b) => a.replace(/\\+$/, '').toLowerCase() === b.replace(/\\+$/, '').toLowerCase()
export const pathEntries = value => value.split(';').filter(Boolean)
export const pathHas = (value, dir) => pathEntries(value).some(e => same(e, dir))
export const pathWith = (value, dir) => pathHas(value, dir) ? value : [...pathEntries(value), dir].join(';')
export const pathWithout = (value, dir) => pathEntries(value).filter(e => !same(e, dir)).join(';')
// Tells running programs (Explorer, new terminals) the environment changed: WM_SETTINGCHANGE to every window, with the time limit that stops a hung one holding it up.
export const BROADCAST_PS = `Add-Type -Namespace PL -Name Env -MemberDefinition '[DllImport("user32.dll", SetLastError=true, CharSet=CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr h, uint m, UIntPtr w, string l, uint f, uint t, out UIntPtr r);'; $r = [UIntPtr]::Zero; [void][PL.Env]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$r)`
