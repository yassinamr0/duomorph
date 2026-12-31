// Two people talk while the connection breaks and their computers go off at any moment. Each message has to be shown once, in the order it was said.
// More of it: TALK_SEEDS=100,101,102 node --test packages/daemon/test/talk-random.test.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { Room, openSessions, until } from './pair.mjs'
import { clear } from './clear.mjs'

const pause = ms => new Promise(done => setTimeout(done, ms))
/** The same numbers for the same seed. */
const dice = seed => () => {
  seed = seed + 0x6d2b79f5 | 0
  let t = Math.imul(seed ^ seed >>> 15, 1 | seed)
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
  return ((t ^ t >>> 14) >>> 0) / 4294967296
}

async function play(t, seed) {
  const random = dice(seed)
  const root = mkdtempSync(path.join(tmpdir(), 'talk-'))
  writeFileSync(path.join(root, '.git'), 'gitdir: nowhere')
  // Between each computer and the relay, so that a connection can be cut in the middle of a message, without a word to anybody.
  const lines = { a: new Set(), b: new Set() }
  const [, port] = process.env.ROOM_RELAY.split(':')
  const proxies = {}
  for (const who of ['a', 'b']) {
    proxies[who] = net.createServer(near => {
      const far = net.connect(Number(port), '127.0.0.1')
      const line = { cut: () => (near.destroy(), far.destroy()), budget: Infinity }
      lines[who].add(line)
      const pass = (from, to) => from.on('data', data => {
        if (line.budget < data.length) return to.write(data.subarray(0, line.budget), () => line.cut())
        line.budget -= data.length
        to.write(data)
      }).on('error', () => {}).on('close', () => (lines[who].delete(line), to.destroy()))
      pass(near, far)
      pass(far, near)
    }).listen(0, '127.0.0.1')
    await new Promise(done => proxies[who].once('listening', done))
  }
  const rooms = []
  const sides = {}
  const start = who => {
    const room = new Room(path.join(root, who), undefined, 100)
    // This computer's own way to the relay.
    if (room.file) room.file.relay = `127.0.0.1:${proxies[who].address().port}`
    rooms.push(room)
    const close = openSessions(room)
    room.start()
    sides[who] = { ...sides[who], room, close }
  }
  t.after(async () => {
    for (const room of rooms) room.stop()
    for (const p of Object.values(proxies)) p.close()
    for (const all of Object.values(lines)) for (const line of all) line.cut()
    await clear(root)
  })
  for (const who of ['a', 'b']) {
    start(who)
    Object.assign(sides[who], { said: [], shown: [] })
  }
  const { code } = await sides.a.room.create(root, 'a', 'Yassin')
  await sides.b.room.join(root, 'b', code, 'Omar')
  await until('they met', async () => (await sides.a.room.view(root, 'a')).room.peer)
  /** As the mod does: one after the other, and it is over once the daemon has heard so. */
  const show = async who => {
    const { room, shown } = sides[who]
    const item = (await room.view(root, who)).room.feed[0]
    if (!item) return false
    if (item.kind === 'chat') shown.push(item.text)
    room.shown(item.n)
    return true
  }
  for (let i = 0; i < 60; i++) {
    const who = random() < 0.5 ? 'a' : 'b'
    const side = sides[who]
    const dice = random()
    if (dice < 0.6) {
      const text = `${who}${side.said.length} ${'x'.repeat(random() < 0.2 ? 15_000 : 5)}`
      side.room.say('human', text)
      side.said.push(text)
    } else if (dice < 0.75) await show(who)
    else if (dice < 0.85) for (const line of lines[who]) line.budget = Math.floor(random() * 20_000)
    else if (dice < 0.9) for (const line of lines[who]) line.cut()
    else {
      // Off, without a chance to save anything.
      clearTimeout(side.room.saving)
      side.room.saving = undefined
      side.room.saveMail = () => {}
      side.close(side.room)
      side.room.stop()
      if (random() < 0.5) await pause(random() * 300)
      start(who)
    }
    if (random() < 0.4) await pause(random() * 120)
  }
  for (const all of Object.values(lines)) for (const line of all) line.budget = Infinity
  await until(`all of ${seed} arrive`, async () => {
    while (await show('a') || await show('b'));
    return sides.a.shown.length >= sides.b.said.length && sides.b.shown.length >= sides.a.said.length
  })
  await pause(300)
  while (await show('a') || await show('b'));
  const short = list => list.map(text => text.slice(0, 8).trim())
  assert.deepEqual(short(sides.b.shown), short(sides.a.said), `seed ${seed}`)
  assert.deepEqual(short(sides.a.shown), short(sides.b.said), `seed ${seed}`)
}

const seeds = (process.env.TALK_SEEDS ?? '1,2,3,4').split(',').map(Number)
for (const seed of seeds) test(`talking over a bad connection, number ${seed}`, t => play(t, seed))
