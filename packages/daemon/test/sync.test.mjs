import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, test } from 'node:test'
import { agreed, git, until, pair, stage, notes, review, COMMIT, confirmed } from './pair.mjs'

const read = (...parts) => readFileSync(path.join(...parts), 'utf8')
const put = (text, ...parts) => writeFileSync(path.join(...parts), text)
/** Read from the file, since this is asked again and again and git is slow to start. */
const tip = cwd => existsSync(path.join(cwd, '.git/refs/heads/main')) ? read(cwd, '.git/refs/heads/main').trim() : null

/** Both already have the project open, and share it. */
async function shared(t) {
  const both = await pair(t, { isOpen: true, closedMs: 300 })
  // These are about commits alone. live.test.mjs has both together.
  for (const room of [both.host, both.guest]) room.setting('sync', false)
  await both.host.shareProject(both.a, true)
  await until('both share it', async () => (await both.look.b()).shared && (await both.look.a()).shared?.moving === null)
  return both
}
describe('a project both sides have', { concurrency: 3 }, () => {
test('new commits never overwrite what is not committed', async t => {
  const { a, b, host, guest, look } = await shared(t)
  await agreed(host, a, guest, 'fresh.js', 'x\n')
  put('unrelated\n', b, 'other.txt')
  await until('it comes', async () => existsSync(path.join(b, 'fresh.js')))
  assert.equal(read(b, 'other.txt'), 'unrelated\n')

  // A changed, a new, and an ignored file, each in the way of the same commit.
  const own = { 'app.js': 'my own work\n', 'new.js': 'my own file\n', 'private.txt': 'my password\n' }
  for (const [file, text] of Object.entries(own)) {
    put(text, b, file)
    put('from Yassin\n', a, file)
  }
  await git(a, 'add', '-f', ...Object.keys(own))
  await agreed(host, a, guest, 'fresh.js', 'more\n')
  await until('all are in the way', async () => /app\.js, new\.js, private\.txt that are not committed/.test((await look.b()).shared.waiting))
  await git(b, 'checkout', '--', 'app.js')
  rmSync(path.join(b, 'new.js'))
  await until('only one is left', async () => /in private\.txt that/.test((await look.b()).shared.waiting))
  assert.equal(read(b, 'private.txt'), own['private.txt'])
  rmSync(path.join(b, 'private.txt'))
  await until('they come', () => tip(a) === tip(b))
  for (const file of Object.keys(own)) assert.match(read(b, file), /^from Yassin\r?\n$/)
  assert.equal(read(b, 'other.txt'), 'unrelated\n')
})

test('commits made on both sides at once become one, and either side may push them', async t => {
  const { a, b, host, guest, look } = await shared(t)
  await stage(a, 'left.js', 'left\n')
  await stage(b, 'right.js', 'right\n')
  await Promise.all([review(host, a, guest), review(guest, b, host)])
  for (const [room, cwd] of [[host, a], [guest, b]]) {
    const { finish } = await confirmed(room, cwd, COMMIT)
    await git(cwd, 'commit', '-q', '-m', 'a change')
    await finish()
  }
  await until('they are the same', () => tip(a) === tip(b) && existsSync(path.join(a, 'right.js')) && existsSync(path.join(b, 'left.js')))
  await until('it is said', async () => /did not touch the same places/.test(await notes(look.a)))
  await until('all is quiet', async () => (await look.a()).shared.moving === null && (await look.b()).shared.moving === null)
  for (const [room, cwd] of [[host, a], [guest, b]]) assert.equal((await room.gate(cwd, 'git push origin main')).action, 'confirm')
})

test('when both changed the same line, the Claude of the host combines them', async t => {
  const { a, b, host, guest, look } = await shared(t)
  put('left\n', a, 'app.js')
  put('right\n', b, 'app.js')
  await Promise.all([git(a, 'add', '.'), git(b, 'add', '.')])
  await Promise.all([review(host, a, guest), review(guest, b, host)])
  for (const [room, cwd] of [[host, a], [guest, b]]) {
    const { finish } = await confirmed(room, cwd, COMMIT)
    await git(cwd, 'commit', '-q', '-m', 'a change')
    await finish()
  }
  const asked = async look => (await look()).feed.filter(i => i.kind === 'merge')
  await until('it is asked', async () => (await asked(look.a)).length)
  assert.deepEqual((await asked(look.a))[0].files, ['app.js'])
  assert.equal(read(a, 'app.js'), 'left\n')
  assert.equal(await git(a, 'status', '--porcelain'), '', 'nothing was touched')

  await assert.rejects(git(a, 'merge', '-q', 'duomorph/main'))
  put('left and right\n', a, 'app.js')
  await git(a, 'add', 'app.js')
  await review(host, a, guest)
  const { finish } = await confirmed(host, a, COMMIT)
  await git(a, 'commit', '-q', '-m', 'a change')
  await finish()
  await until('both have it', () => tip(a) === tip(b))
  assert.match(read(b, 'app.js'), /^left and right\r?\n$/)
  assert.equal((await asked(look.a)).length, 1, 'asked once')
  assert.equal((await guest.gate(b, 'git push origin main')).action, 'confirm')
})
})
