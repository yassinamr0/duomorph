import { randomUUID } from 'node:crypto'
import { sign, verify, type Identity } from './crypto.js'

export const PROTOCOL_VERSION = 2
/** Larger diffs are refused, never cut: a reviewer must see everything they approve. */
export const MAX_DIFF_BYTES = 200 * 1024
export const MAX_TEXT = 20_000
/** A project or a picture travels in pieces of this size. In a message they stay under the megabyte a relay passes on. */
export const PACK_PIECE = 512 * 1024

/** A version of a file: the name git gives its contents, with `x` behind it for a program. Empty when the file is not there. */
export type FileVersion = string
/** `was`: what the change started from. `past`: what both sides agreed on before, newest last. */
export type SyncFile = { path: string; is: FileVersion; size: number; seq?: number; was?: FileVersion; past?: FileVersion[] }

export type Claim = { path: string; owner: string; ttlMs: number }

export type Payloads = {
  /**
   * Something a person or a Claude said. `ask` wants the other side's Claude to answer. `hops` counts how many times
   * in a row the Claudes passed this on without a person, and `ended` says the sender's side stopped it there.
   * With `turn` it closes the live messages of that turn, and is the text to keep. `pictures` went ahead, as `picture`.
   */
  chat: { author: 'human' | 'claude'; text: string; ask?: boolean; hops?: number; turn?: string; ended?: boolean; pictures?: string[] }
  /** A piece of a picture, for a chat message that follows. Only for a side that has told its version: 0.3 does not know it. */
  picture: { id: string; at: number; size: number; data: string }
  /** What a Claude is doing right now. Nothing is lost when one goes missing. */
  live: { turn: string; part: 'doing' | 'text'; text: string }
  /**
   * Hashes that say which project this side has open, so both know whether it is the same one, and the commit it is at.
   * `isAway`: this computer is on, but Claude Code is closed there. `version` is that of the program, from 0.4 on.
   */
  project: { ids: string[]; head?: string; version?: string; isAway?: boolean }
  /** Commits of a project, as a git bundle the other side can ask for. With size 0 it only says where this side is. `isPart` needs earlier ones. */
  'pack.offer': { id: string; name: string; branch: string; head: string; ids: string[]; size: number; hash: string; isPart: boolean }
  'pack.want': { id: string; at: number }
  'pack.data': { id: string; at: number; data: string }
  /** `part`: what the pack builds on is missing here. `held`: the person has to allow it first. `off`: they do not want it. */
  'pack.result': { id: string; status: 'ok' | 'held' | 'part' | 'off' | 'no'; reason: string }
  /** From 0.7 on: the other side tried to share a project and could not. What went wrong stays there, as it can hold names of folders. */
  'pack.failed': Record<string, never>
  /**
   * Live sync, from 0.5 on. The guest is ready, has everything of `id` up to number `seq`, and knows these commits.
   * The host answers with `sync.start`, and with all that came after it. `base` is a commit to begin from when the two do not know each other's numbers.
   */
  'sync.open': { id: string; seq: number; heads: string[] }
  'sync.start': { id: string; base?: string }
  /** From the host: these versions are agreed. */
  'sync.set': { id: string; files: SyncFile[] }
  /** From the guest: may these be agreed? Each is answered with a `sync.set` for that file, or with `sync.no`. */
  'sync.ask': { id: string; files: SyncFile[] }
  /** `isClash` comes from the guest: both changed the same lines, and its side combines them. */
  'sync.no': { id: string; path: string; reason: string; isClash?: boolean }
  'sync.want': { oid: string; at: number }
  'sync.data': { oid: string; at: number; data: string }
  /** This side takes nothing until it opens or starts again. */
  'sync.stop': Record<string, never>
  /** `chat`, `picture`, `propose` and `review` are sent again after a lost connection until this comes back. */
  ack: { id: string }
  'claim.request': { paths: string[] }
  'claim.result': { requestId: string; ok: boolean; reason: string }
  'claim.release': { paths: string[] }
  'lock.request': Record<string, never>
  'lock.result': { requestId: string; ok: boolean; reason: string }
  'lock.release': Record<string, never>
  /** Sent by the host, who alone decides claims and the push lock. */
  state: { claims: Claim[]; lock: { owner: string; ttlMs: number } | null }
  /** With `tip` the change is committed already, as all that came after `head` up to there: the other side was away. */
  propose: {
    tip?: string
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
}
export type MessageType = keyof Payloads
export type Message<T extends MessageType = MessageType> = {
  [K in T]: { v: 2; room: string; id: string; from: string; at: number; type: K; payload: Payloads[K] }
}[T]

type Check = (v: unknown) => boolean
const text = (max: number, min = 0): Check => v => typeof v === 'string' && v.length <= max && v.length >= min
const maybe = (check: Check): Check => v => v === undefined || check(v)
const count: Check = v => Number.isSafeInteger(v) && (v as number) >= 0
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
const piece = text(Math.ceil(PACK_PIECE * 4 / 3) + 8)
const empty = object({})
const version: Check = v => typeof v === 'string' && /^([0-9a-f]{40}|[0-9a-f]{64})x?$|^$/.test(v)
const oid: Check = v => typeof v === 'string' && /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(v)
const syncFiles = object({
  id, files: listOf(object({ path: text(1024, 1), is: version, size: count, seq: maybe(count), was: maybe(version), past: maybe(listOf(version, 20)) }), 200),
})

const CHECKS: { [K in MessageType]: Check } = {
  chat: object({
    author: oneOf('human', 'claude'), text: text(MAX_TEXT), ask: maybe(bool), hops: maybe(count), turn: maybe(id), ended: maybe(bool),
    pictures: maybe(listOf(id, 10)),
  }),
  picture: object({ id, at: count, size: count, data: piece }),
  live: object({ turn: id, part: oneOf('doing', 'text'), text: text(MAX_TEXT) }),
  project: object({ ids: listOf(hash, 20), head: maybe(text(64)), version: maybe(text(30)), isAway: maybe(bool) }),
  'pack.offer': object({
    id, name: text(100, 1), branch: text(250, 1), head: text(64, 40), ids: listOf(hash, 20), size: count, hash, isPart: bool,
  }),
  'pack.want': object({ id, at: count }),
  'pack.data': object({ id, at: count, data: piece }),
  'pack.result': object({ id, status: oneOf('ok', 'held', 'part', 'off', 'no'), reason }),
  'pack.failed': empty,
  'sync.open': object({ id: text(64), seq: count, heads: listOf(oid, 5) }),
  'sync.start': object({ id, base: maybe(oid) }),
  'sync.set': syncFiles,
  'sync.ask': syncFiles,
  'sync.no': object({ id, path: text(1024, 1), reason, isClash: maybe(bool) }),
  'sync.want': object({ oid, at: count }),
  'sync.data': object({ oid, at: count, data: piece }),
  'sync.stop': empty,
  ack: object({ id }),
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
    diff: text(Math.ceil(MAX_DIFF_BYTES * 4 / 3) + 8), message: reason, files: paths, ttlMs: ttl, tip: maybe(text(64)),
  }),
  review: object({ proposalId: id, approve: bool, reason, head: text(64, 1), diffHash: hash }),
  bye: empty,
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

/** Words from the other side that are shown as they are: control and direction characters could disguise them. */
export const cleanText = (text: string): string => text.replace(/(?![\n\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')

/** Names come from the other person: strip control and direction characters, and bound the length. */
export const cleanName = (name: string): string =>
  name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Friend'
