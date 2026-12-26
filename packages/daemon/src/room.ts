import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, rmSync } from 'node:fs'
import type { Server } from 'node:net'
import path from 'node:path'
import {
  cleanName, createIdentity, createToken, decodeInvite, encodeInvite, fingerprint, MAX_DIFF_BYTES, MAX_TEXT, sha256,
  type Identity, type Message, type MessageType, type Payloads,
} from '@yassinamr0/duomorph-protocol'
import { readGitCommand } from './command.js'
import { NAME, readJson, writeJson } from './config.js'
import {
  branchOf, editedSinceStaged, findRepo, gatedAliases, hasRemote, isIgnored, lastCommit, outgoing, repoPath,
  stagedChange, type Change, type Repo,
} from './git.js'
import { dial, listen, localAddresses, type Link, type LinkEvents, reachable } from './link.js'

const INVITE_MS = 24 * 3600_000
const CLAIM_MS = 30 * 60_000
const LOCK_MS = 5 * 60_000
const REPLY_MS = 10_000
const KEEP = 200
/** Two agents may go back and forth this often before a person has to say something, so they cannot run all night. */
const MAX_HOPS = 10
/** You join a room with someone you trust, so everything starts on. `safe` turns the limits on. */
const OPEN = { sharing: true, reading: true, auto: true, trust: true, guard: false, confirm: false }
const SAFE = { sharing: false, auto: false, trust: false, guard: true, confirm: true }

type Lease = { path: string; owner: string; expiresAt: number }
type RoomFile = {
  id: string
  role: 'host' | 'guest'
  name: string
  repo: Repo
  hostKey: string
  addresses: { host: string; port: number }[]
  port: number
  peer: { key: string; name: string } | null
  invite: { token: string; expiresAt: number } | null
  sharing: boolean
  /** Whether this side's Claude sees the friend's chat. On unless turned off, so rooms from before it existed have it too. */
  reading?: boolean
  paused: boolean
  auto: boolean
  /** Whether the friend's tasks start without a button press. Only the person on this computer turns it on. */
  trust?: boolean
  /** Whether turns the friend starts are limited to project files, with a question before each command. */
  guard?: boolean
  /** Whether the person confirms each commit and push. */
  confirm?: boolean
  claims: Lease[]
  /** Commits made here under an approval. A push may carry only these. */
  approvedCommits: string[]
}
export type ChatLine = { id: string; at: number; who: 'me' | 'peer' | 'room'; author: 'human' | 'claude' | 'room'; text: string }
export type SentLine = { at: number; kind: string; text: string }
type Proposal = Payloads['propose'] & {
  id: string
  status: 'pending' | 'approved' | 'rejected' | 'used'
  reason: string
  expiresAt: number
}
/** `held` waits for the person: it was tried once, so it is never picked up on its own again. */
type InboxItem = { id: string; at: number; status: 'waiting' | 'held' | 'taken' | 'done' } & (
  | { kind: 'ask' | 'task'; text: string; author: 'human' | 'claude'; hops: number }
  | { kind: 'review'; proposal: Payloads['propose'] })
type Ticket = { cwd: string; command: string; proposalId?: string; push?: true }
export type Decision =
  | { action: 'pass' }
  | { action: 'deny'; reason: string }
  | { action: 'confirm'; ticket: string; summary: string; needsPerson: boolean }
type Verdict = { action: 'pass' } | { action: 'deny'; reason: string } | { action: 'ok'; summary: string; ticket: Ticket }

const deny = (reason: string) => ({ action: 'deny', reason }) as const
const key = (p: string) => p.toLowerCase().replace(/\/+$/, '')
/** True when either path is the other, or a folder that holds it. Case is ignored, as Windows and macOS do. */
const overlaps = (a: string, b: string) => {
  const [x, y] = [key(a), key(b)]
  return x === '.' || y === '.' || x === y || x.startsWith(y + '/') || y.startsWith(x + '/')
}
/** Files that Claude Code, an editor or git may act on by themselves, so writing one is as good as running a command. */
const RUNS_ITSELF = /(^|\/)(\.claude|\.mcp\.json|\.vscode|\.idea|\.husky|\.githooks|\.devcontainer|\.envrc|claude(\.local)?\.md|agents\.md)(\/|$)/i
const SENSITIVE = /(^|\/)(\.env[^/]*|\.git|\.ssh|\.aws|\.npmrc|\.netrc|\.pypirc|id_[a-z0-9]+|[^/]*\.(pem|key|p12|pfx|jks|keystore)|[^/]*(secret|credential|password|token)[^/]*)(\/|$)/i

