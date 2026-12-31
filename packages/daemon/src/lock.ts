import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { uptime } from 'node:os'
import path from 'node:path'

/** How long a program that is there but does not answer may take to start, before its place is taken. */
const START_MS = 4000
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function isAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export type Lock = { isMine(): boolean; release(): void }

/**
 * Makes sure that only one background program works in this folder. Two would each have the room, and push each other off the relay for ever.
 * Null when another one is there, or is starting. `answers` says whether one can be asked something now.
 */
export async function lock(dir: string, answers: () => Promise<boolean>): Promise<Lock | null> {
  const file = path.join(dir, 'run.lock')
  const mine = `${process.pid} ${randomUUID()}`
  const read = () => {
    try {
      return readFileSync(file, 'utf8')
    } catch {
      return null
    }
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const until = Date.now() + START_MS
  for (;;) {
    try {
      writeFileSync(file, mine, { flag: 'wx', mode: 0o600 })
      // Someone who took this for an old one a moment ago would have moved it away by now.
      await pause(50)
      if (read() !== mine) return null
      return { isMine: () => read() === mine, release: () => { if (read() === mine) rmSync(file, { force: true }) } }
    } catch (error) {
      const { code = '' } = error as NodeJS.ErrnoException
      // Windows says so for a moment about a file that is being taken away.
      const isBusy = process.platform === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes(code) && Date.now() < until
      if (code !== 'EEXIST' && !isBusy) throw error
    }
    const theirs = read()
    if (theirs === null) {
      await pause(20)
      continue
    }
    const madeAt = statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0
    // After a restart of the computer, its number may belong to any other program. An empty one was just made, and is not written yet.
    const isOld = madeAt < Date.now() - uptime() * 1000 - 2000 || (theirs !== '' && !isAlive(parseInt(theirs)))
    if (!isOld) {
      if (await answers()) return null
      if (Date.now() < until) {
        await pause(100)
        continue
      }
    }
    // Moved away first, so that of two who do this only one gets it.
    const old = `${file}.${randomUUID()}`
    try {
      renameSync(file, old)
    } catch {
      continue
    }
    if (readFileSync(old, 'utf8') !== theirs) {
      // Another one was quicker, and this is its new one.
      try {
        linkSync(old, file)
      } catch {
        // Then it sees that it lost its place, and ends.
      }
    }
    rmSync(old, { force: true })
  }
}
