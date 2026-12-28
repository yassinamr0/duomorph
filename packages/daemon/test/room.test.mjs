import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'
import { Room, git, until, pair, stage, feed, notes, review, COMMIT, refused, clear } from './pair.mjs'

// Each test has its own folders and ports, so they can run side by side.
describe('two people in a room', { concurrency: 5 }, () => {
test('what is said goes both ways once, labelled, and a pause keeps the rest here', async t => {
  const { host, guest, look, a } = await pair(t)
  assert.match(await notes(look.a), /Omar is here/)
  for (const side of [look.a, look.b]) assert.equal((await side()).feed.filter(i => i.isStart).length, 1, 'both see once what they can type')
  host.say('human', 'hi Omar')
  guest.say('claude', 'hello from a Claude')
  await until('both arrive', async () => (await feed(look.a)).length && (await feed(look.b)).length)
  assert.deepEqual(await feed(look.b), [{ kind: 'chat', author: 'human', text: 'hi Omar', ask: false, hops: 0 }])
  assert.deepEqual(await feed(look.a), [{ kind: 'chat', author: 'claude', text: 'hello from a Claude', ask: false, hops: 0 }])
  assert.deepEqual((await host.view(a, 'another session')).room.feed, [], 'only the room\'s own session gets the chat')
  for (const { n } of (await look.a()).feed) host.shown(n)
  assert.deepEqual((await look.a()).feed, [])

  host.setting('sharing', false)
  assert.throws(() => host.say('claude', 'while paused'), /paused/)
  host.say('claude', 'a secret end', { turn: 't1', ask: true })
  await until('the end arrives', async () => (await feed(look.b)).length === 2)
  const sent = host.sentLog()
  assert.deepEqual(sent.sent.map(l => l.text), ['hi Omar', '(the rest was kept private)'])
  assert.deepEqual(readFileSync(path.join(sent.folder, 'sent.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l).text), sent.sent.map(l => l.text))
})

test('a code opens the room for one friend only, and says why it does not', async t => {
  const { b, code, dirs, host, guest, rooms, a } = await pair(t)
  const third = new Room(dirs.a + '-third')
  rooms.push(third)
  // The two guests take the place on the relay from each other until the host has answered this one, which can take longer than the command waits.
  const why = await third.join(b, 'C', code, 'Eve').then(async () => {
    await until('it gives up', async () => (await third.view(b, 'C')).room.isClosed)
    const text = await notes(async () => (await third.view(b, 'C')).room)
    third.leave()
    return text
  }, error => error.message)
  assert.match(why, /two people/)
  await until('the real guest is back', async () => (await host.view(a, 'A')).room.peer.name === 'Omar' && (await guest.view(b, 'B')).room.trouble === null)
  await assert.rejects(third.join(b, 'C', code.replace(/.@/, c => (c[0] === 'x' ? 'y@' : 'x@')), 'Eve'), /not a complete/)
  await assert.rejects(third.join(b, 'C', code.replace(/@.*/, '@127.0.0.1:9'), 'Eve'), /does not answer/)
  assert.equal((await third.view(b, 'C')).room, null)
  await assert.rejects(host.create(a, 'A', 'Yassin'), /already in a room with Omar/)
  await assert.rejects(host.join(a, 'A', code, 'Yassin'), /your own code/)
})

test('it works in folders without git, and in either order', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'plain-'))
  // The temporary folder may be inside a home folder that is in git. This ends git's search.
  writeFileSync(path.join(root, '.git'), 'gitdir: nowhere')
  const host = new Room(path.join(root, 'a'))
  const guest = new Room(path.join(root, 'b'))
  t.after(() => (host.stop(), guest.stop(), clear(root)))
  const { code } = await host.create(root, 'A', 'Yassin')
  assert.deepEqual(await host.create(root, 'A', 'Yas'), { code, name: 'Yas' }, 'asking again gives the same code, and can change the name')
  await host.create(root, 'A', 'Yassin')
  host.stop()
  const joining = guest.join(root, 'B', code, 'yassin')
  setTimeout(() => host.start(), 1500)
  assert.deepEqual(await joining, { peer: 'Yassin' })
  await until('the host knows', async () => (await host.view(root, 'A')).room.peer)
  assert.equal((await guest.view(root, 'B')).room.slug, 'yassin2', 'both sides call the guest the same')
  const { room } = await host.view(root, 'A')
  assert.deepEqual([room.peer.name, room.peer.slug, room.slug, room.repo, room.isSameProject], ['yassin2', 'yassin2', 'yassin', null, false])
  assert.equal((await host.gate(root, 'git push --force')).action, 'pass', 'no shared project, so git is left alone')
  assert.equal((await host.checkEdit(root, 'x.js')).ok, true)
  await assert.rejects(host.claim(root, ['x.js'], false), /same git project/)
  await assert.rejects(host.propose(root, 'commit', 'x', 'origin', false), /same git project/)
  assert.equal(await host.canRead(root, 'notes.txt'), true)
  assert.equal(await host.canRead(root, '.env'), false)
  guest.leave()
  await until('it is closed', async () => (await host.view(root, 'A')).room.isClosed)
  assert.ok((await host.create(root, 'A', 'Yassin')).code !== code)
})

test('a mention starts the other Claude, whose work shows live and ends once', async t => {
  const { host, guest, look } = await pair(t, { isOpen: true })
  host.say('human', '@omar-claude look at the form', { ask: true })
  await until('it arrives', async () => (await feed(look.b)).length === 1)
  assert.deepEqual(await feed(look.b), [{ kind: 'chat', author: 'human', text: '@omar-claude look at the form', ask: true, hops: 0 }])

  guest.showLive('t1', 'doing', 'Reading form.js\n')
  guest.showLive('t1', 'text', 'It was ')
  await until('it shows', async () => (await feed(look.a)).length === 1)
  assert.deepEqual(await feed(look.a), [{ kind: 'live', turn: 't1', isOver: false }])
  const first = await host.live('t1', 0, 1000)
  assert.equal(first.pieces[0].text, 'Reading form.js\n')
  assert.match((await look.a()).doing, /form\.js/)
  const rest = host.live('t1', 2, 5000)
  guest.say('claude', 'It was the id. @yassin-claude your turn', { turn: 't1', ask: true, hops: 1 })
  assert.deepEqual(await rest, { pieces: [], next: 2, final: 'It was the id. @yassin-claude your turn', isOver: true })
  await until('the mention arrives', async () => (await feed(look.a)).length === 2)
  assert.deepEqual((await feed(look.a))[1], { kind: 'chat', author: 'claude', text: '', about: 'It was the id. @yassin-claude your turn', ask: true, hops: 1 })
  assert.match(guest.sentLog().sent.map(l => l.text).join('|'), /Reading form\.js/, 'the live part is in the log too')

  guest.setting('live', false)
  guest.showLive('t2', 'text', 'hidden')
  guest.say('claude', 'done', { turn: 't2' })
  await until('the end arrives alone', async () => (await feed(look.a)).some(i => i.text === 'done'))
})

test('the Claudes stop after the chosen number of turns, and a held mention waits for /room allow', async t => {
  const { host, guest, look } = await pair(t, { isOpen: true })
  host.setTurns(3)
  host.say('claude', 'and you?', { ask: true, hops: 4 })
  await until('it arrives', async () => (await feed(look.b)).length === 1)
  assert.equal((await feed(look.b))[0].ask, false)
  assert.match(await notes(look.a), /answered each other 3 times/)
  await until('both are told', async () => /answered each other/.test(await notes(look.b)))
  assert.throws(() => host.setTurns(-1), /number/)

  guest.setting('trust', false)
  host.say('human', '@omar-claude hello', { ask: true })
  await until('it is held', async () => (await look.b()).held === 1)
  assert.equal((await feed(look.b)).at(-1).ask, false)
  assert.match(await notes(look.b), /Yassin wants your Claude to answer\. Type \/room allow/)
  assert.equal(guest.allow(), 1)
  assert.deepEqual((await feed(look.b)).at(-1), { kind: 'chat', author: 'human', text: '', about: '@omar-claude hello', ask: true, hops: 0 })
  assert.equal(guest.allow(), 0)
})

test('nothing said while the friend is away gets lost, or comes twice', async t => {
  const { b, host, guest, rooms, dirs, look } = await pair(t, { blipMs: 300 })
  guest.showLive('t9', 'text', 'half a')
  guest.stop()
  host.say('human', 'said in the gap')
  await until('away', async () => !(await look.a()).peer.isOnline)
  assert.match(await notes(look.a), /Omar went offline/)
  const again = new Room(dirs.b)
  rooms.push(again)
  again.start()
  await until('it arrives after all', async () => (await again.view(b, 'B')).room.feed.some(i => i.text === 'said in the gap'))
  await until('back', async () => /Omar is back/.test(await notes(look.a)))
  host.say('human', 'and now')
  await until('the next one too', async () => (await again.view(b, 'B')).room.feed.some(i => i.text === 'and now'))
  assert.equal((await again.view(b, 'B')).room.feed.filter(i => i.text === 'said in the gap').length, 1)
})

test('a session that is closed while its Claude works does not leave the friend waiting', async t => {
  const { guest, look } = await pair(t, { closedMs: 400, isOpen: true, isWatched: false })
  await look.b()
  guest.showLive('t1', 'doing', 'Working')
  await until('it ends', async () => { const [item] = await feed(look.a); return item && item.kind === 'live' })
  await until('the end is told', async () => /Claude Code was closed/.test(guest.sentLog().sent.map(l => l.text).join()))
})

test('a new room is open on both sides, and each person can limit their own', async t => {
  const { a, host, guest, look } = await pair(t, { isOpen: true })
  const modes = async side => { const r = await side(); return [r.sharing, r.live, r.trust, r.guard, r.confirm, r.always] }
  assert.deepEqual(await modes(look.a), [true, true, true, false, false, false])
  guest.safe(true)
  assert.deepEqual(await modes(look.b), [true, false, false, true, true, false])
  assert.deepEqual(await modes(look.a), [true, true, true, false, false, false])
  guest.safe(false)
  await stage(a, 'app.js', 'two\n')
  await refused(host, a, COMMIT, /has not approved/)
  await review(host, a, guest)
  assert.equal((await host.gate(a, COMMIT)).needsPerson, false)
})
})
