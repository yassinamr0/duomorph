import { appendFileSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

export const NAME = 'duomorph'
export const VERSION = '0.7.0'
/** The relay rooms use when nobody chose another, as host or host:port. See relay/README.md. */
export const RELAY = 'duomorph-relay.yassincemal777.workers.dev'

export const isOlder = (a: string, b: string): boolean => {
  const [x, y] = [a, b].map(v => v.split('.').map(Number)) as [number[], number[]]
  const i = x.findIndex((n, at) => n !== y[at])
  return i >= 0 && x[i]! < y[i]!
}

/** Everything this program keeps lives here, on this computer only. */
export const dataDir = () => process.env.ROOM_DATA_DIR ?? path.join(homedir(), `.${NAME}`)

export function readJson<T>(file: string): T | null {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  return JSON.parse(text)
}

/** Windows lets nobody replace a file for the moment a virus scanner looks at it. */
function replace(from: string, to: string) {
  for (let left = 20; ; left--) {
    try {
      return renameSync(from, to)
    } catch (error) {
      if (!left || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '') || process.platform !== 'win32') throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
    }
  }
}
/**
 * Written beside and renamed over, so a crash never leaves half a file. Mode 600 where the system has modes.
 * It is on the disk itself before the old one goes, or a power cut could leave an empty file. `isCache` is for what can be made again.
 */
export function writeFile(file: string, data: string | Buffer, isCache = false): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${process.pid}.tmp`
  const it = openSync(temporary, 'w', 0o600)
  try {
    writeFileSync(it, data)
    if (!isCache) fsyncSync(it)
  } finally {
    closeSync(it)
  }
  replace(temporary, file)
}
export const writeJson = (file: string, value: unknown, isCache = false): void => writeFile(file, JSON.stringify(value, null, 2), isCache)

/** As `readJson`. A file that cannot be read, as after a power cut, is put aside instead of keeping the program from starting for ever. */
export function readOrPutAside<T>(dir: string, file: string): T | null {
  try {
    return readJson<T>(file)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    replace(file, `${file}.broken`)
    logProblem(dir, `${path.basename(file)} was damaged and is put aside as ${path.basename(file)}.broken`, error)
    return null
  }
}

const MAX_LOG = 64 << 10
export const logFile = (dir: string) => path.join(dir, 'problems.log')
/** For `doctor`. The program runs where nobody sees what it prints. No words of anyone, and no code, may go in here. */
export function logProblem(dir: string, what: string, error?: unknown): void {
  try {
    const file = logFile(dir)
    if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > MAX_LOG) replace(file, `${file}.old`)
    const why = error instanceof Error ? error.message.split('\n')[0] : error === undefined ? '' : String(error)
    appendFileSync(file, `${new Date().toISOString()} ${VERSION} ${what}${why ? `: ${why}` : ''}\n`, { mode: 0o600 })
  } catch {
    // Nothing is left to tell.
  }
}
/** The newest last. */
export function problems(dir: string, count: number): string[] {
  try {
    return readFileSync(logFile(dir), 'utf8').trim().split('\n').slice(-count)
  } catch {
    return []
  }
}
