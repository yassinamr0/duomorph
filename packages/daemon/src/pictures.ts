import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { PACK_PIECE, type Payloads } from '@yassinamr0/duomorph-protocol'

const MAX_PICTURE = 8 << 20
const MAX_WAITING = 20

/** What the file is, from how it begins. Nothing else is written to disk, whatever the other side calls it. */
function kindOf(data: Buffer): string | null {
  const start = data.toString('latin1', 0, 12)
  return start.startsWith('\x89PNG\r\n\x1a\n') ? 'png' : start.startsWith('\xff\xd8\xff') ? 'jpg'
    : /^GIF8[79]a/.test(start) ? 'gif' : /^RIFF[\s\S]{4}WEBP/.test(start) ? 'webp' : null
}

/** Pictures that go along with what a person says. */
export class Pictures {
  /** From this side's session, until the message they belong to is sent. */
  private mine = new Map<string, Buffer[]>()
  /** From the friend, until the message they belong to is there. */
  private theirs = new Map<string, { size: number; pieces: Map<number, Buffer> }>()

  constructor(private readonly folder: () => string) {}

  reset(): void {
    this.mine.clear()
    this.theirs.clear()
  }

  add(id: string, data: Buffer): void {
    const pieces = this.mine.get(id) ?? []
    if (pieces.reduce((sum, p) => sum + p.length, data.length) > MAX_PICTURE) {
      this.mine.delete(id)
      throw new Error('The picture is too big to send.')
    }
    this.mine.set(id, [...pieces, data])
    if (this.mine.size > MAX_WAITING) this.mine.delete(this.mine.keys().next().value!)
  }
  /** Ready to be sent. */
  take(ids: string[]): { id: string; size: number; pieces: Payloads['picture'][] }[] {
    return ids.slice(0, 10).flatMap(id => {
      const data = Buffer.concat(this.mine.get(id) ?? [])
      this.mine.delete(id)
      if (!kindOf(data)) return []
      const pieces = Array.from({ length: Math.ceil(data.length / PACK_PIECE) }, (_, i) =>
        ({ id, at: i * PACK_PIECE, size: data.length, data: data.subarray(i * PACK_PIECE, (i + 1) * PACK_PIECE).toString('base64') }))
      return [{ id, size: data.length, pieces }]
    })
  }

  got({ id, at, size, data }: Payloads['picture']): void {
    if (size > MAX_PICTURE || at >= size) return
    const it = this.theirs.get(id) ?? { size, pieces: new Map<number, Buffer>() }
    if (it.pieces.size > MAX_PICTURE / PACK_PIECE) return
    it.pieces.set(at, Buffer.from(data, 'base64'))
    this.theirs.set(id, it)
    if (this.theirs.size > MAX_WAITING) this.theirs.delete(this.theirs.keys().next().value!)
  }
  /** Saves them, and gives the names they have now. */
  keep(ids: string[]): string[] {
    return ids.flatMap(id => {
      const it = this.theirs.get(id)
      this.theirs.delete(id)
      if (!it) return []
      const data = Buffer.concat([...it.pieces].sort(([a], [b]) => a - b).map(([, piece]) => piece))
      const kind = kindOf(data)
      if (!kind || data.length !== it.size) return []
      mkdirSync(this.folder(), { recursive: true, mode: 0o700 })
      const name = `${randomUUID()}.${kind}`
      writeFileSync(path.join(this.folder(), name), data, { mode: 0o600 })
      return [name]
    })
  }

  find(name: string): string {
    const file = path.join(this.folder(), name)
    if (!/^[0-9a-f-]{36}\.(png|jpg|gif|webp)$/.test(name) || !existsSync(file)) throw new Error('That picture is not here any more.')
    return file
  }
  /** In the program this computer shows pictures with. */
  show(name: string): void {
    const file = this.find(name)
    const opener = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open'
    // Explorer ends with an error code even when it worked.
    execFile(opener, [file], () => {})
  }
}
