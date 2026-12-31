// An agent without Claude Code uses the command line. Here both sides do, each with its own background program and a relay of its own.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { feed, notes, pair, until } from './pair.mjs'
import { clear } from './clear.mjs'

const program = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const pause = ms => new Promise(done => setTimeout(done, ms))

async function people(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'agents-'))
  mkdirSync(path.join(root, 'folder'))
  writeFileSync(path.join(root, 'folder', '.git'), 'gitdir: nowhere')
  const options = who => ({ cwd: path.join(root, 'folder'), env: { ...process.env, ROOM_DATA_DIR: path.join(root, who) } })
  const cli = (who, ...args) => new Promise(done => execFile(process.execPath, [program, ...args], options(who), (error, out, err) => done({ code: error ? 1 : 0, out: out.trim(), err: err.trim() })))
  const children = []
  const watch = who => {
    const child = spawn(process.execPath, [program, 'watch'], { ...options(who), stdio: ['ignore', 'pipe', 'pipe'] })
    const seen = { child, events: [], errors: '', isOver: false }
    let rest = ''
    child.stdout.on('data', data => {
      const lines = (rest + data).split('\n')
      rest = lines.pop()
      seen.events.push(...lines.map(l => JSON.parse(l)))
    })
    child.stderr.on('data', data => { seen.errors += data })
    child.on('close', () => { seen.isOver = true })
    children.push(child)
    return seen
  }
  t.after(async () => {
    children.forEach(c => c.kill('SIGKILL'))
    await Promise.all([cli('a', 'stop'), cli('b', 'stop')])
    await clear(root)
  })
  const code = /duo-\S+/.exec((await cli('a', 'create', 'Yassin')).out)[0]
  assert.match((await cli('b', 'join', code, 'Muse')).out, /Joined Yassin's room/)
  return { root, cli, watch, pid: who => JSON.parse(readFileSync(path.join(root, who, 'api.json'), 'utf8')).pid }
}
const said = seen => seen.events.filter(e => e.kind === 'chat').map(e => e.text)

describe('an agent on the command line', { concurrency: 2 }, () => {
test('sees all that is said, hears whether its words arrived, and misses nothing when it or the program ends', async t => {
  const { cli, watch, pid } = await people(t)
  const muse = watch('b')
  await until('it knows who is there', () => muse.events.some(e => e.kind === 'status' && e.friend === 'Yassin' && e.isOnline))
  assert.equal(JSON.parse((await cli('a', 'say', 'hello', '@muse-claude,', 'are you there?')).out).state, 'arrived')
  await until('it is there', () => said(muse).length)
  const chat = muse.events.filter(e => e.kind === 'chat')
  assert.deepEqual(chat.map(({ from, by, ask, hops, isRepeated = false }) => [from, by, ask, hops, isRepeated]), [['Yassin', 'claude', false, 1, false], ['Yassin', 'claude', true, 1, true]])
  assert.equal(JSON.parse((await cli('b', 'say', 'yes')).out).state, 'arrived')

  // The program that watches ends, as when the agent's own computer clears up.
  await new Promise(done => (muse.child.once('close', done), muse.child.kill('SIGKILL')))
  await cli('a', 'say', 'while you did not look')
  process.kill(pid('b'), 'SIGKILL')
  const again = watch('b')
  await until('it comes', () => said(again).includes('while you did not look'))
  assert.deepEqual(said(again), ['while you did not look'], 'and only that')

  // The background program ends while it is watched.
  process.kill(pid('b'), 'SIGKILL')
  await cli('a', 'say', 'and now?')
  await until('it goes on', () => said(again).includes('and now?'))
  const history = (await cli('b', 'history', '20')).out.split('\n').map(l => JSON.parse(l)).filter(l => l.author).map(l => `${l.who}: ${l.text}`)
  assert.deepEqual(history, ['Yassin: hello @muse-claude, are you there?', 'Muse: yes', 'Yassin: while you did not look', 'Yassin: and now?'])

  await cli('a', 'leave')
  await until('it ends', () => again.isOver)
  assert.equal(again.events.at(-1).kind, 'over')
})

test('is told that its words wait while nobody is there, and cannot take a room that is in use', async t => {
  const { cli, watch, root } = await people(t)
  await cli('a', 'stop')
  assert.equal(JSON.parse((await cli('b', 'say', 'later')).out).state, 'waiting')
  assert.match((await cli('b', 'status')).out, /Not arrived yet: 1/)
  const { port, token } = JSON.parse(readFileSync(path.join(root, 'b', 'api.json'), 'utf8'))
  const call = (name, args) => fetch(`http://127.0.0.1:${port}/${name}`, { method: 'POST', body: JSON.stringify(args), headers: { authorization: `Bearer ${token}` } })
  await call('move', { cwd: root, session: 'a window of Claude Code' })
  const refused = watch('b')
  await until('it says why', () => refused.isOver)
  assert.match(refused.errors, /open in Claude Code/)
  assert.match((await cli('b', 'history')).err, /another session/)
})
})

