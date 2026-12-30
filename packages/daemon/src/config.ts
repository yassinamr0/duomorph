import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

export const NAME = 'duomorph'
export const VERSION = '0.5.0'
/** The relay rooms use when nobody chose another, as host or host:port. See relay/README.md. */
export const RELAY = 'duomorph-relay.yassincemal777.workers.dev'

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

/** Written beside and renamed over, so a crash never leaves half a file. Mode 600 where the system has modes. */
export function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${process.pid}.tmp`
  writeFileSync(temporary, JSON.stringify(value, null, 2), { mode: 0o600 })
  renameSync(temporary, file)
}
