import { randomUUID } from 'node:crypto'
import { appendFileSync, closeSync, mkdirSync, openSync, readSync, rmSync, statSync } from 'node:fs'
import { userInfo } from 'node:os'
import path from 'node:path'
import {
  cleanName, cleanText, createCode, createIdentity, createMessage, fingerprint, MAX_DIFF_BYTES, MAX_TEXT, readCode, sha256,
  type Identity, type Message, type MessageType, type Payloads,
} from '@yassinamr0/duomorph-protocol'
import { readGitCommand } from './command.js'
import { isOlder, NAME, readJson, readOrPutAside, RELAY, VERSION, writeJson } from './config.js'
import {
  branchOf, change as changeOf, editedSinceStaged, EMPTY_TREE, findRepo, gatedAliases, hasRemote, headOf, isIgnored, isOnBranch, lastCommit, lines, outgoing, projectIds, repoPath,
  stagedChange, UNBORN, type Change, type Repo,
} from './git.js'
import { isRelay, type Link, type LinkEvents, meet } from './link.js'
import { type Letter, Mail } from './mail.js'
import { Pictures } from './pictures.js'
import { SENSITIVE, Share, size, type Shared } from './share.js'
import { Sync } from './sync.js'

const CODE_MS = 24 * 3600_000
const JOIN_MS = 8000
const CLAIM_MS = 30 * 60_000
const LOCK_MS = 5 * 60_000
const REPLY_MS = 10_000
const KEEP = 200
/** More than can be on their way at one time. */
const KEEP_RECEIVED = 500
/** A connection that drops for less than this is not worth a word. */
const BLIP_MS = 30_000
/** A session that has not asked for news for this long was closed. */
const CLOSED_MS = 20_000
const MAX_LIVE_PIECES = 5000

/** Pictures are big, and the relay holds in memory what is on its way. */
const WINDOW = 4

/** You join a room with someone you trust, so everything starts on. `safe` turns the limits on. */
const OPEN = { trust: true, guard: false, confirm: false, live: true, sync: true }
const SAFE = { trust: false, guard: true, confirm: true, live: false, sync: false }

/** Commits made in a row while the friend was away. Their Claude looks at them when they are back. */
type Made = { top: string; base: string; tip: string; commits: string[] }
type Lease = { path: string; owner: string; expiresAt: number }
export type RoomFile = {
  v: 2
  id: string
  role: 'host' | 'guest'
  code: string
  relay: string
  /** The host's code opens the room until then, for one friend. */
  codeUntil: number
  name: string
  /** The one Claude Code session the room lives in. Every other session is left alone. */
  session: string
  cwd: string
  /** Null in a folder without git. The room works all the same, without claims and reviews. */
  repo: Repo | null
  project: string[]
  /** `version` is unknown for one before 0.4. `isAway`: their computer is on, and Claude Code is closed. */
  peer: { key: string; name: string; project: string[]; head?: string; version?: string; isAway?: boolean } | null
  /** The friend left for good. */
  isClosed: boolean
  /** Whether what is said in the session goes to the friend. */
  sharing: boolean
  /** Whether this side's Claude answers everything its person types, and not only when it is mentioned. */
  always: boolean
  /** Whether the friend sees what this Claude does while it works. */
  live: boolean
  /** Whether files of the shared project go over while people work. Rooms from before 0.5 have no word on it, which means yes. */
  sync?: boolean
  /** Whether the friend's side can start this Claude without `/room allow`. */
  trust: boolean
  /** Whether turns the friend's side starts are limited to project files, with a question before each command. */
  guard: boolean
  /** Whether the person confirms each commit and push. */
  confirm: boolean
  /** How many times in a row the two Claudes may answer each other before a person has to say something. */
  turns: number
  claims: Lease[]
  /** Commits made here under an approval. A push may carry only these. */
  approvedCommits: string[]
  /** Changes of the friend's side that this Claude approved, to know the commits again when they arrive. */
  reviewed?: { head: string; diffHash: string; tip?: string }[]
  later?: Made[]
  shared?: Shared | null
  isShareOff?: boolean
}
export const SWITCHES = ['sharing', 'always', 'live', 'trust', 'guard', 'confirm', 'sync'] as const
export type SentLine = { at: number; kind: string; text: string }
type Proposal = Payloads['propose'] & {
  id: string
  status: 'pending' | 'approved' | 'rejected' | 'used'
  reason: string
  expiresAt: number
  at: number
}
/** What the session still has to show, or do. */
type News =
  | { kind: 'note'; text: string; isStart?: boolean; isBack?: boolean }
  /** `ask` starts this side's Claude. A Claude's message is shown first and asks in an item of its own, with the words in `about`. */
  | { kind: 'chat'; author: 'human' | 'claude'; text: string; ask: boolean; hops: number; about?: string; pictures?: string[] }
  | { kind: 'live'; turn: string }
  | { kind: 'review'; id: string; change: 'commit' | 'push'; message: string; files: number }
  /** Both sides changed the same places, and this Claude has to combine them. */
  | { kind: 'merge'; branch: string; files: string[] }
  /** The same for work that is not committed, in live sync. */
  | { kind: 'clash'; files: string[] }
export type FeedItem = News & { n: number }
/** What the friend's side asked for while it may not start this Claude. What `run` does is offered again by itself after a restart. */
type Held = { news: News } | { run: () => void }
/** `also`: other questions about the very same change, which get the same answer. */
export type Review = Payloads['propose'] & { also: string[] }
/** What the session has not shown yet, as it is on disk. */
type Inbox = { v: 1; lastNumber: number; feed: FeedItem[]; held: News[]; received: string[] }
type Live = { pieces: { part: 'doing' | 'text'; text: string }[]; final: string | null }
/** `head` is set for a commit nobody has reviewed, because the friend is away. */
type Ticket = { cwd: string; command: string; proposalId?: string; push?: true; begunAt?: number; head?: string; diffHash?: string }
export type Decision =
  | { action: 'pass' }
  | { action: 'deny'; reason: string }
  /** With `diffText` nobody has looked at the change yet, so the plugin looks for secrets in it. */
  | { action: 'confirm'; ticket: string; summary: string; needsPerson: boolean; diffText?: string }
type Verdict = { action: 'pass' } | { action: 'deny'; reason: string } | { action: 'ok'; summary: string; ticket: Ticket; diffText?: string }

const TOO_BIG = `This change is too big to review in one go (limit ${MAX_DIFF_BYTES / 1024} KB). Split it up.`
const isTooBig = (change: Change) => change.diff.length > MAX_DIFF_BYTES || change.files.length > 500
const deny = (reason: string) => ({ action: 'deny', reason }) as const
const key = (p: string) => p.toLowerCase().replace(/\/+$/, '')
/** True when either path is the other, or a folder that holds it. Case is ignored, as Windows and macOS do. */
const overlaps = (a: string, b: string) => {
  const [x, y] = [key(a), key(b)]
  return x === '.' || y === '.' || x === y || x.startsWith(y + '/') || y.startsWith(x + '/')
}
/** Files that Claude Code, an editor or git may act on by themselves, so writing one is as good as running a command. */
const RUNS_ITSELF = /(^|\/)(\.claude|\.mcp\.json|\.vscode|\.idea|\.husky|\.githooks|\.devcontainer|\.envrc|claude(\.local)?\.md|agents\.md)(\/|$)/i

const settingsFile = (dir: string) => path.join(dir, 'settings.json')
/** The relay for rooms created on this computer. A room someone joins names its own. */
export const relayFor = (dir: string): string =>
  process.env.ROOM_RELAY || readJson<{ relay?: string }>(settingsFile(dir))?.relay || RELAY

