// Writes src/webkit-pin.json from package-lock.json's playwright-core entry: the version WebKit setup downloads, and the
// integrity hash it checks. src/ is in the packaged app and package-lock.json isn't reliably there, so the app reads this copy;
// test/test.js fails when the two drift. Run after changing the Playwright version: npm run webkit-pin.
import { readFileSync, writeFileSync } from 'node:fs'

const e = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8')).packages['node_modules/playwright-core']
if (!e?.integrity?.startsWith('sha512-')) throw new Error('package-lock.json has no sha512 integrity for playwright-core.')
writeFileSync(new URL('../src/webkit-pin.json', import.meta.url), JSON.stringify({ version: e.version, tarball: e.resolved, integrity: e.integrity }, null, 1) + '\n')
console.log(`playwright-core ${e.version}`)