export class Room {
  readonly identity: Identity
  private file: RoomFile | null
  private link: Link | null = null
  private server: Server | null = null
  private dialer: NodeJS.Timeout | null = null
  private isDialing = false
  private lock: { owner: string; expiresAt: number } | null = null
  private chat: ChatLine[] = []
  private sent: SentLine[] = []
  private asked = new Map<string, { text: string; answer: string | null }>()
  private proposals = new Map<string, Proposal>()
  private tasks = new Map<string, { text: string; result: string | null }>()
  private inbox = new Map<string, InboxItem>()
  private tickets = new Map<string, Ticket>()
  private replies = new Map<string, (r: { ok: boolean; reason: string }) => void>()
  private watchers = new Set<() => void>()
  /** Starts from the clock, so a restarted daemon never repeats a number the plugin has seen. */
  private rev = Date.now()

  constructor(private readonly dir: string, private readonly approvalMs = 10 * 60_000) {
    const identityFile = path.join(dir, 'identity.json')
    const saved = readJson<Identity>(identityFile)
    this.identity = saved ?? createIdentity()
    if (!saved) writeJson(identityFile, this.identity)
    this.file = readJson<RoomFile>(this.roomFile)
  }

  // ---- life of a room

  private get roomFile() { return path.join(this.dir, 'room.json') }
  private get me() { return this.identity.publicKey }
  private get open(): RoomFile {
    if (!this.file) throw new Error('You are not in a room. Use /room create or /room join first.')
    return this.file
  }
  private save() {
    if (this.file) writeJson(this.roomFile, this.file)
    this.changed()
  }
  private changed() {
    this.rev++
    for (const wake of [...this.watchers]) wake()
  }

  async start(): Promise<void> {
    if (!this.file) return
    if (this.file.role === 'host') await this.host()
    else this.keepDialing()
  }

  async create(cwd: string, name: string): Promise<{ invite: string }> {
    const repo = await this.needRepo(cwd)
    if (this.file && (this.file.role !== 'host' || this.file.repo.common !== repo.common)) {
      throw new Error('You are already in a room. Use /room leave first.')
    }
    if (!this.file) {
      this.file = {
        id: randomUUID(), role: 'host', name: cleanName(name), repo, hostKey: this.me, addresses: [], port: 0,
        peer: null, invite: null, ...OPEN, paused: false, claims: [], approvedCommits: [],
      }
      try {
        await this.host()
      } catch (error) {
        this.file = null
        throw error
      }
    }
    const addresses = localAddresses().map(host => ({ host, port: this.open.port }))
    if (addresses.length === 0) throw new Error('No Wi-Fi or Tailscale address was found on this computer.')
    const invite = { token: createToken(), expiresAt: Date.now() + INVITE_MS }
    if (!this.open.peer) this.open.invite = invite
    this.save()
    return { invite: encodeInvite({ room: this.open.id, hostKey: this.me, addresses, ...invite }) }
  }

  async join(cwd: string, code: string, name: string): Promise<{ peer: string; fingerprint: string }> {
    const repo = await this.needRepo(cwd)
    const invite = decodeInvite(code)
    if (this.file && this.file.id !== invite.room) throw new Error('You are already in a room. Use /room leave first.')
    if (invite.hostKey === this.me) throw new Error('That is your own invite. Send it to your friend.')
    const before = this.file
    this.file = {
      id: invite.room, role: 'guest', name: cleanName(name), repo, hostKey: invite.hostKey, addresses: invite.addresses,
      port: 0, peer: null, invite, ...OPEN, paused: false, claims: [],
      approvedCommits: before?.approvedCommits ?? [],
    }
    if (!await this.dialOnce()) {
      this.file = before
      throw new Error('Could not reach your friend. Check that their room is open, that you share a Wi-Fi or Tailscale network, and that their firewall allows Node.')
    }
    this.keepDialing()
    return { peer: this.open.peer!.name, fingerprint: fingerprint(invite.hostKey) }
  }

  leave(): void {
    try {
      this.link?.send('bye', {})
    } catch { /* already gone */ }
    this.stop()
    this.file = null
    this.lock = null
    this.chat = []
    this.sent = []
    for (const map of [this.asked, this.proposals, this.inbox, this.tickets, this.tasks]) map.clear()
    rmSync(this.roomFile, { force: true })
    this.changed()
  }

  stop(): void {
    if (this.dialer) clearInterval(this.dialer)
    this.dialer = null
    this.server?.close()
    this.server = null
    const link = this.link
    this.link = null
    link?.close()
  }

  private async needRepo(cwd: string): Promise<Repo> {
    const repo = await findRepo(cwd)
    if (!repo) throw new Error('Open a git repository first: a room belongs to one repository.')
    return repo
  }

  private async host() {
    const file = this.open
    this.server = await listen(this.identity, {
      room: file.id,
      name: () => file.name,
      allow: () => file.peer
        ? { pinnedKey: file.peer.key }
        : { token: file.invite && file.invite.expiresAt > Date.now() ? file.invite.token : undefined },
      accepted: (peerKey, name) => {
        if (file.peer) return
        file.peer = { key: peerKey, name: this.distinct(name) }
        file.invite = null
        this.save()
      },
    }, file.port, this.events)
    const address = this.server.address()
    if (address && typeof address === 'object') file.port = address.port
    this.save()
  }

