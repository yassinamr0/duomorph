// Nothing that was said, asked or put on hold goes missing when a computer is restarted. In pair.mjs both sides live in this process, so a restart is a new Room on the same folder.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, test } from 'node:test'
import { Room, COMMIT, confirmed, feed, git, notes, openSessions, pair, stage, until } from './pair.mjs'

const PNG = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), randomBytes(1 << 20)])
const addPicture = (room, id) => { for (let at = 0; at < PNG.length; at += 450_000) room.addPicture(id, PNG.subarray(at, at + 450_000).toString('base64')) }
/** The same side, started again. What the old one had only in memory is gone. */
function restarted(r, who) {
  const [old, cwd, session] = who === 'a' ? [r.host, r.a, 'A'] : [r.guest, r.b, 'B']
  old.stop()
  const room = new Room(r.dirs[who], undefined, 100)
  r.rooms.push(room)
  openSessions(room)
  room.start()
  return { room, look: async () => (await room.view(cwd, session)).room }
}
const words = items => items.map(i => i.text ?? i.kind)
const mailOf = dir => path.join(dir, 'rooms', readdirSync(path.join(dir, 'rooms'))[0], 'mail')

describe('a computer that is restarted', { concurrency: 4 }, () => {
test('still shows what nobody had seen, once and in order, and never what was seen', async t => {
  const r = await pair(t, { isOpen: true, blipMs: 100 })
  for (const text of ['one', 'two', '@omar-claude three']) r.host.say('human', text, { ask: text.startsWith('@') })
  r.host.say('claude', 'done, @omar-claude your turn', { ask: true, hops: 1 })
  await until('all are there', async () => (await feed(r.look.b)).length === 5)
  const before = (await r.look.b()).feed
  r.guest.shown(before.find(i => i.text === 'one').n)
  const g = restarted(r, 'b')
  const after = (await g.look()).feed
  assert.deepEqual(after, before.filter(i => i.text !== 'one'), 'the same items with the same numbers')
  await until('both are there again', async () => (await g.look()).peer.isOnline && (await r.look.a()).peer.isOnline)
  r.host.say('human', 'four')
  await until('the next one comes', async () => (await feed(g.look)).at(-1).text === 'four')
  assert.ok((await g.look()).feed.at(-1).n > Math.max(...before.map(i => i.n)), 'no number is used twice')
  assert.deepEqual(words(await feed(g.look)), ['two', '@omar-claude three', 'done, @omar-claude your turn', '', 'four'])
})

test('sends what was said while the friend was away, with its pictures, and a repeated restart sends nothing twice', async t => {
  const r = await pair(t, { isOpen: true, blipMs: 100 })
  r.guest.stop()
  await until('away', async () => !(await r.look.a()).peer.isOnline)
  r.host.say('human', 'first')
  addPicture(r.host, 'p')
  r.host.say('human', 'look', { pictures: ['p'] })
  const h = restarted(r, 'a')
  r.guest.start()
  await until('they arrive', async () => (await feed(r.look.b)).length === 2)
  const [first, second] = await feed(r.look.b)
  assert.deepEqual([first.text, second.text, second.pictures.length], ['first', 'look', 1])
  await until('nothing is kept for them', () => readdirSync(path.join(mailOf(r.dirs.a), 'out')).length === 0)
  h.room.stop()
  const again = new Room(r.dirs.a, undefined, 100)
  r.rooms.push(again)
  again.start()
  await until('back', async () => (await again.view(r.a, 'A')).room.peer.isOnline)
  again.say('human', 'last')
  await until('it is there', async () => (await feed(r.look.b)).length === 3)
  assert.deepEqual(words(await feed(r.look.b)), ['first', 'look', 'last'])
})

test('says so when a picture was lost on its way', async t => {
  const r = await pair(t, { isOpen: true })
  addPicture(r.host, 'p')
  r.guest.pictures.got = () => {}
  r.host.say('human', '', { pictures: ['p'] })
  await until('it is said', async () => /A picture from Yassin did not arrive/.test(await notes(r.look.b)))
})

test('still has the review it was asked for, and the answer counts', async t => {
  const r = await pair(t, { isOpen: true, blipMs: 100 })
  await stage(r.a, 'one.js', '1\n')
  const { id } = await r.host.propose(r.a, 'commit', 'x', 'origin', false)
  await until('it is there', async () => (await feed(r.look.b)).length === 1)
  const g = restarted(r, 'b')
  await until('back', async () => (await g.look()).peer.isOnline && (await r.look.a()).peer.isOnline)
  assert.equal((await feed(g.look))[0].id, id)
  assert.match(g.room.reviewText(id).diff, /one\.js/)
  g.room.review(id, true, 'fine')
  assert.equal((await r.host.wait(id, 5000)).status, 'approved')
  assert.deepEqual(readdirSync(path.join(mailOf(r.dirs.b), 'reviews')), [])
  await confirmed(r.host, r.a, COMMIT)
})

test('asks for a review of earlier commits again, and the friend looks at them once', async t => {
  const r = await pair(t, { isOpen: true, blipMs: 100 })
  r.guest.stop()
  await until('away', async () => !(await r.look.a()).peer.isOnline)
  await stage(r.a, 'one.js', '1\n')
  const { finish } = await confirmed(r.host, r.a, COMMIT)
  await git(r.a, 'commit', '-q', '-m', 'one')
  await finish()
  r.guest.start()
  const send = async (room, look) => {
    await until('it is due', async () => (await look()).toReview)
    await room.later('send', (await room.later('look')).diffHash)
  }
  await send(r.host, r.look.a)
  await until('it is there', async () => (await feed(r.look.b)).length === 1)
  const h = restarted(r, 'a')
  await send(h.room, h.look)
  await until('both questions are known', async () => [...r.guest.reviews.values()][0].also.length === 1)
  const [item, ...more] = await feed(r.look.b)
  assert.deepEqual(more, [], 'one review for one change')
  r.guest.review(item.id, true, 'fine')
  await until('it counts', async () => /agrees with the commit/.test(await notes(h.look)))
})

test('forgets an approval, as that is only for now', async t => {
  const r = await pair(t, { isOpen: true, blipMs: 100 })
  await stage(r.a, 'one.js', '1\n')
  const { id } = await r.host.propose(r.a, 'commit', 'x', 'origin', false)
  await until('it is there', async () => (await feed(r.look.b)).length === 1)
  r.guest.review(id, true, 'fine')
  assert.equal((await r.host.wait(id, 5000)).status, 'approved')
  const h = restarted(r, 'a')
  await until('back', async () => { const now = await h.look(); return now.peer.isOnline && !now.peer.isAway && now.isSameProject })
  assert.match((await h.room.gate(r.a, COMMIT)).reason, /has not approved/)
})

test('keeps on hold what waits for /room allow', async t => {
  const r = await pair(t, { isOpen: true, blipMs: 100 })
  r.guest.setting('trust', false)
  r.host.say('human', '@omar-claude go', { ask: true })
  await until('it waits', async () => (await r.look.b()).held === 1)
  const g = restarted(r, 'b')
  assert.equal((await g.look()).held, 1)
  assert.equal((await feed(g.look)).filter(i => i.ask).length, 0)
  assert.equal(g.room.allow(), 1)
  assert.equal((await feed(g.look)).at(-1).about, '@omar-claude go')
})

test('starts with damaged files too, and puts them aside', async t => {
  const r = await pair(t, { isOpen: true })
  r.guest.stop()
  writeFileSync(path.join(mailOf(r.dirs.b), 'inbox.json'), '\0\0\0')
  assert.equal((await new Room(r.dirs.b).view(r.b, 'B')).room.peer.name, 'Yassin', 'without its mail the room is still there')
  writeFileSync(path.join(r.dirs.b, 'room.json'), '')
  assert.equal((await new Room(r.dirs.b).view(r.b, 'B')).room, null)
  assert.ok(existsSync(path.join(r.dirs.b, 'room.json.broken')))
})

test('keeps nothing of a room that was left', async t => {
  const r = await pair(t, { isOpen: true })
  r.host.say('human', 'hello')
  await until('it is there', async () => (await feed(r.look.b)).length === 1)
  const mail = mailOf(r.dirs.b)
  assert.ok(existsSync(mail))
  r.guest.leave()
  await new Promise(done => setTimeout(done, 200))
  assert.equal(existsSync(mail), false)
})
})

