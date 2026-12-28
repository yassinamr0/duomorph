import assert from 'node:assert/strict'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import { Room, agreed, COMMIT, confirmed, feed, git, notes, openSessions, pair, refused, stage, until } from './pair.mjs'

const PUSH = 'git push origin main'
const commit = async (room, cwd, file, text) => {
  await stage(cwd, file, text)
  const { finish } = await confirmed(room, cwd, COMMIT)
  await git(cwd, 'commit', '-q', '-m', `add ${file}`)
  await finish()
}
/** What the mod does when the view says there is something to review. */
async function askLater(room, look) {
  await until('it is due', async () => (await look()).toReview)
  const { diffText, diffHash } = await room.later('look')
  await room.later('send', diffHash)
  return diffText
}
async function answer(room, look, approve = true) {
  let item
  await until('the review is there', async () => item = (await feed(look)).find(i => i.kind === 'review'))
  room.review(item.id, approve, 'looked at it')
  return item
}

describe('while the friend is away', { concurrency: 3 }, () => {
test('commits go through with Claude Code closed on the other side, and are reviewed together later', async t => {
  const { a, b, host, guest, look, close } = await pair(t, { isOpen: true, closedMs: 300 })
  await host.shareProject(a, true)
  await until('both share it', async () => (await look.b()).shared && (await look.a()).shared?.moving === null)
  await stage(a, 'one.js', '1\n')
  await refused(host, a, COMMIT, /has not approved/)
  close(guest)
  await until('they are away', async () => (await look.a()).peer.isAway)
  assert.equal((await look.a()).peer.isOnline, true)
  assert.deepEqual(await host.propose(a, 'commit', 'x', 'origin', false), { isAway: true })
  const early = await host.gate(a, COMMIT)
  assert.match(early.diffText, /one\.js/, 'the mod looks for secrets in it')
  await stage(a, 'one.js', 'changed while a question was open\n')
  assert.match((await host.begin(early.ticket)).reason, /different now/)
  await commit(host, a, 'one.js', '1\n')
  await commit(host, a, 'two.js', '2\n')
  await refused(host, a, PUSH, /2 of these commits.*is away/)
  assert.equal((await look.a()).toReview, false)

  openSessions(guest)
  const diff = await askLater(host, look.a)
  assert.match(diff, /one\.js[\s\S]*two\.js/)
  assert.equal((await look.a()).toReview, false, 'it is asked once')
  const item = await answer(guest, look.b)
  assert.match(item.message, /while you were away:\n- add one\.js\n- add two\.js/)
  await until('it is said', async () => /agrees with the 2 commits/.test(await notes(look.a)))
  await until('they go over', () => existsSync(path.join(b, 'two.js')))
  assert.equal((await host.gate(a, PUSH)).action, 'confirm')
  await until('the friend may push them too', async () => (await guest.gate(b, PUSH)).action === 'confirm')
})

test('both sides commit offline, and each gets its review', async t => {
  const { a, b, host, guest, look } = await pair(t, { isOpen: true, closedMs: 300, blipMs: 100 })
  await host.shareProject(a, true)
  await until('both share it', async () => (await look.b()).shared && (await look.a()).shared?.moving === null)
  host.stop()
  await until('both are away', async () => !(await look.a()).peer.isOnline && !(await look.b()).peer.isOnline)
  await Promise.all([commit(host, a, 'left.js', 'l\n'), commit(guest, b, 'right.js', 'r\n')])
  host.start()
  await Promise.all([askLater(host, look.a), askLater(guest, look.b)])
  await Promise.all([answer(guest, look.b), answer(host, look.a)])
  const tip = cwd => git(cwd, 'rev-parse', 'HEAD')
  await until('they are the same', async () => await tip(a) === await tip(b) && existsSync(path.join(a, 'right.js')) && existsSync(path.join(b, 'left.js')))
  for (const [room, cwd] of [[host, a], [guest, b]]) await until('either may push', async () => (await room.gate(cwd, PUSH)).action === 'confirm')
})

test('a review is still due after a restart, not for commits that are gone, and a no keeps the push shut', async t => {
  const { a, host, guest, look, rooms, dirs } = await pair(t, { isOpen: true, blipMs: 100 })
  guest.stop()
  await until('away', async () => !(await look.a()).peer.isOnline)
  await commit(host, a, 'gone.js', 'x\n')
  await git(a, 'reset', '-q', '--hard', 'HEAD~1')
  await commit(host, a, 'kept.js', 'x\n')
  host.stop()
  const again = new Room(dirs.a)
  rooms.push(again)
  openSessions(again)
  again.start()
  guest.start()
  const lookAgain = async () => (await again.view(a, 'A')).room
  await until('the lost one is due', async () => (await lookAgain()).toReview)
  assert.equal((await again.later('look')).diffText, null, 'nobody looks at what is gone')
  assert.match(await askLater(again, lookAgain), /kept\.js/)
  await answer(guest, look.b, false)
  await until('it is said', async () => /wants a change: looked at it/.test(await notes(lookAgain)))
  assert.equal((await lookAgain()).toReview, false)
  await refused(again, a, PUSH, /not approved.*Call propose_commit/)
})

test('a review that was asked for when the friend went away is not asked for twice', async t => {
  const { a, host, guest, look } = await pair(t, { isOpen: true, blipMs: 100 })
  await stage(a, 'one.js', '1\n')
  const { id } = await host.propose(a, 'commit', 'x', 'origin', false)
  await until('it is there', async () => (await feed(look.b)).length === 1)
  guest.stop()
  assert.deepEqual(await host.wait(id, 10_000), { status: 'away', reason: '' })
  const { finish } = await confirmed(host, a, COMMIT)
  await git(a, 'commit', '-q', '-m', 'one')
  await finish()
  guest.start()
  await until('back', async () => (await look.a()).peer.isOnline)
  assert.equal((await look.a()).toReview, false)
  await answer(guest, look.b)
  await until('it may be pushed', async () => (await host.gate(a, PUSH)).action === 'confirm')
})
})

