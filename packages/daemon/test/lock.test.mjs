import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { clear } from './clear.mjs'

const program = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const pause = ms => new Promise(done => setTimeout(done, ms))
function folder(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'lock-'))
  const all = []
  const start = () => {
    const child = spawn(process.execPath, [program, 'run'], { env: { ...process.env, ROOM_DATA_DIR: dir, ROOM_RELAY: '127.0.0.1:1' }, stdio: 'ignore' })
    all.push(child)
    return child
  }
  t.after(async () => {
    await Promise.all(all.filter(c => c.exitCode === null && c.signalCode === null).map(c => new Promise(done => (c.once('exit', done), c.kill('SIGKILL')))))
    return clear(dir)
  })
  const inUse = () => { try { return JSON.parse(readFileSync(path.join(dir, 'api.json'), 'utf8')).pid } catch { return null } }
  const until = async (what, check) => {
    for (let i = 0; i < 400; i++, await pause(50)) if (check()) return
    assert.fail(`timed out: ${what}`)
  }
  return { dir, start, inUse, until }
}
const isUp = c => c.exitCode === null && c.signalCode === null

describe('only one background program', { concurrency: 2 }, () => {
test('stays when several start in the same instant', async t => {
  const { start, inUse, until } = folder(t)
  const all = Array.from({ length: 5 }, start)
  await until('the others ended', () => inUse() && all.filter(isUp).length === 1)
  await pause(500)
  const [left] = all.filter(isUp)
  assert.equal(left.pid, inUse())
})

test('takes the place of one that was killed, also when several try', async t => {
  const { start, inUse, until } = folder(t)
  const first = start()
  await until('it runs', () => inUse() === first.pid)
  await new Promise(done => (first.once('exit', done), first.kill('SIGKILL')))
  const all = Array.from({ length: 4 }, start)
  await until('one is left', () => inUse() !== first.pid && all.filter(isUp).length === 1)
  assert.equal(all.find(isUp).pid, inUse())
})

test('takes the place when the number belongs to another program now', async t => {
  const { dir, start, inUse, until } = folder(t)
  writeFileSync(path.join(dir, 'run.lock'), `${process.pid} from-before-the-restart`)
  const child = start()
  await until('it runs', () => inUse() === child.pid)
})

test('starts with a damaged room file, and doctor can tell', async t => {
  const { dir, start, inUse, until } = folder(t)
  writeFileSync(path.join(dir, 'room.json'), '\0\0')
  const child = start()
  await until('it runs', () => inUse() === child.pid)
  assert.ok(existsSync(path.join(dir, 'room.json.broken')))
  assert.match(readFileSync(path.join(dir, 'problems.log'), 'utf8'), /room\.json was damaged/)
})
})