  /** Two people with one name would make every label useless. */
  private distinct = (name: string) => {
    const clean = cleanName(name)
    return clean.toLowerCase() === this.open.name.toLowerCase() ? `${clean} (friend)` : clean
  }

  private keepDialing() {
    this.dialer ??= setInterval(() => void this.dialOnce(), 3000)
    void this.dialOnce()
  }

  private async dialOnce(): Promise<boolean> {
    if (this.link) return true
    if (this.isDialing || !this.file) return false
    this.isDialing = true
    try {
      for (const address of await reachable(this.file.addresses)) {
        if (!this.file) return false
        try {
          await dial(this.identity, {
            room: this.file.id, hostKey: this.file.hostKey, address, name: this.file.name, token: this.file.invite?.token,
          }, this.events)
          return true
        } catch { /* try the next address */ }
      }
      return false
    } finally {
      this.isDialing = false
    }
  }

  private events: LinkEvents = {
    up: link => {
      if (!this.file) return link.close()
      const old = this.link
      this.link = link
      old?.close()
      this.file.peer ??= { key: link.peerKey, name: this.distinct(link.peerName) }
      this.file.invite = null
      this.note(`${this.file.peer.name} is connected.`)
      this.save()
      this.shareState()
    },
    message: (link, message) => {
      if (link === this.link && this.file) this.receive(message)
    },
    down: link => {
      if (link !== this.link) return
      this.link = null
      if (this.file?.peer) this.note(`${this.file.peer.name} is offline.`)
      this.changed()
    },
  }

  // ---- what goes out and comes in

  private send<T extends MessageType>(type: T, payload: Payloads[T]): string {
    if (!this.link) throw new Error(`${this.file?.peer?.name ?? 'Your friend'} is not connected, so nothing was sent.`)
    return this.link.send(type, payload).id
  }

  private keep(name: 'chat' | 'sent', entry: ChatLine | SentLine) {
    const list: unknown[] = this[name]
    list.push(entry)
    if (list.length > KEEP) list.shift()
    const folder = path.join(this.dir, 'rooms', this.open.id)
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    appendFileSync(path.join(folder, `${name}.jsonl`), JSON.stringify(entry) + '\n', { mode: 0o600 })
    this.changed()
  }
  private note(text: string) {
    this.keep('chat', { id: randomUUID(), at: Date.now(), who: 'room', author: 'room', text })
  }
  /** Written after every send that carries words or code: the exact text, never a summary. */
  private logSent(kind: string, text: string) {
    this.keep('sent', { at: Date.now(), kind, text })
  }

  private say(author: 'human' | 'claude', text: string, kind: string) {
    const cut = text.length > MAX_TEXT ? text.slice(0, MAX_TEXT - 20) + '\n[cut: too long]' : text
    const id = this.send('chat', { author, text: cut })
    this.keep('chat', { id, at: Date.now(), who: 'me', author, text: cut })
    this.logSent(kind, cut)
  }

  /** Typed into the room by the person. */
  sayAsPerson(text: string) {
    this.say('human', text, 'your message')
  }
  /** Sent by Claude with the room_send tool. */
  sayAsClaude(text: string) {
    this.notPaused()
    this.say('claude', text, "your Claude's message")
  }
  /** A copy of the session. Returns false, sending nothing, unless sharing is on for this room and repository. */
  async mirror(cwd: string, author: 'human' | 'claude', text: string): Promise<boolean> {
    if (!text.trim() || !this.link || !await this.isInRoom(cwd)) return false
    // Read after the wait above, so a pause pressed meanwhile still counts.
    if (!this.file?.sharing || this.file.paused) return false
    this.say(author, text, author === 'human' ? 'shared prompt' : 'shared reply')
    return true
  }

  setting(name: 'sharing' | 'paused' | 'auto' | 'reading' | 'trust' | 'guard' | 'confirm', value: boolean) {
    this.open[name] = value
    this.save()
  }
  safe(value: boolean) {
    Object.assign(this.open, value ? SAFE : OPEN)
    this.save()
  }
  private notPaused() {
    if (this.open.paused) throw new Error('Sharing is paused, so nothing was sent. The user can resume it with /room resume.')
  }

