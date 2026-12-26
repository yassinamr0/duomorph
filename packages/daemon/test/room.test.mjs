import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'

process.env.ROOM_LISTEN_HOST = '127.0.0.1'
const { Room } = await import('../dist/room.js')
const { decodeInvite, encodeInvite } = await import('@yassinamr0/duomorph-protocol')

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim()
const until = async (what, check) => {
  for (let i = 0; i < 600; i++) {
    if (await check()) return
    await new Promise(r => setTimeout(r, 25))
  }
  assert.fail(`timed out: ${what}`)
}

/** Yassin hosts and Omar joins, each in their own clone of one bare repository. */
async function pair(t, { approvalMs, changeInvite = i => i, isOpen = false } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'room-'))
  git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git')
  const person = name => {
    git(root, 'clone', '-q', 'origin.git', name)
    const cwd = path.join(root, name)
    for (const [k, v] of [['user.name', name], ['user.email', `${name}@example.com`], ['core.autocrlf', 'false'], ['commit.gpgsign', 'false']]) git(cwd, 'config', k, v)
    return cwd
  }
  const a = person('yassin')
  git(a, 'checkout', '-q', '-b', 'main')
  writeFileSync(path.join(a, 'app.js'), 'one\n')
  writeFileSync(path.join(a, '.gitignore'), 'private.txt\n')
  git(a, 'add', '.')
  git(a, 'commit', '-q', '-m', 'start')
  git(a, 'push', '-q', 'origin', 'main')
  const b = person('omar')
  const dirs = { a: path.join(root, 'data-a'), b: path.join(root, 'data-b') }
  const host = new Room(dirs.a, approvalMs)
  const guest = new Room(dirs.b, approvalMs)
  const { invite } = await host.create(a, 'Yassin')
  await guest.join(b, changeInvite(invite), 'Omar')
  if (!isOpen) for (const side of [host, guest]) side.safe(true)
  await until('both connected', async () => (await host.view(a)).room.peer?.online && (await guest.view(b)).room.peer?.online)
  t.after(() => {
    host.stop()
    guest.stop()
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  })
  return { root, a, b, host, guest, dirs, invite }
}

const stage = (cwd, file, text) => {
  appendFileSync(path.join(cwd, file), text)
  git(cwd, 'add', file)
}
const waiting = async (room, cwd) => (await room.view(cwd)).room.waiting

/** `from` proposes and `to` answers. */
async function review(from, fromCwd, to, toCwd, approve = true, kind = 'commit') {
  const { id } = await from.propose(fromCwd, kind, 'a change', 'origin', false)
  await until('the proposal arrives', async () => (await waiting(to, toCwd)).some(w => w.id === id))
  const item = await to.take(toCwd, id)
  to.review(id, approve, 'looked at it')
  const verdict = await from.wait(id, 5000)
  assert.equal(verdict.status, approve ? 'approved' : 'rejected')
  return item
}
const COMMIT = 'git commit -m "a change"'
/** What the mod does once the person has said yes. */
async function confirmed(room, cwd, command) {
  const decision = await room.gate(cwd, command)
  assert.equal(decision.action, 'confirm', decision.reason)
  const begun = await room.begin(decision.ticket)
  assert.ok(begun.ok, begun.reason)
  return { ticket: decision.ticket, finish: () => room.end(decision.ticket) }
}
const refused = async (room, cwd, command, why) => {
  const decision = await room.gate(cwd, command)
  assert.equal(decision.action, 'deny')
  assert.match(decision.reason, why)
}

