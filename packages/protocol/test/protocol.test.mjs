import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  createIdentity, createMessage, createToken, decodeInvite, encodeInvite, guestAuth, guestHello,
  hostHello, hostVerify, readMessage, cleanName,
} from '../dist/index.js'

const host = createIdentity()
const guest = createIdentity()

function shake({ token, hostToken = token, hostKey = host.publicKey, pinnedKey } = {}) {
  const start = guestHello(guest, 'r', hostKey)
  const step = hostHello(host, 'r', start.hello)
  const { channel, auth } = guestAuth(guest, start, step.hello, 'Omar', token)
  const verified = hostVerify(step, auth, { token: hostToken, pinnedKey })
  return { guestChannel: channel, hostChannel: step.channel, verified }
}

test('an invite survives a round trip, and expires', () => {
  const invite = { room: 'r', hostKey: host.publicKey, token: createToken(), addresses: [{ host: '10.0.0.2', port: 9 }], expiresAt: Date.now() + 1000 }
  assert.deepEqual(decodeInvite(encodeInvite(invite)), invite)
  assert.throws(() => decodeInvite(encodeInvite(invite), Date.now() + 2000), /expired/)
  for (const bad of ['', 'room1_', 'room1_e30', 'hello', 'room1_bnVsbA']) assert.throws(() => decodeInvite(bad), /valid/)
})

test('a guest with the invite connects, and frames cannot be replayed or changed', () => {
  const { guestChannel, hostChannel, verified } = shake({ token: createToken() })
  assert.deepEqual(verified, { name: 'Omar', usedToken: true })
  const frame = guestChannel.seal(Buffer.from('hi'))
  assert.equal(hostChannel.open(frame).toString(), 'hi')
  assert.throws(() => hostChannel.open(frame))
  const other = shake({ token: createToken() })
  const changed = other.guestChannel.seal(Buffer.from('hi'))
  changed[0] ^= 1
  assert.throws(() => other.hostChannel.open(changed))
})

test('a wrong token, a missing token, a third person and a fake host are refused', () => {
  assert.throws(() => shake({ token: createToken(), hostToken: createToken() }), /invite/)
  assert.throws(() => shake({ hostToken: createToken() }), /invite/)
  assert.throws(() => shake({ pinnedKey: createIdentity().publicKey }), /two people/)
  assert.throws(() => shake({ token: createToken(), hostKey: createIdentity().publicKey }), /not who/)
  assert.equal(shake({ pinnedKey: guest.publicKey }).verified.usedToken, false)
})

test('messages are signed, bound to a room, and validated', () => {
  const { bytes } = createMessage(guest, 'r', 'chat', { author: 'human', text: 'hello' })
  const expected = { from: guest.publicKey, room: 'r' }
  assert.equal(readMessage(bytes, expected).payload.text, 'hello')
  assert.throws(() => readMessage(bytes, { ...expected, from: host.publicKey }), /signature/)
  assert.throws(() => readMessage(bytes, { ...expected, room: 'other' }), /another room/)
  assert.throws(() => readMessage(Buffer.from(bytes.toString().replace('hello', 'hullo')), expected), /signature/)
  assert.throws(() => createMessage(guest, 'r', 'chat', { author: 'robot', text: 'x' }), /invalid/)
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