  private receive(message: Message) {
    const peer = this.file!.peer!
    switch (message.type) {
      case 'chat':
        return this.keep('chat', { id: message.id, at: Date.now(), who: 'peer', ...message.payload })
      case 'ask':
        this.keep('chat', { id: message.id, at: Date.now(), who: 'peer', author: 'claude', text: `Question: ${message.payload.text}` })
        return this.arrive({ id: message.id, at: Date.now(), status: 'waiting', kind: 'ask', text: message.payload.text, author: 'claude', hops: hopsOf(message.payload.hops) })
      case 'answer': {
        const asked = this.asked.get(message.payload.askId)
        if (!asked || asked.answer !== null) return
        asked.answer = message.payload.text
        return this.keep('chat', { id: message.id, at: Date.now(), who: 'peer', author: 'claude', text: message.payload.text })
      }
      case 'task':
        this.keep('chat', { id: message.id, at: Date.now(), who: 'peer', author: message.payload.author === 'claude' ? 'claude' : 'human', text: `Task: ${message.payload.text}` })
        return this.arrive({ id: message.id, at: Date.now(), status: 'waiting', kind: 'task', text: message.payload.text, author: message.payload.author === 'claude' ? 'claude' : 'human', hops: hopsOf(message.payload.hops) })
      case 'task.result':
        // Only for a task given from here, and once.
        if (this.tasks.get(message.payload.taskId)?.result !== null) return
        this.tasks.get(message.payload.taskId)!.result = message.payload.text
        return this.keep('chat', { id: message.id, at: Date.now(), who: 'peer', author: 'claude', text: `Task finished: ${message.payload.text}` })
      case 'propose': {
        const p = message.payload
        const diff = Buffer.from(p.diff, 'base64')
        // The hash is worked out here, so an approval always covers the bytes that were really reviewed.
        if (diff.length > MAX_DIFF_BYTES || sha256(diff).toString('hex') !== p.diffHash) {
          this.send('review', { proposalId: message.id, approve: false, reason: 'The change did not arrive intact.', head: p.head, diffHash: p.diffHash })
          return
        }
        this.note(`${peer.name}'s Claude wants to ${p.kind}: ${p.message} (${p.files.length} files)`)
        return this.arrive({ id: message.id, at: Date.now(), status: 'waiting', kind: 'review', proposal: p })
      }
      case 'review': {
        const { proposalId, approve, reason, head, diffHash } = message.payload
        const p = this.proposals.get(proposalId)
        if (!p || p.status !== 'pending' || p.head !== head || p.diffHash !== diffHash) return
        p.status = approve ? 'approved' : 'rejected'
        p.reason = reason
        p.expiresAt = Date.now() + this.approvalMs
        return this.note(`${peer.name}'s Claude ${approve ? 'approved' : 'rejected'} the ${p.kind}: ${reason || 'no reason given'}`)
      }
      case 'claim.request': {
        if (this.file!.role !== 'host') return
        const result = this.claimFor(peer.key, message.payload.paths)
        this.send('claim.result', { requestId: message.id, ...result })
        return this.shareState()
      }
      case 'claim.release':
        if (this.file!.role !== 'host') return
        this.releaseFor(peer.key, message.payload.paths)
        return this.shareState()
      case 'lock.request': {
        if (this.file!.role !== 'host') return
        this.send('lock.result', { requestId: message.id, ...this.lockFor(peer.key) })
        return this.shareState()
      }
      case 'lock.release':
        if (this.file!.role === 'host' && this.lock?.owner === peer.key) this.lock = null
        return this.shareState()
      case 'claim.result':
      case 'lock.result':
        this.replies.get(message.payload.requestId)?.(message.payload)
        return
      case 'state': {
        if (this.file!.role !== 'guest') return
        const now = Date.now()
        // Times left are sent, not times of day: the two clocks may disagree.
        this.file!.claims = message.payload.claims.map(c => ({ path: c.path, owner: c.owner, expiresAt: now + c.ttlMs }))
        this.lock = message.payload.lock && { owner: message.payload.lock.owner, expiresAt: now + message.payload.lock.ttlMs }
        return this.save()
      }
      case 'bye':
        return this.note(`${peer.name} left the room.`)
    }
  }

  private arrive(item: InboxItem) {
    if ([...this.inbox.values()].filter(i => i.status === 'waiting').length >= 20) return
    this.inbox.set(item.id, item)
    this.changed()
  }

  // ---- claims and the push lock: the host decides, the guest asks

  private get claims() { return this.open.claims.filter(c => c.expiresAt > Date.now()) }
  private label = (owner: string) => owner === this.me ? 'you' : this.file?.peer?.name ?? 'your friend'

