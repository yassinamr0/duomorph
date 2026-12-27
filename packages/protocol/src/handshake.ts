import type { KeyObject } from 'node:crypto'
import {
  createChannel, createEphemeral, hmac, safeEqual, sha256, sign, verify, type Channel, type Identity,
} from './crypto.js'
import { cleanName, cleanText, PROTOCOL_VERSION } from './messages.js'

/*
 * guest -> host   hello   { v, room, key, eph }
 * host  -> guest  hello   { v, key, eph, sig, proof }   sig covers both hellos
 * guest -> host   sealed  { sig, proof, name }
 * host  -> guest  sealed  { ok, name } or { ok: false, reason }
 *
 * proof = HMAC(token from the room code, side + transcript). The transcript hashes both hellos, so nobody in
 * between, such as a relay, can swap a key. The first time, each side checks the other's proof. After that
 * each remembers the other's key and accepts no other.
 */
const proofOf = (token: string, side: 'host' | 'guest', transcript: Buffer) =>
  hmac(Buffer.from(token, 'base64url'), Buffer.concat([Buffer.from(`${side}\0`), transcript]))
const isProof = (given: unknown, expected: Buffer) =>
  typeof given === 'string' && safeEqual(expected, Buffer.from(given, 'base64url'))
const OTHER_VERSION = 'You and your friend have different versions of DuoMorph. Update the plugin on both computers.'

const transcriptOf = (guestHello: Buffer, hostHello: string) =>
  sha256(Buffer.concat([sha256(guestHello), sha256(hostHello)]))

const parse = (bytes: Buffer): any => {
  const value = JSON.parse(bytes.toString())
  if (typeof value !== 'object' || value === null) throw new Error('bad handshake')
  return value
}
const needText = (...values: unknown[]) => {
  if (!values.every(v => typeof v === 'string' && v.length > 0 && v.length <= 128)) throw new Error('bad handshake')
}

export type GuestStart = { hello: Buffer; ephemeral: KeyObject; room: string }

export function guestHello(identity: Identity, room: string): GuestStart {
  const eph = createEphemeral()
  const hello = Buffer.from(JSON.stringify({ v: PROTOCOL_VERSION, room, key: identity.publicKey, eph: eph.publicKey }))
  return { hello, ephemeral: eph.privateKey, room }
}

/** What a host sends when it cannot even begin, so that the guest can say why. */
export const hostRefusal = (error: Error): Buffer => Buffer.from(JSON.stringify({ error: error.message.slice(0, 300) }))

export function hostHello(identity: Identity, room: string, token: string, guestBytes: Buffer):
  { hello: Buffer; channel: Channel; transcript: Buffer; guestKey: string } {
  const guest = parse(guestBytes)
  if (guest.v !== PROTOCOL_VERSION) throw new Error(OTHER_VERSION)
  needText(guest.room, guest.key, guest.eph)
  if (guest.room !== room) throw new Error('unknown room')
  const eph = createEphemeral()
  const core = JSON.stringify({ v: PROTOCOL_VERSION, key: identity.publicKey, eph: eph.publicKey })
  const transcript = transcriptOf(guestBytes, core)
  return {
    hello: Buffer.from(JSON.stringify({
      core, sig: sign(identity, 'handshake-host', transcript), proof: proofOf(token, 'host', transcript).toString('base64url'),
    })),
    channel: createChannel(eph.privateKey, guest.eph, transcript, 'host'),
    transcript,
    guestKey: guest.key,
  }
}

export function guestAuth(
  identity: Identity, start: GuestStart, hostBytes: Buffer, name: string, allow: { token: string; pinnedKey?: string },
): { channel: Channel; auth: Buffer; hostKey: string } {
  const outer = parse(hostBytes)
  if (typeof outer.error === 'string') throw new Error(cleanText(outer.error))
  if (typeof outer.core !== 'string') throw new Error('bad handshake')
  needText(outer.sig)
  const host = parse(Buffer.from(outer.core))
  if (host.v !== PROTOCOL_VERSION) throw new Error(OTHER_VERSION)
  needText(host.key, host.eph)
  const transcript = transcriptOf(start.hello, outer.core)
  const isKnown = allow.pinnedKey ? allow.pinnedKey === host.key : isProof(outer.proof, proofOf(allow.token, 'host', transcript))
  if (!isKnown || !verify(host.key, 'handshake-host', transcript, outer.sig)) {
    throw new Error('Someone else answered in place of your friend, so nothing was sent. Make a new code.')
  }
  const channel = createChannel(start.ephemeral, host.eph, transcript, 'guest')
  const auth = channel.seal(Buffer.from(JSON.stringify({
    sig: sign(identity, 'handshake-guest', transcript),
    proof: proofOf(allow.token, 'guest', transcript).toString('base64url'),
    name: cleanName(name),
  })))
  return { channel, auth, hostKey: host.key }
}

/** Throws unless the guest holds the key they claim and is either pinned or knows a code that still works. */
export function hostVerify(
  step: { channel: Channel; transcript: Buffer; guestKey: string }, authBytes: Buffer,
  allow: { pinnedKey?: string; token?: string },
): { name: string } {
  const auth = parse(step.channel.open(authBytes))
  needText(auth.sig, auth.name)
  if (!verify(step.guestKey, 'handshake-guest', step.transcript, auth.sig)) throw new Error('bad guest signature')
  if (allow.pinnedKey) {
    if (allow.pinnedKey !== step.guestKey) throw new Error('This room already has two people. Ask for a new code.')
    return { name: cleanName(auth.name) }
  }
  if (!allow.token) throw new Error('This code has expired. Ask your friend to type /room create again.')
  if (!isProof(auth.proof, proofOf(allow.token, 'guest', step.transcript))) throw new Error('This code does not open this room.')
  return { name: cleanName(auth.name) }
}
