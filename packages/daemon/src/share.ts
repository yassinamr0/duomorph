import { createHash, randomUUID, type Hash } from 'node:crypto'
import { appendFileSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { cleanText, PACK_PIECE, type MessageType, type Payloads } from '@yassinamr0/duomorph-protocol'
import {
  branchOf, change, commitAt, EMPTY_TREE, exists, findRepo, git, gitSlow, gitWith, headOf, isAncestor, line, lines, list, mergeOf, needGit, parentsOf, projectIds, UNBORN, type Repo,
} from './git.js'
import type { RoomFile } from './room.js'
import { isAgain, isSynced, Staged, type Sync } from './sync.js'

const MAX_PACK = 100 << 20
/** Pieces on their way at one time. The relay holds them in memory, so it must not be many. */
const WINDOW = 4
const PATIENCE_MS = 20_000
/** With live sync, files a commit needs are often a moment behind it. */
const LAG_MS = 15_000
/** Folders that hold everything of someone, and are no project. */
const PERSONAL = /^(desktop|documents|downloads|pictures|music|movies|videos|public|library|appdata|onedrive.*|icloud.*|dropbox|google drive)$/i
const PRIVATE_LINES = ['.env', '.env.*', '!.env.example', '!.env.sample', '!.env.template', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', '*.pem', '*.key', '*.p12', '*.pfx', '*.jks', '*.keystore']
const MADE_AGAIN = ['node_modules/', '.venv/', 'venv/', '__pycache__/', '.DS_Store', 'Thumbs.db']
export const PRIVATE = /(^|\/)(\.env(\.(?!example$|sample$|template$)[^/]*)?|id_(rsa|dsa|ecdsa|ed25519)|[^/]*\.(pem|key|p12|pfx|jks|keystore))$/i
/** Names that may hold a secret. Wider, so also with some that do not. */
export const SENSITIVE = /(^|\/)(\.env[^/]*|\.git|\.ssh|\.aws|\.npmrc|\.netrc|\.pypirc|id_[a-z0-9]+|[^/]*\.(pem|key|p12|pfx|jks|keystore)|[^/]*(secret|credential|password|token)[^/]*)(\/|$)/i
/** What the room does by itself in someone's project runs none of its hooks, asks for no signature and hides no changes away. */
export const QUIETLY = ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', '-c', 'merge.autoStash=false', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false']

/** The project both sides keep the same. */
export type Shared = {
  /** What it is called on both sides, whatever the folder is called here. */
  name: string
  top: string
  branch: string
  /** The last commit the friend's copy is known to have. */
  theirs: string
  /** Something here has to go to the friend. */
  isDue: boolean
}
type Offer = Payloads['pack.offer']
/** What the room does for this part of it. */
type Host = {
  readonly file: RoomFile | null
  readonly friend: string
  readonly isLinked: boolean
  /** A commit or its review is under way, and moving HEAD now would spoil it. */
  readonly isBusy: boolean
  readonly sync: Sync
  post<T extends MessageType>(type: T, payload: Payloads[T]): unknown
  note(text: string): void
  log(kind: string, text: string): void
  save(): void
  /** The session shows how far a pack is. */
  moved(): void
  /** Now, or after `/room allow` when this side has limits. */
  whenAllowed(why: string, run: () => void): boolean
  look(): Promise<void>
  combine(branch: string, files: string[]): void
}

const samePlace = (a: string, b: string) => path.relative(a, b) === ''
export const size = (bytes: number) => bytes < 1 << 20 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1 << 20)).toFixed(1)} MB`
const few = (names: string[]) => names.length > 4 ? `${names.slice(0, 4).join(', ')} and ${names.length - 4} more` : names.join(', ')
export const refOf = (branch: string) => `refs/remotes/duomorph/${branch}`

/** A name for a folder, from the other side: no path, nothing hidden, and nothing Windows keeps for itself. */
export function folderName(name: string): string {
  const plain = cleanText(name).normalize('NFC').replace(/[^\p{L}\p{N} ._-]/gu, '-').replace(/^[. -]+|[. ]+$/g, '').slice(0, 60).replace(/[. ]+$/, '')
  return !plain || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(plain) ? `project-${plain || 'copy'}` : plain
}

/**
 * Gives the friend a copy of a project, and keeps both copies the same as commits are made.
 * A git bundle goes over in pieces, and the receiving side asks for each. That way nothing piles up, and it goes on after a lost connection.
 */
export class Share {
  private sending: { offer: Offer; file: string; asked: number; isAnswered: boolean } | null = null
  private getting: { offer: Offer; top: string | null; file: string; at: number; asked: number; hash: Hash } | null = null
  /** Something new was committed while a pack was on its way. */
  private isMore = false
  /** The friend lacks what the last pack was built on, so the next one holds everything. */
  private isWhole = false
  private waiting: string | null = null
  private told = ''
  private isRetrying = false
  private lag = { of: '', since: 0 }
  private held = new Set<string>()
  private line: Promise<unknown> = Promise.resolve()

  constructor(private readonly dir: string, private readonly room: Host, private readonly home = homedir()) {
    this.reset()
  }
  private get shared() { return this.room.file?.shared ?? null }
  private get folder() { return path.join(this.dir, 'packs') }

  reset(): void {
    this.sending = this.getting = this.waiting = null
    this.isMore = this.isWhole = false
    this.told = ''
    this.held.clear()
    rmSync(this.folder, { recursive: true, force: true })
  }
  view() {
    const s = this.shared
    const pack = this.getting ?? this.sending
    if (!s && !pack) return null
    const done = this.getting?.at ?? this.sending?.asked ?? 0
    return {
      name: s?.name ?? folderName(pack!.offer.name), folder: s?.top ?? null, branch: s?.branch ?? pack!.offer.branch, waiting: this.waiting,
      moving: pack && pack.offer.size ? { isMine: pack === this.sending, percent: Math.floor(done / pack.offer.size * 100) } : null,
    }
  }
  /** Some people keep their whole home folder in git. That is no project, and folders in it are not a part of one. */
  private isHome(top: string) {
    const from = path.relative(top, realpathSync.native(this.home))
    return !from.startsWith('..') && !path.isAbsolute(from)
  }
  /** One thing at a time in the project. */
  private inTurn<T>(run: () => Promise<T>): Promise<T> {
    const done = this.line.then(run)
    this.line = done.catch(() => {})
    return done
  }

  // ---- giving

  /** Makes a folder without git a project, with everything in it as the first commit. Answers with how many files that is. */
  private async makeProject(cwd: string): Promise<number> {
    await needGit(this.home)
    const folder = realpathSync.native(cwd)
    const above = path.dirname(folder)
    if (above === folder || this.isHome(folder)) throw new Error('This would share your whole home folder. Open the folder of the project first.')
    const home = realpathSync.native(this.home)
    if (PERSONAL.test(path.basename(folder)) && (samePlace(above, home) || PERSONAL.test(path.basename(above)))) throw new Error(`This would share your whole ${path.basename(folder)} folder. Open the folder of the project first.`)
    // Git may see one here and refuse to touch it, as when it belongs to another user.
    for (let place = folder; place !== path.dirname(place) && !this.isHome(place); place = path.dirname(place)) {
      if (existsSync(path.join(place, '.git'))) throw new Error(`There is a git project in ${place}, but git cannot open it: ${await git(place, 'status').then(() => 'try again', (error: Error) => error.message.split('\n')[0])}`)
    }
    if (!readdirSync(folder).length) throw new Error('This folder is empty, so there is nothing to share yet.')
    const ignore = path.join(folder, '.gitignore')
    const isIgnoreMade = !existsSync(ignore)
    try {
      await git(folder, 'init', '-q')
      await git(folder, 'symbolic-ref', 'HEAD', 'refs/heads/main')
      if (isIgnoreMade) writeFileSync(ignore, [...MADE_AGAIN, ...PRIVATE_LINES, ''].join('\n'))
      mkdirSync(path.join(folder, '.git', 'info'), { recursive: true })
      appendFileSync(path.join(folder, '.git', 'info', 'exclude'), `\n${PRIVATE_LINES.join('\n')}\n`)
      const files = await list(folder, 'ls-files', '--others', '--exclude-standard', '-z')
      const inner = files.find(f => f.endsWith('/'))
      if (inner) throw new Error(`There is another git project inside this folder, in ${inner.slice(0, -1)}. Open that one, or a folder without one in it.`)
      if (files.every(f => f === '.gitignore')) throw new Error('There is nothing here to share, only files that look private or are made again by themselves.')
      const bytes = files.reduce((sum, f) => sum + (lstatSync(path.join(folder, f), { throwIfNoEntry: false })?.size ?? 0), 0)
      if (bytes > MAX_PACK) throw new Error(tooBig(bytes))
      await this.nameFor(folder)
      await gitSlow(folder, ...QUIETLY, 'add', '--all')
      await gitSlow(folder, ...QUIETLY, 'commit', '-q', '--no-verify', '-m', 'Start')
      return files.length
    } catch (error) {
      // Only what was made here just now.
      rmSync(path.join(folder, '.git'), { recursive: true, force: true })
      if (isIgnoreMade) rmSync(ignore, { force: true })
      throw error
    }
  }
  /** Without a name git refuses to commit, and the first commit would fail for a reason nobody expects. */
  private async nameFor(top: string) {
    if (await line(top, 'config', 'user.email').catch(() => '')) return
    await git(top, 'config', 'user.name', this.room.file!.name)
    await git(top, 'config', 'user.email', 'friend@duomorph.invalid')
  }

  /** Without this the friend waits for a project that never comes. */
  private failed() {
    if (!this.room.file?.sharing || !this.room.isLinked) return
    this.room.post('pack.failed', {})
    this.room.log('project', 'It could not be shared, and the other side was told so, without the reason.')
  }
  /** The person wants the friend to have this project. */
  async begin(cwd: string): ReturnType<Share['beginNow']> {
    return this.beginNow(cwd).catch(error => {
      this.failed()
      throw error
    })
  }
  private async beginNow(cwd: string): Promise<{ name: string; branch: string; bytes: number; changed: number; secrets: string[]; made: number }> {
    const f = this.room.file!
    const isProject = (repo: Repo | null) => repo !== null && (!this.isHome(repo.top) || samePlace(repo.top, realpathSync.native(cwd)))
    // One after the other, so that a button pressed twice does not find a project that is half made.
    const made = await this.inTurn(async () => isProject(await findRepo(cwd)) ? 0 : this.makeProject(cwd))
    if (made) await this.room.look()
    const repo = await findRepo(cwd)
    const { top } = repo!
    if (this.isHome(top)) throw new Error('This would share your whole home folder. Open the folder of the project first.')
    const [branch, head] = [await branchOf(top), await headOf(top)]
    if (head === UNBORN) throw new Error('Nothing is committed here yet, and only committed files can be shared. Commit first, then try again.')
    if (!branch) throw new Error('This project is not on a branch right now. Switch to one first.')
    if (await line(top, 'rev-parse', '--is-shallow-repository') === 'true') throw new Error('This copy has only a part of its history. Run git fetch --unshallow first.')
    // An older git cannot say. The finished pack is measured as well.
    const bytes = Number(await line(top, 'rev-list', '--disk-usage', '--objects', head).catch(() => 0))
    const known = await this.known(top, branch)
    if (bytes > MAX_PACK && !known.length) throw new Error(tooBig(bytes))
    const before = f.shared
    const isSame = before && samePlace(before.top, top) && before.branch === branch
    if (!isSame) this.dropSending()
    this.isMore = true
    const name = isSame ? before.name : folderName(path.basename(top))
    f.shared = { name, top, branch, theirs: isSame ? before.theirs : '', isDue: true }
    f.isShareOff = false
    this.waiting = null
    this.room.save()
    const [status, files] = [await list(top, 'status', '--porcelain', '-z'), await list(top, 'ls-files', '-z')]
    void this.send()
    this.room.sync.poke(0)
    return { name, branch, bytes, changed: status.length, secrets: files.filter(p => PRIVATE.test(p) || (made > 0 && SENSITIVE.test(p) && !/\.env\.(example|sample|template)$/i.test(p))), made }
  }
  /** This side stops giving and taking. Both copies stay as they are. */
  end(): void {
    this.reset()
    this.room.file!.shared = null
    this.room.file!.isShareOff = true
    this.room.save()
  }

  /** A commit both Claudes agreed on was made here. */
  async committed(top: string): Promise<void> {
    const s = this.shared
    if (!s) return
    const [mine, theirs] = [await findRepo(top), await findRepo(s.top)]
    if (!mine || mine.common !== theirs?.common || await branchOf(top) !== s.branch) return
    this.due()
  }
  private due() {
    const s = this.shared
    if (!s) return
    s.isDue = true
    this.isMore = true
    this.room.save()
    this.room.sync.poke()
    void this.send()
  }

  /** The connection is there again, or the person no longer pauses. */
  resume(): void {
    if (this.sending && this.room.file?.sharing) this.room.post('pack.offer', this.sending.offer)
    else void this.send()
  }
  private send(): Promise<void> {
    return this.inTurn(() => this.sendNow()).catch(error => {
      this.dropSending()
      if (this.shared) this.shared.isDue = false
      this.room.note(`The project could not be sent: ${(error as Error).message}`)
      this.failed()
      this.room.save()
    })
  }
  private dropSending() {
    if (this.sending) rmSync(this.sending.file, { force: true })
    this.sending = null
    this.isMore = false
  }
  /** What the friend has for certain, as far as it is here too. */
  private async known(top: string, branch: string): Promise<string[]> {
    if (this.isWhole) return []
    const f = this.room.file!
    const maybe = [f.shared?.theirs, f.peer?.head, await commitAt(top, refOf(branch))]
    const found = await Promise.all([...new Set(maybe)].map(async c => c && /^[0-9a-f]{40,64}$/.test(c) && await exists(top, c) ? c : null))
    return found.filter(c => c !== null)
  }
  private async sendNow() {
    const f = this.room.file
    const s = f?.shared
    if (!s?.isDue || this.sending || !f!.sharing || !this.room.isLinked) return
    // From here on, a new commit may be too late for this pack.
    this.isMore = false
    const ref = `refs/heads/${s.branch}`
    const [tip, known, ids] = await Promise.all([commitAt(s.top, ref), this.known(s.top, s.branch), projectIds(s.top)])
    let head = tip
    if (!head) throw new Error(`The branch ${s.branch} is not in ${s.top} any more.`)
    const not = known.map(c => `^${c}`)
    const isNews = (await lines(s.top, 'rev-list', '--max-count=1', head, ...not)).length > 0
    const id = randomUUID()
    mkdirSync(this.folder, { recursive: true, mode: 0o700 })
    const file = path.join(this.folder, id)
    if (isNews) {
      await gitSlow(s.top, 'bundle', 'create', '-q', file, ref, ...not)
      // A commit may have been made since. The pack says itself what it holds.
      head = (await lines(s.top, 'bundle', 'list-heads', file))[0]!.split(' ')[0]!
    }
    const bytes = isNews ? statSync(file).size : 0
    if (bytes > MAX_PACK) {
      rmSync(file, { force: true })
      throw new Error(tooBig(bytes))
    }
    const hash = createHash('sha256').update(isNews ? readFileSync(file) : '').digest('hex')
    // The room may have ended, or shared something else, while git was busy.
    if (this.shared !== s) return rmSync(file, { force: true })
    const offer: Offer = {
      id, name: s.name, branch: s.branch, head, ids, size: bytes, hash, isPart: not.length > 0,
    }
    const sending = { offer, file, asked: 0, isAnswered: false }
    this.sending = sending
    const commits = isNews ? await lines(s.top, 'log', '--format=%h %s', '--max-count=50', head, ...not) : []
    if (isNews) this.room.log('project', `${offer.name}, branch ${s.branch}, ${size(bytes)}, with everything in these commits (the newest 50 at most):\n${commits.join('\n')}`)
    this.room.post('pack.offer', offer)
    this.room.save()
    setTimeout(() => {
      if (this.sending === sending && !sending.isAnswered && this.room.isLinked) this.room.note(`${this.room.friend}'s computer does not answer about the project. It may need the newest version of DuoMorph.`)
    }, PATIENCE_MS).unref()
  }

  give({ id, at }: Payloads['pack.want']): void {
    const s = this.sending
    if (s?.offer.id !== id || !this.room.file?.sharing || at >= s.offer.size) return
    s.isAnswered = true
    s.asked = Math.max(s.asked, at)
    this.room.moved()
    const piece = Buffer.alloc(Math.min(PACK_PIECE, s.offer.size - at))
    const file = openSync(s.file, 'r')
    try {
      readSync(file, piece, 0, piece.length, at)
    } finally {
      closeSync(file)
    }
    this.room.post('pack.data', { id, at, data: piece.toString('base64') })
  }

  answered({ id, status, reason }: Payloads['pack.result']): void {
    const s = this.shared
    if (this.sending?.offer.id !== id || !s) return
    const { friend } = this.room
    this.sending.isAnswered = true
    if (status === 'held') return this.room.note(`${friend} has to type /room allow before the project goes over.`)
    const { head } = this.sending.offer
    const isMore = this.isMore
    this.dropSending()
    if (status === 'part' && !this.isWhole) {
      this.isWhole = true
      return void this.send()
    }
    this.isWhole = false
    s.isDue = isMore
    if (status === 'ok') {
      if (!s.theirs) this.room.note(`${friend} has the project ${s.name} now. Commits both Claudes agree on go to the other copy by themselves.`)
      s.theirs = head
    } else if (status === 'off') {
      this.room.file!.shared = null
      this.room.note(`${friend} has turned sharing off, so the two copies no longer follow each other.`)
    } else this.room.note(`${friend}'s side could not take the project: ${cleanText(reason)}`)
    this.room.save()
    if (s.isDue) void this.send()
  }

  // ---- taking

  offered(offer: Offer): void {
    const f = this.room.file!
    if (f.isShareOff) return this.answer(offer.id, 'off')
    const { getting } = this
    if (getting?.offer.id === offer.id) {
      getting.asked = getting.at
      return this.ask()
    }
    if (this.held.has(offer.id)) return
    const run = () => {
      this.held.delete(offer.id)
      void this.inTurn(() => this.take(offer)).catch(error => this.fail(offer, error as Error))
    }
    const what = offer.isPart ? 'new commits for' : 'a copy of'
    if (!this.room.whenAllowed(`${this.room.friend} wants to send you ${what} the project ${folderName(offer.name)} (${size(offer.size)}).`, run)) {
      this.held.add(offer.id)
      this.answer(offer.id, 'held')
    }
  }
  private answer(id: string, status: Payloads['pack.result']['status'], reason = '') {
    this.room.post('pack.result', { id, status, reason: reason.slice(0, 1000) })
  }
  private fail(offer: Offer, error: Error) {
    this.dropGetting()
    this.answer(offer.id, 'no', 'it did not work on that computer')
    this.room.note(`The project ${folderName(offer.name)} could not be taken over: ${error.message}`)
  }
  private dropGetting() {
    if (!this.getting) return
    rmSync(this.getting.file, { force: true })
    this.getting = null
    this.room.moved()
  }

  private async take(offer: Offer) {
    if (!this.room.file) return
    if (offer.size > MAX_PACK) throw new Error(tooBig(offer.size))
    if (!/^[0-9a-f]{40,64}$/.test(offer.head)) throw new Error('It has no valid commit.')
    await git(this.home, 'check-ref-format', `refs/heads/${offer.branch}`).catch(async () => {
      await needGit(this.home)
      throw new Error('Its branch has no valid name.')
    })
    this.dropGetting()
    const top = await this.copyOf(offer)
    if (top && await exists(top, offer.head)) return this.taken(offer, top, null)
    if (!offer.size || (!top && offer.isPart)) return this.answer(offer.id, 'part')
    mkdirSync(this.folder, { recursive: true, mode: 0o700 })
    const file = path.join(this.folder, `in-${randomUUID()}`)
    this.getting = { offer, top, file, at: 0, asked: 0, hash: createHash('sha256') }
    if (!top) this.room.note(`${this.room.friend} is sending you the project ${folderName(offer.name)} (${size(offer.size)}).`)
    this.ask()
  }
  private ask() {
    const g = this.getting!
    for (; g.asked < Math.min(g.offer.size, g.at + WINDOW * PACK_PIECE); g.asked += PACK_PIECE) this.room.post('pack.want', { id: g.offer.id, at: g.asked })
  }
  got({ id, at, data }: Payloads['pack.data']): void {
    const g = this.getting
    // A piece that was asked for twice, around a lost connection.
    if (g?.offer.id !== id || at !== g.at || at === g.offer.size) return
    const piece = Buffer.from(data, 'base64')
    try {
      if (piece.length !== Math.min(PACK_PIECE, g.offer.size - at)) throw new Error('It did not arrive intact.')
      const file = openSync(g.file, 'a', 0o600)
      try {
        writeSync(file, piece)
      } finally {
        closeSync(file)
      }
      g.hash.update(piece)
      g.at += piece.length
      this.room.moved()
      if (g.at < g.offer.size) return this.ask()
      if (g.hash.digest('hex') !== g.offer.hash) throw new Error('It did not arrive intact.')
    } catch (error) {
      return this.fail(g.offer, error as Error)
    }
    void this.inTurn(async () => {
      if (this.getting !== g) return
      await this.taken(g.offer, g.top, g.file)
      this.dropGetting()
    }).catch(error => this.fail(g.offer, error as Error))
  }

  /** The copy of this project that is already here. */
  private async copyOf(offer: Offer): Promise<string | null> {
    const f = this.room.file!
    const name = folderName(offer.name)
    for (const place of [f.shared?.top, f.cwd, path.join(f.cwd, name), path.join(this.home, 'duomorph', name)]) {
      const repo = place && existsSync(place) ? await findRepo(place) : null
      if (repo && (await projectIds(repo.top)).some(id => offer.ids.includes(id))) return repo.top
    }
    return null
  }
  /** Where a new copy goes: in the folder the session is in, so that Claude can work there at once. */
  private newPlace(name: string): string {
    const f = this.room.file!
    // With limits on it gets a folder of its own, so that no settings in it reach the session that is open.
    if (!f.guard && existsSync(f.cwd) && readdirSync(f.cwd).length === 0) return f.cwd
    const base = (f.repo && !this.isHome(f.repo.top)) || !existsSync(f.cwd) ? path.join(this.home, 'duomorph') : f.cwd
    for (let i = 1; ; i++) {
      const place = path.join(base, i === 1 ? name : `${name}-${i}`)
      if (!existsSync(place)) return place
    }
  }

  private async taken(offer: Offer, found: string | null, pack: string | null) {
    const f = this.room.file
    if (!f) return
    const ref = refOf(offer.branch)
    let top = found
    const isMade = !top
    if (!top) {
      top = this.newPlace(folderName(offer.name))
      const isFolderMade = !existsSync(top)
      try {
        mkdirSync(top, { recursive: true })
        await git(top, 'init', '-q')
        await git(top, 'symbolic-ref', 'HEAD', `refs/heads/${offer.branch}`)
        await this.fetch(top, pack!, offer)
        await this.nameFor(top)
      } catch (error) {
        // Only what was made here just now.
        rmSync(isFolderMade ? top : path.join(top, '.git'), { recursive: true, force: true })
        throw error
      }
      top = (await findRepo(top))!.top
    } else if (pack) {
      try {
        await this.fetch(top, pack, offer)
      } catch (error) {
        if (offer.isPart) return this.answer(offer.id, 'part')
        throw error
      }
    } else await git(top, 'update-ref', ref, offer.head)

    const before = f.shared
    const isSame = before !== null && before !== undefined && samePlace(before.top, top) && before.branch === offer.branch
    f.shared = { name: folderName(offer.name), top, branch: offer.branch, theirs: offer.head, isDue: isSame && before.isDue }
    if (!isMade) await this.trust(top, offer.head)
    this.room.save()
    this.answer(offer.id, 'ok')
    await this.apply(isMade || !isSame)
    this.room.sync.poke(0)
    await this.room.look()
  }
  private async fetch(top: string, pack: string, offer: Offer) {
    const ref = refOf(offer.branch)
    await gitSlow(top, ...QUIETLY, 'fetch', '-q', '--no-tags', '--no-recurse-submodules', pack, `+refs/heads/${offer.branch}:${ref}`)
    if (await commitAt(top, ref) !== offer.head) throw new Error('It holds another commit than it should.')
  }

  /** Commits that arrive count as agreed on when this side's Claude approved exactly them, or when git makes the same merge by itself. */
  private async trust(top: string, head: string) {
    const f = this.room.file!
    for (const r of f.reviewed ?? []) await this.trustRange(top, r)
    const known = new Set(f.approvedCommits)
    for (const commit of (await lines(top, 'rev-list', '--max-count=100', head, '--not', 'HEAD').catch(() => [])).filter(c => !known.has(c))) {
      const [first, second, ...others] = await parentsOf(top, commit)
      if (!first || others.length) continue
      const { diffHash } = await change(top, commit, [first, commit])
      const isAgreed = f.reviewed?.some(r => r.head === first && r.diffHash === diffHash) ||
        (second && (await mergeOf(top, first, second)).tree === await line(top, 'rev-parse', `${commit}^{tree}`))
      if (isAgreed) f.approvedCommits.push(commit)
    }
    f.approvedCommits = f.approvedCommits.slice(-500)
  }
  /** Commits that were made while this side was away, and approved here as one change. They may arrive before the approval or after it. */
  async trustRange(top: string, { head, tip, diffHash }: { head: string; tip?: string; diffHash: string }): Promise<void> {
    const f = this.room.file!
    if (!tip || !/^[0-9a-f]{40,64}$/.test(tip) || f.approvedCommits.includes(tip) || !await exists(top, tip)) return
    const isFirst = head === UNBORN
    if (!isFirst && !(/^[0-9a-f]{40,64}$/.test(head) && await isAncestor(top, head, tip))) return
    if ((await change(top, head, [isFirst ? EMPTY_TREE : head, tip])).diffHash !== diffHash) return
    f.approvedCommits.push(...await lines(top, 'rev-list', '--max-count=200', tip, ...(isFirst ? [] : [`^${head}`])))
    this.room.save()
  }

  // ---- bringing both together

  /** Called now and then while something waits. */
  retry(): void {
    if (this.waiting === null || this.isRetrying) return
    this.isRetrying = true
    void this.inTurn(() => this.apply(false)).catch(() => {}).finally(() => { this.isRetrying = false })
  }
  private wait(words: string, key = words) {
    const isSame = this.waiting === words
    this.waiting = words
    if (words && this.told !== key) this.room.note(words)
    if (words) this.told = key
    if (!isSame) this.room.save()
  }

  /** Moves this copy to what the friend's has, when that loses nothing. Otherwise it stays as it is and this is tried again. */
  private async apply(isFirst: boolean) {
    const s = this.shared
    const f = this.room.file
    if (!s || !f) return
    const { friend } = this.room
    const { name, top, branch } = s
    // Side by side, because git is slow to start on Windows.
    const [theirs, mine, now, gitFolder] = await Promise.all([
      commitAt(top, refOf(branch)), headOf(top), branchOf(top), line(top, 'rev-parse', '--absolute-git-dir'),
    ])
    const [isAhead, isBehind] = !theirs || mine === UNBORN ? [false, true] : await Promise.all([isAncestor(top, theirs, mine), isAncestor(top, mine, theirs)])
    if (!theirs || isAhead) {
      if (isFirst) this.room.note(`You and ${friend} share the project ${name} now. Commits both Claudes agree on go to the other copy by themselves.`)
      this.waiting = null
      return this.room.save()
    }
    if (now !== branch) return this.wait(`New commits from ${friend}'s side wait, because ${name} is not on the branch ${branch} here.`)
    if (this.room.isBusy || ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD'].some(n => existsSync(path.join(gitFolder, n)))) return this.wait('')

    // Both sides have commits the other lacks. Only the host combines them: two merges of the same thing would never become one.
    if (!isBehind && f.role === 'guest') {
      if (s.theirs !== mine) this.due()
      return this.wait('')
    }
    if (this.room.sync.isOn && mine !== UNBORN) return this.applyLive(mine, theirs, isBehind, isFirst)
    const incoming = mine === UNBORN ? await list(top, 'ls-tree', '-r', '--name-only', '-z', theirs) : await list(top, 'diff', '--name-only', '--no-renames', '-z', `${mine}...${theirs}`)
    const inWay = await this.unsaved(top, mine, theirs, incoming)
    if (inWay.length) {
      return this.wait(`New commits from ${friend}'s side wait, because you have changes in ${few(inWay)} that are not committed. They come in by themselves once those are committed or gone.`, `${theirs} ${inWay}`)
    }
    if (isBehind) {
      try {
        await gitSlow(top, ...QUIETLY, 'merge', '-q', '--ff-only', '--no-overwrite-ignore', refOf(branch))
      } catch (error) {
        return this.wait(`New commits from ${friend}'s side wait: ${(error as Error).message.split('\n')[0]}`, theirs)
      }
      return this.applied(mine, theirs, isFirst)
    }

    if ((await list(top, 'diff', '--cached', '--name-only', '-z')).length) return this.wait(`New commits from ${friend}'s side wait until what is staged here is committed.`, `${theirs} staged`)
    const { isClean, files } = await mergeOf(top, mine, theirs)
    if (!isClean) {
      const isNew = this.told !== `${mine} ${theirs}`
      this.wait(`You and ${friend} changed the same places${files.length ? ` in ${few(files)}` : ''}, so your Claude has to combine the two versions.`, `${mine} ${theirs}`)
      if (isNew) this.room.combine(branch, files)
      return
    }
    const who = await line(top, 'config', 'user.email').catch(() => '') ? [] : ['-c', `user.name=${f.name}`, '-c', 'user.email=friend@duomorph.invalid']
    try {
      await gitSlow(top, ...QUIETLY, ...who, 'merge', '-q', '--no-ff', '--no-verify', '--no-overwrite-ignore', '-m', `Combine the work of ${f.name} and ${friend}`, refOf(branch))
    } catch (error) {
      return this.wait(`New commits from ${friend}'s side wait: ${(error as Error).message.split('\n')[0]}`, theirs)
    }
    f.approvedCommits.push(await headOf(top))
    this.waiting = null
    this.room.note(`You and ${friend} both had new commits. They did not touch the same places, so they are combined now.`)
    this.due()
  }

  /** The commits from the other side are in. */
  private async applied(mine: string, theirs: string, isFirst: boolean) {
    const f = this.room.file!
    const { friend } = this.room
    const { name, top } = this.shared!
    const news = mine === UNBORN ? [] : await lines(top, 'log', '--no-merges', '--format=%s', `${mine}..${theirs}`)
    this.waiting = null
    if (isFirst) {
      // The session may have reached its folder through a link, as with /tmp on a Mac.
      const from = path.relative(existsSync(f.cwd) ? realpathSync.native(f.cwd) : f.cwd, top)
      const isHere = from === ''
      const isInside = !from.startsWith('..') && !path.isAbsolute(from)
      this.room.note(`The project ${name} is ${isHere ? 'in this folder' : `in ${top}`} now.${isHere || isInside ? '' : ' To work on it, open that folder in Claude Code and type /room here.'} Commits both Claudes agree on go to the other copy by themselves.`)
    } else if (news.length) this.room.note(`Your copy has ${news.length === 1 ? `"${cleanText(news[0]!).slice(0, 100)}"` : `${news.length} new commits`} from ${friend}'s side now.`)
    this.room.save()
  }

  /**
   * With live sync the files are changed most of the time, and mostly have what the commits bring already.
   * So the branch moves under them, and a file that holds something else holds the commits up.
   */
  private async applyLive(mine: string, theirs: string, isBehind: boolean, isFirst: boolean) {
    const f = this.room.file!
    const { friend, sync } = this.room
    const { top, branch } = this.shared!
    let to = theirs
    let clashes: string[] = []
    if (!isBehind) {
      // An older git cannot merge without touching files.
      const [tree, ...files] = (await gitWith(top, { isFine: code => code === 1 }, 'merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', mine, theirs).catch(() => '')).toString().split('\0').filter(Boolean)
      clashes = files
      if (!tree || clashes.some(p => !isSynced(p))) {
        const isNew = this.told !== `${mine} ${theirs}`
        this.wait(`You and ${friend} changed the same places${files.length ? ` in ${few(files)}` : ''}, so your Claude has to combine the two versions.`, `${mine} ${theirs}`)
        if (isNew) this.room.combine(branch, files)
        return
      }
      // Live sync has combined these files already, or is about to.
      if (clashes.length && !sync.isInStep(clashes)) return this.hold(`${mine} ${theirs}`, `New commits from ${friend}'s side wait until both sides have the same version of ${few(clashes)}.`)
      const who = await line(top, 'config', 'user.email').catch(() => '') ? [] : ['-c', `user.name=${f.name}`, '-c', 'user.email=friend@duomorph.invalid']
      to = await line(top, ...QUIETLY, ...who, 'commit-tree', clashes.length ? await sync.treeWith(top, tree, clashes) : tree, '-p', mine, '-p', theirs, '-m', `Combine the work of ${f.name} and ${friend}`)
    }
    try {
      const inWay = await sync.adopt(top, mine, to, files => files.length ? this.unsaved(top, mine, to, files) : Promise.resolve([]), isBehind)
      if (inWay?.length) return this.hold(`${mine} ${theirs}`, `New commits from ${friend}'s side wait, because ${few(inWay)} ${inWay.length === 1 ? 'is' : 'are'} different here and not committed. They come in by themselves once those are committed, combined or gone.`)
    } catch (error) {
      if (isAgain(error)) return this.wait('')
      if (error instanceof Staged) return this.hold(`${mine} ${theirs}`, `New commits from ${friend}'s side wait until what is staged here is committed.`)
      throw error
    }
    if (isBehind) return this.applied(mine, theirs, isFirst)
    // With files taken as they are now, no Claude has seen exactly this commit. A push asks for that.
    if (!clashes.length) f.approvedCommits.push(to)
    this.waiting = null
    this.room.note(`You and ${friend} both had new commits. They are combined now${clashes.length ? `, with ${few(clashes)} as ${clashes.length === 1 ? 'it is' : 'they are'} in both copies` : ''}.`)
    this.due()
  }
  /** Says so only when it lasts. */
  private hold(of: string, words: string) {
    if (this.lag.of !== of) this.lag = { of, since: Date.now() }
    this.wait(Date.now() - this.lag.since < LAG_MS ? '' : words, `${of} ${words}`)
  }

  /** Files that would be overwritten and are not safe in a commit. Git itself would not mind the ones it was told to ignore. */
  private async unsaved(top: string, mine: string, theirs: string, incoming: string[]): Promise<string[]> {
    const coming = new Set(incoming)
    const [changed, old] = mine === UNBORN ? [[], []] : await Promise.all([
      list(top, 'diff', '--name-only', '--no-renames', '-z', 'HEAD'), list(top, 'ls-tree', '-r', '--name-only', '-z', mine),
    ])
    const tracked = new Set(old)
    const isThere = (file: string) => {
      // A file where a folder has to go is in the way too.
      for (let p = file; p !== '.'; p = path.posix.dirname(p)) {
        const found = lstatSync(path.join(top, p), { throwIfNoEntry: false })
        if (found) return (p === file || !found.isDirectory()) && !tracked.has(p)
      }
      return false
    }
    return [...new Set([...changed.filter(p => coming.has(p)), ...incoming.filter(p => !tracked.has(p) && isThere(p))])]
  }
}

const tooBig = (bytes: number) => `It is too big to send through the room (${size(bytes)}, the limit is ${size(MAX_PACK)}). Put a clone on both computers another way, such as with GitHub. After that /room share sends only what is new.`