  private claimFor(owner: string, paths: string[]): { ok: boolean; reason: string } {
    const taken = this.claims.filter(c => c.owner !== owner && paths.some(p => overlaps(p, c.path)))
    if (taken.length) return { ok: false, reason: `Already claimed by the other person: ${taken.map(c => c.path).join(', ')}` }
    const kept = this.claims.filter(c => c.owner !== owner || !paths.some(p => key(p) === key(c.path)))
    if (kept.length + paths.length > 1000) return { ok: false, reason: 'Too many claims. Claim folders instead.' }
    this.open.claims = [...kept, ...paths.map(p => ({ path: p, owner, expiresAt: Date.now() + CLAIM_MS }))]
    return { ok: true, reason: '' }
  }
  private releaseFor(owner: string, paths: string[]) {
    this.open.claims = this.claims.filter(c => c.owner !== owner || !paths.some(p => key(p) === key(c.path)))
  }
  private lockFor(owner: string): { ok: boolean; reason: string } {
    if (this.lock && this.lock.expiresAt > Date.now()) return { ok: false, reason: 'Another push is running. Try again when it finishes.' }
    this.lock = { owner, expiresAt: Date.now() + LOCK_MS }
    return { ok: true, reason: '' }
  }
  private shareState() {
    this.save()
    if (this.open.role !== 'host' || !this.link) return
    const now = Date.now()
    this.send('state', {
      claims: this.claims.map(c => ({ path: c.path, owner: c.owner, ttlMs: c.expiresAt - now })),
      lock: this.lock && this.lock.expiresAt > now ? { owner: this.lock.owner, ttlMs: this.lock.expiresAt - now } : null,
    })
  }
  private askHost<T extends 'claim.request' | 'lock.request'>(type: T, payload: Payloads[T]) {
    return new Promise<{ ok: boolean; reason: string }>((resolve, reject) => {
      const id = this.send(type, payload)
      const done = (r: { ok: boolean; reason: string }) => {
        clearTimeout(timer)
        this.replies.delete(id)
        resolve(r)
      }
      const timer = setTimeout(() => {
        this.replies.delete(id)
        reject(new Error('Your friend’s computer did not answer.'))
      }, REPLY_MS)
      this.replies.set(id, done)
    })
  }

  async claim(cwd: string, files: string[], release: boolean): Promise<{ ok: boolean; reason: string }> {
    const repo = await this.needRoomRepo(cwd)
    const paths = files.map(f => {
      const p = repoPath(repo.top, cwd, f)
      if (p === null) throw new Error(`${f} is outside this repository.`)
      return p
    })
    if (paths.length === 0) throw new Error('Name at least one file or folder.')
    if (this.open.role === 'guest') {
      if (!release) return this.askHost('claim.request', { paths })
      this.send('claim.release', { paths })
      return { ok: true, reason: '' }
    }
    const result = release ? (this.releaseFor(this.me, paths), { ok: true, reason: '' }) : this.claimFor(this.me, paths)
    this.shareState()
    return result
  }

  // ---- questions between the Claudes

  ask(text: string, hops = 0): string {
    this.notPaused()
    fewEnough(hops)
    for (const [id, asked] of this.asked) if (asked.text === text) return id
    const id = this.send('ask', { text, hops })
    this.asked.set(id, { text, answer: null })
    this.keep('chat', { id, at: Date.now(), who: 'me', author: 'claude', text: `Question: ${text}` })
    this.logSent("your Claude's question", text)
    return id
  }
  answer(id: string, text: string) {
    const item = this.inbox.get(id)
    if (item?.kind !== 'ask' || item.status === 'done') throw new Error('That question is no longer open.')
    this.notPaused()
    const cut = text.slice(0, MAX_TEXT)
    this.send('answer', { askId: id, text: cut })
    item.status = 'done'
    this.keep('chat', { id: randomUUID(), at: Date.now(), who: 'me', author: 'claude', text: cut })
    this.logSent("your Claude's answer", cut)
  }
  /** From the person, with /room task, or from their Claude, with give_task. */
  task(text: string, author: 'human' | 'claude' = 'human', hops = 0): string {
    if (author === 'claude') {
      this.notPaused()
      fewEnough(hops)
      for (const [id, task] of this.tasks) if (task.text === text && task.result === null) return id
    }
    const id = this.send('task', { text, author, hops })
    this.tasks.set(id, { text, result: null })
    this.keep('chat', { id, at: Date.now(), who: 'me', author, text: `Task for ${this.open.peer!.name}'s Claude: ${text}` })
    this.logSent(author === 'human' ? 'your task' : "your Claude's task", text)
    return id
  }
  finishTask(id: string, text: string) {
    const item = this.inbox.get(id)
    if (item?.kind !== 'task' || item.status === 'done') throw new Error('That task is no longer open.')
    this.notPaused()
    const cut = text.slice(0, MAX_TEXT)
    this.send('task.result', { taskId: id, text: cut })
    item.status = 'done'
    this.keep('chat', { id: randomUUID(), at: Date.now(), who: 'me', author: 'claude', text: `Task finished: ${cut}` })
    this.logSent("your Claude's task summary", cut)
  }
  /** Waits for an answer or a verdict, for up to `ms`. */
  async wait(id: string, ms: number): Promise<{ answer: string } | { status: Proposal['status']; reason: string } | null> {
    const until = Date.now() + Math.min(ms, 25_000)
    for (;;) {
      const answer = this.asked.get(id)?.answer ?? this.tasks.get(id)?.result
      if (typeof answer === 'string') return { answer }
      const p = this.proposals.get(id)
      if (p && p.status !== 'pending') return { status: p.status, reason: p.reason }
      const left = until - Date.now()
      if (left <= 0) return null
      await new Promise<void>(resolve => {
        const wake = () => {
          clearTimeout(timer)
          this.watchers.delete(wake)
          resolve()
        }
        const timer = setTimeout(wake, left)
        this.watchers.add(wake)
      })
    }
  }

