import { randomBytes } from 'node:crypto'

/** What an invite code carries. `token` is a one-time secret: treat the code like a password. */
export type Invite = {
  room: string
  hostKey: string
  token: string
  addresses: { host: string; port: number }[]
  expiresAt: number
}

const PREFIX = 'room1_'

export const createToken = (): string => randomBytes(16).toString('base64url')

export const encodeInvite = (invite: Invite): string =>
  PREFIX + Buffer.from(JSON.stringify({
    r: invite.room, k: invite.hostKey, t: invite.token, e: invite.expiresAt,
    a: invite.addresses.map(a => [a.host, a.port]),
  })).toString('base64url')

export function decodeInvite(code: string, now = Date.now()): Invite {
  const bad = new Error('That is not a valid invite code.')
  const text = code.trim()
  if (!text.startsWith(PREFIX) || text.length > 4096) throw bad
  let raw: any
  try {
    raw = JSON.parse(Buffer.from(text.slice(PREFIX.length), 'base64url').toString())
  } catch {
    throw bad
  }
  const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 128
  if (!raw || !isText(raw.r) || !isText(raw.k) || !isText(raw.t) || !Number.isSafeInteger(raw.e)) throw bad
  if (!Array.isArray(raw.a) || raw.a.length === 0 || raw.a.length > 16) throw bad
  const addresses = raw.a.map((a: unknown) => {
    if (!Array.isArray(a) || !isText(a[0]) || !Number.isInteger(a[1]) || a[1] < 1 || a[1] > 65535) throw bad
    return { host: a[0], port: a[1] as number }
  })
  if (raw.e <= now) throw new Error('That invite code has expired. Ask for a new one.')
  return { room: raw.r, hostKey: raw.k, token: raw.t, addresses, expiresAt: raw.e }
}
