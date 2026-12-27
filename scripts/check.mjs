// The promises a release makes. Run after a build. With a tag (v1.2.3) it also checks that the tag fits.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const json = file => JSON.parse(read(file))
const problems = []
const need = (ok, problem) => ok || problems.push(problem)

const [protocol, daemon, plugin] = ['packages/protocol/package.json', 'packages/daemon/package.json', 'plugin/.claude-plugin/plugin.json'].map(json)
const { version } = daemon
need(protocol.version === version, 'the protocol and the daemon have different versions')
need(plugin.version === version, 'the plugin and the daemon have different versions')
need(daemon.dependencies[protocol.name] === version, 'the daemon must depend on the exact protocol version')
need(read('packages/daemon/src/config.ts').includes(`VERSION = '${version}'`), 'VERSION in config.ts is different')
need(read('CHANGELOG.md').includes(`## ${version}`), `CHANGELOG.md has no "## ${version}" section`)
const tag = process.argv[2]
need(!tag || tag === `v${version}`, `the tag ${tag} is not v${version}`)
need(!tag || /RELAY = '[^']+'/.test(read('packages/daemon/src/config.ts')), 'no relay is set in config.ts, so nobody could open a room')
need(!tag || !(protocol.private || daemon.private), 'the packages are still marked private, so npm would skip them')

for (const file of ['package.json', 'packages/protocol/package.json', 'packages/daemon/package.json']) {
  for (const name of ['preinstall', 'install', 'postinstall', 'prepare']) need(!json(file).scripts?.[name], `${file} has an install script: ${name}`)
}
for (const file of ['plugin/hooks/register.tsx', 'plugin/hooks/words.ts', 'plugin/hooks/daemon.ts']) {
  need(!/\b(npx|npm|pnpm|yarn|bunx|curl|wget)\b|@latest|https:\/\//.test(read(file)), `${file} must not download anything`)
}
try {
  execFileSync(process.execPath, ['scripts/bundle.mjs', '--check'], { cwd: new URL('..', import.meta.url), stdio: 'inherit' })
} catch {
  problems.push('the daemon in the plugin is not what this source builds')
}

for (const problem of problems) console.error(`- ${problem}`)
if (problems.length) process.exit(1)
console.log(`Release checks passed for ${version}.`)