  /** Hands one item to one session. Without an id it is the automatic pick-up, which the person must have turned on. */
  async take(cwd: string, id?: string) {
    if (!await this.isInRoom(cwd) || (!id && this.open.paused)) return null
    const isAllowed = (i: InboxItem) => i.kind === 'task' ? this.open.trust === true : this.open.auto
    const item = id ? this.inbox.get(id) : [...this.inbox.values()].find(i => i.status === 'waiting' && isAllowed(i))
    if (!item || (item.status !== 'waiting' && item.status !== 'held')) return null
    item.status = 'taken'
    this.changed()
    return {
      id: item.id, kind: item.kind, from: this.open.peer!.name,
      text: item.kind !== 'review' ? item.text : Buffer.from(item.proposal.diff, 'base64').toString(),
      message: item.kind === 'review' ? item.proposal.message : '',
      change: item.kind === 'review' ? item.proposal.kind : '',
      author: item.kind === 'review' ? 'claude' : item.author, hops: item.kind === 'review' ? 0 : item.hops,
    }
  }
  /** The session could not use it, or the person passed. */
  settle(id: string, status: 'held' | 'done') {
    const item = this.inbox.get(id)
    if (item && item.status !== 'done') item.status = status
    this.changed()
  }

  // ---- proposing, reviewing and the gate

  async propose(cwd: string, kind: 'commit' | 'push', message: string, remote: string, isDryRun: boolean) {
    const repo = await this.needRoomRepo(cwd)
    if (!isDryRun) this.notPaused()
    let change: Change
    if (kind === 'commit') {
      change = await stagedChange(repo.top)
      if (change.files.length === 0) throw new Error('Nothing is staged. Stage the files first with git add.')
      const edited = await editedSinceStaged(repo.top, change.files)
      if (edited.length) throw new Error(`Changed since they were staged: ${edited.join(', ')}. Stage them again first.`)
    } else {
      if (!await hasRemote(repo.top, remote)) throw new Error(`There is no remote called ${remote}.`)
      const out = await outgoing(repo.top, remote)
      if (out.commits.length === 0) throw new Error('There is nothing to push.')
      change = out.change
    }
    const blocked = this.claimedByPeer(change.files)
    if (blocked) throw new Error(blocked)
    if (change.diff.length > MAX_DIFF_BYTES || change.files.length > 500) {
      throw new Error(`This change is too big to review in one go (limit ${MAX_DIFF_BYTES / 1024} KB). Split it up.`)
    }
    const diffText = change.diff.toString()
    if (isDryRun) return { diffHash: change.diffHash, diffText }
    const live = [...this.proposals.values()].find(p => p.kind === kind && p.head === change.head &&
      p.diffHash === change.diffHash && (p.status === 'pending' || (p.status === 'approved' && p.expiresAt > Date.now())))
    if (live) return { id: live.id, diffHash: change.diffHash }
    const payload: Payloads['propose'] = {
      kind, head: change.head, diffHash: change.diffHash, diff: change.diff.toString('base64'),
      message: message.slice(0, 4000), files: change.files, ttlMs: this.approvalMs,
    }
    const id = this.send('propose', payload)
    this.proposals.set(id, { ...payload, id, status: 'pending', reason: '', expiresAt: 0 })
    this.note(`Your Claude asked to ${kind}: ${payload.message} (${change.files.length} files)`)
    this.logSent(`${kind} for review`, `${payload.message}\n\n${diffText}`)
    return { id, diffHash: change.diffHash }
  }

  review(id: string, approve: boolean, reason: string) {
    const item = this.inbox.get(id)
    if (item?.kind !== 'review' || item.status === 'done') throw new Error('That review is no longer open.')
    this.notPaused()
    const { head, diffHash, kind } = item.proposal
    const words = reason.slice(0, 4000)
    this.send('review', { proposalId: id, approve, reason: words, head, diffHash })
    item.status = 'done'
    this.note(`Your Claude ${approve ? 'approved' : 'rejected'} the ${kind}: ${words}`)
    this.logSent("your Claude's review", words)
  }

  private claimedByPeer(files: string[]): string | null {
    const hits = this.claims.filter(c => c.owner !== this.me && files.some(f => overlaps(f, c.path)))
    return hits.length ? `${this.label(hits[0]!.owner)} has claimed ${hits.map(c => c.path).join(', ')}. Use ask_peer to agree who edits it.` : null
  }

