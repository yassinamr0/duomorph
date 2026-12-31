// Both sides do random things to the same project. In the end both copies must be the same, and every line someone
// wrote and nobody took away must still be there, in the project or in a copy that was kept.
// More of it: LIVE_SEEDS=100,101,102 node --test packages/daemon/test/live-random.test.mjs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { Sync } from '../dist/sync.js'
import { clear } from './clear.mjs'

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim()
const pause = ms => new Promise(done => setTimeout(done, ms))
/** The same numbers for the same seed. */
const dice = seed => () => {
  seed = seed + 0x6d2b79f5 | 0
  let t = Math.imul(seed ^ seed >>> 15, 1 | seed)
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
  return ((t ^ t >>> 14) >>> 0) / 4294967296
}
const filesIn = (top, at = '') => readdirSync(path.join(top, at), { withFileTypes: true }).flatMap(e =>
  e.name === '.git' ? [] : e.isDirectory() ? filesIn(top, `${at}${e.name}/`) : [`${at}${e.name}`]).sort()

/** Ordinary work, two people in the same files who commit a lot, and computers that come and go. */
const MIXES = [
  'edit edit edit edit edit both add cut delete rename commit link restart touch',
  'edit edit both both both both commit commit commit link restart back',
  'edit edit both both add delete rename commit link link restart restart restart restart back',
].map(m => m.split(' '))

