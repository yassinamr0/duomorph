// Builds the one daemon file the plugin ships with, and records its version and checksum.
// `--check` changes nothing and fails when the committed file is not what the source builds.
import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const { version, license } = JSON.parse(read('packages/daemon/package.json'))

const { outputFiles } = await build({
  entryPoints: ['packages/daemon/dist/cli.js'],
  bundle: true, platform: 'node', format: 'esm', target: 'node22', write: false, legalComments: 'none', charset: 'utf8',
  absWorkingDir: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1').replaceAll('%20', ' '),
})
const code = outputFiles[0].text.replace(/^#!.*\n/, '')
const daemon = `#!/usr/bin/env node\n// Built by scripts/bundle.mjs from packages/daemon ${version} (${license}). Do not edit.\n${code}`
const pin = `// Written by scripts/bundle.mjs. The plugin runs only this version of the daemon.\n` +
  `export const DAEMON_VERSION = '${version}'\nexport const DAEMON_SHA256 = '${createHash('sha256').update(daemon).digest('hex')}'\n`

for (const [file, text] of [['plugin/daemon/daemon.mjs', daemon], ['plugin/hooks/pin.ts', pin]]) {
  if (!process.argv.includes('--check')) writeFileSync(new URL(`../${file}`, import.meta.url), text)
  else if (read(file) !== text) {
    console.error(`${file} is out of date. Run "npm run build" and commit it.`)
    process.exit(1)
  }
}

// The mod's tests cannot read files, so they get the daemon's bytes this way. Not committed.
if (!process.argv.includes('--check')) {
  writeFileSync(new URL('../plugin/tests/daemon-bytes.ts', import.meta.url), `export const DAEMON = '${Buffer.from(daemon).toString('base64')}'\n`)
}
