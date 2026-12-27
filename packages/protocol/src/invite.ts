import { hkdfSync, randomBytes } from 'node:crypto'
import { sha256 } from './crypto.js'

/** What a code stands for. `token` is a secret only the two sides know: treat a code like a password. */
export type Invite = {
  code: string
  /** Where the two meet on a relay. It is worked out from the code, and the code cannot be worked out from it. */
  room: string
  token: string
  /** Set when the room uses another relay than the usual one. */
  relay: string | null
}

/** No i, l, o or u: they are read as 1, 1, 0 and v by people. */
const LETTERS = '0123456789abcdefghjkmnpqrstvwxyz'
const SECRET_BYTES = 16
const SECRET_LETTERS = 26
const CODE = /\bduo-([0-9a-z]{28})(?:@([a-z0-9.-]+(?::\d{1,5})?))?(?![0-9a-z@])/i

function toLetters(bytes: Buffer): string {
  let bits = 0n
  for (const byte of bytes) bits = bits << 8n | BigInt(byte)
  let text = ''
  for (let i = 0; i < SECRET_LETTERS; i++, bits >>= 5n) text = LETTERS[Number(bits & 31n)] + text
  return text
}
function fromLetters(text: string): Buffer {
  let bits = 0n
  for (const letter of text) bits = bits << 5n | BigInt(LETTERS.indexOf(letter))
  return Buffer.from((bits & (1n << 128n) - 1n).toString(16).padStart(SECRET_BYTES * 2, '0'), 'hex')
}
/** Two letters that catch a typing mistake, so that a wrong code is not just a room where nobody comes. */
const check = (letters: string): string => {
  const [a, b] = sha256(`duomorph/v2/code\0${letters}`)
  return LETTERS[a! & 31]! + LETTERS[b! & 31]!
}
const derive = (secret: Buffer, what: string) =>
  Buffer.from(hkdfSync('sha256', secret, '', `duomorph/v2/${what}`, 32)).toString('base64url')

export function createCode(relay: string | null = null): string {
  const letters = toLetters(randomBytes(SECRET_BYTES))
  return `duo-${letters}${check(letters)}${relay ? `@${relay}` : ''}`
}

/** Finds the code in whatever was pasted. */
export function readCode(pasted: string): Invite {
  if (/\broom1_/.test(pasted)) throw new Error('That code is from an older version. Update the plugin on both computers, then make a new code.')
  const [, typed, relay] = CODE.exec(pasted.slice(0, 4096)) ?? []
  const text = typed?.toLowerCase().replace(/o/g, '0').replace(/[il]/g, '1').replace(/u/g, 'v')
  const letters = text?.slice(0, SECRET_LETTERS)
  if (!letters || check(letters) !== text!.slice(SECRET_LETTERS)) {
    throw new Error('That is not a complete room code. Copy all of it: it starts with duo-')
  }
  const secret = fromLetters(letters)
  return {
    code: `duo-${text}${relay ? `@${relay.toLowerCase()}` : ''}`,
    room: derive(secret, 'room'), token: derive(secret, 'token'), relay: relay?.toLowerCase() ?? null,
  }
}
