import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import type { MessageType } from '@yassinamr0/duomorph-protocol'
import { logProblem, readJson, writeFile, writeJson } from './config.js'
import type { Review } from './room.js'

type Kind = Extract<MessageType, 'chat' | 'picture' | 'propose' | 'review'>
export type Letter = { bytes: Buffer; type: Kind; isPosted: boolean }
const LETTER = /^\d+-(chat|picture|propose|review)-([\w-]{1,64})$/
const ID = /^[\w-]{1,64}$/

/**
 * What nobody has seen yet, on this computer's disk, so that it outlives the program and the computer: what still has to go to the friend, each in a file of its own,
 * what the session still has to show, and changes that wait for this Claude's review. Nothing in it says that something was approved.
 */
export class Mail<Inbox> {
  private last = 0
  private files = new Map<string, string>()

  constructor(private readonly folder: () => string, private readonly dir: string) {}
  private get out() { return path.join(this.folder(), 'out') }
  private get reviews() { return path.join(this.folder(), 'reviews') }
  private get inbox() { return path.join(this.folder(), 'inbox.json') }

  /** A full disk must not stop two people from talking. Then it is kept in memory only, as long as that lasts. */
  private quietly(run: () => void) {
    try {
      run()
    } catch (error) {
      logProblem(this.dir, 'could not keep a message on disk', error)
    }
  }

  open(): { out: Map<string, Letter>; inbox: Inbox | null; reviews: Map<string, Review> } {
    const out = new Map<string, Letter>()
    const reviews = new Map<string, Review>()
    let inbox: Inbox | null = null
    this.quietly(() => { inbox = readJson<Inbox>(this.inbox) })
    for (const name of namesIn(this.out)) {
      const [, type, id] = LETTER.exec(name) ?? []
      const file = path.join(this.out, name)
      // Who asked for this review is not waiting any more. What still needs one is asked for afresh.
      if (!id || type === 'propose') this.quietly(() => rmSync(file, { force: true }))
      else this.quietly(() => {
        out.set(id, { bytes: readFileSync(file), type: type as Kind, isPosted: false })
        this.files.set(id, file)
        this.last = Math.max(this.last, parseInt(name))
      })
    }
    for (const name of namesIn(this.reviews)) this.quietly(() => {
      const id = name.replace(/\.json$/, '')
      const review = ID.test(id) ? readJson<Review>(path.join(this.reviews, name)) : null
      if (review) reviews.set(id, review)
    })
    return { out, inbox, reviews }
  }

  /** To be sent until the friend's computer has it. */
  post(id: string, { bytes, type }: Letter): void {
    this.quietly(() => {
      const file = path.join(this.out, `${String(++this.last).padStart(12, '0')}-${type}-${id}`)
      writeFile(file, bytes)
      this.files.set(id, file)
    })
  }
  arrived(id: string): void {
    const file = this.files.get(id)
    this.files.delete(id)
    if (file) this.quietly(() => rmSync(file, { force: true }))
  }

  save(inbox: Inbox): void { this.quietly(() => writeJson(this.inbox, inbox)) }
  review(id: string, payload: Review): void {
    if (ID.test(id)) this.quietly(() => writeJson(path.join(this.reviews, `${id}.json`), payload))
  }
  reviewed(id: string): void {
    if (ID.test(id)) this.quietly(() => rmSync(path.join(this.reviews, `${id}.json`), { force: true }))
  }
  /** The room is over. */
  clear(): void {
    this.files.clear()
    this.quietly(() => rmSync(this.folder(), { recursive: true, force: true }))
  }
}

/** In the order they were made. */
function namesIn(folder: string): string[] {
  try {
    return readdirSync(folder).filter(name => !name.endsWith('.tmp')).sort()
  } catch {
    return []
  }
}