// Each test has its own folders and ports, so they can run side by side.
describe('two people in a room', { concurrency: 5 }, () => {
test('labelled messages go both ways, and mirroring is off until it is turned on', async t => {
  const { a, b, host, guest, dirs } = await pair(t)
  host.sayAsPerson('hi Omar')
  guest.sayAsClaude('hello from a Claude')
  await until('both arrive', async () => (await guest.view(b)).room.chat.some(c => c.text === 'hi Omar') && (await host.view(a)).room.chat.some(c => c.text === 'hello from a Claude'))
  const heard = (await host.view(a)).room.chat.find(c => c.text === 'hello from a Claude')
  assert.deepEqual([heard.who, heard.author], ['peer', 'claude'])

  assert.equal(await host.mirror(a, 'human', 'a private prompt'), false)
  assert.equal((await host.view(a)).room.reading, true)
  host.setting('reading', false)
  assert.equal((await host.view(a)).room.reading, false)
  host.setting('sharing', true)
  assert.equal(await host.mirror(a, 'human', 'a shared prompt'), true)
  assert.equal(await host.mirror(b.replace('omar', ''), 'human', 'from another folder'), false)
  host.setting('paused', true)
  assert.equal(await host.mirror(a, 'claude', 'a paused reply'), false)
  assert.throws(() => host.sayAsClaude('while paused'), /paused/)
  const { id: room } = JSON.parse(readFileSync(path.join(dirs.a, 'room.json')))
  const sent = readFileSync(path.join(dirs.a, 'rooms', room, 'sent.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l).text)
  assert.deepEqual(sent, ['hi Omar', 'a shared prompt'])
})

test('an invite works once, and only for one friend', async t => {
  const { b, invite, dirs } = await pair(t)
  const third = new Room(dirs.a + '-third')
  await assert.rejects(third.join(b, invite, 'Eve'), /Could not reach/)
  third.stop()
})

test('one Claude asks and the other answers', async t => {
  const { a, b, host, guest } = await pair(t)
  const id = host.ask('where is the router?')
  assert.equal(host.ask('where is the router?'), id)
  await until('it arrives', async () => (await waiting(guest, b)).length === 1)
  assert.equal(await guest.take(b), null, 'nothing is picked up until the person allows it')
  guest.setting('auto', true)
  assert.equal((await guest.take(b)).text, 'where is the router?')
  assert.equal(await guest.take(b), null, 'only one session gets it')
  guest.answer(id, 'in app.js')
  assert.deepEqual(await host.wait(id, 5000), { answer: 'in app.js' })
  assert.throws(() => guest.answer(id, 'again'), /no longer open/)
  void a
})

test('a claim stops the other side editing or committing those files', async t => {
  const { a, b, host, guest } = await pair(t)
  assert.ok((await guest.claim(b, ['app.js'], false)).ok)
  assert.equal((await host.checkEdit(a, 'APP.js')).ok, false)
  assert.equal((await guest.checkEdit(b, 'app.js')).ok, true)
  assert.equal((await host.claim(a, ['.'], false)).ok, false)
  stage(a, 'app.js', 'from the shell\n')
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
  stage(a, 'app.js', 'two\n')
  await refused(host, a, COMMIT, /has not approved/)
  await review(host, a, guest, b, false)
  await refused(host, a, COMMIT, /has not approved/)
  const seen = await review(host, a, guest, b)
  assert.match(seen.text, /\+two/)

  appendFileSync(path.join(a, 'app.js'), 'sneaky\n')
  await refused(host, a, COMMIT, /Changed since they were staged/)
  git(a, 'add', 'app.js')
  await refused(host, a, COMMIT, /has not approved/)
  await review(host, a, guest, b)

  const decision = await host.gate(a, COMMIT)
  stage(a, 'late.js', 'added while the person was reading\n')
  assert.equal((await host.begin(decision.ticket)).ok, false)
  git(a, 'rm', '-q', '--cached', 'late.js')

  const { ticket, finish } = await confirmed(host, a, COMMIT)
  git(a, 'commit', '-q', '-m', 'a change')
  await finish()
  assert.equal((await host.begin(ticket)).ok, false)
  git(a, 'reset', '-q', '--soft', 'HEAD^')
  await refused(host, a, COMMIT, /has not approved/)
})

test('an approval dies when HEAD moves, and when it gets old', async t => {
  const { a, b, host, guest } = await pair(t, { approvalMs: 6000 })
  stage(a, 'app.js', 'two\n')
  await review(host, a, guest, b)
  const tree = git(a, 'commit-tree', '-m', 'moved', '-p', 'HEAD', 'HEAD^{tree}')
  const before = git(a, 'rev-parse', 'HEAD')
  git(a, 'update-ref', 'HEAD', tree)
  await refused(host, a, COMMIT, /has not approved/)
  git(a, 'update-ref', 'HEAD', before)
  assert.equal((await host.gate(a, COMMIT)).action, 'confirm')
  await new Promise(r => setTimeout(r, 6100))
  await refused(host, a, COMMIT, /has not approved/)
})

test('only approved commits can be pushed, one push at a time', async t => {
  const { a, b, host, guest } = await pair(t)
  stage(a, 'app.js', 'two\n')
  await review(host, a, guest, b)
  const commit = await confirmed(host, a, COMMIT)
  git(a, 'commit', '-q', '-m', 'a change')
  await commit.finish()

  stage(b, 'other.js', 'from Omar\n')
  await review(guest, b, host, a)
  const theirs = await confirmed(guest, b, COMMIT)
  git(b, 'commit', '-q', '-m', 'a change')
  await theirs.finish()

  await refused(host, a, 'git push origin other', /Only the current branch/)
  const push = await confirmed(host, a, 'git push origin main')
  const racing = await guest.gate(b, 'git push origin main')
  assert.match((await guest.begin(racing.ticket)).reason, /Another push/)
  git(a, 'push', '-q', 'origin', 'main')
  await push.finish()

  stage(a, 'app.js', 'made without asking\n')
  git(a, 'commit', '-q', '-m', 'typed by hand')
  await refused(host, a, 'git push origin main', /not approved/)
  await review(host, a, guest, b, true, 'push')
  const second = await confirmed(host, a, 'git push origin main')
  git(a, 'push', '-q', 'origin', 'main')
  await second.finish()

  const freed = await guest.gate(b, 'git push origin main')
  assert.ok((await guest.begin(freed.ticket)).ok, 'the lock is free again')
  await guest.end(freed.ticket)
})

test('a commit hook that changes the work makes the commit unapproved', async t => {
  const { a, b, host, guest } = await pair(t)
  writeFileSync(path.join(a, '.git/hooks/pre-commit'), '#!/bin/sh\necho extra >> app.js\ngit add app.js\n', { mode: 0o755 })
  stage(a, 'app.js', 'two\n')
  await review(host, a, guest, b)
  const commit = await confirmed(host, a, COMMIT)
  git(a, 'commit', '-q', '-m', 'a change')
  await commit.finish()
  await refused(host, a, 'git push origin main', /not approved/)
})

test('the gate stays shut while the friend is offline and after a restart, then reconnects', async t => {
  const { a, b, host, guest, dirs } = await pair(t)
  stage(b, 'app.js', 'two\n')
  await review(guest, b, host, a)
  guest.stop()
  await until('offline', async () => !(await host.view(a)).room.peer.online)
  assert.throws(() => host.sayAsPerson('anyone there?'), /nothing was sent/)
  const again = new Room(dirs.b)
  t.after(() => again.stop())
  await refused(again, b, COMMIT, /has not approved/)
  await again.start()
  await until('back online', async () => (await host.view(a)).room.peer.online)
})

test("a friend's turn reads only ordinary files of this repository, and room files are off limits", async t => {
  const { root, a, host, dirs } = await pair(t)
  for (const [file, ok] of [['app.js', true], ['new/file.js', true], ['.env', false], ['a/.env.local', false], ['private.txt', false],
    ['.git/config', false], ['key.pem', false], ['../omar/app.js', false], [path.join(root, 'data-a/identity.json'), false]]) {
    assert.equal(await host.canRead(a, file), ok, file)
  }
  assert.equal(await host.canRead(root, 'yassin/app.js'), false)
  assert.equal((await host.checkEdit(a, path.join(dirs.a, 'room.json'))).ok, false)
  const link = path.join(root, 'data-link')
  symlinkSync(dirs.a, link, 'junction')
  const linked = new Room(link) // the data folder itself may be reached through a link or a short Windows name
  assert.equal((await linked.checkEdit(a, path.join(dirs.a, 'room.json'))).ok, false)
  assert.equal((await linked.checkEdit(a, path.join(link, 'room.json'))).ok, false)
  await refused(host, a, 'npx duomorph leave', /Only the user/)
  await refused(host, a, 'cat ~/.duomorph/api.json', /Only the user/)
  assert.equal((await host.gate(root, 'git status')).action, 'pass')
  await refused(host, root, 'cd yassin && git push origin main', /reaches into/)
})
test('joining works when the first addresses in the invite lead nowhere', async t => {
  const started = Date.now()
  await pair(t, { changeInvite: code => {
    const invite = decodeInvite(code)
    const dead = ['10.255.255.1', '10.255.255.2', '10.255.255.3', '10.255.255.4', '10.255.255.5', '10.255.255.6'].map(host => ({ host, port: 9 }))
    return encodeInvite({ ...invite, addresses: [...dead, ...invite.addresses] })
  } })
  assert.ok(Date.now() - started < 25_000, 'the plugin waits 30 seconds at most')
})

test('pause stops everything Claude sends, and a finished review does not come back', async t => {
  const { a, b, host, guest } = await pair(t)
  const id = host.ask('ready?')
  stage(a, 'app.js', 'two\n')
  const { id: proposal } = await host.propose(a, 'commit', 'x', 'origin', false)
  await until('both arrive', async () => (await waiting(guest, b)).length === 2)
  guest.setting('paused', true)
  assert.throws(() => guest.answer(id, 'yes'), /paused/)
  assert.throws(() => guest.review(proposal, true, 'fine'), /paused/)
  assert.throws(() => guest.ask('and you?'), /paused/)
  stage(b, 'other.js', 'x\n')
  await assert.rejects(guest.propose(b, 'commit', 'x', 'origin', false), /paused/)
  guest.setting('paused', false)
  guest.review(proposal, true, 'fine')
  guest.settle(proposal, 'held')
  assert.deepEqual((await waiting(guest, b)).map(w => w.id), [id])
})

test('a claim and the gate hold when the clone is opened through a link', async t => {
  const { root, a, b, host, guest } = await pair(t)
  mkdirSync(path.join(root, 'links'))
  const link = path.join(root, 'links', 'work')
  symlinkSync(a, link, 'junction')
  await guest.claim(b, ['app.js'], false)
  assert.equal((await host.checkEdit(link, 'app.js')).ok, false)
  assert.equal((await host.checkEdit(root, path.join(link, 'app.js'))).ok, false)
  stage(link, 'new.js', 'x\n')
  await refused(host, link, COMMIT, /has not approved/)
})
test('a task starts directly only where that was allowed, and its result comes back once', async t => {
  const { a, b, host, guest } = await pair(t)
  host.task('add a logout button')
  await until('it arrives', async () => (await waiting(guest, b)).length === 1)
  guest.setting('auto', true)
  assert.equal(await guest.take(b), null, 'answering questions by itself does not cover tasks')
  guest.setting('trust', true)
  assert.equal((await host.view(a)).room.trust, false, 'each side decides for itself')
  guest.setting('paused', true)
  assert.equal(await guest.take(b), null)
  guest.setting('paused', false)
  const item = await guest.take(b)
  assert.deepEqual([item.kind, item.text], ['task', 'add a logout button'])
  guest.finishTask(item.id, 'Added it')
  assert.throws(() => guest.finishTask(item.id, 'again'), /no longer open/)
  await until('the result arrives', async () => (await host.view(a)).room.chat.some(c => c.who === 'peer' && c.text === 'Task finished: Added it'))

  for (const [file, ok] of [['app.js', true], ['src/new.js', true], ['.claude/settings.json', false], ['.mcp.json', false], ['CLAUDE.md', false], ['sub/.vscode/tasks.json', false],
    ['.husky/pre-commit', false], ['.git/hooks/pre-commit', false], ['.env', false], ['private.txt', false], ['../yassin/app.js', false]]) {
    assert.equal(await guest.canEdit(b, file), ok, file)
  }
})
test('a new room is open on both sides, and each person can limit their own', async t => {
  const { a, b, host, guest } = await pair(t, { isOpen: true })
  const modes = async (room, cwd) => { const r = (await room.view(cwd)).room; return [r.sharing, r.reading, r.auto, r.trust, r.guard, r.confirm] }
  assert.deepEqual(await modes(host, a), [true, true, true, true, false, false])
  assert.deepEqual(await modes(guest, b), [true, true, true, true, false, false])
  guest.safe(true)
  assert.deepEqual(await modes(guest, b), [false, true, false, false, true, true])
  assert.deepEqual(await modes(host, a), [true, true, true, true, false, false])
  guest.safe(false)

  const id = host.task('run the tests', 'claude')
  assert.equal(host.task('run the tests', 'claude'), id, 'the same work is not given twice')
  await until('it arrives', async () => (await waiting(guest, b)).length === 1)
  const item = await guest.take(b)
  assert.deepEqual([item.author, item.hops], ['claude', 0])
  guest.finishTask(id, 'all pass')
  assert.deepEqual(await host.wait(id, 5000), { answer: 'all pass' })
  assert.throws(() => host.task('and again', 'claude', 11), /back and forth/)
  assert.throws(() => host.ask('and again?', 11), /back and forth/)

  stage(a, 'app.js', 'two\n')
  await refused(host, a, COMMIT, /has not approved/)
  await review(host, a, guest, b)
  assert.equal((await host.gate(a, COMMIT)).needsPerson, false)
})
})
