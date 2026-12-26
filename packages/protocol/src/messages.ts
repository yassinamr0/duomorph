import { randomUUID } from 'node:crypto'
import { sign, verify, type Identity } from './crypto.js'

export const PROTOCOL_VERSION = 1
/** Larger diffs are refused, never cut: a reviewer must see everything they approve. */
export const MAX_DIFF_BYTES = 200 * 1024
export const MAX_TEXT = 20_000

export type Claim = { path: string; owner: string; ttlMs: number }

export type Payloads = {
  chat: { author: 'human' | 'claude'; text: string }
  /** `hops` counts how many agents in a row passed this on without a person. */
  ask: { text: string; hops?: number }
  answer: { askId: string; text: string }
  /** Work one person gives the other's agent. The receiving side decides whether it runs. */
  task: { text: string; author?: 'human' | 'claude'; hops?: number }
  'task.result': { taskId: string; text: string }
  'claim.request': { paths: string[] }
  'claim.result': { requestId: string; ok: boolean; reason: string }
  'claim.release': { paths: string[] }
  'lock.request': Record<string, never>
  'lock.result': { requestId: string; ok: boolean; reason: string }
  'lock.release': Record<string, never>
  /** Sent by the host, who alone decides claims and the push lock. */
  state: { claims: Claim[]; lock: { owner: string; ttlMs: number } | null }
  propose: {
    kind: 'commit' | 'push'
    head: string
    diffHash: string
    diff: string
    message: string
    files: string[]
    ttlMs: number
  }
  review: { proposalId: string; approve: boolean; reason: string; head: string; diffHash: string }
  bye: Record<string, never>
  ping: Record<string, never>
}
export type MessageType = keyof Payloads
export type Message<T extends MessageType = MessageType> = {
  [K in T]: { v: 1; room: string; id: string; from: string; at: number; type: K; payload: Payloads[K] }
}[T]

type Check = (v: unknown) => boolean
const text = (max: number, min = 0): Check => v => typeof v === 'string' && v.length <= max && v.length >= min
const bool: Check = v => typeof v === 'boolean'
const ttl: Check = v => Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= 86_400_000
const oneOf = (...values: string[]): Check => v => values.includes(v as string)
const listOf = (item: Check, max: number): Check => v => Array.isArray(v) && v.length <= max && v.every(item)
const object = (fields: Record<string, Check>): Check => v =>
  typeof v === 'object' && v !== null && !Array.isArray(v) &&
  Object.entries(fields).every(([key, check]) => check((v as Record<string, unknown>)[key]))

const id = text(64, 1)
const paths = listOf(text(1024, 1), 500)
const reason = text(4000)
const result = object({ requestId: id, ok: bool, reason })
const hash = text(64, 64)
const empty = object({})

const CHECKS: { [K in MessageType]: Check } = {
  chat: object({ author: oneOf('human', 'claude'), text: text(MAX_TEXT, 1) }),
  ask: object({ text: text(MAX_TEXT, 1) }),
  answer: object({ askId: id, text: text(MAX_TEXT) }),
  task: object({ text: text(MAX_TEXT, 1) }),
  'task.result': object({ taskId: id, text: text(MAX_TEXT) }),
  'claim.request': object({ paths }),
  'claim.result': result,
  'claim.release': object({ paths }),
  'lock.request': empty,
  'lock.result': result,
  'lock.release': empty,
  state: object({
    claims: listOf(object({ path: text(1024, 1), owner: text(64, 1), ttlMs: ttl }), 1000),
    lock: v => v === null || object({ owner: text(64, 1), ttlMs: ttl })(v),
  }),
  propose: object({
    kind: oneOf('commit', 'push'), head: text(64, 1), diffHash: hash,
    diff: text(Math.ceil(MAX_DIFF_BYTES * 4 / 3) + 8), message: reason, files: paths, ttlMs: ttl,
  }),
  review: object({ proposalId: id, approve: bool, reason, head: text(64, 1), diffHash: hash }),
  bye: empty,
  ping: empty,
}

export function createMessage<T extends MessageType>(
  identity: Identity, room: string, type: T, payload: Payloads[T],
): { message: Message<T>; bytes: Buffer } {
  const message = {
    v: PROTOCOL_VERSION, room, id: randomUUID(), from: identity.publicKey, at: Date.now(), type, payload,
  } as Message<T>
  if (!CHECKS[type](payload)) throw new Error(`invalid ${type} message`)
  const body = JSON.stringify(message)
  return { message, bytes: Buffer.from(JSON.stringify({ body, sig: sign(identity, 'message', Buffer.from(body)) })) }
}

/** Returns null for a correctly signed message of a type this version does not know. */
export function readMessage(bytes: Buffer, expected: { from: string; room: string }): Message | null {
  const envelope = JSON.parse(bytes.toString())
  if (typeof envelope?.body !== 'string' || typeof envelope?.sig !== 'string') throw new Error('bad envelope')
  if (!verify(expected.from, 'message', Buffer.from(envelope.body), envelope.sig)) throw new Error('bad signature')
  const message = JSON.parse(envelope.body)
  if (message?.v !== PROTOCOL_VERSION) throw new Error(`unsupported protocol version ${message?.v}`)
  if (message.from !== expected.from || message.room !== expected.room) throw new Error('message is for another room')
  if (!id(message.id) || !Number.isSafeInteger(message.at)) throw new Error('bad message header')
  if (typeof message.type !== 'string' || !Object.hasOwn(CHECKS, message.type)) return null
  if (!CHECKS[message.type as MessageType](message.payload)) throw new Error(`invalid ${message.type} message`)
  return message as Message
}

/** Names come from the other person: strip control and direction characters, and bound the length. */
export const cleanName = (name: string): string =>
  name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Friend'