describe('pictures', { concurrency: 2 }, () => {
const PNG = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), randomBytes(3 << 20)])
const add = (room, id, data) => { for (let at = 0; at < data.length; at += 450_000) room.addPicture(id, data.subarray(at, at + 450_000).toString('base64')) }

test('big ones arrive whole and before the words, also after a lost connection', async t => {
  const { host, guest, look } = await pair(t, { isOpen: true })
  add(host, 'p1', PNG)
  add(host, 'p2', PNG)
  add(host, 'bad', Buffer.from('<script>'))
  host.say('human', 'look', { pictures: ['p1', 'bad', 'p2', 'unknown'] })
  host.say('human', 'after')
  host.link.post(Buffer.from('nonsense')) // the other side starts over
  await until('both are there', async () => (await feed(look.b)).length === 2)
  const [one, two] = await feed(look.b)
  assert.deepEqual([one.text, one.pictures.length, two.text], ['look', 2, 'after'])
  for (const name of one.pictures) assert.ok(readFileSync(guest.picture(name).file).equals(PNG))
  assert.throws(() => guest.picture('../../identity.json'), /not here/)
  assert.match(host.sentLog().sent.map(l => `${l.kind} ${l.text}`).join('\n'), /a picture 3\.0 MB/)
})

test('one without words is a message too, and one for an older version stays here', async t => {
  const { host, guest, look } = await pair(t, { isOpen: true })
  add(host, 'p', PNG)
  host.say('human', '', { pictures: ['p'] })
  await until('it is there', async () => (await feed(look.b))[0]?.pictures?.length === 1)
  add(guest, 'q', PNG)
  guest.file.peer.version = undefined
  assert.throws(() => guest.say('human', '', { pictures: ['q'] }), /Write a message/)
  assert.throws(() => add(host, 'huge', Buffer.alloc(9 << 20)), /too big/)
})
})
