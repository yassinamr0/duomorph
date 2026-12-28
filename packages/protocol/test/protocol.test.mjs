import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  createCode, createIdentity, createMessage, guestAuth, guestHello, readCode,
  hostHello, hostRefusal, hostVerify, readMessage, cleanName,
} from '../dist/index.js'

const host = createIdentity()
const guest = createIdentity()

const tokenOf = () => readCode(createCode()).token
const TOKEN = tokenOf()

function shake({ token = TOKEN, hostToken = token, allowed = hostToken, guestKey, hostKey } = {}) {
  const start = guestHello(guest, 'r')
  const step = hostHello(host, 'r', hostToken, start.hello)
  const { channel, auth, hostKey: met } = guestAuth(guest, start, step.hello, 'Omar', { token, pinnedKey: hostKey })
  const verified = hostVerify(step, auth, { token: allowed, pinnedKey: guestKey })
  return { guestChannel: channel, hostChannel: step.channel, verified, met }
}

test('a code survives being typed badly, and a mistake is noticed', () => {
  const code = createCode()
  assert.match(code, /^duo-[0-9a-z]{28}$/)
  const { room, token, relay } = readCode(code)
  assert.match(room, /^[\w-]{43}$/)
  assert.notEqual(room, token)
  assert.equal(relay, null)
  assert.deepEqual(readCode(`hey, type /room join ${code.toUpperCase().replace('DUO', 'duo').replace(/0/g, 'O').replace(/1/g, 'l')}\n`), readCode(code))
  // One mistake in about a thousand is not noticed, so a new code each time would fail now and then.
  const known = 'duo-08r1bjwwn1m0j8sb22p7f6d89rxe'
  for (let i = 4; i < known.length; i++) assert.throws(() => readCode(known.slice(0, i) + (known[i] === 'x' ? 'y' : 'x') + known.slice(i + 1)), /not a complete/)
  for (const bad of ['', 'duo-', code.slice(0, -1), code + 'a', 'hello']) assert.throws(() => readCode(bad), /not a complete/)
  assert.throws(() => readCode('room1_abc'), /older version/)
  const own = createCode('relay.example.com:8080')
  assert.equal(readCode(own).relay, 'relay.example.com:8080')
  assert.equal(new Set(Array.from({ length: 200 }, () => createCode())).size, 200)
})

test('both sides prove they have the code, and frames cannot be replayed or changed', () => {
  const { guestChannel, hostChannel, verified, met } = shake()
  assert.deepEqual([verified, met], [{ name: 'Omar' }, host.publicKey])
  const frame = guestChannel.seal(Buffer.from('hi'))
  assert.equal(hostChannel.open(frame).toString(), 'hi')
  assert.throws(() => hostChannel.open(frame))
  const other = shake()
  const changed = other.guestChannel.seal(Buffer.from('hi'))
  changed[0] ^= 1
  assert.throws(() => other.hostChannel.open(changed))
})

test('a stranger on either side is refused, and the reason can be shown', () => {
  assert.throws(() => shake({ hostToken: tokenOf() }), /Someone else answered/, 'a relay that plays the host')
  assert.throws(() => shake({ allowed: tokenOf() }), /does not open/, 'a guest with another code')
  assert.throws(() => shake({ allowed: null }), /expired/)
  assert.throws(() => shake({ guestKey: createIdentity().publicKey }), /two people/)
  assert.throws(() => shake({ hostKey: createIdentity().publicKey }), /Someone else answered/)
  assert.doesNotThrow(() => shake({ guestKey: guest.publicKey, hostKey: host.publicKey }))
  const start = guestHello(guest, 'r')
  const old = Buffer.from(start.hello.toString().replace('"v":2', '"v":1'))
  let refusal
  try { hostHello(host, 'r', TOKEN, old) } catch (error) { refusal = hostRefusal(error) }
  assert.throws(() => guestAuth(guest, start, refusal, 'Omar', { token: TOKEN }), /different versions/)
})

test('messages are signed, bound to a room, and validated', () => {
  const { bytes } = createMessage(guest, 'r', 'chat', { author: 'human', text: 'hello' })
  const expected = { from: guest.publicKey, room: 'r' }
  assert.equal(readMessage(bytes, expected).payload.text, 'hello')
  assert.throws(() => readMessage(bytes, { ...expected, from: host.publicKey }), /signature/)
  assert.throws(() => readMessage(bytes, { ...expected, room: 'other' }), /another room/)
  assert.throws(() => readMessage(Buffer.from(bytes.toString().replace('hello', 'hullo')), expected), /signature/)
  assert.throws(() => createMessage(guest, 'r', 'chat', { author: 'robot', text: 'x' }), /invalid/)
  assert.throws(() => createMessage(guest, 'r', 'chat', { author: 'human', text: 'x', hops: -1 }), /invalid/)
  assert.throws(() => createMessage(guest, 'r', 'live', { turn: 't', part: 'other', text: 'x' }), /invalid/)
})

test('names cannot hide control or direction characters', () => {
  assert.equal(cleanName('Om\u202ear\n\u0007 '), 'Omar')
  assert.equal(cleanName('\u200b'), 'Friend')
})

test('the example in the README works', async () => {
  const code = /```js\n([\s\S]*?)```/.exec(readFileSync(new URL('../README.md', import.meta.url), 'utf8'))[1]
  const entry = new URL('../dist/index.js', import.meta.url).href
  const runnable = code.replace(/from '@[^']+'/, `from '${entry}'`).replace('console.log(', 'export const said = [].concat(').replace('name, message.type, message.payload.text', '[name, message.type, message.payload.text]')
  const { said } = await import(`data:text/javascript,${encodeURIComponent(runnable)}`)
  assert.deepEqual(said, ['Omar', 'chat', 'hi'])
})