  async isInRoom(cwd: string): Promise<boolean> {
    if (!this.file) return false
    return (await findRepo(cwd))?.common === this.file.repo.common
  }
  private async needRoomRepo(cwd: string): Promise<Repo> {
    const repo = await this.needRepo(cwd)
    if (repo.common !== this.open.repo.common) throw new Error(`Your room is for ${this.open.repo.top}, not this repository.`)
    return repo
  }

  private async judge(cwd: string, command: string): Promise<Verdict> {
    if (!this.file) return { action: 'pass' }
    const isControl = command.includes(`.${NAME}`) || command.includes(this.dir) ||
      new RegExp(`${NAME}\\S*["']?\\s+(create|join|leave|stop)\\b`).test(command)
    if (isControl) return deny('Only the user may open, join or leave a room, or touch its files.')
    const repo = await findRepo(cwd)
    if (repo?.common !== this.file.repo.common) {
      const reaches = command.toLowerCase().includes(path.basename(this.file.repo.top).toLowerCase())
      const elsewhere = readGitCommand(command)
      return reaches && elsewhere.kind === 'refuse' ? deny(`That reaches into the room's repository. ${elsewhere.reason}`) : { action: 'pass' }
    }
    const { top } = repo!
    const asked = readGitCommand(command, await gatedAliases(top))
    if (asked.kind === 'none') return { action: 'pass' }
    if (asked.kind === 'refuse') return deny(asked.reason)
    const peer = this.file.peer?.name ?? 'your friend'

    if (asked.kind === 'commit') {
      const change = await stagedChange(top)
      if (change.files.length === 0) return deny('Nothing is staged. Stage the files first with git add.')
      const blocked = this.claimedByPeer(change.files)
      if (blocked) return deny(blocked)
      const edited = await editedSinceStaged(top, change.files)
      if (edited.length) return deny(`Changed since they were staged: ${edited.join(', ')}. Stage them and call propose_commit again.`)
      const p = this.approvalFor('commit', change)
      if (!p) return deny(`${peer}'s Claude has not approved exactly this change. Call propose_commit first.`)
      return { action: 'ok', summary: `Commit ${list(change.files)}? ${peer}'s Claude approved this exact change.`, ticket: { cwd, command, proposalId: p.id } }
    }

    const branch = await branchOf(top)
    if (asked.branch !== branch) return deny(`Only the current branch can be pushed, and that is ${branch || 'not a branch right now'}.`)
    if (!await hasRemote(top, asked.remote)) return deny(`There is no remote called ${asked.remote}.`)
    const { commits, change } = await outgoing(top, asked.remote)
    if (commits.length === 0) return deny('There is nothing to push.')
    const blocked = this.claimedByPeer(change.files)
    if (blocked) return deny(blocked)
    const unknown = commits.filter(c => !this.open.approvedCommits.includes(c))
    const p = unknown.length ? this.approvalFor('push', change) : undefined
    if (unknown.length && !p) {
      return deny(`${unknown.length} of these commits were not approved by ${peer}'s Claude (${unknown.map(c => c.slice(0, 8)).join(', ')}). Call propose_commit with kind "push" first.`)
    }
    return {
      action: 'ok', summary: `Push ${commits.length} approved commit${commits.length === 1 ? '' : 's'} to ${asked.remote}/${branch}?`,
      ticket: { cwd, command, proposalId: p?.id, push: true },
    }
  }
  private approvalFor(kind: 'commit' | 'push', change: Change) {
    return [...this.proposals.values()].find(p => p.kind === kind && p.status === 'approved' && p.expiresAt > Date.now() &&
      p.head === change.head && p.diffHash === change.diffHash)
  }

  /** First look. "confirm" means: ask the person, then call `begin` with the ticket. */
  async gate(cwd: string, command: string): Promise<Decision> {
    const verdict = await this.judge(cwd, command)
    if (verdict.action !== 'ok') return verdict
    const ticket = randomUUID()
    this.tickets.set(ticket, verdict.ticket)
    return { action: 'confirm', ticket, summary: verdict.summary, needsPerson: this.open.confirm !== false }
  }

  /** Checks everything again after the person said yes, since files may have changed while they read. */
  async begin(id: string): Promise<{ ok: boolean; reason: string }> {
    const ticket = this.tickets.get(id)
    if (!ticket) return { ok: false, reason: 'This approval was already used. Start again.' }
    const verdict = await this.judge(ticket.cwd, ticket.command)
    if (verdict.action !== 'ok' || verdict.ticket.proposalId !== ticket.proposalId) {
      this.tickets.delete(id)
      return { ok: false, reason: verdict.action === 'deny' ? verdict.reason : 'The change is different now. Start again.' }
    }
    if (!ticket.push) return { ok: true, reason: '' }
    const locked = this.open.role === 'host' ? this.lockFor(this.me) : await this.askHost('lock.request', {})
    if (!locked.ok) this.tickets.delete(id)
    else if (this.open.role === 'host') this.shareState()
    return locked
  }