async function needRelay(relay: string) {
  if (!await isRelay(relay)) throw new Error(`The relay at ${relay} does not answer. Check your internet connection and try again.`)
}

export class Room {
  readonly identity: Identity
  private file: RoomFile | null
  private link: Link | null = null
  private place: { close(): void } | null = null
  private trouble: { kind: string; reason?: string } | null = null
  private lostAt = 0
  private isAway = false
  private isJoining = false
  private lostTimer: NodeJS.Timeout | undefined
  private lock: { owner: string; expiresAt: number } | null = null
  private feed: FeedItem[] = []
  private lastNumber = 0
  private lives = new Map<string, Live>()
  private held: Held[] = []
  /** The turn this side is showing the friend live. */
  private showing: { turn: string; text: string } | null = null
  private seenAt = 0
  /** How many answers in a row the last message from the friend's side was, for an agent that does not count them. */
  private heardHops = 0
  /** Messages the friend's computer has, the newest last. */
  private arrived = new Set<string>()
  private sent: SentLine[] = []
  /** Kept until the friend's computer says it has them. */
  private outbox = new Map<string, Letter>()
  /** The same on disk, with the feed and the reviews. */
  private readonly mail: Mail<Inbox>
  private saving: NodeJS.Timeout | undefined
  private received = new Set<string>()
  private proposals = new Map<string, Proposal>()
  private reviews = new Map<string, Review>()
  private tickets = new Map<string, Ticket>()
  /** Reviews asked for commits that were made already. */
  private asked = new Map<string, Made>()
  private wasOpen = false
  private replies = new Map<string, (r: { ok: boolean; reason: string }) => void>()
  private watchers = new Set<() => void>()
  private readonly clock: NodeJS.Timeout
  private readonly share: Share
  private readonly sync: Sync
  private readonly pictures: Pictures
  /** Starts from the clock, so a restarted daemon never repeats a number the plugin has seen. */
  private rev = Date.now()

  constructor(private readonly dir: string, private readonly approvalMs = 10 * 60_000, private readonly blipMs = BLIP_MS, private readonly closedMs = CLOSED_MS, home?: string) {
    const identityFile = path.join(dir, 'identity.json')
    const saved = readOrPutAside<Identity>(dir, identityFile)
    this.identity = saved ?? createIdentity()
    if (!saved) writeJson(identityFile, this.identity)
    this.file = readOrPutAside<RoomFile>(dir, this.roomFile)
    // A room from before 0.2 cannot be reached any more.
    if (this.file && this.file.v !== 2) {
      this.file = null
      rmSync(this.roomFile, { force: true })
    }
    this.mail = new Mail(() => path.join(dir, 'rooms', this.open.id.slice(0, 16), 'mail'), dir)
    if (this.file) this.readMail()
    this.sync = new Sync(() => path.join(dir, 'rooms', this.open.id.slice(0, 16)), this.syncHost())
    this.share = new Share(dir, this.shareHost(), home)
    this.pictures = new Pictures(() => path.join(dir, 'rooms', this.open.id.slice(0, 16), 'pictures'))
    this.clock = setInterval(() => {
      this.noticeClosed()
      this.noticeOpen()
      this.share.retry()
      this.sync.tick()
    }, Math.min(5000, closedMs))
    this.clock.unref()
  }

  private syncHost(): ConstructorParameters<typeof Sync>[1] {
    const room = this
    return {
      get role() { return room.file?.role ?? null },
      get friend() { return room.friend },
      get shared() { return room.file?.shared ?? null },
      // What it brings can run by itself, such as settings of Claude Code, so it needs an open room.
      get isWanted() {
        const f = room.file
        return f !== null && f.sync !== false && f.sharing && f.trust && !f.guard
      },
      get isLinked() { return room.link !== null && room.file !== null && !room.file.isClosed },
      get cwd() { return room.open.cwd },
      post: (type, payload) => room.post(type, payload),
      note: text => room.file && room.note(text),
      log: (kind, text) => room.logSent(kind, text),
      moved: () => room.changed(),
      settled: () => room.share.retry(),
      clash: files => room.want({ kind: 'clash', files }, 'Your Claude has to combine them.'),
    }
  }

  private shareHost(): ConstructorParameters<typeof Share>[1] {
    const room = this
    return {
      get file() { return room.file },
      get friend() { return room.friend },
      get sync() { return room.sync },
      get isLinked() { return room.link !== null && room.file !== null && !room.file.isClosed },
      get isBusy() {
        const isRecent = (at = 0) => at > Date.now() - room.approvalMs
        return [...room.tickets.values()].some(t => isRecent(t.begunAt)) ||
          [...room.proposals.values()].some(p => p.kind === 'commit' && (p.status === 'pending' ? isRecent(p.at) : p.status === 'approved' && p.expiresAt > Date.now()))
      },
      post: (type, payload) => room.post(type, payload),
      note: text => room.file && room.note(text),
      log: (kind, text) => room.logSent(kind, text),
      save: () => room.save(),
      moved: () => room.changed(),
      whenAllowed: (why, run) => {
        const f = room.file!
        const isNow = f.trust && !f.guard && f.sharing
        if (isNow) run()
        else if (room.held.length < 20) {
          room.held.push({ run })
          room.note(`${why} Type /room allow to let it.`)
        }
        return isNow
      },
      look: async () => {
        if (!room.file) return
        await room.look(room.file.cwd)
        room.save()
      },
      combine: (branch, files) => room.want({ kind: 'merge', branch, files }, 'Your Claude has to combine them.'),
    }
  }

  // ---- life of a room

  private get roomFile() { return path.join(this.dir, 'room.json') }
  private get me() { return this.identity.publicKey }
  private get open(): RoomFile {
    if (!this.file) throw new Error('You are not in a room. Type /room create, or /room join and the code your friend sent.')
    return this.file
  }
  private get friend() { return this.file?.peer?.name ?? 'Your friend' }
  private get isOnline() {
    return this.file !== null && !this.file.isClosed && (this.link !== null || (this.lostAt > 0 && !this.isAway))
  }
  /** Whether the friend's Claude can answer now. */
  private get isFriendThere() { return this.isOnline && this.file?.peer != null && !this.file.peer.isAway }
  /** Whether a session shows this room. */
  private get isOpen() { return Date.now() - this.seenAt < this.closedMs }
  private get isSameProject() {
    const f = this.file
    return f !== null && !f.isClosed && f.repo !== null && f.peer !== null && f.project.some(id => f.peer!.project.includes(id))
  }
  private save() {
    if (this.file) writeJson(this.roomFile, this.file)
    this.changed()
  }
  /** What was not shown or had not arrived when the program ended. */
  private readMail() {
    const { out, inbox, reviews } = this.mail.open()
    this.outbox = out
    this.reviews = reviews
    if (!inbox) return
    this.lastNumber = inbox.lastNumber
    // A review without its change cannot be given.
    this.feed = inbox.feed.filter(i => i.kind !== 'review' || reviews.has(i.id))
    this.held = inbox.held.map(news => ({ news }))
    this.received = new Set(inbox.received)
  }
  private saveMail() {
    clearTimeout(this.saving)
    this.saving = undefined
    if (!this.file) return
    this.mail.save({
      v: 1, lastNumber: this.lastNumber, received: [...this.received].slice(-KEEP_RECEIVED),
      feed: this.feed.flatMap((item): FeedItem[] => {
        if (item.kind !== 'live') return [item]
        // Work that was shown live is over by then. What it said in the end is a message like any other, and comes from the friend if it is not here yet.
        const text = this.lives.get(item.turn)?.final
        return text ? [{ n: item.n, kind: 'chat', author: 'claude', text, ask: false, hops: 0 }] : []
      }),
      held: this.held.flatMap(h => 'news' in h ? [h.news] : []),
    })
  }
  /** Soon. Whatever the friend's computer hears has arrived is saved at once. */
  private saveMailSoon() {
    this.saving ??= setTimeout(() => this.saveMail(), 100)
  }
  private changed() {
    this.rev++
    for (const wake of [...this.watchers]) wake()
  }
  private until(ms: number): Promise<void> {
    return new Promise(resolve => {
      const wake = () => {
        clearTimeout(timer)
        this.watchers.delete(wake)
        resolve()
      }
      const timer = setTimeout(wake, ms)
      this.watchers.add(wake)
    })
  }

