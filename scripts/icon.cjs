// SPDX-License-Identifier: AGPL-3.0-only. Copyright (C) 2026 Stephen Millard. Additional terms apply: see LINEAGE-AND-ATTRIBUTION.md.
// Renders build/icon.svg to build/icon.png (1024 px) with Electron's own renderer: electron scripts/icon.cjs
// --tray: the status icons (D6), committed because the app and the tests need them to run from the source: the Windows ones are the app icon
// (colour for on, greys with a white flask for off, 16 and 32 px: trayWin*.png), the Mac ones a flask outline (off) or filled (on), black on clear as template
// images that macOS tints (18 and 36 px: trayMac*Template.png, @2x).
const { app, BrowserWindow, nativeImage } = require('electron')
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const ico = require('./ico.cjs')
app.dock?.hide()
app.whenReady().then(async () => {
  // --ico: only turn the existing icon.png into icon.ico (16, 32, 48 and 256 px), for the Windows build.
  if (process.argv.includes('--ico')) {
    const png = nativeImage.createFromPath(join(__dirname, '..', 'build', 'icon.png'))
    writeFileSync(join(__dirname, '..', 'build', 'icon.ico'), ico([16, 32, 48, 256].map(size => ({ size, data: png.resize({ width: size, height: size, quality: 'best' }).toPNG() }))))
    return app.exit(0)
  }
  const svg = readFileSync(join(__dirname, '..', 'build', 'icon.svg'), 'utf8')
  const w = new BrowserWindow({ width: 1024, height: 1024, show: false, transparent: true, frame: false, useContentSize: true, webPreferences: { offscreen: true } })
  w.webContents.setZoomFactor(1)
  // A 1024 px picture of an SVG, with CSS on its <svg>.
  const shot = async (markup, style = '') => {
    await w.loadURL('data:text/html,' + encodeURIComponent(`<html><body style="margin:0;background:transparent">${markup.replace('<svg ', `<svg width="1024" height="1024" style="${style}" `)}</body></html>`))
    await new Promise(r => setTimeout(r, 300))
    return w.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 })
  }
  if (process.argv.includes('--tray')) {
    // The flask of icon.svg alone, in the middle of a square.
    const flask = paint => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="180 200 664 664"><path d="M410 250h204v60h-30v170l170 270c22 36-4 84-46 84H316c-42 0-68-48-46-84l170-270V310h-30z" ${paint} stroke-linejoin="round"/></svg>`
    const out = (name, img, sizes) => sizes.forEach((size, i) => writeFileSync(join(__dirname, '..', 'build', i ? name.replace('.png', '@2x.png') : name), img.resize({ width: size, height: size, quality: 'best' }).toPNG()))
    out('trayWinOn.png', await shot(svg), [16, 32])
    // Off: the same icon in greys, the flask kept solid white so it stands out from the tile on light and dark taskbars.
    out('trayWinOff.png', await shot(svg.replace('#2f7de1', '#8a8a8a').replace('#1a4fa0', '#555').replace('#7fd1ff', '#bdbdbd').replace('opacity=".95"', '')), [16, 32])
    out('trayMacOffTemplate.png', await shot(flask('fill="none" stroke="#000" stroke-width="56"')), [18, 36])
    out('trayMacOnTemplate.png', await shot(flask('fill="#000" stroke="#000" stroke-width="20"')), [18, 36])
    return app.exit(0)
  }
  const img = await shot(svg)
  writeFileSync(join(__dirname, '..', 'build', 'icon.png'), img.resize({ width: 1024, height: 1024 }).toPNG())
  app.exit(0)
})
