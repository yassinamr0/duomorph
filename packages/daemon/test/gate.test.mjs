import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, test } from 'node:test'
import { Room, git, until, pair, stage, feed, review, COMMIT, confirmed, refused } from './pair.mjs'

// Each test has its own folders and ports, so they can run side by side.
describe('claims, reviews and the gate', { concurrency: 5 }, () => {
test('a claim stops the other side editing or committing those files', async t => {
  const { a, b, host, guest } = await pair(t)
  assert.ok((await guest.claim(b, ['app.js'], false)).ok)
  assert.equal((await host.checkEdit(a, 'APP.js')).ok, false)
  assert.equal((await guest.checkEdit(b, 'app.js')).ok, true)
  assert.equal((await host.claim(a, ['.'], false)).ok, false)
  await stage(a, 'app.js', 'from the shell\n')
  await refused(host, a, COMMIT, /Omar has claimed app\.js/)
  await assert.rejects(host.propose(a, 'commit', 'x', 'origin', false), /claimed/)
  await guest.claim(b, ['app.js'], true)
  await until('the release arrives', async () => (await host.checkEdit(a, 'app.js')).ok)
  assert.ok((await host.claim(a, ['src'], false)).ok)
  await until('the claim arrives', async () => !(await guest.checkEdit(b, 'src/new.js')).ok)
  await assert.rejects(host.claim(a, ['../elsewhere'], false), /outside/)
})

test('a commit needs an approval of exactly this change, and works once', async t => {
  const { a, b, host, guest } = await pair(t)
  await stage(a, 'app.js', 'two\n')
  await refused(host, a, COMMIT, /has not approved/)
  await review(host, a, guest, false)
  await refused(host, a, COMMIT, /has not approved/)
  const seen = await review(host, a, guest)
  assert.match(seen.diff, /\+two/)

  appendFileSync(path.join(a, 'app.js'), 'sneaky\n')
  await refused(host, a, COMMIT, /Changed since they were staged/)
  await git(a, 'add', 'app.js')
  await refused(host, a, COMMIT, /has not approved/)
  await review(host, a, guest)

  const decision = await host.gate(a, COMMIT)
  await stage(a, 'late.js', 'added while the person was reading\n')
  assert.equal((await host.begin(decision.ticket)).ok, false)
  await git(a, 'rm', '-q', '--cached', 'late.js')

  const { ticket, finish } = await confirmed(host, a, COMMIT)
  await git(a, 'commit', '-q', '-m', 'a change')
  await finish()
  assert.equal((await host.begin(ticket)).ok, false)
  await git(a, 'reset', '-q', '--soft', 'HEAD^')
  await refused(host, a, COMMIT, /has not approved/)
})

test('an approval dies when HEAD moves, and when it gets old', async t => {
  const { a, b, host, guest } = await pair(t)
  await stage(a, 'app.js', 'two\n')
  await review(host, a, guest)
  const tree = await git(a, 'commit-tree', '-m', 'moved', '-p', 'HEAD', 'HEAD^{tree}')
  const before = await git(a, 'rev-parse', 'HEAD')
  await git(a, 'update-ref', 'HEAD', tree)
  await refused(host, a, COMMIT, /has not approved/)
  await git(a, 'update-ref', 'HEAD', before)
  assert.equal((await host.gate(a, COMMIT)).action, 'confirm')

  host.approvalMs = 0
  await stage(a, 'app.js', 'three\n')
  await review(host, a, guest)
  await refused(host, a, COMMIT, /has not approved/)
})

test('only approved commits can be pushed, one push at a time', async t => {
  const { a, b, host, guest } = await pair(t)
  await stage(a, 'app.js', 'two\n')
  await review(host, a, guest)
  const commit = await confirmed(host, a, COMMIT)
  await git(a, 'commit', '-q', '-m', 'a change')
  await commit.finish()

  await stage(b, 'other.js', 'from Omar\n')
  await review(guest, b, host)
  const theirs = await confirmed(guest, b, COMMIT)
  await git(b, 'commit', '-q', '-m', 'a change')
  await theirs.finish()

  await refused(host, a, 'git push origin other', /Only the current branch/)
  const push = await confirmed(host, a, 'git push origin main')
  const racing = await guest.gate(b, 'git push origin main')
  assert.match((await guest.begin(racing.ticket)).reason, /Another push/)
  await git(a, 'push', '-q', 'origin', 'main')
  await push.finish()

  await stage(a, 'app.js', 'made without asking\n')
  await git(a, 'commit', '-q', '-m', 'typed by hand')
  await refused(host, a, 'git push origin main', /not approved/)
  await review(host, a, guest, true, 'push')
  const second = await confirmed(host, a, 'git push origin main')
  await git(a, 'push', '-q', 'origin', 'main')
  await second.finish()

  const freed = await guest.gate(b, 'git push origin main')
  assert.ok((await guest.begin(freed.ticket)).ok, 'the lock is free again')
  await guest.end(freed.ticket)
})

test('a commit hook that changes the work makes the commit unapproved', async t => {
  const { a, b, host, guest } = await pair(t)
  writeFileSync(path.join(a, '.git/hooks/pre-commit'), '#!/bin/sh\necho extra >> app.js\ngit add app.js\n', { mode: 0o755 })
  await stage(a, 'app.js', 'two\n')
  await review(host, a, guest)
  const commit = await confirmed(host, a, COMMIT)
  await git(a, 'commit', '-q', '-m', 'a change')
  await commit.finish()
  await refused(host, a, 'git push origin main', /not approved/)
})

test('after a restart an approval is gone, and it reconnects', async t => {
  const { b, host, guest, rooms, dirs, look } = await pair(t, { blipMs: 200 })
  await stage(b, 'app.js', 'two\n')
  await review(guest, b, host)
  guest.stop()
  await until('offline', async () => !(await look.a()).peer.isOnline)
  const again = new Room(dirs.b)
  rooms.push(again)
  assert.match((await again.gate(b, COMMIT)).summary, /is away/, 'the approval is gone, and nobody is there to ask')
  again.start()
  await until('back online', async () => (await look.a()).peer.isOnline)
})

test("a friend's turn reads only ordinary files of this repository, and room files are off limits", async t => {
  const { root, a, host, rooms, dirs } = await pair(t)
  for (const [file, ok] of [['app.js', true], ['new/file.js', true], ['.env', false], ['a/.env.local', false], ['private.txt', false],
    ['.git/config', false], ['key.pem', false], ['../omar/app.js', false], [path.join(root, 'data-a/identity.json'), false]]) {
    assert.equal(await host.canRead(a, file), ok, file)
  }
  assert.equal((await host.checkEdit(a, path.join(dirs.a, 'room.json'))).ok, false)
  const link = path.join(root, 'data-link')
  symlinkSync(dirs.a, link, 'junction')
  const linked = new Room(link) // the data folder itself may be reached through a link or a short Windows name
  rooms.push(linked)
  assert.equal((await linked.checkEdit(a, path.join(dirs.a, 'room.json'))).ok, false)
  assert.equal((await linked.checkEdit(a, path.join(link, 'room.json'))).ok, false)
  await refused(host, a, 'npx duomorph leave', /Only the user/)
  await refused(host, a, 'cat ~/.duomorph/api.json', /Only the user/)
  assert.equal((await host.gate(root, 'git status')).action, 'pass')
  await refused(host, root, 'cd yassin && git push origin main', /reaches into/)
})
test('a paused side sends no review, and a finished one is closed', async t => {
  const { a, b, host, guest, look } = await pair(t)
  await stage(a, 'app.js', 'two\n')
  const { id } = await host.propose(a, 'commit', 'x', 'origin', false)
  await until('it arrives', async () => (await look.b()).held === 1)
  assert.deepEqual(await feed(look.b), [], 'in safe mode it waits')
  guest.allow()
  assert.deepEqual(await feed(look.b), [{ kind: 'review', id, change: 'commit', message: 'x', files: 1 }])
  guest.setting('sharing', false)
  assert.throws(() => guest.review(id, true, 'fine'), /paused/)
  await stage(b, 'other.js', 'x\n')
  await assert.rejects(guest.propose(b, 'commit', 'x', 'origin', false), /paused/)
  guest.setting('sharing', true)
  guest.review(id, true, 'fine')
  assert.throws(() => guest.review(id, true, 'again'), /no longer open/)
})

test('a claim and the gate hold when the clone is opened through a link', async t => {
  const { root, a, b, host, guest } = await pair(t)
  mkdirSync(path.join(root, 'links'))
  const link = path.join(root, 'links', 'work')
  symlinkSync(a, link, 'junction')
  await guest.claim(b, ['app.js'], false)
  assert.equal((await host.checkEdit(link, 'app.js')).ok, false)
  assert.equal((await host.checkEdit(root, path.join(link, 'app.js'))).ok, false)
  await stage(link, 'new.js', 'x\n')
  await refused(host, link, COMMIT, /has not approved/)
})
test('with limits on, a turn the friend started keeps away from files that run by themselves', async t => {
  const { b, guest } = await pair(t)
  for (const [file, ok] of [['app.js', true], ['src/new.js', true], ['.claude/settings.json', false], ['.mcp.json', false], ['CLAUDE.md', false], ['sub/.vscode/tasks.json', false],
    ['.husky/pre-commit', false], ['.git/hooks/pre-commit', false], ['.env', false], ['private.txt', false], ['../yassin/app.js', false]]) {
    assert.equal(await guest.canEdit(b, file), ok, file)
  }
})
})