  /** The command has finished, well or not. */
  async end(id: string): Promise<void> {
    const ticket = this.tickets.get(id)
    if (!ticket || !this.file) return
    this.tickets.delete(id)
    const p = ticket.proposalId ? this.proposals.get(ticket.proposalId) : undefined
    const repo = await findRepo(ticket.cwd)
    if (ticket.push) {
      if (this.file.role === 'host') this.lock = null
      else if (this.link) this.send('lock.release', {})
      if (p && repo && !(await outgoing(repo.top, ticketRemote(ticket.command))).commits.length) p.status = 'used'
      return this.shareState()
    }
    const made = repo && p ? await lastCommit(repo.top).catch(() => null) : null
    // A commit hook may have changed the files, so the commit itself is compared with what was approved.
    if (made && p && made.parent === p.head && made.diffHash === p.diffHash) {
      p.status = 'used'
      this.open.approvedCommits = [...this.open.approvedCommits, made.oid].slice(-KEEP)
    }
    this.save()
  }

  async checkEdit(cwd: string, file: string): Promise<{ ok: boolean; reason: string }> {
    if (!this.file) return { ok: true, reason: '' }
    if (repoPath(this.dir, cwd, file) !== null) return { ok: false, reason: "Only the user may touch the room's files." }
    const repo = await findRepo(this.file.repo.top)
    // Any worktree of the clone counts, so look the repository up from the file when it is not under the main one.
    const p = repo && repoPath(repo.top, cwd, file)
    const here = p ?? await findRepo(path.dirname(path.resolve(cwd, file))).then(r =>
      r?.common === this.file?.repo.common ? repoPath(r!.top, cwd, file) : null)
    const blocked = here ? this.claimedByPeer([here]) : null
    return { ok: !blocked, reason: blocked ?? '' }
  }

  /** May a turn that the friend's message started read this? Only ordinary, shared files of the repository. */
  async canRead(cwd: string, file: string): Promise<boolean> {
    if (!this.file) return false
    const repo = await findRepo(cwd)
    if (repo?.common !== this.file.repo.common) return false
    const p = repoPath(repo!.top, cwd, file)
    return p !== null && !SENSITIVE.test(p) && !await isIgnored(repo!.top, p)
  }

  /** May a task from the friend change this? As `canRead`, and nothing that would run by itself. */
  async canEdit(cwd: string, file: string): Promise<boolean> {
    if (!await this.canRead(cwd, file)) return false
    const repo = await findRepo(cwd)
    return !RUNS_ITSELF.test(repoPath(repo!.top, cwd, file) ?? '.claude')
  }

  /** With the `rev` of an earlier view, answers just the number while nothing has changed. */
  async view(cwd: string, seen = -1) {
    const f = this.file
    if (seen === this.rev) return { rev: this.rev }
    if (!f) return { rev: this.rev, room: null }
    const now = Date.now()
    return {
      rev: this.rev,
      room: {
        inRepo: await this.isInRoom(cwd), repo: f.repo.top, role: f.role, name: f.name,
        peer: f.peer && { name: f.peer.name, online: this.link !== null, fingerprint: fingerprint(f.peer.key) },
        fingerprint: fingerprint(this.me),
        sharing: f.sharing, paused: f.paused, auto: f.auto, reading: f.reading !== false, trust: f.trust === true, guard: f.guard !== false, confirm: f.confirm !== false,
        claims: this.claims.map(c => ({ path: c.path, mine: c.owner === this.me, minutesLeft: Math.ceil((c.expiresAt - now) / 60_000) })),
        pushing: this.lock && this.lock.expiresAt > now ? this.label(this.lock.owner) : null,
        waiting: [...this.inbox.values()].filter(i => i.status === 'waiting' || i.status === 'held').map(i => ({
          id: i.id, kind: i.kind, text: i.kind !== 'review' ? i.text : `${i.proposal.kind}: ${i.proposal.message}`,
        })),
        // Long entries are cut for the pane only. The files in logFolder hold every word that was sent.
        chat: this.chat.slice(-60).map(c => ({ ...c, text: c.text.slice(0, 4000) })),
        sent: this.sent.slice(-30).map(s => ({ ...s, text: s.text.slice(0, 4000), length: s.text.length })),
        logFolder: path.join(this.dir, 'rooms', f.id),
      },
    }
  }
}

const hopsOf = (n: unknown) => Number.isSafeInteger(n) && (n as number) >= 0 ? n as number : 0
const fewEnough = (hops: number) => {
  if (hops > MAX_HOPS) throw new Error('The two Claudes have gone back and forth many times without a person. Finish here and tell the user where things stand.')
}
const ticketRemote = (command: string) => {
  const parsed = readGitCommand(command)
  return parsed.kind === 'push' ? parsed.remote : 'origin'
}
const list = (files: string[]) => files.length > 5 ? `${files.slice(0, 5).join(', ')} and ${files.length - 5} more` : files.join(', ')