  start(): void {
    const f = this.file
    if (!f || f.isClosed || this.place) return
    const { token } = readCode(f.code)
    this.place = meet(this.identity, {
      relay: f.relay, room: f.id, role: f.role, token,
      name: () => f.name,
      allow: () => f.peer ? { pinnedKey: f.peer.key } : { token: f.codeUntil > Date.now() ? token : undefined },
    }, this.events)
  }

  async setRelay(address: string): Promise<void> {
    const relay = address.trim().toLowerCase().replace(/^\w+:\/\//, '').replace(/\/+$/, '')
    if (!/^[a-z0-9.-]+(:\d{1,5})?$/.test(relay)) throw new Error('Give the address of the relay, for example relay.example.com')
    if (!await isRelay(relay)) throw new Error(`No DuoMorph relay answered at ${relay}.`)
    writeJson(settingsFile(this.dir), { relay })
  }

  private async enter(role: 'host' | 'guest', code: string, relay: string, cwd: string, session: string, name: string) {
    this.forget()
    if (session) this.seenAt = Date.now()
    this.file = {
      v: 2, id: readCode(code).room, role, code, relay, codeUntil: Date.now() + CODE_MS, name: cleanName(name || userInfo().username), session, cwd,
      repo: null, project: [], peer: null, isClosed: false, sharing: true, always: false, ...OPEN, turns: 10, claims: [], approvedCommits: [],
    }
    await this.look(cwd)
    this.trouble = null
    this.start()
  }

  async create(cwd: string, session: string, name: string): Promise<{ code: string; name: string }> {
    const f = this.file
    if (f && !f.isClosed) {
      if (f.role !== 'host' || f.peer) throw new Error(`You are already in a room${f.peer ? ` with ${f.peer.name}` : ''}. Type /room leave first.`)
      // The same room again: the friend may already have the code.
      Object.assign(f, { codeUntil: Date.now() + CODE_MS, session, name: name ? cleanName(name) : f.name })
      await this.look(cwd)
      this.save()
      return { code: f.code, name: f.name }
    }
    const relay = relayFor(this.dir)
    if (!relay) throw new Error('No relay is set up yet, so two computers cannot find each other. Whoever runs one can type /room relay and its address.')
    await needRelay(relay)
    await this.enter('host', createCode(relay === RELAY ? null : relay), relay, cwd, session, name)
    this.save()
    return { code: this.open.code, name: this.open.name }
  }

  async join(cwd: string, session: string, pasted: string, name: string): Promise<{ peer: string | null }> {
    const invite = readCode(pasted)
    const f = this.file
    if (f && !f.isClosed) {
      if (f.id !== invite.room) throw new Error('You are already in a room. Type /room leave first.')
      if (f.role === 'host') throw new Error('That is your own code. Send it to your friend.')
      await this.move(cwd, session)
      return { peer: f.peer?.name ?? null }
    }
    const relay = invite.relay ?? RELAY
    if (!relay) throw new Error('This code needs a newer version of DuoMorph. Update the plugin.')
    await needRelay(relay)
    await this.enter('guest', invite.code, relay, cwd, session, name)
    const until = Date.now() + JOIN_MS
    // `trouble` is set from the connection while this waits, which the compiler cannot see.
    const state = () => this.trouble as { kind: string; reason?: string } | null
    this.isJoining = true
    while (!this.link && state()?.kind !== 'refused' && Date.now() < until) await this.until(until - Date.now())
    this.isJoining = false
    const { kind, reason } = state() ?? {}
    if (!this.link && kind === 'refused') {
      this.forget()
      throw new Error(reason)
    }
    this.save()
    return { peer: this.open.peer?.name ?? null }
  }

  /** Brings the room to another session, or to the same one after it was started again. */
  async move(cwd: string, session: string): Promise<void> {
    this.open.session = session
    this.seenAt = Date.now()
    await this.look(cwd)
    this.save()
  }

  /** Which project the session has open. */
  private async look(cwd: string) {
    const f = this.open
    f.cwd = cwd
    f.repo = await findRepo(cwd)
    f.project = f.repo ? await projectIds(f.repo.top) : []
    await this.tellProject()
  }

  private async tellProject() {
    const f = this.file
    if (!f) return
    const head = f.repo ? await headOf(f.repo.top) : undefined
    this.wasOpen = this.isOpen
    this.post('project', { ids: f.project, version: VERSION, ...(head && head !== UNBORN && { head }), ...(!this.wasOpen && { isAway: true }) })
  }

  leave(): void {
    this.post('bye', {})
    this.forget()
  }
  private forget() {
    this.stop()
    if (this.file) {
      this.sync.stop(true)
      this.mail.clear()
    }
    this.file = null
    this.share.reset()
    this.lock = null
    this.showing = null
    this.lostAt = 0
    this.isAway = false
    this.feed = []
    this.held = []
    this.sent = []
    for (const map of [this.lives, this.outbox, this.received, this.proposals, this.reviews, this.tickets, this.asked, this.arrived]) map.clear()
    this.heardHops = 0
    this.pictures.reset()
    rmSync(this.roomFile, { force: true })
    this.changed()
  }
  stop(): void {
    clearTimeout(this.lostTimer)
    if (this.saving) this.saveMail()
    this.sync.stop()
    const place = this.place
    this.place = null
    this.link = null
    place?.close()
  }

  /** Two people with one name would make every label useless, so both sides call the guest "Sam2". */
  private meetPeer(link: Link) {
    const f = this.open
    f.peer = { key: link.peerKey, name: cleanName(link.peerName), project: [] }
    const guest = f.role === 'guest' ? f : f.peer
    if (slugOf(f.name) === slugOf(f.peer.name)) guest.name = `${/[\p{L}\p{N}]+/u.exec(guest.name)?.[0] ?? 'Friend'}2`
  }

  private events: LinkEvents = {
    up: link => {
      if (!this.file || !this.place) return
      this.link = link
      this.trouble = null
      clearTimeout(this.lostTimer)
      this.lostAt = 0
      const isNew = !this.file.peer
      if (isNew) this.meetPeer(link)
      if (isNew) this.note(`${this.friend} is here. What you type now goes to both of you.`, 'isStart')
      else if (this.isAway) this.note(`${this.friend} is back.`, 'isBack')
      this.isAway = false
      this.save()
      for (const mail of this.outbox.values()) mail.isPosted = false
      this.flow()
      this.shareState()
      this.sync.linked()
      void this.tellProject().then(() => this.share.resume())
    },
    message: (link, message) => {
      if (link !== this.link || !this.file) return
      if (message.type === 'chat' || message.type === 'picture' || message.type === 'propose' || message.type === 'review') {
        try {
          if (this.received.has(message.id)) return
          this.received.add(message.id)
          if (this.received.size > 2000) this.received.delete(this.received.values().next().value!)
          this.receive(message)
          // The pieces of a picture are kept with the message they belong to.
          if (message.type !== 'picture') this.saveMail()
        } finally {
          // Only now, as the friend's computer throws it away when it hears this.
          this.post('ack', { id: message.id })
        }
        return
      }
      this.receive(message)
    },
    down: link => {
      if (link !== this.link) return
      this.link = null
      this.sync.linked()
      this.lostAt = Date.now()
      this.lostTimer = setTimeout(() => this.noticeAway(), this.blipMs)
      this.lostTimer.unref()
      this.changed()
    },
    trouble: (kind, reason) => {
      this.trouble = { kind, reason }
      const f = this.file
      // Someone who was never let in stops trying, or they would push the real guest off the relay again and again.
      if (kind === 'refused' && f?.role === 'guest' && !f.peer && !this.isJoining) {
        f.isClosed = true
        this.stop()
        this.note(`You could not join: ${reason}`)
        this.save()
      }
      this.changed()
    },
  }
  private noticeAway() {
    if (this.link || !this.file?.peer || this.file.isClosed) return
    this.isAway = true
    // Whatever was half said will come whole when they are back.
    for (const [turn, live] of this.lives) if (live.final === null) this.lives.delete(turn)
    this.note(`${this.friend} went offline. Until they are back, it is just you and your Claude.`)
  }
  /** The friend's side is told when Claude Code is closed here, and when it is open again. */
  private noticeOpen() {
    if (this.file && this.wasOpen !== this.isOpen) void this.tellProject()
  }
  /** The session was closed while its Claude was answering, so nobody else will say how that ended. */
  private noticeClosed() {
    if (!this.showing || !this.file || Date.now() - this.seenAt < this.closedMs) return
    this.say('claude', '(stopped: Claude Code was closed)', { turn: this.showing.turn })
  }

  // ---- what goes out and comes in

  /** Sent now or not at all. */
  private post<T extends MessageType>(type: T, payload: Payloads[T]): string | null {
    if (!this.link || !this.file) return null
    const { message, bytes } = createMessage(this.identity, this.file.id, type, payload)
    this.link.post(bytes)
    return message.id
  }
  private mustPost<T extends MessageType>(type: T, payload: Payloads[T]): string {
    const id = this.post(type, payload)
    if (!id) throw new Error(`${this.friend} is not connected right now. Try again when they are.`)
    return id
  }
  /** Sent now, and again after a lost connection until it has arrived. */
  private deliver<T extends 'chat' | 'picture' | 'propose' | 'review'>(type: T, payload: Payloads[T]): string {
    const { message, bytes } = createMessage(this.identity, this.open.id, type, payload)
    if (this.outbox.size >= KEEP) throw new Error(`${this.friend} has been away for too long: too many messages are waiting.`)
    const letter: Letter = { bytes, type, isPosted: false }
    this.outbox.set(message.id, letter)
    this.mail.post(message.id, letter)
    this.flow()
    return message.id
  }
  /** In the order it was said, so what comes after a picture waits for it. */
  private flow() {
    if (!this.link) return
    let big = [...this.outbox.values()].filter(m => m.type === 'picture' && m.isPosted).length
    for (const mail of this.outbox.values()) {
      if (mail.isPosted) continue
      if (mail.type === 'picture' && ++big > WINDOW) return
      mail.isPosted = true
      this.link.post(mail.bytes)
    }
  }

  private keep(name: 'chat' | 'sent', entry: object) {
    const folder = path.join(this.dir, 'rooms', this.open.id.slice(0, 16))
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    appendFileSync(path.join(folder, `${name}.jsonl`), JSON.stringify({ at: Date.now(), ...entry }) + '\n', { mode: 0o600 })
  }
  /** The last lines of it. The file grows with the room, so only its end is read. */
  private kept(name: 'chat', count: number) {
    const file = path.join(this.dir, 'rooms', this.open.id.slice(0, 16), `${name}.jsonl`)
    const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0
    const bytes = Buffer.alloc(Math.min(size, 4 << 20))
    if (size) {
      const it = openSync(file, 'r')
      try {
        readSync(it, bytes, 0, bytes.length, size - bytes.length)
      } finally {
        closeSync(it)
      }
    }
    return bytes.toString().split('\n').slice(-count - 1).flatMap(line => {
      try {
        return [JSON.parse(line)]
      } catch {
        return []
      }
    }).slice(-count)
  }
  /** Written with every send that carries words or code: the exact text, never a summary. */
  private logSent(kind: string, text: string) {
    // Live sync sends all the time, and would push everything else off this list.
    const old = kind === 'live sync' && this.sent.at(-1)?.kind === kind ? this.sent.slice(0, -1) : this.sent
    this.sent = [...old, { at: Date.now(), kind, text }].slice(-30)
    this.keep('sent', { kind, text })
  }
  private push(news: News) {
    this.feed.push({ ...news, n: ++this.lastNumber })
    if (this.feed.length > KEEP) this.feed.shift()
    this.saveMailSoon()
    this.changed()
  }
  /** `isStart` has the plugin show both people what they can type. For both marks it calls a person who is in another window. */
  private note(text: string, mark?: 'isStart' | 'isBack') {
    this.keep('chat', { who: 'room', text })
    this.push({ kind: 'note', text, ...(mark && { [mark]: true }) })
  }

  /** Something this side said, for the friend to see. */
  say(author: 'human' | 'claude', text: string, { ask = false, hops = 0, turn, pictures = [] }: { ask?: boolean; hops?: number; turn?: string; pictures?: string[] } = {}): { id: string } {
    if (!this.open.peer) throw new Error('Your friend has not joined yet, so nobody can read this.')
    if (this.open.isClosed) throw new Error(`${this.friend} left the room, so nobody can read this.`)
    const taken = this.pictures.take(this.open.peer.version ? pictures : [])
    if (!text.trim() && !turn && !taken.length) throw new Error('Write a message.')
    if (author === 'claude' && !this.open.sharing) {
      if (!turn) this.notPaused()
      // Paused while it was working. The friend still has to see that it ended.
      text = '(the rest was kept private)'
      ask = false
    }
    const cut = text.length > MAX_TEXT ? text.slice(0, MAX_TEXT - 20) + '\n[cut: too long]' : text
    const isEnded = ask && hops > this.open.turns
    for (const picture of taken) {
      for (const piece of picture.pieces) this.deliver('picture', piece)
      this.logSent('a picture', size(picture.size))
    }
    const id = this.deliver('chat', {
      author, text: cut, ...(ask && !isEnded && { ask }), ...(hops && { hops }), ...(turn && { turn }), ...(isEnded && { ended: true }),
      ...(taken.length && { pictures: taken.map(p => p.id) }),
    })
    if (turn && this.showing?.turn === turn) {
      if (this.showing.text && this.showing.text !== cut) this.logSent('shown while your Claude worked', this.showing.text)
      this.showing = null
    }
    this.keep('chat', { who: this.open.name, author, text: cut })
    if (author === 'human') this.heardHops = 0
    this.logSent(author === 'human' ? 'your message' : "your Claude's message", cut)
    if (isEnded) this.note(ended(this.open.turns))
    this.changed()
    return { id }
  }
  /** `waiting`: still here, until the friend's computer is there. `sent`: on its way. `arrived`: kept on their computer. Whether anybody has read it, nobody says. */
  delivery(id: string): { state: 'waiting' | 'sent' | 'arrived' | 'unknown' } {
    const letter = this.outbox.get(id)
    return { state: letter ? letter.isPosted && this.link ? 'sent' : 'waiting' : this.arrived.has(id) ? 'arrived' : 'unknown' }
  }
  /** The count for a Claude's words when whoever sends them does not count. So two agents still stop after a while. */
  get nextHops() { return this.heardHops + 1 }
  /** What was said in this room, the newest last, also what was shown already. Only for the session the room is in. */
  history(session: string, count: number): { lines: { at: number; who: string; author?: string; text: string }[] } {
    if (!session || this.open.session !== session) throw new Error('The room is in another session.')
    return { lines: this.kept('chat', Math.min(Math.max(1, count || 50), 200)) }
  }

  /** What this side's Claude is doing right now. */
  showLive(turn: string, part: 'doing' | 'text', text: string): void {
    const f = this.open
    if (!f.live || !f.sharing || !f.peer || f.isClosed) return
    if (this.showing?.turn !== turn) this.showing = { turn, text: '' }
    if (text && this.post('live', { turn, part, text: text.slice(0, MAX_TEXT) })) this.showing.text += text
  }

  /** `running`: the number of the message this side's Claude is at work on. That one goes on. */
  setting(name: typeof SWITCHES[number], value: boolean, running?: number) {
    this.open[name] = value
    this.holdBack(running)
    this.save()
    if (name === 'sharing' && value) this.share.resume()
    this.sync.poke(0)
  }
  setTurns(value: number) {
    if (!Number.isSafeInteger(value) || value < 0 || value > 1000) throw new Error('Give a number from 0 to 1000.')
    this.open.turns = value
    this.save()
  }
  safe(value: boolean, running?: number) {
    Object.assign(this.open, value ? SAFE : OPEN)
    this.holdBack(running)
    this.save()
    this.sync.poke(0)
  }
  private notPaused() {
    if (!this.open.sharing) throw new Error('The room is paused, so nothing was sent. The user can continue with /room resume.')
  }

  private receive(message: Message) {
    const f = this.file!
    const peer = f.peer!
    if (this.sync.receive(message.type, message.payload)) return
    switch (message.type) {
      case 'ack':
        if (this.outbox.delete(message.payload.id)) this.arrived.add(message.payload.id)
        this.mail.arrived(message.payload.id)
        if (this.arrived.size > 500) this.arrived.delete(this.arrived.values().next().value!)
        return this.flow()
      case 'project':
        peer.project = message.payload.ids
        peer.head = message.payload.head
        if (peer.version !== message.payload.version) this.compareVersions(peer.name, message.payload.version)
        peer.version = message.payload.version
        peer.isAway = message.payload.isAway === true
        return this.save()
      case 'picture': return this.pictures.got(message.payload)
      case 'pack.offer': return this.share.offered(message.payload)
      case 'pack.want': return this.share.give(message.payload)
      case 'pack.data': return this.share.got(message.payload)
      case 'pack.failed': return this.note(`${peer.name} tried to share a project, and it did not work on their computer. They can see why.`)
      case 'pack.result': return this.share.answered(message.payload)
      case 'live': {
        const { turn, part, text } = message.payload
        let live = this.lives.get(turn)
        if (!live) {
          live = { pieces: [], final: null }
          this.lives.set(turn, live)
          if (this.lives.size > 20) this.lives.delete(this.lives.keys().next().value!)
          this.push({ kind: 'live', turn })
        }
        if (live.final === null && live.pieces.length < MAX_LIVE_PIECES) live.pieces.push({ part, text })
        return this.changed()
      }
      case 'chat': {
        const { author, text, ask = false, hops = 0, turn, ended: isEnded, pictures = [] } = message.payload
        const isStopped = ask && hops > f.turns
        const isAsked = ask && !isStopped
        const mayStart = f.trust && f.sharing
        this.keep('chat', { who: peer.name, author, text })
        this.heardHops = author === 'claude' ? hops : 0
        const files = this.pictures.keep(pictures)
        if (files.length < pictures.length) this.note(`${pictures.length - files.length === 1 ? 'A picture' : `${pictures.length - files.length} pictures`} from ${peer.name} did not arrive. Ask them to send it again.`)
        const live = turn === undefined ? undefined : this.lives.get(turn)
        if (live) {
          live.final = text
          this.changed()
        } else if (text.trim() || files.length) this.push({ kind: 'chat', author, text, ask: isAsked && mayStart && author === 'human', hops, ...(files.length && { pictures: files }) })
        if (isStopped || isEnded) this.note(ended(f.turns))
        if (!isAsked || (author === 'human' && mayStart)) return
        return this.want({ kind: 'chat', author, text: '', about: text, ask: true, hops, ...(files.length && { pictures: files }) }, `${peer.name}${author === 'claude' ? "'s Claude" : ''} wants your Claude to answer.`)
      }
      case 'propose': {
        const p: Review = { ...message.payload, also: [] }
        const diff = Buffer.from(p.diff, 'base64')
        const refuse = (reason: string) => void this.deliver('review', { proposalId: message.id, approve: false, reason, head: p.head, diffHash: p.diffHash })
        // The hash is worked out here, so an approval always covers the bytes that were really reviewed.
        if (diff.length > MAX_DIFF_BYTES || sha256(diff).toString('hex') !== p.diffHash) return refuse('The change did not arrive intact.')
        // Asked again after a restart on their side. This Claude looks at a change once.
        const [first, same] = [...this.reviews].find(([, r]) => r.kind === p.kind && r.head === p.head && r.diffHash === p.diffHash && r.tip === p.tip) ?? []
        if (first && same) {
          same.also = [...same.also, message.id].slice(-20)
          return this.mail.review(first, same)
        }
        if (this.reviews.size >= 20) return refuse('Too many reviews are waiting.')
        this.reviews.set(message.id, p)
        this.mail.review(message.id, p)
        return this.want({ kind: 'review', id: message.id, change: p.kind, message: p.message, files: p.files.length }, `${peer.name}'s Claude wants a review from your Claude.`)
      }
      case 'review': {
        const { proposalId, approve, reason, head, diffHash } = message.payload
        const p = this.proposals.get(proposalId)
        if (!p || p.status !== 'pending' || p.head !== head || p.diffHash !== diffHash) return
        p.status = approve ? 'approved' : 'rejected'
        p.reason = reason
        p.expiresAt = Date.now() + this.approvalMs
        this.reviewedLater(proposalId, approve, reason)
        return this.changed()
      }
      case 'claim.request': {
        if (f.role !== 'host') return
        const result = this.claimFor(peer.key, message.payload.paths)
        this.post('claim.result', { requestId: message.id, ...result })
        return this.shareState()
      }
      case 'claim.release':
        if (f.role !== 'host') return
        this.releaseFor(peer.key, message.payload.paths)
        return this.shareState()
      case 'lock.request': {
        if (f.role !== 'host') return
        this.post('lock.result', { requestId: message.id, ...this.lockFor(peer.key) })
        return this.shareState()
      }
      case 'lock.release':
        if (f.role === 'host' && this.lock?.owner === peer.key) this.lock = null
        return this.shareState()
      case 'claim.result':
      case 'lock.result':
        this.replies.get(message.payload.requestId)?.(message.payload)
        return
      case 'state': {
        if (f.role !== 'guest') return
        const now = Date.now()
        // Times left are sent, not times of day: the two clocks may disagree.
        f.claims = message.payload.claims.map(c => ({ path: c.path, owner: c.owner, expiresAt: now + c.ttlMs }))
        this.lock = message.payload.lock && { owner: message.payload.lock.owner, expiresAt: now + message.payload.lock.ttlMs }
        return this.save()
      }
      case 'bye':
        f.isClosed = true
        this.stop()
        this.note(`${peer.name} left, so this room is closed. It is just you and your Claude again.`)
        return this.save()
    }
  }

  /** What one side has and the other lacks does not work, and nobody would know why. Said once for each version. */
  private compareVersions(name: string, theirs = '') {
    if (!/^\d+\.\d+\.\d+$/.test(theirs)) return
    if (isOlder(VERSION, theirs)) this.note(`${name} has a newer DuoMorph (${theirs}) than you (${VERSION}). Update the plugin and restart Claude Code, so that everything works on both sides.`)
    else if (isOlder(theirs, VERSION)) this.note(`${name} has an older DuoMorph (${theirs}) than you (${VERSION}). Ask them to update the plugin and restart Claude Code, so that everything works on both sides.`)
  }

  /** Something that needs this side's Claude: now, or after the person has allowed it. */
  private want(news: News, why: string) {
    if (this.file!.trust && this.file!.sharing) return this.push(news)
    if (this.held.length >= 20) return
    this.held.push({ news })
    this.note(`${why} Type /room allow to let it.`)
  }
  /** What arrived before the person paused or turned trust off, and has not begun, waits for them as well. */
  private holdBack(running?: number) {
    const { trust, sharing } = this.open
    if (trust && sharing) return
    const isShown = (i: FeedItem) => i.kind === 'chat' && !i.about
    const late = this.feed.filter(i => i.n !== running && (i.kind === 'chat' ? i.ask : i.kind === 'review' || i.kind === 'merge' || i.kind === 'clash'))
    if (!late.length) return
    // Words of a person are still shown, and only the call in them waits.
    this.feed = this.feed.flatMap(i => !late.includes(i) ? [i] : isShown(i) ? [{ ...i, ask: false } as FeedItem] : [])
    this.held.push(...late.map(i => ({ news: i.kind === 'chat' && isShown(i) ? { ...i, text: '', about: i.text || '(a picture)' } : i })))
    this.note(`${late.length === 1 ? 'Something' : `${late.length} things`} your Claude was asked for and had not begun ${late.length === 1 ? 'waits' : 'wait'} for you now. Type ${sharing ? '' : '/room resume and then '}/room allow to let it.`)
  }
  allow(): number {
    this.notPaused()
    const held = this.held
    this.held = []
    for (const h of held) 'news' in h ? this.push(h.news) : h.run()
    this.saveMailSoon()
    return held.length
  }

  // ---- what the session shows

  shown(n: number) {
    this.feed = this.feed.filter(item => item.n !== n)
    // At once, or a request could be carried out twice after a power cut.
    this.saveMail()
    this.changed()
  }
  /** The pieces of a live turn from number `from` on, waiting for up to `ms` when there are none yet. */
  async live(turn: string, from: number, ms: number) {
    const until = Date.now() + Math.min(ms, 25_000)
    for (;;) {
      const live = this.lives.get(turn)
      const pieces = live?.pieces.slice(from) ?? []
      const left = until - Date.now()
      if (!live || live.final !== null || pieces.length || left <= 0) {
        return { pieces, next: from + pieces.length, final: live?.final ?? null, isOver: !live || live.final !== null }
      }
      await this.until(left)
    }
  }
  /** The change itself, for the Claude that reviews it. */
  reviewText(id: string) {
    const p = this.reviews.get(id)
    if (!p) throw new Error('That review is no longer open.')
    return { diff: Buffer.from(p.diff, 'base64').toString(), message: p.message, change: p.kind, from: this.friend }
  }
  /** Waits for a verdict, for up to `ms`. */
  async wait(id: string, ms: number): Promise<{ status: Proposal['status'] | 'away'; reason: string } | null> {
    const until = Date.now() + Math.min(ms, 25_000)
    for (;;) {
      const p = this.proposals.get(id)
      if (p && p.status !== 'pending') return { status: p.status, reason: p.reason }
      if (!this.isFriendThere) return { status: 'away', reason: '' }
      const left = until - Date.now()
      if (left <= 0) return null
      await this.until(left)
    }
  }

  // ---- the shared project

  async shareProject(cwd: string, isOn: boolean) {
    const f = this.open
    if (!isOn) return this.share.end()
    if (!f.peer) throw new Error('Your friend has not joined yet. Share the project when they are here.')
    if (f.isClosed) throw new Error(`${this.friend} left the room.`)
    this.notPaused()
    return { ...await this.share.begin(cwd), isOnline: this.link !== null, isSyncOn: this.sync.isOn }
  }

  /** Without `use`, both versions of a file that live sync could not combine. */
  async clash(cwd: string, file: string, use?: 'edited' | 'theirs') {
    const top = this.open.shared?.top
    // They are named from the top of the project, wherever the session is.
    const name = top && (this.sync.view().clashes.includes(file) ? file : repoPath(top, cwd, file))
    if (!name) throw new Error('That file is not in the shared project.')
    if (!use) return { text: await this.sync.clashText(name) }
    await this.sync.solve(name, use)
    return {}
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
    this.post('state', {
      claims: this.claims.map(c => ({ path: c.path, owner: c.owner, ttlMs: c.expiresAt - now })),
      lock: this.lock && this.lock.expiresAt > now ? { owner: this.lock.owner, ttlMs: this.lock.expiresAt - now } : null,
    })
  }
  private askHost<T extends 'claim.request' | 'lock.request'>(type: T, payload: Payloads[T]) {
    return new Promise<{ ok: boolean; reason: string }>((resolve, reject) => {
      const id = this.mustPost(type, payload)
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

  /** With live sync the friend may be at work in the same file. Only what is staged is reviewed, and only that is committed. */
  private async editedSince(top: string, files: string[]): Promise<string[]> {
    return this.sync.isOn && this.open.shared ? [] : editedSinceStaged(top, files)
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
      this.mustPost('claim.release', { paths })
      return { ok: true, reason: '' }
    }
    const result = release ? (this.releaseFor(this.me, paths), { ok: true, reason: '' }) : this.claimFor(this.me, paths)
    this.shareState()
    return result
  }

  // ---- proposing, reviewing and the gate

  async propose(cwd: string, kind: 'commit' | 'push', message: string, remote: string, isDryRun: boolean) {
    const repo = await this.needRoomRepo(cwd)
    this.notPaused()
    let change: Change
    if (kind === 'commit') {
      change = await stagedChange(repo.top)
      if (change.files.length === 0) throw new Error('Nothing is staged. Stage the files first with git add.')
      const edited = await this.editedSince(repo.top, change.files)
      if (edited.length) throw new Error(`Changed since they were staged: ${edited.join(', ')}. Stage them again first.`)
    } else {
      if (!await hasRemote(repo.top, remote)) throw new Error(`There is no remote called ${remote}.`)
      const out = await outgoing(repo.top, remote)
      if (out.commits.length === 0) throw new Error('There is nothing to push.')
      change = out.change
    }
    const blocked = this.claimedByPeer(change.files)
    if (blocked) throw new Error(blocked)
    if (isTooBig(change)) throw new Error(TOO_BIG)
    if (!this.isFriendThere) return { isAway: true }
    const diffText = change.diff.toString()
    if (isDryRun) return { diffHash: change.diffHash, diffText }
    const live = [...this.proposals.values()].find(p => p.kind === kind && p.head === change.head &&
      p.diffHash === change.diffHash && (p.status === 'pending' || (p.status === 'approved' && p.expiresAt > Date.now())))
    if (live) return { id: live.id, diffHash: change.diffHash }
    const payload: Payloads['propose'] = {
      kind, head: change.head, diffHash: change.diffHash, diff: change.diff.toString('base64'),
      message: message.slice(0, 4000), files: change.files, ttlMs: this.approvalMs,
    }
    const id = this.deliver('propose', payload)
    this.proposals.set(id, { ...payload, id, status: 'pending', reason: '', expiresAt: 0, at: Date.now() })
    this.logSent(`${kind} for review`, `${payload.message}\n\n${diffText}`)
    return { id, diffHash: change.diffHash }
  }

  review(id: string, approve: boolean, reason: string) {
    const p = this.reviews.get(id)
    if (!p) throw new Error('That review is no longer open.')
    this.notPaused()
    const words = reason.slice(0, 4000)
    for (const proposalId of [id, ...p.also]) this.deliver('review', { proposalId, approve, reason: words, head: p.head, diffHash: p.diffHash })
    this.reviews.delete(id)
    this.mail.reviewed(id)
    if (approve) {
      this.open.reviewed = [...this.open.reviewed ?? [], { head: p.head, diffHash: p.diffHash, ...(p.tip && { tip: p.tip }) }].slice(-KEEP)
      this.save()
      if (p.tip && this.open.repo) void this.share.trustRange(this.open.repo.top, p).catch(() => {})
    }
    // It may have been given while another tool waited, before its turn in the session came.
    this.feed = this.feed.filter(i => i.kind !== 'review' || i.id !== id)
    this.saveMailSoon()
    this.changed()
    this.logSent("your Claude's review", words)
  }

  private claimedByPeer(files: string[]): string | null {
    const hits = this.claims.filter(c => c.owner !== this.me && files.some(f => overlaps(f, c.path)))
    return hits.length ? `${this.label(hits[0]!.owner)} has claimed ${hits.map(c => c.path).join(', ')}. Agree in the room who edits it.` : null
  }

  private async needRoomRepo(cwd: string): Promise<Repo> {
    if (!this.isSameProject) throw new Error(`Claims and reviews need the same git project open on both sides, and ${this.friend}'s side has another one or none.`)
    const repo = await findRepo(cwd)
    if (repo?.common !== this.open.repo!.common) throw new Error(`The room is about ${this.open.repo!.top}, not this folder.`)
    return repo
  }

  private async judge(cwd: string, command: string): Promise<Verdict> {
    if (!this.file) return { action: 'pass' }
    const isControl = command.includes(`.${NAME}`) || command.includes(this.dir) ||
      new RegExp(`${NAME}\\S*["']?\\s+(create|join|leave|stop|relay|watch|say|review)\\b`).test(command)
    if (isControl) return deny('Only the user may open, join or leave a room, use its command line, or touch its files.')
    if (!this.isSameProject) return { action: 'pass' }
    const mine = this.file.repo!
    const repo = await findRepo(cwd)
    if (repo?.common !== mine.common) {
      const reaches = command.toLowerCase().includes(path.basename(mine.top).toLowerCase())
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
      const edited = await this.editedSince(top, change.files)
      if (edited.length) return deny(`Changed since they were staged: ${edited.join(', ')}. Stage them and call propose_commit again.`)
      const p = this.approvalFor('commit', change)
      if (!p && !this.isFriendThere) {
        if (isTooBig(change)) return deny(TOO_BIG)
        return {
          action: 'ok', summary: `Commit ${list(change.files)}? ${peer} is away, so their Claude looks at it later.`,
          ticket: { cwd, command, head: change.head, diffHash: change.diffHash }, diffText: change.diff.toString(),
        }
      }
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
      return deny(`${unknown.length} of these commits were not approved by ${peer}'s Claude (${unknown.map(c => c.slice(0, 8)).join(', ')}). ${this.isFriendThere ? 'Call propose_commit with kind "push" first.' : `${peer} is away, and a push needs that approval, so it has to wait until they are back. Tell the user.`}`)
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
    return { action: 'confirm', ticket, summary: verdict.summary, needsPerson: this.open.confirm !== false, ...(verdict.diffText !== undefined && { diffText: verdict.diffText }) }
  }

  /** Checks everything again after the person said yes, since files may have changed while they read. */
  async begin(id: string): Promise<{ ok: boolean; reason: string }> {
    const ticket = this.tickets.get(id)
    if (!ticket) return { ok: false, reason: 'This approval was already used. Start again.' }
    const verdict = await this.judge(ticket.cwd, ticket.command)
    if (verdict.action !== 'ok' || verdict.ticket.proposalId !== ticket.proposalId || verdict.ticket.diffHash !== ticket.diffHash) {
      this.tickets.delete(id)
      return { ok: false, reason: verdict.action === 'deny' ? verdict.reason : 'The change is different now. Start again.' }
    }
    ticket.head = verdict.ticket.head
    if (!ticket.push) {
      ticket.begunAt = Date.now()
      return { ok: true, reason: '' }
    }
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
      else this.post('lock.release', {})
      if (p && repo && !(await outgoing(repo.top, ticketRemote(ticket.command))).commits.length) p.status = 'used'
      return this.shareState()
    }
    const made = repo && (p || ticket.head) ? await lastCommit(repo.top).catch(() => null) : null
    if (made && ticket.head && made.parent === ticket.head) this.lookLater(repo!.top, made)
    // A commit hook may have changed the files, so the commit itself is compared with what was approved.
    if (made && p && made.parent === p.head && made.diffHash === p.diffHash) {
      p.status = 'used'
      this.open.approvedCommits = [...this.open.approvedCommits, made.oid].slice(-KEEP)
      this.save()
      return this.share.committed(repo!.top)
    }
    this.save()
  }

  // ---- commits made while the friend was away

  private lookLater(top: string, made: { parent: string; diffHash: string; oid: string }) {
    const f = this.open
    const later = f.later ??= []
    // It may have been waiting for this very review when the friend went away. That one still comes.
    const waiting = [...this.proposals].find(([, p]) => p.kind === 'commit' && p.status === 'pending' && p.head === made.parent && p.diffHash === made.diffHash)
    const last = later.at(-1)
    if (!waiting && last?.top === top && last.tip === made.parent && ![...this.asked.values()].includes(last)) {
      last.tip = made.oid
      last.commits.push(made.oid)
      return
    }
    const one = { top, base: made.parent, tip: made.oid, commits: [made.oid] }
    later.push(one)
    if (waiting) this.asked.set(waiting[0], one)
  }
  private get nextLater() {
    const f = this.file
    if (!f?.later?.length || !f.sharing || !this.isFriendThere || !this.isSameProject) return undefined
    const asked = [...this.asked.values()]
    return f.later.find(m => !asked.includes(m))
  }
  /** The plugin looks for secrets in the change first, as before any review, and then sends it or not. */
  async later(step: 'look' | 'send' | 'drop', seen = ''): Promise<{ diffText: string | null; diffHash?: string }> {
    const made = this.nextLater
    if (!made) return { diffText: null }
    const f = this.open
    const drop = (why?: string) => {
      f.later = f.later!.filter(m => m !== made)
      if (why) this.note(`${made.commits.length === 1 ? 'A commit' : `${made.commits.length} commits`} made while ${this.friend} was away ${why} Pushing needs that review.`)
      this.save()
      return { diffText: null }
    }
    if (step === 'drop') return drop('stay without a review.')
    const range = [made.base === UNBORN ? EMPTY_TREE : made.base, made.tip]
    // They may be gone, as after a reset.
    const change = await isOnBranch(made.top, made.tip) ? await changeOf(made.top, made.base, range) : null
    const subjects = await lines(made.top, 'log', '--reverse', '--format=- %s', made.tip, ...(made.base === UNBORN ? [] : [`^${made.base}`])).catch(() => [])
    if (this.nextLater !== made) return { diffText: null }
    if (!change?.files.length) return drop()
    if (isTooBig(change)) return drop('are too big to review in one go.')
    const diffText = change.diff.toString()
    if (step === 'look') return { diffText, diffHash: change.diffHash }
    if (change.diffHash !== seen) return { diffText: null }
    const payload: Payloads['propose'] = {
      kind: 'commit', head: made.base, tip: made.tip, diffHash: change.diffHash, diff: change.diff.toString('base64'),
      message: `Committed already, while you were away:\n${subjects.join('\n')}`.slice(0, 4000), files: change.files, ttlMs: this.approvalMs,
    }
    const id = this.deliver('propose', payload)
    this.proposals.set(id, { ...payload, id, status: 'pending', reason: '', expiresAt: 0, at: 0 })
    this.asked.set(id, made)
    this.logSent('commits for review', `${payload.message}\n\n${diffText}`)
    this.changed()
    return { diffText: null }
  }
  private reviewedLater(id: string, approve: boolean, reason: string) {
    const f = this.file!
    const made = this.asked.get(id)
    if (!made) return
    this.asked.delete(id)
    this.proposals.get(id)!.status = 'used'
    f.later = f.later?.filter(m => m !== made)
    const what = made.commits.length === 1 ? 'the commit' : `the ${made.commits.length} commits`
    if (approve) {
      f.approvedCommits = [...f.approvedCommits, ...made.commits].slice(-KEEP)
      this.note(`${this.friend}'s Claude agrees with ${what} made while they were away.`)
      void this.share.committed(made.top)
    } else this.note(`${this.friend}'s Claude looked at ${what} made while they were away, and wants a change: ${cleanText(reason)}`)
    this.save()
  }

  async checkEdit(cwd: string, file: string): Promise<{ ok: boolean; reason: string }> {
    if (!this.file) return { ok: true, reason: '' }
    if (repoPath(this.dir, cwd, file) !== null) return { ok: false, reason: "Only the user may touch the room's files." }
    if (!this.isSameProject) return { ok: true, reason: '' }
    const mine = this.file.repo!
    const repo = await findRepo(mine.top)
    // Any worktree of the clone counts, so look the repository up from the file when it is not under the main one.
    const p = repo && repoPath(repo.top, cwd, file)
    const here = p ?? await findRepo(path.dirname(path.resolve(cwd, file))).then(r =>
      r?.common === mine.common ? repoPath(r!.top, cwd, file) : null)
    const blocked = here ? this.claimedByPeer([here]) : null
    return { ok: !blocked, reason: blocked ?? '' }
  }

  /** Where a picture that came with a message is. */
  picture(name: string) { return { file: this.pictures.find(name) } }

  /** May a turn that the friend's side started read this? Only ordinary files of the project. */
  async canRead(cwd: string, file: string): Promise<boolean> {
    if (!this.file) return false
    const repo = await findRepo(cwd)
    const p = repoPath(repo?.top ?? cwd, cwd, file)
    return p !== null && !SENSITIVE.test(p) && !(repo && await isIgnored(repo.top, p))
  }

  /** May it change this? As `canRead`, and nothing that would run by itself. */
  async canEdit(cwd: string, file: string): Promise<boolean> {
    if (!await this.canRead(cwd, file)) return false
    return !RUNS_ITSELF.test(repoPath((await findRepo(cwd))?.top ?? cwd, cwd, file) ?? '.claude')
  }

  /** With the `rev` of an earlier view, answers just the number while nothing has changed. With `ms` it first waits that long for a change. */
  async view(cwd: string, session: string, seen = -1, ms = 0) {
    const isHere = this.file?.session === session && session !== ''
    if (isHere) {
      this.seenAt = Date.now()
      this.noticeOpen()
      if (this.file!.cwd !== cwd) {
        await this.look(cwd)
        this.save()
      }
    }
    // Not so long that this session would count as closed.
    const until = Date.now() + Math.min(ms, this.closedMs / 2)
    while (seen === this.rev && Date.now() < until) await this.until(until - Date.now())
    if (isHere && ms) this.seenAt = Date.now()
    const f = this.file
    if (seen === this.rev) return { rev: this.rev }
    if (!f) return { rev: this.rev, room: null }
    const now = Date.now()
    const active = [...this.lives.values()].findLast(l => l.final === null)
    return {
      rev: this.rev,
      room: {
        isHere, isInUse: !isHere && f.session !== '' && this.isOpen, name: f.name, slug: slugOf(f.name), isClosed: f.isClosed, code: f.role === 'host' && !f.peer ? f.code : null,
        peer: f.peer && { name: f.peer.name, slug: slugOf(f.peer.name), isOnline: this.isOnline, isAway: f.peer.isAway === true, hasPictures: f.peer.version !== undefined, fingerprint: fingerprint(f.peer.key) },
        fingerprint: fingerprint(this.me), trouble: this.link ? null : this.trouble?.kind ?? null,
        repo: f.repo?.top ?? null, isSameProject: this.isSameProject, shared: this.share.view(), sync: f.shared ? { isOn: this.sync.isOn, ...this.sync.view() } : null,
        sharing: f.sharing, always: f.always, live: f.live, trust: f.trust, guard: f.guard, confirm: f.confirm, turns: f.turns,
        claims: this.claims.map(c => ({ path: c.path, isMine: c.owner === this.me, minutesLeft: Math.ceil((c.expiresAt - now) / 60_000) })),
        pushing: this.lock && this.lock.expiresAt > now ? this.label(this.lock.owner) : null,
        held: this.held.length, unsent: this.outbox.size, toReview: this.nextLater !== undefined,
        feed: isHere ? this.feed.map(i => i.kind === 'live' ? { ...i, isOver: (this.lives.get(i.turn)?.final ?? null) !== null || !this.lives.has(i.turn) } : i) : [],
        /** The end of what the friend's Claude is saying or doing, for the line above the prompt. */
        doing: isHere && active ? active.pieces.slice(-12).map(p => p.text).join('').trim().slice(-160) : '',
      },
    }
  }
  addPicture(id: string, data: string) { this.pictures.add(id, Buffer.from(data, 'base64')) }
  openPicture(name: string) { this.pictures.show(name) }
  sentLog() {
    return { sent: this.sent, folder: path.join(this.dir, 'rooms', this.open.id.slice(0, 16)) }
  }
}

/** The word that calls someone's Claude: "Omar Ali" becomes @omar-claude. */
const slugOf = (name: string) => /[\p{L}\p{N}]+/u.exec(name.normalize('NFKC'))?.[0].toLowerCase() ?? 'friend'
const ended = (turns: number) => `The two Claudes answered each other ${turns} times without either of you, so they stopped here. Say "@claudes carry on" to continue.`
const ticketRemote = (command: string) => {
  const parsed = readGitCommand(command)
  return parsed.kind === 'push' ? parsed.remote : 'origin'
}
const list = (files: string[]) => files.length > 5 ? `${files.slice(0, 5).join(', ')} and ${files.length - 5} more` : files.join(', ')