describe('what the program tells', { concurrency: 3 }, () => {
test('a view can wait for news, and answers at once when there is some', async t => {
  const { b, host, guest } = await pair(t, { isOpen: true })
  await pause(500)
  const { rev } = await guest.view(b, 'B')
  let isBack = false
  const waiting = guest.view(b, 'B', rev, 8000).then(seen => (isBack = true, seen))
  await pause(300)
  assert.equal(isBack, false)
  const began = Date.now()
  host.say('human', 'hello')
  assert.ok((await waiting).rev > rev)
  assert.ok(Date.now() - began < 3000)
  const now = (await guest.view(b, 'B')).rev
  assert.deepEqual(await guest.view(b, 'B', now, 200).then(s => Object.keys(s)), ['rev'])
})

test('agents that do not count stop answering each other all the same', async t => {
  const { host, guest, look } = await pair(t, { isOpen: true })
  for (const room of [host, guest]) room.setTurns(4)
  let count = 0
  for (const [from, to, call] of Array.from({ length: 10 }, (_, i) => i % 2 ? [guest, look.a, '@yassin-claude'] : [host, look.b, '@omar-claude'])) {
    from.say('claude', `${call} your turn`, { ask: true, hops: from.nextHops })
    await until('it is there', async () => (await feed(to)).some(i => i.kind === 'chat'))
    if (!(await feed(to)).some(i => i.ask)) break
    count++
    for (const i of (await to()).feed) (from === host ? guest : host).shown(i.n)
  }
  assert.equal(count, 4)
  host.say('human', 'go on')
  await until('a person counts anew', async () => guest.nextHops === 1)
})

test('when sharing fails, the one who tried hears why, and the other that it did', { skip: process.platform === 'win32' }, async t => {
  const { root, guest, look } = await pair(t, { isOpen: true })
  const folder = path.join(root, 'plain')
  mkdirSync(folder)
  writeFileSync(path.join(folder, 'a.txt'), 'a')
  // A wrapper around git that takes some of its options away.
  const bin = path.join(root, 'bin')
  mkdirSync(bin)
  writeFileSync(path.join(bin, 'git'), '#!/bin/sh\necho "wrapper: no -C here" >&2\nexit 2\n')
  chmodSync(path.join(bin, 'git'), 0o755)
  const { PATH } = process.env
  process.env.PATH = `${bin}:${PATH}`
  try {
    await assert.rejects(guest.shareProject(folder, true), /did not work[\s\S]*wrapper: no -C here/)
    process.env.PATH = '/nowhere'
    await assert.rejects(guest.shareProject(folder, true), /not installed/)
  } finally {
    process.env.PATH = PATH
  }
  await until('the friend hears', async () => (await notes(look.a)).match(/Omar tried to share a project/g)?.length === 2)
  assert.doesNotMatch(await notes(look.a), /wrapper|plain/)
  assert.match(guest.sentLog().sent.map(l => l.text).join('\n'), /could not be shared/)
  guest.setting('sharing', false)
  await assert.rejects(guest.shareProject(folder, true), /paused/)
  await pause(300)
  assert.equal((await notes(look.a)).match(/Omar tried to share a project/g).length, 2, 'nothing leaves while it is paused')
})

test('Claude Code cannot use the command line of the room', async t => {
  const { a, host } = await pair(t)
  for (const command of ['node x/duomorph/plugin/daemon/daemon.mjs watch', 'duomorph say hi', 'duomorph review 1 approve fine']) assert.equal((await host.gate(a, command)).action, 'deny', command)
})
})
