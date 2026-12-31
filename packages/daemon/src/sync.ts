import { createHash, randomUUID } from 'node:crypto'
import {
  copyFileSync, existsSync, type FSWatcher, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, utimesSync, watch, writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { deflateSync, inflateSync } from 'node:zlib'
import { cleanText, PACK_PIECE, type FileVersion, type MessageType, type Payloads, type SyncFile } from '@yassinamr0/duomorph-protocol'
import { readJson, writeJson } from './config.js'
import { commitAt, exists, git, gitWith, headOf, line, list, UNBORN } from './git.js'
import { PRIVATE, QUIETLY, refOf, type Shared } from './share.js'

const MAX_FILE = 10 << 20
/** More than this at once was made by a tool, or is a folder that went missing. A commit still carries it. */
const MAX_CHANGES = 1000
const MAX_BYTES = 50 << 20
const MAX_GONE = 100
/** A file or a git command that is this young may not be finished. */
const YOUNG_MS = 150
const GONE_MS = 400
/** Contents asked for at one time. The relay holds in memory what is on its way. */
const MAX_ASKED = 8
const MAX_ASKED_BYTES = 2 << 20
const PER_MESSAGE = 200
/** People who are still typing often solve a clash by themselves. */
const CLASH_MS = 8000
/** No more may go into a message. */
const KEEP_PAST = 20
/** After this long without an answer the guest begins the conversation anew, in which everything that is missing is said again. */
const QUIET_MS = 25_000

/** Beside what git ignores: what is private, belongs to one computer, or is made again by a tool. */
const STAYS = /(^|\/)(\.git|node_modules|\.venv|venv|__pycache__|\.ssh|\.aws)(\/|$)|(^|\/)(\.npmrc|\.netrc|\.pypirc|\.DS_Store|Thumbs\.db|settings\.local\.json|CLAUDE\.local\.md|~\$[^/]*|\.#[^/]*|[^/]*\.sw[a-p]|[^/]*~)$/i
/** Names git reads as its own folder on some system, and names that lead somewhere else. */
const isOdd = (part: string) => !part || part === '.' || part === '..' || /[\\\p{Cc}]/u.test(part) || /^(\.git|git~\d+)[. ]*(:.*)?$/i.test(part.replace(/\p{Cf}/gu, ''))
const NOT_ON_WINDOWS = /[<>:"|?*]|[. ]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i
/** Whether live sync looks after a file of this name at all. A longer name does not fit in a message, and then nothing would go over. */
export const isSynced = (file: string) => file.length <= 1024 && !STAYS.test(file) && !PRIVATE.test(file) && !file.split('/').some(isOdd)

const NONE: FileVersion = ''
const oidOf = (v: FileVersion) => v.replace('x', '')
const isExec = (v: FileVersion) => v.endsWith('x')
const modeOf = (v: FileVersion) => isExec(v) ? '100755' : '100644'
const few = (names: string[]) => names.length > 4 ? `${names.slice(0, 4).join(', ')} and ${names.length - 4} more` : names.join(', ')
const megabytes = (bytes: number) => `${Math.round(bytes / (1 << 20))} MB`

type Tree = Map<string, FileVersion>
/** `past`: versions this one grew out of, as far as both sides know. `isMine`: work of this side is in it. */
type Agreed = { is: FileVersion; seq: number; past: FileVersion[]; isMine?: boolean }
/** A version from the other side that could not be brought in. The file here stays as it is, and is not sent. */
type Stuck = SyncFile & { since: number; tried?: string; isBlocked?: string; isTold?: boolean; shown?: FileVersion }
type State = {
  id: string
  top: string
  branch: string
  /** The commit it began from. `agreed` holds what changed since. */
  base: string
  seq: number
  agreed: Record<string, Agreed>
  /** What the guest asked for and has no answer to. */
  asked: Record<string, FileVersion>
  stuck: Record<string, Stuck>
}
/** What the room does for this part of it. */
type Host = {
  readonly role: 'host' | 'guest' | null
  readonly friend: string
  readonly shared: Shared | null
  /** The switch is on, and this side has no limits and is not paused. */
  readonly isWanted: boolean
  readonly isLinked: boolean
  readonly cwd: string
  post<T extends MessageType>(type: T, payload: Payloads[T]): unknown
  note(text: string): void
  log(kind: string, text: string): void
  /** The session shows how it goes. */
  moved(): void
  /** Something arrived that a waiting commit may have needed. */
  settled(): void
  /** Both changed the same lines, and this side's Claude has to combine them. */
  clash(files: string[]): void
}

/** What a caller has to look at again, as the world changed while it worked. */
class Again extends Error {}

/**
 * Keeps the files of the shared project the same on both sides while people work, without commits.
 * The host alone moves the agreed version of a file on, and the guest alone merges. docs/design.md says why.
 */
export class Sync {
  private state: State | null = null
  /** The files here, as git would store them. */
  private mine: Tree = new Map()
  private tree: { commit: string; files: Tree } | null = null
  private headTree: { commit: string; files: Tree } | null = null
  /** Files that are there and cannot be synced now, and files that are still being written. */
  private skipped = new Map<string, string>()
  private links = new Set<string>()
  private young = new Set<string>()
  private goneSince = new Map<string, number>()
  private refused = new Map<string, FileVersion>()

  private isLive = false
  private isOpened = false
  /** What the guest said when it opened, until the host answers it. */
  private opened: Payloads['sync.open'] | null = null
  private inbox: SyncFile[] = []
  private getting = new Map<string, { size: number; at: number; pieces: Buffer[]; since: number }>()
  /** When each open question was asked. */
  private askedAt = new Map<string, number>()
  private gaveAt = 0
  private known = new Set<string>()
  private offered = new Set<string>()
  private lastGiven: { oid: string; bytes: Buffer } | null = null
  /** Why nothing goes on, in words for the person. */
  private why = ''
  private told = new Set<string>()

  private gitFolder: { top: string; own: string; common: string; objects: string; oidLength: number } | null = null
  private line: Promise<unknown> = Promise.resolve()
  private isRunning = false
  private isDue = false
  private failures = 0
  private timer: { at: number; it: NodeJS.Timeout } | null = null
  private watcher: { top: string; it: FSWatcher } | null = null
  /** Goes up when the room ends, so that work under way stops before it writes. */
  private epoch = 0
  /** Goes up with every break, so that nothing made before it is sent after it. */
  private round = 0

  constructor(private readonly folder: () => string, private readonly room: Host, private readonly sweepMs = process.platform === 'linux' ? 1000 : 5000) {}
  private readonly quietMs = QUIET_MS

  // ---- when it runs

  /** Something may have changed. */
  poke(ms = 100): void {
    const at = Date.now() + ms
    if (this.timer && this.timer.at <= at) return
    if (this.timer) clearTimeout(this.timer.it)
    const it = setTimeout(() => {
      this.timer = null
      void this.run()
    }, ms)
    it.unref()
    this.timer = { at, it }
  }
  /** The connection came or went. Whatever was on its way is gone. */
  linked(): void {
    this.close()
    this.opened = null
    this.poke(0)
  }
  private close() {
    this.round++
    this.isLive = this.isOpened = false
    this.inbox = []
    this.getting.clear()
    this.askedAt.clear()
    this.offered.clear()
    this.refused.clear()
  }
  /** The program ends, or the room does. With `isOver` nothing of the room is kept but the copies made for the person. */
  stop(isOver = false): void {
    this.epoch++
    this.close()
    this.opened = null
    if (this.timer) clearTimeout(this.timer.it)
    this.timer = null
    this.isDue = false
    this.unwatch()
    if (!isOver) return
    const { own } = this
    this.state = this.tree = this.headTree = this.gitFolder = null
    this.mine = new Map()
    this.told.clear()
    this.known.clear()
    this.goneSince.clear()
    try {
      rmSync(own, { recursive: true, force: true })
    } catch {
      // Git may still be at work in it. It is only a cache.
    }
  }
  private get own() { return path.join(this.folder(), 'sync') }
  /** Where copies of work go before it is replaced. A folder of its own each time, so that no copy replaces another. */
  private newKept() { return path.join(this.folder(), 'kept', `${new Date().toISOString().slice(0, 19).replaceAll(':', '-')}-${randomUUID().slice(0, 4)}`) }

  private async run(): Promise<void> {
    if (this.isRunning) {
      this.isDue = true
      return
    }
    this.isRunning = true
    const { epoch } = this
    try {
      await this.inTurn(() => this.step())
      this.told.delete('error')
      this.failures = 0
    } catch (error) {
      if (epoch === this.epoch) {
        if (error instanceof Again) this.poke(300)
        else {
          // Such as a file that a virus scanner holds for a moment.
          if (++this.failures > 3) this.sayOnce('error', `Live sync has a problem: ${(error as Error).message.split('\n')[0]} It tries again by itself.`)
          this.poke(this.failures > 3 ? this.sweepMs : 500)
        }
      }
    } finally {
      this.isRunning = false
      if (this.isDue) this.poke()
      this.isDue = false
    }
  }
  /** One thing at a time in the project. */
  private inTurn<T>(run: () => Promise<T>): Promise<T> {
    const done = this.line.then(run)
    this.line = done.catch(() => {})
    return done
  }
  private sayOnce(key: string, words: string) {
    if (this.told.has(key)) return
    this.told.add(key)
    this.room.note(words)
  }
  private explain(why: string) {
    if (this.why === why) return
    this.why = why
    this.room.moved()
  }

  view() {
    const clashes = Object.entries(this.state?.stuck ?? {}).filter(([, s]) => !s.isBlocked).map(([p]) => p)
    return { isLive: this.isLive && !this.why, why: this.why, clashes }
  }

  // ---- whether this copy can take part

  private async place(top: string) {
    if (this.gitFolder?.top === top) return this.gitFolder
    const [own, common, format] = (await line(top, 'rev-parse', '--path-format=absolute', '--absolute-git-dir', '--git-common-dir', '--show-object-format')).split(/\r?\n/)
    return this.gitFolder = { top, own: own!, common: common!, objects: path.join(common!, 'objects'), oidLength: format === 'sha256' ? 64 : 40 }
  }
  /** What tells that git did something: compared before and after a look at the files. Null while git is at work. */
  private async mark(top: string): Promise<string | null> {
    const { own } = await this.place(top)
    if (existsSync(path.join(own, 'index.lock'))) return null
    const index = lstatSync(path.join(own, 'index'), { throwIfNoEntry: false })
    // A checkout first lets go of the index, and then says which branch it is on.
    if (index && Math.abs(Date.now() - index.mtimeMs) < 2 * YOUNG_MS) return null
    const isMerging = ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'].some(n => existsSync(path.join(own, n)))
    return `${readFileSync(path.join(own, 'HEAD'), 'utf8').trim()}\n${index?.mtimeMs}\n${isMerging}\n${this.tipOf(this.room.shared?.branch ?? '')}`
  }
  /** Read from its file, as git is slow to start on Windows. Git may also keep it in another place, and then this is empty. */
  private tipOf(branch: string): string {
    try {
      const tip = readFileSync(path.join(this.gitFolder!.common, 'refs', 'heads', branch), 'utf8').trim()
      return /^[0-9a-f]{40,64}$/.test(tip) ? tip : ''
    } catch {
      return ''
    }
  }
  /** Null when it can. */
  private whyNot(shared: Shared, mark: string): string | null {
    const [head, , isMerging] = mark.split('\n')
    if (isMerging === 'true') return 'a merge or rebase is not finished here'
    if (head !== `ref: refs/heads/${shared.branch}`) return `this copy is not on the branch ${shared.branch}`
    return null
  }

  private async step(): Promise<void> {
    const { epoch } = this
    const { shared, role } = this.room
    if (!shared || !role || !this.room.isWanted || !this.room.isLinked) return this.rest('')
    if (!existsSync(shared.top)) return this.rest(`the folder ${shared.top} is gone`)
    const mark = await this.mark(shared.top)
    if (epoch !== this.epoch) return
    if (mark === null) return this.poke(300)
    const why = this.whyNot(shared, mark)
    if (why) return this.rest(why)
    this.watch(shared.top)
    this.load(shared)
    if (!this.isOpened && role === 'guest') {
      const heads = await Promise.all([headOf(shared.top), commitAt(shared.top, refOf(shared.branch))])
      this.room.post('sync.open', { id: this.state?.id ?? '', seq: this.state?.seq ?? 0, heads: [...heads, shared.theirs].filter(h => h && h !== UNBORN) as string[] })
      this.isOpened = true
    }
    if (role === 'host' && this.opened && !this.isLive) await this.answer(shared, this.opened)
    if (!this.isLive || epoch !== this.epoch) return
    if (role === 'guest' && this.isUnanswered()) {
      this.close()
      return this.poke(0)
    }

    const ready = await this.ready()
    const old = Object.values(this.state!.stuck).filter(s => !ready.some(f => f.path === s.path))
    const before = new Map([...ready, ...old].map(f => [f.path, this.signature(f.path)]))
    try {
      // Before the look, so that what is committed is in what the look finds, or older. The other way round a commit made in between would pass for the past of a file that has none of it.
      await this.head(shared.top)
      await this.look(shared.top)
      if (await this.mark(shared.top) !== mark || epoch !== this.epoch || !this.isLive) throw new Again()
      if (role === 'host') await this.decide(ready, before)
      else await this.merge([...old, ...ready], new Set(ready), before)
    } catch (error) {
      // Nobody sends it again. After a break it does come again, and what is here would be old.
      if (epoch === this.epoch && this.isLive) this.inbox = [...ready, ...this.inbox.filter(f => !ready.includes(f))]
      throw error
    }
    if (epoch !== this.epoch || !this.isLive) return
    this.explain(await this.publish(role))
    this.askForHelp()
    if (this.inbox.length || this.young.size) this.poke(this.getting.size ? 1000 : 200)
    // Nobody says when a file changes, as on Linux.
    if (!this.watcher) this.poke(this.sweepMs)
    if (ready.length) this.room.settled()
  }
  /** Such as when the host could not read a file for a moment, or held its own changes back when it was asked. */
  private isUnanswered(): boolean {
    const now = Date.now()
    const asked = Object.keys(this.state!.asked)
    for (const file of this.askedAt.keys()) if (this.state!.asked[file] === undefined) this.askedAt.delete(file)
    for (const file of asked) if (!this.askedAt.has(file)) this.askedAt.set(file, now)
    return [...this.getting.values()].some(g => now - g.since > this.quietMs)
      // While the host still fetches what it was asked to take, it is only slow.
      || (now - this.gaveAt > this.quietMs && [...this.askedAt.values()].some(at => now - at > this.quietMs))
  }
  private rest(why: string) {
    if (this.isLive || this.isOpened) this.room.post('sync.stop', {})
    this.close()
    this.unwatch()
    this.explain(why)
  }

  private watch(top: string) {
    if (this.watcher?.top === top) return
    this.unwatch()
    // On Linux it would watch each folder by itself, also those of node_modules. There the sweep is quick instead.
    if (process.platform !== 'win32' && process.platform !== 'darwin') return
    try {
      const it = watch(top, { recursive: true, persistent: false }, (_, name) => {
        const file = name?.toString().replaceAll('\\', '/')
        if (!file || isSynced(file)) this.poke(YOUNG_MS + 20)
      })
      it.on('error', () => this.unwatch())
      this.watcher = { top, it }
    } catch {
      // The sweep still finds everything.
    }
  }
  private unwatch() {
    this.watcher?.it.close()
    this.watcher = null
  }
  /** Called now and then. */
  tick(): void { this.poke(0) }

  // ---- what both sides agreed on

  private get stateFile() { return path.join(this.own, 'state.json') }
  private load({ top, branch }: Shared) {
    if (!this.state) {
      try {
        this.state = readJson<State>(this.stateFile)
      } catch {
        // Cut off half way. Both begin again from a commit, which loses nothing.
      }
      if (this.state) this.tidy(this.state)
    }
    if (this.state && (this.state.top !== top || this.state.branch !== branch)) this.state = null
  }
  private save() { writeJson(this.stateFile, this.state, true) }

  /** Both have seen `is`. What a side has here is compared with this. */
  private agree(file: string, is: FileVersion, seq: number, isMine: boolean, more: FileVersion[] = []) {
    const s = this.state!
    const before = s.agreed[file]
    const past = [...new Set([...before?.past ?? [], this.agreedOn(file), ...more])].filter(v => v !== is).slice(-KEEP_PAST)
    s.agreed[file] = { is, seq: Math.max(before?.seq ?? 0, seq), past, ...((isMine || before?.isMine) && is !== NONE && { isMine: true }) }
  }
  private agreedOn(file: string): FileVersion { return this.state!.agreed[file]?.is ?? this.tree!.files.get(file) ?? NONE }

  /** The files of a commit, as far as they are synced. */
  private async filesOf(top: string, commit: string): Promise<Tree> {
    const files: Tree = new Map()
    for (const entry of await list(top, 'ls-tree', '-r', '-z', '--full-tree', commit)) {
      const [, mode, oid, file] = /^(\d+) \w+ (\w+)\t([\s\S]+)$/.exec(entry)!
      if (mode!.startsWith('100') && isSynced(file!)) files.set(file!, `${oid}${mode === '100755' ? 'x' : ''}`)
    }
    return files
  }
  private async begin({ top, branch }: Shared, id: string, base: string) {
    const files = await this.filesOf(top, base)
    this.state = { id, top, branch, base, seq: 0, agreed: {}, asked: {}, stuck: {} }
    this.tree = { commit: base, files }
    this.save()
    this.room.note(`Live sync is on: files you or ${this.room.friend} save in ${this.room.shared!.name} show up on both computers by themselves, also before they are committed. /room sync off stops it.`)
  }

  /** The host has heard that the guest is ready. */
  private async answer(shared: Shared, open: Payloads['sync.open']) {
    const s = this.state
    if (s && s.id === open.id && open.seq <= s.seq && await this.withTree(shared.top)) {
      // The guest stopped, left or asked anew meanwhile.
      if (this.opened !== open) return
      this.isLive = true
      this.room.post('sync.start', { id: s.id })
      this.send('sync.set', Object.entries(s.agreed).filter(([, a]) => a.seq > open.seq).sort(([, a], [, b]) => a.seq - b.seq).map(([p]) => this.setFor(p)))
      return this.room.moved()
    }
    for (const theirs of open.heads) {
      if (!await exists(shared.top, theirs)) continue
      const base = await line(shared.top, 'merge-base', 'HEAD', theirs).catch(() => '')
      if (!base) continue
      if (this.opened !== open) return
      const id = randomUUID()
      await this.begin(shared, id, base)
      if (this.opened !== open) return
      this.isLive = true
      this.room.post('sync.start', { id, base })
      return this.room.moved()
    }
    this.explain('the two copies have no commit in common yet')
  }
  /** Reads the commit it began from after a restart. False when that is gone, as after a rebase. */
  private async withTree(top: string): Promise<boolean> {
    const { base } = this.state!
    if (this.tree?.commit === base) return true
    if (!await exists(top, base)) return false
    this.tree = { commit: base, files: await this.filesOf(top, base) }
    return true
  }

  // ---- messages

  receive<T extends MessageType>(type: T, payload: Payloads[T]): boolean {
    const message = { type, payload } as { [K in MessageType]: { type: K; payload: Payloads[K] } }[MessageType]
    const { role } = this.room
    switch (message.type) {
      case 'sync.open':
        if (role !== 'host') return true
        this.close()
        this.opened = message.payload
        break
      case 'sync.start':
        if (role === 'guest' && this.isOpened) void this.inTurn(() => this.started(message.payload)).catch(() => this.close())
        break
      case 'sync.set':
      case 'sync.ask':
        // In turn, so that it comes after the start it belongs to.
        void this.inTurn(async () => {
          if (!this.isLive || message.payload.id !== this.state?.id || (message.type === 'sync.set') !== (role === 'guest')) return
          this.inbox.push(...message.payload.files.filter(f => isSynced(f.path) && f.size <= MAX_FILE))
        })
        break
      case 'sync.no': {
        const { path: file, reason, isClash } = message.payload
        if (message.payload.id !== this.state?.id) return true
        if (isClash) this.room.note(`You and ${this.room.friend} changed the same lines in ${cleanText(file)}. Each of you keeps your own version until ${this.room.friend}'s Claude has combined them.`)
        else if (this.state.asked[file] !== undefined) {
          this.refused.set(file, this.state.asked[file]!)
          delete this.state.asked[file]
          this.sayOnce(`no ${file}`, `${cleanText(file)} does not go to ${this.room.friend}'s copy: ${cleanText(reason)}`)
        }
        break
      }
      case 'sync.want':
        void this.give(message.payload)
        return true
      case 'sync.data':
        this.got(message.payload)
        return true
      case 'sync.stop':
        this.close()
        this.opened = null
        // The guest keeps asking to be let in, and the host waits for that.
        this.isOpened = role === 'guest'
        this.room.moved()
        // A start that came just before may still wait for its turn.
        if (role === 'guest') void this.inTurn(async () => {
          if (!this.isLive) return
          this.close()
          this.isOpened = true
          this.room.moved()
        })
        return true
      default: return false
    }
    this.poke(0)
    return true
  }
  private async started({ id, base }: Payloads['sync.start']) {
    const { shared } = this.room
    if (!shared || !this.isOpened) return
    this.close()
    this.isOpened = true
    const { round } = this
    if (this.state?.id !== id) {
      if (!base) return
      await this.begin(shared, id, base)
    } else if (!await this.withTree(shared.top)) {
      // Without that commit it has to begin again.
      this.state = null
      this.isOpened = false
      return
    }
    if (round !== this.round) return
    // What was asked before may never have arrived. It is asked again once the news has come.
    this.isLive = true
    this.send('sync.ask', Object.entries(this.state!.asked).map(([p, is]) => this.askFor(p, is)))
    this.room.moved()
  }
  private setFor(file: string): SyncFile {
    const a = this.state!.agreed[file]!
    return { path: file, is: a.is, size: 0, seq: a.seq, past: a.past }
  }
  /** `committed`: what this version went on from, if that was never sent by itself. */
  private askFor(file: string, is: FileVersion, committed: FileVersion[] = []): SyncFile {
    return { path: file, is, size: 0, was: this.agreedOn(file), past: [...new Set([...this.state!.agreed[file]?.past ?? [], ...committed])].slice(-KEEP_PAST) }
  }
  private send(type: 'sync.set' | 'sync.ask', files: SyncFile[]) {
    const { id, top } = this.state!
    if (!files.length) return
    const { round } = this
    // In turn, so that messages leave in the order they were made.
    this.posting = this.posting.then(async () => {
      const sizes = await this.sizesOf(top, files.map(f => oidOf(f.is)))
      if (round !== this.round || !this.isLive) return
      // Paused just now. It is said again once that is over.
      if (!this.room.isWanted) return this.close()
      const whole = files.map(f => ({ ...f, size: sizes.get(oidOf(f.is)) ?? 0 }))
      for (const f of whole) if (f.is) this.offered.add(oidOf(f.is))
      for (let i = 0; i < whole.length; i += PER_MESSAGE) this.room.post(type, { id, files: whole.slice(i, i + PER_MESSAGE) })
    }).catch(() => {
      // Then it is said again from where the other side is.
      if (round !== this.round) return
      this.close()
      this.poke(1000)
    })
  }
  private posting: Promise<unknown> = Promise.resolve()

  // ---- contents

  private get objects() { return path.join(this.own, 'objects') }
  private looseFile(oid: string) { return path.join(this.objects, oid.slice(0, 2), oid.slice(2)) }
  private env(isIndexed = false): Record<string, string> {
    return {
      GIT_OBJECT_DIRECTORY: this.objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: this.gitFolder!.objects,
      ...(isIndexed && { GIT_INDEX_FILE: path.join(this.own, 'index') }),
    }
  }
  /** Runs git with the room's own index and objects, so that those of the project stay as they are. */
  private ownGit(top: string, args: string[], extra: { input?: string | Buffer; isFine?: (code: number) => boolean } = {}) {
    mkdirSync(this.objects, { recursive: true, mode: 0o700 })
    return gitWith(top, { ...extra, env: this.env(true) }, ...QUIETLY, '-c', 'core.fsmonitor=false', '-c', 'core.splitIndex=false', '-c', 'core.safecrlf=false', ...args)
  }
  private store(bytes: Buffer): string {
    const whole = Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes])
    const oid = createHash(this.gitFolder!.oidLength === 64 ? 'sha256' : 'sha1').update(whole).digest('hex')
    const file = this.looseFile(oid)
    if (!existsSync(file)) {
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      const temporary = `${file}.${process.pid}.tmp`
      writeFileSync(temporary, deflateSync(whole, { level: 1 }), { mode: 0o600 })
      renameSync(temporary, file)
    }
    this.known.add(oid)
    return oid
  }
  /** The contents, when git has them in a file of their own. That is where it puts everything new. */
  private loose(oid: string): Buffer | null {
    for (const folder of [this.objects, this.gitFolder!.objects]) {
      try {
        const whole = inflateSync(readFileSync(path.join(folder, oid.slice(0, 2), oid.slice(2))))
        if (whole.subarray(0, 5).toString() === 'blob ') return whole.subarray(whole.indexOf(0) + 1)
      } catch {
        // It is in a pack, or not here.
      }
    }
    return null
  }
  private async sizesOf(top: string, oids: string[]): Promise<Map<string, number>> {
    const found = new Map<string, number>()
    for (const oid of new Set(oids.filter(Boolean))) {
      const bytes = this.loose(oid)
      if (bytes) found.set(oid, bytes.length)
    }
    const asked = [...new Set(oids.filter(oid => oid && !found.has(oid)))]
    // What the other side has just announced is mostly not here at all, but only git can say that for certain.
    if (!asked.length) return found
    const out = (await this.ownGit(top, ['cat-file', '--batch-check'], { input: asked.join('\n') + '\n' })).toString().split('\n')
    return new Map([...found, ...out.flatMap(l => {
      const [oid, type, size] = l.split(' ')
      return type === 'blob' ? [[oid!, Number(size)] as const] : []
    })])
  }
  private async read(top: string, oid: string): Promise<Buffer> { return !oid ? Buffer.alloc(0) : this.loose(oid) ?? this.ownGit(top, ['cat-file', 'blob', oid]) }

  /** The next files whose contents are all here. For the others the contents are asked for. */
  private async ready(): Promise<SyncFile[]> {
    if (!this.inbox.length) return []
    const { round } = this
    const { top } = this.state!
    const unsure = this.inbox.slice(0, 2000).filter(f => f.is && !this.known.has(oidOf(f.is)))
    for (const oid of (await this.sizesOf(top, unsure.map(f => oidOf(f.is)))).keys()) this.known.add(oid)
    // After a break nobody hears what is asked now, and it would count as asked for a long time.
    if (round !== this.round) throw new Again()
    let bytes = [...this.getting.values()].reduce((sum, g) => sum + Math.min(g.size, PACK_PIECE), 0)
    for (const f of unsure) {
      const oid = oidOf(f.is)
      if (this.known.has(oid) || this.getting.has(oid)) continue
      if (this.getting.size >= MAX_ASKED || (bytes >= MAX_ASKED_BYTES && this.getting.size)) break
      bytes += Math.min(f.size, PACK_PIECE)
      this.getting.set(oid, { size: f.size, at: 0, pieces: [], since: Date.now() })
      this.room.post('sync.want', { oid, at: 0 })
    }
    const end = this.inbox.findIndex(f => f.is && !this.known.has(oidOf(f.is)))
    // Only the newest version of a file counts, and it names the ones before it.
    return [...new Map(this.inbox.splice(0, end < 0 ? this.inbox.length : end).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0)).map(f => [f.path, f])).values()]
  }
  private async give({ oid, at }: Payloads['sync.want']) {
    if (!this.isLive || !this.room.isWanted || !this.offered.has(oid) || !this.state) return
    try {
      const bytes = this.lastGiven?.oid === oid ? this.lastGiven.bytes : await this.read(this.state.top, oid)
      this.lastGiven = { oid, bytes }
      this.gaveAt = Date.now()
      if (at <= bytes.length && this.room.isWanted) this.room.post('sync.data', { oid, at, data: bytes.subarray(at, at + PACK_PIECE).toString('base64') })
    } catch {
      // The other side opens again after a while when nothing comes.
    }
  }
  private got({ oid, at, data }: Payloads['sync.data']) {
    const g = this.getting.get(oid)
    if (!g || g.at !== at) return
    const piece = Buffer.from(data, 'base64')
    g.pieces.push(piece)
    g.at += piece.length
    g.since = Date.now()
    if (g.at < g.size && piece.length) return void this.room.post('sync.want', { oid, at: g.at })
    this.getting.delete(oid)
    // Contents that are not what their name says, or cannot be written now, are asked for again.
    try {
      if (this.gitFolder) this.store(Buffer.concat(g.pieces))
      this.poke(this.known.has(oid) ? 0 : 1000)
    } catch {
      this.poke(1000)
    }
  }
  /** Old versions nobody needs any more. */
  private tidy(s: State) {
    const needed = new Set([...Object.values(s.agreed).map(a => a.is), ...Object.values(s.asked), ...Object.values(s.stuck).map(f => f.is)].map(oidOf))
    void this.inTurn(async () => {
      if (this.state !== s) return
      const old = Date.now() - 7 * 86_400_000
      for (const two of existsSync(this.objects) ? readdirSync(this.objects) : []) {
        for (const rest of two.length === 2 ? readdirSync(path.join(this.objects, two)) : []) {
          const file = path.join(this.objects, two, rest)
          if (!needed.has(two + rest) && statSync(file).mtimeMs < old) rmSync(file, { force: true })
        }
      }
    }).catch(() => {})
  }

  // ---- what is here

  private signature(file: string): string {
    const stat = lstatSync(path.join(this.state!.top, file), { bigint: true, throwIfNoEntry: false })
    return stat ? `${stat.mtimeNs} ${stat.size} ${stat.ino}` : 'none'
  }
  /** Reads what changed here since the last look into the room's own index. */
  private async look(top: string): Promise<void> {
    const index = path.join(this.own, 'index')
    mkdirSync(this.own, { recursive: true, mode: 0o700 })
    await this.place(top)
    let isNew = !existsSync(index) || !this.mine.size
    if (!existsSync(index)) {
      // The project's own already knows which files are unchanged, so not all have to be read.
      try {
        const from = path.join(this.gitFolder!.own, 'index')
        const at = Math.floor(statSync(from).mtimeMs / 1000)
        copyFileSync(from, index)
        // Git reads a file again when it is not older than the index. A copy that looks newer would hide what was changed right after git last looked.
        utimesSync(index, at, at)
        await this.ownGit(top, ['ls-files', '-s', '-z'])
      } catch {
        rmSync(index, { force: true })
        await this.ownGit(top, ['read-tree', 'HEAD'])
      }
    }
    const found = [...new Set((await this.ownGit(top, ['ls-files', '-z', '-m', '-o', '--exclude-standard'])).toString().split('\0'))].filter(f => f && !f.endsWith('/') && isSynced(f))
    this.skipped = new Map([...this.links].map(file => [file, 'it is a link or a folder']))
    this.young.clear()
    const now = Date.now()
    const isGone = new Set<string>()
    const changed: string[] = []
    for (const file of found) {
      const stat = lstatSync(path.join(top, file), { throwIfNoEntry: false })
      if (!stat) {
        isGone.add(file)
        // Some editors take a file away for a moment while they save it.
        const since = this.goneSince.get(file) ?? now
        this.goneSince.set(file, since)
        if (now - since < GONE_MS) this.young.add(file)
        else changed.push(file)
      } else if (!stat.isFile()) this.skipped.set(file, 'it is a link or a folder')
      else if (stat.size > MAX_FILE) this.skipped.set(file, `it is over ${megabytes(MAX_FILE)}`)
      else if (Math.abs(now - stat.mtimeMs) < YOUNG_MS) this.young.add(file)
      else changed.push(file)
    }
    for (const file of this.goneSince.keys()) if (!isGone.has(file)) this.goneSince.delete(file)
    for (const file of await this.filtered(top, changed)) this.skipped.set(file, 'a git filter such as LFS looks after it')
    const readable = changed.filter(f => !this.skipped.has(f))
    if (readable.length) {
      isNew = true
      const add = (files: string[]) => this.ownGit(top, ['update-index', '--add', '--remove', '--replace', '-z', '--stdin'], { input: files.join('\0') + '\0' })
      // One file that another program has locked must not hold up the rest.
      await add(readable).catch(async () => {
        for (const file of readable) await add([file]).catch(() => this.skipped.set(file, 'it cannot be read'))
      })
    }
    if (!isNew) return
    this.mine = new Map()
    this.links.clear()
    for (const entry of (await this.ownGit(top, ['ls-files', '-s', '-z'])).toString().split('\0')) {
      const [, mode, oid, file] = /^(\d+) (\w+) 0\t([\s\S]+)$/.exec(entry) ?? []
      if (!file || !isSynced(file)) continue
      if (mode!.startsWith('100')) this.mine.set(file, `${oid}${mode === '100755' ? 'x' : ''}`)
      else {
        this.links.add(file)
        this.skipped.set(file, 'it is a link or a folder')
      }
    }
  }
  /** Files that git changes with a program on the way in and out. */
  private async filtered(top: string, files: string[]): Promise<string[]> {
    const folders = new Set(['.'])
    for (const file of files) for (let at = path.posix.dirname(file); !folders.has(at); at = path.posix.dirname(at)) folders.add(at)
    // Most projects have none, and git is slow to start.
    const isSet = (attributes: string) => existsSync(attributes) && readFileSync(attributes, 'utf8').includes('filter=')
    if (!files.length || !(isSet(path.join((await this.place(top)).common, 'info', 'attributes')) || [...folders].some(f => isSet(path.join(top, f, '.gitattributes'))))) return []
    const out = (await gitWith(top, { input: files.join('\0') + '\0' }, 'check-attr', '-z', '--stdin', 'filter')).toString().split('\0')
    return files.filter((_, i) => !['unspecified', 'unset', ''].includes(out[i * 3 + 2] ?? ''))
  }
  private async head(top: string): Promise<Tree> {
    const commit = this.tipOf(this.state!.branch) || await headOf(top)
    if (this.headTree?.commit !== commit) this.headTree = { commit, files: commit === UNBORN ? new Map() : await this.filesOf(top, commit) }
    return this.headTree.files
  }

  // ---- bringing in what the other side has

  /** Why a file cannot be written here, whatever is in it. */
  private blocked(file: string): string | null {
    const { top } = this.state!
    if (process.platform === 'win32' && file.split('/').some(p => NOT_ON_WINDOWS.test(p))) return 'Windows does not allow that name'
    for (let folder = path.posix.dirname(file); folder !== '.'; folder = path.posix.dirname(folder)) {
      const stat = lstatSync(path.join(top, folder), { throwIfNoEntry: false })
      if (stat && !stat.isDirectory()) return `${folder} is not a folder there`
    }
    const reason = this.skipped.get(file)
    if (reason) return `the one there cannot be synced, because ${reason}`
    if (!this.mine.has(file) && lstatSync(path.join(top, file), { throwIfNoEntry: false })) return 'another file is in that place, which git ignores or whose name differs only in capitals'
    return null
  }

  /** The host takes a change when its own file is still what the guest started from. Otherwise it sends its own, and the guest merges. */
  private async decide(asks: SyncFile[], before: Map<string, string>) {
    const taken: SyncFile[] = []
    for (const f of asks) {
      // Only news of what the version grew out of.
      if (f.is === f.was) {
        if (f.is === this.agreedOn(f.path)) this.agree(f.path, f.is, 0, false, f.past)
        continue
      }
      if (this.young.has(f.path)) {
        this.inbox.unshift(f)
        continue
      }
      const agreed = this.agreedOn(f.path)
      if (f.was !== agreed || (!this.skipped.has(f.path) && (this.mine.get(f.path) ?? NONE) !== agreed)) continue
      const reason = this.blocked(f.path)
      if (reason) this.room.post('sync.no', { id: this.state!.id, path: f.path, reason })
      else taken.push(f)
    }
    const failed = await this.put(taken.map(f => ({ file: f.path, to: f.is })), before)
    const done = taken.filter(f => !failed.has(f.path))
    // Whatever it was, it is looked at afresh.
    this.inbox.unshift(...taken.filter(f => failed.has(f.path)))
    if (!done.length) return
    for (const f of done) this.agree(f.path, f.is, ++this.state!.seq, false, f.past)
    this.save()
    this.send('sync.set', done.map(f => this.setFor(f.path)))
  }

  private async merge(files: SyncFile[], isNews: Set<SyncFile>, before: Map<string, string>) {
    const s = this.state!
    const { top } = s
    if (!files.length) return
    const puts: { file: string; to: FileVersion; from: SyncFile }[] = []
    const agreed: SyncFile[] = []
    let isChanged = isNews.size > 0
    for (const f of files) {
      if (this.young.has(f.path)) {
        if (isNews.has(f)) this.inbox.unshift(f)
        continue
      }
      const known = s.agreed[f.path]
      // One that was overtaken on its way.
      if (isNews.has(f) && known && (f.seq ?? 0) < known.seq) continue
      const asked = s.asked[f.path]
      // The host took what this side asked for, and maybe went on from there. A version it already had before says nothing.
      if (asked !== undefined && (f.is === asked || (f.past?.includes(asked) && !known?.past.includes(asked)))) this.agree(f.path, asked, s.agreed[f.path]?.seq ?? 0, true)
      delete s.asked[f.path]
      const [base, mine] = [this.agreedOn(f.path), this.mine.get(f.path) ?? NONE]
      const key = `${base} ${mine} ${f.is}`
      const stuck = s.stuck[f.path]
      if (stuck && !stuck.isBlocked && stuck.tried === key) continue
      const to = await this.combined(top, base, mine, f.is)
      const reason = to === mine && !this.skipped.has(f.path) ? null : this.blocked(f.path)
      if (to === null || reason) {
        isChanged ||= stuck?.isBlocked !== (reason ?? undefined)
        s.stuck[f.path] = {
          path: f.path, is: f.is, size: f.size, seq: f.seq, since: stuck?.since ?? Date.now(), tried: key,
          ...(stuck?.isTold && { isTold: true }), ...(stuck?.shown !== undefined && { shown: stuck.shown }), ...(reason && { isBlocked: reason }),
        }
        if (reason) this.sayOnce(`blocked ${f.path}`, `${cleanText(f.path)} from ${this.room.friend}'s side is not in your copy: ${reason}.`)
      } else if (to === mine) agreed.push(f)
      else puts.push({ file: f.path, to, from: f })
    }
    const failed = await this.put(puts, before)
    for (const { file, from } of puts) {
      if (!failed.has(file)) agreed.push(from)
      else if (isNews.has(from)) this.inbox.unshift(from)
    }
    for (const f of agreed) {
      this.agree(f.path, f.is, f.seq ?? 0, false)
      // The host knows best what it has heard of. Whatever is missing there is told again.
      s.agreed[f.path]!.past = f.past ?? []
      delete s.stuck[f.path]
      isChanged = true
    }
    // Up to here nothing is missing. After a break the host sends what came later once more, and the inbox is empty although something may still be to come.
    // So only news counts, and not a file that has waited here since before.
    if (this.isLive) s.seq = this.inbox.length ? Math.min(...this.inbox.map(f => f.seq ?? 0)) - 1 : Math.max(s.seq, ...[...isNews].map(f => f.seq ?? 0))
    if (isChanged) {
      this.save()
      this.room.moved()
    }
  }
  /** Null when both changed the same place. */
  private async combined(top: string, base: FileVersion, mine: FileVersion, theirs: FileVersion): Promise<FileVersion | null> {
    if (mine === theirs || theirs === base) return mine
    if (mine === base) return theirs
    // One took it away and the other went on with it. Work is worth more than tidiness.
    if (theirs === NONE) return mine
    if (mine === NONE) return theirs
    const x = isExec(mine) !== isExec(base) ? isExec(mine) : isExec(theirs)
    const [a, b, c] = [oidOf(mine), oidOf(base), oidOf(theirs)]
    if (a === c || c === b) return `${a}${x ? 'x' : ''}`
    if (a === b) return `${c}${x ? 'x' : ''}`
    const { text, clashes } = await this.mergeText(top, a, b, c)
    return clashes ? null : `${this.store(text)}${x ? 'x' : ''}`
  }
  private async mergeText(top: string, mine: string, base: string, theirs: string, labels = ['yours', 'before', 'theirs']) {
    const folder = path.join(this.own, 'merge')
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    const files = await Promise.all([mine, base, theirs].map(async (oid, i) => {
      const file = path.join(folder, `${i}`)
      // A version git has thrown away leaves both sides without a common beginning, which is a clash and not an error.
      writeFileSync(file, await this.read(top, oid).catch(() => Buffer.alloc(0)), { mode: 0o600 })
      return file
    }))
    let clashes = 0
    const text = await gitWith(top, { isFine: code => (clashes = code) > 0 }, 'merge-file', '-p', '-q', '--diff3', ...labels.flatMap(l => ['-L', l]), ...files)
    return { text, clashes }
  }

  /** Writes versions into the project, each only if the file is still as it was seen. Answers with those that were not. */
  private async put(all: { file: string; to: FileVersion }[], before: Map<string, string>): Promise<Set<string>> {
    const failed = new Set<string>()
    if (!all.length) return failed
    const s = this.state!
    const { epoch } = this
    const { top } = s
    const head = this.headTree!.files
    // What goes away goes first, so that a new name that differs only in capitals finds its place free.
    const items = [...all].sort((a, b) => Number(a.to !== NONE) - Number(b.to !== NONE))
    const zero = '0'.repeat(this.gitFolder!.oidLength)
    await this.ownGit(top, ['update-index', '-z', '--index-info'], { input: items.map(({ file, to }) => `${to ? modeOf(to) : '0'} ${oidOf(to) || zero}\t${file}\0`).join('') })
    // Beside the project's files, or a move could cross from one disk to another. Git itself writes them, with the line endings this computer uses.
    const staging = path.join(this.gitFolder!.own, 'duomorph-sync')
    rmSync(staging, { recursive: true, force: true })
    const writes = items.filter(i => i.to)
    try {
      if (writes.length) await this.ownGit(top, ['checkout-index', '-f', '-z', '--stdin', `--prefix=${staging.replaceAll('\\', '/')}/`], { input: writes.map(i => i.file).join('\0') + '\0' })
      if (epoch !== this.epoch) throw new Again()
      const kept: string[] = []
      const folder = this.newKept()
      for (const { file, to } of items) {
        const target = path.join(top, file)
        if (this.signature(file) !== before.get(file)) {
          failed.add(file)
          continue
        }
        const mine = this.mine.get(file) ?? NONE
        const committed = head.get(file) ?? NONE
        try {
          // The other side takes back what was never committed, and some of it was made here.
          if (mine && mine !== committed && (to === NONE || to === committed) && s.agreed[file]?.isMine) {
            const copy = path.join(folder, file)
            mkdirSync(path.dirname(copy), { recursive: true, mode: 0o700 })
            copyFileSync(target, copy)
            kept.push(file)
          }
          if (to) {
            mkdirSync(path.dirname(target), { recursive: true })
            renameSync(path.join(staging, file), target)
            this.mine.set(file, to)
          } else {
            rmSync(target, { force: true })
            this.mine.delete(file)
            this.emptied(path.dirname(target), top)
          }
        } catch {
          // Such as a file another program has open on Windows.
          failed.add(file)
        }
      }
      // The room's index has to say again what is really here.
      const left = items.filter(i => failed.has(i.file))
      if (left.length) await this.ownGit(top, ['update-index', '-z', '--index-info'], { input: left.map(({ file }) => {
        const is = this.mine.get(file) ?? NONE
        return `${is ? modeOf(is) : '0'} ${oidOf(is) || zero}\t${file}\0`
      }).join('') })
      if (kept.length) this.room.note(`${this.room.friend}'s side undid changes in ${few(kept.map(cleanText))} that were not committed, so they are gone here too. A copy from before is in ${folder}`)
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
    return failed
  }
  /** Git keeps no empty folders either. */
  private emptied(folder: string, top: string) {
    for (let at = folder; at !== top && at.startsWith(top) && path.relative(at, this.room.cwd) !== ''; at = path.dirname(at)) {
      try {
        rmdirSync(at)
      } catch {
        return
      }
    }
  }

  // ---- sending what is new here

  /** Answers with why nothing goes, if so. */
  private async publish(role: 'host' | 'guest'): Promise<string> {
    const s = this.state!
    const changed: [string, FileVersion][] = []
    const news: [string, FileVersion][] = []
    const head = this.headTree!.files
    const files = new Set([...this.mine.keys(), ...this.tree!.files.keys(), ...Object.keys(s.agreed)])
    for (const file of files) {
      const is = this.mine.get(file) ?? NONE
      if (is === this.agreedOn(file)) {
        this.refused.delete(file)
        // It was committed and then changed again before anybody looked. The commit is on its way, and the other side has to know that this version goes on from it.
        const committed = head.get(file) ?? NONE
        if (committed !== is && !s.agreed[file]?.past.includes(committed) && !s.stuck[file] && s.asked[file] === undefined && !this.young.has(file) && !this.skipped.has(file)) news.push([file, is])
      } else if (!this.skipped.has(file) && !this.young.has(file) && !s.stuck[file] && s.asked[file] === undefined && this.refused.get(file) !== is) changed.push([file, is])
    }
    for (const [file, reason] of this.skipped) if (reason.includes('MB')) this.sayOnce(`big ${file}`, `${file} does not go to ${this.room.friend} while you work, because ${reason}. It goes over when it is committed.`)
    if (!changed.length && !news.length) {
      this.told.delete('held')
      return ''
    }
    // What is committed travels with its commit anyway, so it needs no limit.
    const loose = changed.filter(([file, is]) => is !== (head.get(file) ?? NONE))
    const gone = loose.filter(([, is]) => is === NONE).length
    const sizes = loose.length > 50 ? [...(await this.sizesOf(s.top, loose.map(([, is]) => oidOf(is)))).values()].reduce((a, b) => a + b, 0) : 0
    if (loose.length > MAX_CHANGES || sizes > MAX_BYTES || gone > MAX_GONE || (gone > 10 && gone > head.size / 2)) {
      const what = gone > MAX_GONE || gone > loose.length / 2 ? `${gone} files are gone from your copy at once` : `${loose.length} files changed at once`
      this.sayOnce('held', `${what}, so live sync sends nothing from your side for now. If a tool made them, add them to .gitignore. If you meant it, commit it.`)
      return `${what}, so nothing is sent`
    }
    this.told.delete('held')
    const committed = (file: string) => [head.get(file) ?? NONE]
    for (const [file, is] of [...changed, ...news]) {
      if (role === 'host') this.agree(file, is, ++s.seq, true, committed(file))
      else if (is === this.agreedOn(file)) this.agree(file, is, 0, false, committed(file))
      else s.asked[file] = is
    }
    this.save()
    this.send(role === 'host' ? 'sync.set' : 'sync.ask', [...changed, ...news].map(([file, is]) => role === 'host' ? this.setFor(file) : this.askFor(file, is, committed(file))))
    if (changed.length) this.room.log('live sync', changed.map(([file, is]) => `${file}${is ? '' : ' (deleted)'}`).join(', '))
    return ''
  }

  // ---- when both changed the same lines

  private askForHelp() {
    const s = this.state!
    const all = Object.values(s.stuck).filter(f => !f.isBlocked && !f.isTold)
    const due = all.filter(f => Date.now() - f.since >= CLASH_MS)
    if (all.length > due.length) this.poke(1000)
    if (!due.length) return
    for (const f of due) {
      f.isTold = true
      this.room.post('sync.no', { id: s.id, path: f.path, reason: '', isClash: true })
    }
    this.save()
    this.room.note(`You and ${this.room.friend} changed the same lines in ${few(due.map(f => cleanText(f.path)))}. Each of you keeps your own version until your Claude has combined them.`)
    this.room.clash(due.map(f => f.path))
  }
  /** Both versions of a file, for the one who combines them. */
  async clashText(file: string): Promise<string> {
    return this.inTurn(async () => {
      const f = await this.stuckOn(file)
      const { top } = this.state!
      await this.look(top)
      const mine = this.mine.get(file) ?? NONE
      f.shown = f.is
      this.save()
      const { text, clashes } = await this.mergeText(top, oidOf(mine), oidOf(this.agreedOn(file)), oidOf(f.is), ['your version', 'before', `${this.room.friend}'s version`])
      if (!clashes || clashes > 127) return `The two versions of ${file} cannot be shown side by side, because it is not text or too much is different.`
      // Only the places that clash, with some lines around them.
      const rows = text.toString().split('\n')
      const isNear = new Set<number>()
      let isInside = false
      rows.forEach((row, i) => {
        if (row.startsWith('<<<<<<< ')) isInside = true
        if (isInside) for (let k = i - 5; k <= i + 5; k++) isNear.add(k)
        if (row.startsWith('>>>>>>> ')) isInside = false
      })
      return rows.flatMap((row, i) => isNear.has(i) ? [row] : isNear.has(i - 1) ? ['[...]'] : []).join('\n').slice(0, 60_000)
    })
  }
  /** `edited`: the file here holds both now. `theirs`: the other version takes its place. */
  async solve(file: string, use: 'edited' | 'theirs'): Promise<void> {
    await this.inTurn(async () => {
      const f = await this.stuckOn(file)
      const s = this.state!
      if (f.shown !== f.is) throw new Error(`${this.room.friend}'s side changed ${file} again. Look at both versions once more.`)
      const before = new Map([[file, this.signature(file)]])
      await this.head(s.top)
      await this.look(s.top)
      const own = path.join(s.top, file)
      const bytes = existsSync(own) ? readFileSync(own) : Buffer.alloc(0)
      if (use === 'edited' && /^(<<<<<<< your version|>>>>>>> .*'s version)\r?$/m.test(bytes.toString())) throw new Error(`${file} still has the lines that mark both versions. Take them out first.`)
      // The version that goes away is kept, as nobody can check that all of it was brought over.
      const copy = path.join(this.newKept(), file)
      const old = use === 'theirs' ? bytes : await this.read(s.top, oidOf(f.is))
      mkdirSync(path.dirname(copy), { recursive: true, mode: 0o700 })
      writeFileSync(copy, old, { mode: 0o600 })
      if (use === 'theirs' && (await this.put([{ file, to: f.is }], before)).size) throw new Error(`${file} was changed just now. Try again.`)
      this.room.note(`Both versions of ${cleanText(file)} are combined. ${use === 'theirs' ? 'Yours' : `${this.room.friend}'s`} from before is in ${path.dirname(copy)}`)
      this.agree(file, f.is, f.seq ?? 0, true)
      delete s.stuck[file]
      this.save()
      this.room.moved()
    })
    this.poke(0)
  }
  private async stuckOn(file: string): Promise<Stuck> {
    const f = this.state?.stuck[file]
    if (!f || f.isBlocked) throw new Error(`Nothing has to be combined in ${file} on this side.`)
    // Right after a start nothing has been read yet.
    if (!await this.withTree(this.state!.top)) throw new Error('Live sync begins again now. Try again in a moment.')
    return f
  }

  // ---- commits that arrive

  /** Whether commits are brought in by `adopt`, as files here are changed most of the time. */
  get isOn(): boolean { return this.room.isWanted }

  /**
   * Moves the branch from one commit to another. The files mostly have what it brings already, and then they stay as they are.
   * Answers with the files that hold it up, or with null when it is done.
   */
  async adopt(top: string, from: string, to: string, unsaved: (files: string[]) => Promise<string[]>, isQuick = false): Promise<string[] | null> {
    return this.inTurn(async () => {
      const { epoch } = this
      const { shared } = this.room
      if (!shared) throw new Again()
      const mark = await this.mark(top)
      if (mark === null || this.whyNot(shared, mark)) throw new Again()
      this.load(shared)
      const isKnown = this.state !== null && await this.withTree(top)
      if (!isKnown) {
        // Nothing was synced yet, so only what is unchanged here can move.
        this.state ??= { id: '', top, branch: shared.branch, base: from, seq: 0, agreed: {}, asked: {}, stuck: {} }
      }
      try {
        const changes = (await list(top, 'diff-tree', '-r', '-z', '--no-renames', '--no-commit-id', from, to))
        const plain: { file: string; old: FileVersion; now: FileVersion }[] = []
        const others: string[] = []
        for (let i = 0; i + 1 < changes.length; i += 2) {
          const [oldMode, newMode, oldOid, newOid] = changes[i]!.slice(1).split(' ')
          const file = changes[i + 1]!
          const versionOf = (mode: string, oid: string) => mode === '000000' ? NONE : `${oid}${mode === '100755' ? 'x' : ''}`
          const isPlain = [oldMode!, newMode!].every(m => m === '000000' || m.startsWith('100'))
          if (isPlain && isSynced(file)) plain.push({ file, old: versionOf(oldMode!, oldOid!), now: versionOf(newMode!, newOid!) })
          else others.push(file)
        }
        const before = new Map(plain.map(p => [p.file, this.signature(p.file)]))
        await this.look(top)
        const filtered = new Set(await this.filtered(top, plain.map(p => p.file)))
        const inWay: string[] = []
        const toWrite: string[] = []
        for (const { file, old, now } of plain) {
          if (filtered.has(file) || this.skipped.has(file)) {
            others.push(file)
            continue
          }
          const mine = this.mine.get(file) ?? NONE
          if (mine === now && !this.young.has(file)) continue
          const agreed = this.state!.agreed[file]
          if (this.young.has(file)) inWay.push(file)
          // This copy had that version, and went on from it.
          else if (agreed && !this.state!.stuck[file] && (agreed.is === now || agreed.past.includes(now))) continue
          else if (mine === old) {
            if (mine === NONE && lstatSync(path.join(top, file), { throwIfNoEntry: false })) inWay.push(file)
            else toWrite.push(file)
          } else if (await this.combined(top, old, mine, now) !== mine) inWay.push(file)
        }
        inWay.push(...await unsaved(others))
        if (inWay.length) return inWay
        if (epoch !== this.epoch || await this.mark(top) !== mark || toWrite.some(f => before.get(f) !== this.signature(f))) throw new Again()
        // Keeps what is staged for the next commit, and refuses when that is in the way.
        await git(top, ...QUIETLY, 'read-tree', '-i', '-m', from, to).catch(error => { throw new Staged((error as Error).message) })
        const gone = new Set(await list(top, 'diff-tree', '-r', '-z', '--no-renames', '--no-commit-id', '--name-only', '--diff-filter=D', from, to))
        const writes = [...toWrite, ...others]
        for (const file of writes.filter(f => gone.has(f))) {
          rmSync(path.join(top, file), { force: true })
          this.emptied(path.dirname(path.join(top, file)), top)
        }
        const written = writes.filter(f => !gone.has(f))
        if (written.length) await gitWith(top, { input: written.join('\0') + '\0' }, ...QUIETLY, 'checkout-index', '-q', '-f', '-u', '-z', '--stdin')
        await git(top, 'update-ref', '-m', isQuick ? 'duomorph: fast-forward' : 'duomorph: combine', 'HEAD', to, from)
        await gitWith(top, { isFine: () => true }, ...QUIETLY, 'update-index', '-q', '--refresh')
        return null
      } finally {
        if (!isKnown) this.state = null
      }
    }).finally(() => this.poke())
  }
  /** Whether the files here hold what both sides made of these, with nothing left to combine or on its way. */
  isInStep(files: string[]): boolean {
    return this.isLive && !this.why && !this.inbox.length && files.every(f => isSynced(f) && !this.skipped.has(f) && !this.young.has(f) && !this.state!.stuck[f] && (this.mine.get(f) ?? NONE) === this.agreedOn(f))
  }
  /** A tree with the files as they are here, on top of the merge git made of the rest. */
  async treeWith(top: string, commit: string, files: string[]): Promise<string> {
    const index = path.join(this.own, 'index-merge')
    // Not with the room's own objects: these are for a commit, so they go into the project itself.
    const env = { GIT_INDEX_FILE: index }
    const zero = '0'.repeat(this.gitFolder!.oidLength)
    try {
      await gitWith(top, { env }, 'read-tree', commit)
      for (const file of files) {
        const is = this.mine.get(file) ?? NONE
        const oid = is && (await gitWith(top, { env, input: await this.read(top, oidOf(is)) }, 'hash-object', '-w', '--stdin')).toString().trim()
        await gitWith(top, { env, input: `${is ? modeOf(is) : '0'} ${oid || zero}\t${file}\0` }, 'update-index', '-z', '--index-info')
      }
      return (await gitWith(top, { env }, 'write-tree')).toString().trim()
    } finally {
      rmSync(index, { force: true })
    }
  }
}
/** Something staged here is in the way of a commit that arrived. */
export class Staged extends Error {}
export const isAgain = (error: unknown) => error instanceof Again
