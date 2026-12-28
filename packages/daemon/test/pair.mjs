import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { cp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { after } from 'node:test'
import { promisify } from 'node:util'
import { createRelay } from '../../../relay/server.mjs'

const relay = createRelay().listen(0, '127.0.0.1')
await new Promise(resolve => relay.once('listening', resolve))
after(() => (relay.close(), relay.closeAllConnections()))
process.env.ROOM_RELAY = `127.0.0.1:${relay.address().port}`
export const { Room } = await import('../dist/room.js')

/** Windows keeps a folder while git still runs in it. This waits without holding up the room that is finishing. */
export const clear = root => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })

const run = promisify(execFile)
export const git = async (cwd, ...args) => (await run('git', ['-C', cwd, ...args])).stdout.trim()
export const until = async (what, check) => {
  for (let i = 0; i < 1600; i++) {
    if (await check()) return
    await new Promise(r => setTimeout(r, 25))
  }
  assert.fail(`timed out: ${what}`)
}

// Made once and copied, as git is slow to start.
const template = mkdtempSync(path.join(tmpdir(), 'room-template-'))
after(() => clear(template))
await git(template, 'init', '-q', '--bare', '-b', 'main', 'origin.git')
for (const name of ['yassin', 'omar']) {
  await git(template, 'clone', '-q', 'origin.git', name)
  const cwd = path.join(template, name)
  appendFileSync(path.join(cwd, '.git', 'config'), `[user]\n\tname = ${name}\n\temail = ${name}@example.com\n[core]\n\tautocrlf = false\n[commit]\n\tgpgsign = false\n`)
  if (name === 'omar') continue
  await git(cwd, 'checkout', '-q', '-b', 'main')
  writeFileSync(path.join(cwd, 'app.js'), 'one\n')
  writeFileSync(path.join(cwd, '.gitignore'), 'private.txt\n')
  await git(cwd, 'add', '.')
  await git(cwd, 'commit', '-q', '-m', 'start')
  await git(cwd, 'push', '-q', 'origin', 'main')
}

/** Keeps the sessions of these rooms open, as the mod does by asking for news. The answer closes the one it is given. */
export function openSessions(...rooms) {
  const open = new Set(rooms)
  const timer = setInterval(() => open.forEach(room => { room.seenAt = Date.now() }), 50)
  timer.unref()
  return room => open.delete(room)
}

/** Yassin hosts and Omar joins, each in their own clone of one bare repository. */
export async function pair(t, { approvalMs, blipMs, closedMs, isOpen = false, isWatched = true } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'room-'))
  await cp(template, root, { recursive: true })
  const [a, b] = await Promise.all(['yassin', 'omar'].map(async name => {
    const cwd = path.join(root, name)
    await git(cwd, 'remote', 'set-url', 'origin', path.join(root, 'origin.git'))
    // The files are new to git after the copy, so it has to look at them once.
    await git(cwd, 'status', '--short')
    return cwd
  }))
  const dirs = { a: path.join(root, 'data-a'), b: path.join(root, 'data-b') }
  const home = path.join(root, 'home')
  mkdirSync(home)
  const host = new Room(dirs.a, approvalMs, blipMs, closedMs, home)
  const guest = new Room(dirs.b, approvalMs, blipMs, closedMs, home)
  const close = openSessions(...isWatched ? [host, guest] : [])
  const { code } = await host.create(a, 'A', 'Yassin')
  assert.deepEqual(await guest.join(b, 'B', `/room join ${code}`, 'Omar'), { peer: 'Yassin' })
  if (!isOpen) for (const side of [host, guest]) side.safe(true)
  const look = { a: async () => (await host.view(a, 'A')).room, b: async () => (await guest.view(b, 'B')).room }
  await until('both know the project', async () => (await look.a()).isSameProject && (await look.b()).isSameProject)
  /** Every room of a test stops before its folder goes. */
  const rooms = [host, guest]
  t.after(() => {
    for (const room of rooms) room.stop()
    return clear(root)
  })
  return { root, a, b, host, guest, rooms, dirs, code, look, close }
}

export const stage = async (cwd, file, text) => {
  appendFileSync(path.join(cwd, file), text)
  await git(cwd, 'add', file)
}
/** What the session has to show, without the notes unless asked. */
export const feed = async (look, withNotes = false) => (await look()).feed.filter(i => withNotes || i.kind !== 'note').map(({ n, ...item }) => item)
export const notes = async look => (await look()).feed.filter(i => i.kind === 'note').map(i => i.text).join('\n')

/** `from` proposes and `to` answers. */
export async function review(from, fromCwd, to, approve = true, kind = 'commit') {
  const { id } = await from.propose(fromCwd, kind, 'a change', 'origin', false)
  let seen
  await until('the proposal arrives', () => { try { return seen = to.reviewText(id) } catch { return false } })
  to.review(id, approve, 'looked at it')
  const verdict = await from.wait(id, 5000)
  assert.equal(verdict.status, approve ? 'approved' : 'rejected')
  return seen
}
export const COMMIT = 'git commit -m "a change"'
/** What the mod does once the person has said yes. */
export async function confirmed(room, cwd, command) {
  const decision = await room.gate(cwd, command)
  assert.equal(decision.action, 'confirm', decision.reason)
  const begun = await room.begin(decision.ticket)
  assert.ok(begun.ok, begun.reason)
  return { ticket: decision.ticket, finish: () => room.end(decision.ticket) }
}
export const refused = async (room, cwd, command, why) => {
  const decision = await room.gate(cwd, command)
  assert.equal(decision.action, 'deny')
  assert.match(decision.reason, why)
}
/** A change that `to` approved, committed. */
export const agreed = async (from, cwd, to, file, text) => {
  await stage(cwd, file, text)
  await review(from, cwd, to)
  const { finish } = await confirmed(from, cwd, COMMIT)
  await git(cwd, 'commit', '-q', '-m', 'a change')
  await finish()
}
