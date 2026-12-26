import type { KeyObject } from 'node:crypto'
import {
  createChannel, createEphemeral, hmac, safeEqual, sha256, sign, verify, type Channel, type Identity,
} from './crypto.js'
import { cleanName, PROTOCOL_VERSION } from './messages.js'

/*
 * guest -> host   hello   { v, room, key, eph }
 * host  -> guest  hello   { v, key, eph, sig }      sig covers both hellos
 * guest -> host   sealed  { sig, proof?, name }     proof = HMAC(invite token, transcript)
 * host  -> guest  sealed  { ok, name }
 *
 * The transcript hashes both hellos, so neither side's keys can be swapped in flight. The guest
 * checks the host key against the invite; the host checks the proof, or a key it already pinned.
 */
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

export type GuestStart = { hello: Buffer; ephemeral: KeyObject; room: string; hostKey: string }

export function guestHello(identity: Identity, room: string, hostKey: string): GuestStart {
  const eph = createEphemeral()
  const hello = Buffer.from(JSON.stringify({ v: PROTOCOL_VERSION, room, key: identity.publicKey, eph: eph.publicKey }))
  return { hello, ephemeral: eph.privateKey, room, hostKey }
}

export function hostHello(identity: Identity, room: string, guestBytes: Buffer):
  { hello: Buffer; channel: Channel; transcript: Buffer; guestKey: string } {
  const guest = parse(guestBytes)
  if (guest.v !== PROTOCOL_VERSION) throw new Error('the other side runs a different protocol version')
  needText(guest.room, guest.key, guest.eph)
  if (guest.room !== room) throw new Error('unknown room')
  const eph = createEphemeral()
  const core = JSON.stringify({ v: PROTOCOL_VERSION, key: identity.publicKey, eph: eph.publicKey })
  const transcript = transcriptOf(guestBytes, core)
  return {
    hello: Buffer.from(JSON.stringify({ core, sig: sign(identity, 'handshake-host', transcript) })),
    channel: createChannel(eph.privateKey, guest.eph, transcript, 'host'),
    transcript,
    guestKey: guest.key,
  }
}

export function guestAuth(
  identity: Identity, start: GuestStart, hostBytes: Buffer, name: string, token?: string,
): { channel: Channel; auth: Buffer } {
  const outer = parse(hostBytes)
  if (typeof outer.core !== 'string') throw new Error('bad handshake')
  needText(outer.sig)
  const host = parse(Buffer.from(outer.core))
  if (host.v !== PROTOCOL_VERSION) throw new Error('the other side runs a different protocol version')
  needText(host.key, host.eph)
  const transcript = transcriptOf(start.hello, outer.core)
  if (host.key !== start.hostKey || !verify(host.key, 'handshake-host', transcript, outer.sig)) {
    throw new Error('the host is not who the invite says it is')
  }
  const channel = createChannel(start.ephemeral, host.eph, transcript, 'guest')
  const auth = channel.seal(Buffer.from(JSON.stringify({
    sig: sign(identity, 'handshake-guest', transcript),
    proof: token && hmac(Buffer.from(token, 'base64url'), transcript).toString('base64url'),
    name: cleanName(name),
  })))
  return { channel, auth }
}

/** Throws unless the guest holds the key they claim and is either pinned or has a live invite. */
export function hostVerify(
  step: { channel: Channel; transcript: Buffer; guestKey: string }, authBytes: Buffer,
  allow: { pinnedKey?: string; token?: string },
): { name: string; usedToken: boolean } {
  const auth = parse(step.channel.open(authBytes))
  needText(auth.sig, auth.name)
  if (!verify(step.guestKey, 'handshake-guest', step.transcript, auth.sig)) throw new Error('bad guest signature')
  if (allow.pinnedKey) {
    if (allow.pinnedKey !== step.guestKey) throw new Error('this room already has two people')
    return { name: cleanName(auth.name), usedToken: false }
  }
  if (!allow.token || typeof auth.proof !== 'string') throw new Error('a valid invite is needed')
  const expected = hmac(Buffer.from(allow.token, 'base64url'), step.transcript)
  if (!safeEqual(expected, Buffer.from(auth.proof, 'base64url'))) throw new Error('a valid invite is needed')
  return { name: cleanName(auth.name), usedToken: true }
}