describe('what waits when the person pauses or turns trust off', { concurrency: 2 }, () => {
for (const [what, stop, go] of [
  ['safe', room => room.safe(true), () => {}],
  ['pause', room => room.setting('sharing', false), room => room.setting('sharing', true)],
]) test(`${what}: it does not start by itself any more, and its words are still shown`, async t => {
  const r = await pair(t, { isOpen: true })
  await stage(r.a, 'one.js', '1\n')
  await r.host.propose(r.a, 'commit', 'x', 'origin', false)
  r.host.say('human', '@omar-claude delete it', { ask: true })
  r.host.say('human', 'just words')
  await until('they are there', async () => (await feed(r.look.b)).length === 3)
  stop(r.guest)
  assert.deepEqual((await feed(r.look.b)).map(i => [i.text, i.ask]), [['@omar-claude delete it', false], ['just words', false]])
  assert.equal((await r.look.b()).held, 2)
  assert.match(await notes(r.look.b), /2 things your Claude was asked for and had not begun wait for you now\. Type .*\/room allow/)
  stop(r.guest)
  assert.equal((await r.look.b()).held, 2, 'once is enough')
  go(r.guest)
  assert.equal(r.guest.allow(), 2)
  assert.deepEqual((await feed(r.look.b)).filter(i => i.kind === 'review' || i.ask).map(i => i.about ?? i.kind), ['review', '@omar-claude delete it'])
})

test('what this Claude is at work on goes on', async t => {
  const r = await pair(t, { isOpen: true })
  r.host.say('human', '@omar-claude go', { ask: true })
  await until('it is there', async () => (await feed(r.look.b)).length === 1)
  const { n } = (await r.look.b()).feed.find(i => i.ask)
  r.guest.setting('trust', false, n)
  assert.equal((await r.look.b()).held, 0)
  r.guest.shown(n)
  assert.deepEqual(await feed(r.look.b), [])
})
})
