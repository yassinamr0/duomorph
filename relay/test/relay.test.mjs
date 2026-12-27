import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, describe, test } from 'node:test'
import { createRelay } from '../server.mjs'

// RELAY=127.0.0.1:8787 runs the same tests against another relay, such as worker.js under wrangler.
let address = process.env.RELAY
if (!address) {
  const server = createRelay().listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  after(() => server.close())
  address = `127.0.0.1:${server.address().port}`
}

const sockets = []
after(() => sockets.forEach(ws => ws.close()))
const newRoom = () => randomBytes(32).toString('base64url')
function connect(room, role) {
  const ws = new WebSocket(`${/^(127\.|localhost)/.test(address) ? 'ws' : 'wss'}://${address}/v2/${room}/${role}`)
  sockets.push(ws)
  ws.binaryType = 'arraybuffer'
  const got = []
  let wake = () => {}
  const push = value => (got.push(value), wake())
  ws.onmessage = m => {
    push(m.data === 'again' ? 'closed' : typeof m.data === 'string' ? m.data : Buffer.from(m.data))
    if (m.data === 'again') ws.close()
  }
  ws.onclose = () => push('closed')
  const open = new Promise((resolve, reject) => (ws.onopen = resolve, ws.onerror = reject))
  const next = async () => {
    const until = Date.now() + 5000
    while (!got.length) {
      assert.ok(Date.now() < until, 'nothing arrived')
      await Promise.race([new Promise(r => { wake = r }), new Promise(r => setTimeout(r, 200))])
    }
    return got.shift()
  }
  return { ws, open, next, got, send: data => ws.send(data) }
}
async function pair(order = ['host', 'guest']) {
  const room = newRoom()
  const sides = {}
  for (const role of order) await (sides[role] = connect(room, role)).open
  for (const role of order) assert.equal(await sides[role].next(), 'ready')
  return { room, ...sides }
}

describe('the relay', { concurrency: 5 }, () => {
  for (const order of [['host', 'guest'], ['guest', 'host']]) test(`joins two sides, ${order[0]} first`, async () => {
    const { host, guest } = await pair(order)
    host.send(Buffer.from('to guest'))
    guest.send(Buffer.from('to host'))
    assert.equal((await guest.next()).toString(), 'to guest')
    assert.equal((await host.next()).toString(), 'to host')
    host.ws.close()
    assert.equal(await guest.next(), 'closed', 'when one goes, the other starts over')
  })

  test('answers a ping itself, and passes no words on', async () => {
    const { host, guest } = await pair()
    host.send('ping')
    assert.equal(await host.next(), 'pong')
    host.send('hello')
    host.send(Buffer.from('sealed'))
    assert.equal((await guest.next()).toString(), 'sealed')
  })

  test('passes sizes around every edge of the format unchanged, in order', async () => {
    const { host, guest } = await pair()
    const sent = [0, 1, 125, 126, 127, 65_535, 65_536, 1 << 20].map(n => randomBytes(n))
    for (const data of sent) host.send(data)
    for (const data of sent) assert.ok(data.equals(await guest.next()), `${data.length} bytes`)
  })

  test('closes on a message that is too big', async () => {
    const { host, guest } = await pair()
    host.send(randomBytes((1 << 20) + 1))
    assert.equal(await guest.next(), 'closed')
  })

  test('lets someone back in after their connection died, and both meet again', async () => {
    const { room, host, guest } = await pair()
    const again = connect(room, 'guest')
    assert.equal(await guest.next(), 'closed')
    assert.equal(await host.next(), 'closed')
    await again.open
    const back = connect(room, 'host')
    assert.equal(await back.next(), 'ready')
    assert.equal(await again.next(), 'ready')
    back.send(Buffer.from('hi'))
    assert.equal((await again.next()).toString(), 'hi')
  })

  test('keeps rooms apart, and refuses anything that is not a room', async () => {
    const one = await pair()
    const two = await pair()
    one.host.send(Buffer.from('for one'))
    assert.equal((await one.guest.next()).toString(), 'for one')
    two.host.send(Buffer.from('for two'))
    assert.equal((await two.guest.next()).toString(), 'for two')
    assert.equal(one.guest.got.length + two.guest.got.length, 0)
    await assert.rejects(connect('short', 'host').open)
    await assert.rejects(connect(newRoom(), 'third').open)
    assert.equal(await (await fetch(`http://${address}/`)).text(), 'DuoMorph relay\n')
  })
})