async function play(t, seed, steps = 45) {
  const random = dice(seed)
  const pick = list => list[Math.floor(random() * list.length)]
  const root = mkdtempSync(path.join(tmpdir(), 'live-'))
  const sides = {}
  let isLinked = true
  /** Messages that were on their way when the connection broke never arrive. */
  let line = 0
  const story = []
  const make = name => {
    const side = sides[name]
    const other = name === 'a' ? 'b' : 'a'
    // A program that was replaced has no connection any more.
    const program = side.program = {}
    side.sync = new Sync(() => side.data, {
      role: name === 'a' ? 'host' : 'guest', friend: other, isWanted: true, cwd: side.top,
      get isLinked() { return isLinked && side.program === program },
      shared: { name: 'p', top: side.top, branch: 'main', theirs: side.first, isDue: false },
      post(type, payload) {
        if (side.program !== program) return
        const [mine, copy] = [line, structuredClone(payload)]
        // Always in order, as on a real connection.
        side.wire = side.wire.then(() => pause(random() * 15)).then(() => { if (mine === line && isLinked) sides[other].sync.receive(type, copy) })
      },
      note: text => side.notes.push(text), log() {}, moved() {}, settled() {}, clash: files => side.clashes.push(...files),
    }, 1500)
  }
  const read = (side, file) => readFileSync(path.join(side.top, file), 'utf8').replaceAll('\r\n', '\n')
  const write = (side, file, text) => {
    mkdirSync(path.dirname(path.join(side.top, file)), { recursive: true })
    writeFileSync(path.join(side.top, file), side.isWindows ? text.replaceAll('\n', '\r\n') : text)
  }
  const written = new Map()
  const goneOnPurpose = new Set()
  let number = 0
  const line_ = () => {
    const token = `line-${seed}-${++number}`
    written.set(token, story.length)
    return token
  }
  const tokens = text => text.match(/line-\d+-\d+/g) ?? []

  const first = path.join(root, 'a')
  mkdirSync(first)
  git(first, 'init', '-q', '-b', 'main')
  for (const file of ['one.txt', 'two.txt', 'dir/three.txt', 'dir/deep/four.txt']) {
    mkdirSync(path.dirname(path.join(first, file)), { recursive: true })
    writeFileSync(path.join(first, file), Array.from({ length: 12 }, line_).join('\n') + '\n')
  }
  git(first, 'add', '.')
  git(first, '-c', 'user.name=a', '-c', 'user.email=a@example.com', 'commit', '-q', '-m', 'start')
  git(root, 'clone', '-q', '--no-checkout', 'a', 'b')
  for (const name of ['a', 'b']) {
    const top = path.join(root, name)
    // One side as on Windows, and the other as on a Mac.
    const isWindows = name === 'b' === (seed % 2 === 0)
    git(top, 'config', 'core.autocrlf', String(isWindows))
    git(top, 'config', 'user.name', name)
    git(top, 'config', 'user.email', `${name}@example.com`)
    if (name === 'a') git(top, 'rm', '-q', '-r', '--cached', '.')
    git(top, 'reset', '-q', '--hard')
    sides[name] = { top: path.resolve(top), data: path.join(root, `data-${name}`), isWindows, first: git(top, 'rev-parse', 'HEAD'), wire: Promise.resolve(), notes: [], clashes: [] }
  }
  for (const name of ['a', 'b']) make(name)
  const ticks = setInterval(() => Object.values(sides).forEach(s => s.sync.tick()), 1000)
  t.after(() => {
    clearInterval(ticks)
    for (const s of Object.values(sides)) s.sync.stop()
    return clear(root)
  })
  const link = is => {
    isLinked = is
    line++
    for (const s of Object.values(sides)) s.sync.linked()
  }
  link(true)

  /** Stands in for the Claude that combines: it keeps the lines of both. */
  const solve = async side => {
    for (const file of side.sync.view().clashes) {
      try {
        await side.sync.clashText(file)
        const other = Object.values(sides).find(s => s !== side)
        const theirs = existsSync(path.join(other.top, file)) ? read(other, file) : ''
        // Its owner may have taken it away just now.
        const mine = existsSync(path.join(side.top, file)) ? read(side, file) : ''
        const isIn = new Set(mine.split('\n'))
        write(side, file, mine + theirs.split('\n').filter(l => l && !isIn.has(l)).map(l => `${l}\n`).join(''))
        await side.sync.solve(file, 'edited')
        story.push(`   combined ${file}`)
      } catch (error) {
        if (!/again|Nothing has to be|Try again/.test(error.message)) throw error
      }
    }
  }
  /** What the room does with a commit of the other side. */
  const bring = async (from, to) => {
    const [mine, theirs] = [git(to.top, 'rev-parse', 'HEAD'), git(from.top, 'rev-parse', 'HEAD')]
    if (mine === theirs) return
    git(to.top, 'fetch', '-q', '--no-tags', from.top, '+main:refs/remotes/duomorph/main')
    let inWay
    for (const until = Date.now() + 60_000; Date.now() < until;) {
      try {
        inWay = await to.sync.adopt(to.top, mine, theirs, async files => { assert.deepEqual(files, []); return [] }, true)
        if (inWay === null) return story.push('   the commit is in')
      } catch (error) {
        if (error.constructor.name !== 'Again') throw error
        inWay = 'busy'
      }
      await solve(sides.b)
      await pause(150)
    }
    assert.fail(`seed ${seed}: the commit never came in, because of ${inWay}\n${JSON.stringify([sides.a, sides.b].map(s => [s.sync.view(), [inWay].flat().map(f => [f, s.sync.state?.agreed[f], s.sync.state?.asked[f], s.sync.state?.stuck[f], s.sync.mine.get(f)])]), null, 1)}\n${git(from.top, 'ls-tree', '-r', 'HEAD')}\n${story.join('\n')}\n${to.notes}`)
  }

  const act = async () => {
    const name = pick(['a', 'b'])
    const side = sides[name]
    const files = filesIn(side.top)
    const file = pick(files.length ? files : ['one.txt'])
    const kind = pick(MIXES[seed % MIXES.length])
    story.push(`${name} ${kind} ${file}`)
    const edit = (s, f) => {
      const rows = existsSync(path.join(s.top, f)) ? read(s, f).split('\n').slice(0, -1) : []
      const at = Math.floor(random() * (rows.length + 1))
      // In place of a line, or between two.
      if (random() < 0.4 && at < rows.length) tokens(rows[at]).forEach(x => goneOnPurpose.add(x)), rows[at] = line_()
      else rows.splice(at, 0, line_())
      write(s, f, rows.join('\n') + '\n')
    }
    if (kind === 'edit') edit(side, file)
    else if (kind === 'both') {
      for (const s of Object.values(sides)) if (existsSync(path.join(s.top, file))) edit(s, file)
    } else if (kind === 'add') {
      const to = pick(['new.txt', 'dir/new.txt', 'other/x.txt', `n${number}.txt`])
      if (existsSync(path.join(side.top, to))) tokens(read(side, to)).forEach(x => goneOnPurpose.add(x))
      write(side, to, `${line_()}\n`)
      story[story.length - 1] = `${name} add ${to}`
    } else if (kind === 'cut') {
      const rows = read(side, file).split('\n')
      tokens(rows.splice(0, 2).join('\n')).forEach(x => goneOnPurpose.add(x))
      write(side, file, rows.join('\n'))
    } else if (kind === 'delete') {
      tokens(read(side, file)).forEach(x => goneOnPurpose.add(x))
      rmSync(path.join(side.top, file))
    } else if (kind === 'rename') {
      // Now and then both choose the same new name.
      const to = random() < 0.2 ? 'moved.txt' : `moved-${name}-${story.length}.txt`
      if (existsSync(path.join(side.top, to)) && to !== file) tokens(read(side, to)).forEach(x => goneOnPurpose.add(x))
      story[story.length - 1] += ` to ${to}`
      if (existsSync(path.join(side.top, file))) renameSync(path.join(side.top, file), path.join(side.top, to))
    } else if (kind === 'commit') {
      git(side.top, 'add', '-A')
      if (!git(side.top, 'diff', '--cached', '--name-only')) return
      git(side.top, 'commit', '-q', '-m', 'a change')
      if (!isLinked) link(true)
      await bring(side, Object.values(sides).find(s => s !== side))
    } else if (kind === 'link') link(!isLinked)
    else if (kind === 'restart') {
      side.program = null
      side.sync.stop()
      line++
      // The old program is gone before the new one starts.
      await side.sync.line
      make(name)
      link(true)
    } else if (kind === 'touch') write(side, file, read(side, file))
    else if (kind === 'back') {
      // To an older version of the file, which may bring lines back.
      const old = git(side.top, 'log', '--format=%H', '-5', '--', file).split('\n').filter(Boolean).at(-1)
      if (!old) return
      let text
      try {
        text = git(side.top, 'show', `${old}:${file}`) + '\n'
      } catch {
        return
      }
      const isIn = new Set(tokens(text))
      tokens(read(side, file)).filter(x => !isIn.has(x)).forEach(x => goneOnPurpose.add(x))
      write(side, file, text)
    }
  }

  for (let i = 0; i < steps; i++) {
    await act()
    if (random() < 0.5) await pause(random() * 700)
    if (random() < 0.3) await solve(sides.b)
  }
  link(true)
  const all = side => filesIn(side.top).map(f => `${f}\n${read(side, f)}`).join('\n----\n')
  const apart = () => JSON.stringify([...new Set([...filesIn(sides.a.top), ...filesIn(sides.b.top)])].filter(f => [sides.a, sides.b].map(s => existsSync(path.join(s.top, f)) && read(s, f)).some((x, _, l) => x !== l[0])).map(f => [f, ...[sides.a, sides.b].map(({ sync: s }) => ({ ...s.view(), seq: s.state?.seq, agreed: s.state?.agreed[f], asked: s.state?.asked[f], stuck: s.state?.stuck[f], mine: s.mine.get(f), inbox: s.inbox, young: [...s.young] }))]), null, 1)
  const until = Date.now() + 25_000
  let calm = 0
  while (calm < 4) {
    await solve(sides.b)
    calm = all(sides.a) === all(sides.b) && !sides.b.sync.view().clashes.length ? calm + 1 : 0
    if (Date.now() > until) assert.fail(`seed ${seed} never came together: ${apart()}\n${story.join('\n')}\n${sides.a.notes}\n${sides.b.notes}`)
    await pause(300)
  }
  const kept = Object.values(sides).map(s => path.join(s.data, 'kept')).filter(existsSync).flatMap(k => filesIn(k).map(f => readFileSync(path.join(k, f), 'utf8'))).join('\n')
  const there = new Set(tokens(all(sides.a) + kept))
  const lost = [...written.keys()].filter(x => !there.has(x) && !goneOnPurpose.has(x))
  assert.deepEqual(lost, [], `seed ${seed}: written at step ${lost.map(x => written.get(x))}\n${story.map((s, i) => `${i} ${s}`).join('\n')}\n${sides.a.notes}\n${sides.b.notes}`)
  for (const s of Object.values(sides)) {
    assert.ok(!s.notes.some(n => /problem/.test(n)), `seed ${seed}: ${s.notes}`)
    // No file with the line endings of the other system.
    for (const f of filesIn(s.top)) if (statSync(path.join(s.top, f)).size) assert.equal(readFileSync(path.join(s.top, f), 'utf8').includes('\r\n'), s.isWindows, `seed ${seed}: line endings of ${f}`)
  }
}

const seeds = (process.env.LIVE_SEEDS ?? '1,2,3').split(',').map(Number)
for (const seed of seeds) test(`random work on both sides, number ${seed}`, t => play(t, seed))
