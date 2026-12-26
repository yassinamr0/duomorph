// Gives the project its real name, everywhere, once:
//   npm run rename-project -- <npm-scope> <name> <github-owner>
import { execFileSync, execSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const [scope, name, owner] = process.argv.slice(2)
if (!/^[a-z\d][a-z\d-]{0,38}$/.test(scope ?? '') || !/^[a-z][a-z\d-]{1,38}$/.test(name ?? '') || !/^[A-Za-z\d][A-Za-z\d-]{0,38}$/.test(owner ?? '')) {
  console.error('Usage: npm run rename-project -- <npm-scope without @> <name> <github-owner>\nThe scope and the name use lowercase letters, digits and dashes.')
  process.exit(1)
}
process.chdir(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1').replaceAll('%20', ' '))

// Split, so that this file does not rename itself.
const words = [['your-' + 'scope', scope], ['your-' + 'project', name], ['YOUR_' + 'GITHUB', owner]]
const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z']).toString().split('\0').filter(f => f && !/\.(png|jpg)$/.test(f))
let changed = 0
for (const file of files) {
  const before = readFileSync(file, 'utf8')
  const after = words.reduce((text, [from, to]) => text.replaceAll(from, to), before)
  if (after === before) continue
  writeFileSync(file, after)
  changed++
}
if (!changed) {
  console.error('Nothing to rename: this was already done.')
  process.exit(1)
}
execSync('npm install --ignore-scripts --no-audit --no-fund', { stdio: 'inherit' })
execSync('npm run build', { stdio: 'inherit' })
console.log(`Renamed ${changed} files. Now run "npm test" and "npm run check".`)
