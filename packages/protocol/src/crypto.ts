import {
  createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey,
  diffieHellman, generateKeyPairSync, hkdfSync, sign as edSign, timingSafeEqual, verify as edVerify,
  type KeyObject,
} from 'node:crypto'

/** An Ed25519 identity. `publicKey` is 32 raw bytes and `privateKey` is PKCS#8 DER, both base64url. */
export type Identity = { publicKey: string; privateKey: string }

const ED_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
const X_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')

const rawPublic = (key: KeyObject): Buffer => key.export({ type: 'spki', format: 'der' }).subarray(-32)

function publicFrom(prefix: Buffer, raw: string): KeyObject {
  const bytes = Buffer.from(raw, 'base64url')
  if (bytes.length !== 32) throw new Error('bad public key length')
  return createPublicKey({ key: Buffer.concat([prefix, bytes]), format: 'der', type: 'spki' })
}

export function createIdentity(): Identity {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    publicKey: rawPublic(publicKey).toString('base64url'),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url'),
  }
}

/** Every signature names what it is for, so one can never be reused as another. */
const domained = (domain: string, data: Buffer) =>
  Buffer.concat([Buffer.from(`agent-room/v1/${domain}\0`), data])

export function sign(identity: Identity, domain: string, data: Buffer): string {
  const key = createPrivateKey({ key: Buffer.from(identity.privateKey, 'base64url'), format: 'der', type: 'pkcs8' })
  return edSign(null, domained(domain, data), key).toString('base64url')
}

export function verify(publicKey: string, domain: string, data: Buffer, signature: string): boolean {
  try {
    return edVerify(null, domained(domain, data), publicFrom(ED_PREFIX, publicKey), Buffer.from(signature, 'base64url'))
  } catch {
    return false
  }
}

export const sha256 = (data: Buffer | string): Buffer => createHash('sha256').update(data).digest()
export const hmac = (key: Buffer, data: Buffer): Buffer => createHmac('sha256', key).update(data).digest()
export const safeEqual = (a: Buffer, b: Buffer): boolean => a.length === b.length && timingSafeEqual(a, b)

/** A short form of a public key for people to compare out loud. */
export const fingerprint = (publicKey: string): string =>
  sha256(Buffer.from(publicKey, 'base64url')).toString('hex').slice(0, 16).match(/.{4}/g)!.join('-')

export function createEphemeral(): { publicKey: string; privateKey: KeyObject } {
  const { publicKey, privateKey } = generateKeyPairSync('x25519')
  return { publicKey: rawPublic(publicKey).toString('base64url'), privateKey }
}

export type Channel = { seal(plain: Buffer): Buffer; open(sealed: Buffer): Buffer }

/**
 * AES-256-GCM with one key per direction and a counter nonce. The counter is never sent, so a
 * replayed, dropped or reordered frame fails to open and the connection must be closed.
 */
export function createChannel(
  own: KeyObject, peerPublic: string, transcript: Buffer, role: 'host' | 'guest',
): Channel {
  const shared = diffieHellman({ privateKey: own, publicKey: publicFrom(X_PREFIX, peerPublic) })
  const derive = (info: string) => Buffer.from(hkdfSync('sha256', shared, transcript, `agent-room/v1/${info}`, 32))
  const hostKey = derive('host-to-guest')
  const guestKey = derive('guest-to-host')
  const [sendKey, receiveKey] = role === 'host' ? [hostKey, guestKey] : [guestKey, hostKey]
  let sent = 0n
  let received = 0n
  const nonce = (count: bigint) => {
    const bytes = Buffer.alloc(12)
    bytes.writeBigUInt64BE(count, 4)
    return bytes
  }
  return {
    seal(plain) {
      const cipher = createCipheriv('aes-256-gcm', sendKey, nonce(sent++))
      return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()])
    },
    open(sealed) {
      if (sealed.length < 16) throw new Error('frame too short')
      const decipher = createDecipheriv('aes-256-gcm', receiveKey, nonce(received++))
      decipher.setAuthTag(sealed.subarray(-16))
      return Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()])
    },
  }
}
