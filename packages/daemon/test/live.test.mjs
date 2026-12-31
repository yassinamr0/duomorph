import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, test } from 'node:test'
import { agreed, COMMIT, confirmed, feed, git, notes, pair, review, until } from './pair.mjs'
import { isSynced } from '../dist/sync.js'

const at = (...parts) => path.join(...parts)
const read = (...parts) => existsSync(at(...parts)) ? readFileSync(at(...parts), 'utf8').replaceAll('\r\n', '\n') : null
const put = (text, ...parts) => {
  mkdirSync(path.dirname(at(...parts)), { recursive: true })
  writeFileSync(at(...parts), text)
}
const tip = cwd => read(cwd, '.git/refs/heads/main')?.trim()
const pause = ms => new Promise(done => setTimeout(done, ms))
const TEN = [...'abcdefghij'].join('\n') + '\n'

async function live(t, more = {}) {
  const both = await pair(t, { isOpen: true, closedMs: 300, ...more })
  // The clone may have been made with the line endings of Windows, and would then count as changed.
  for (const cwd of [both.a, both.b]) await git(cwd, 'reset', '-q', '--hard').then(() => git(cwd, 'checkout-index', '-f', '-a'))
  await both.host.shareProject(both.a, true)
  await until('live sync runs on both sides', async () => (await both.look.a()).sync?.isLive && (await both.look.b()).sync?.isLive)
  return both
}
const same = (a, b, file, text) => until(`${file} is the same`, () => read(a, file) === text && read(b, file) === text)

/** Does something just before the next step of this kind that live sync takes. */
function once(room, step, run) {
  const { sync } = room
  const real = sync[step]
  sync[step] = async function (...args) {
    delete sync[step]
    await run()
    return real.apply(sync, args)
  }
}

describe('live sync', { concurrency: 3 }, () => {
test('what one side saves, takes away or adds is there on the other, and git sees no commit in it', async t => {
  const { a, b, look } = await live(t)
  const head = tip(a)
  put('two\n', a, 'app.js')
  put('deep\n', b, 'src/deep/new.js')
  await same(a, b, 'app.js', 'two\n')
  await same(a, b, 'src/deep/new.js', 'deep\n')
  rmSync(at(a, 'src/deep/new.js'))
  await same(a, b, 'src/deep/new.js', null)
  assert.ok(!existsSync(at(b, 'src')), 'no empty folder stays')
  renameSync(at(b, 'app.js'), at(b, 'main.js'))
  await same(a, b, 'main.js', 'two\n')
  await same(a, b, 'app.js', null)
  assert.deepEqual([tip(a), tip(b)], [head, head])
  assert.equal(await git(b, 'diff', '--cached', '--name-only'), '', 'nothing is staged by it')
  assert.match(await notes(look.a), /Live sync is on/)
})

test('a file changed right after git last looked, with as many letters as before, is seen when live sync starts', async t => {
  const { a, b, host, look } = await pair(t, { isOpen: true, closedMs: 300 })
  // Git compares whole seconds on many systems, so all of it has to happen within one. Only the time of git's own list tells that it must look closer.
  await pause(1000 - Date.now() % 1000)
  await git(a, 'reset', '-q', '--hard')
  put('one\n', a, 'app.js')
  await git(a, 'update-index', '--refresh')
  put('two\n', a, 'app.js')
  await pause(1500)
  await git(b, 'reset', '-q', '--hard')
  await host.shareProject(a, true)
  await until('live sync runs', async () => (await look.a()).sync?.isLive && (await look.b()).sync?.isLive)
  await same(a, b, 'app.js', 'two\n')
})

test('when the guest begins again just as contents are asked for, nothing is held up', async t => {
  const { a, b, host, guest } = await live(t)
  once(host, 'sizesOf', async () => {
    guest.setting('sync', false)
    await until('it rests', () => !host.sync.isLive)
    guest.setting('sync', true)
    await until('the guest is back', () => host.sync.opened)
  })
  const began = Date.now()
  put('from Omar\n', b, 'new.js')
  await same(a, b, 'new.js', 'from Omar\n')
  assert.ok(Date.now() - began < 15_000, 'without waiting until the guest gives up and begins anew')
})

test('files that a git filter such as LFS looks after stay out of it, also when only a folder says so', async t => {
  const { a, b } = await live(t)
  await git(a, 'config', 'filter.lfs.clean', 'echo pointer')
  put('*.bin filter=lfs\n', a, 'art/deep/.gitattributes')
  await same(a, b, 'art/deep/.gitattributes', '*.bin filter=lfs\n')
  put('a big picture\n', a, 'art/deep/picture.bin')
  put('words\n', a, 'art/deep/notes.txt')
  await same(a, b, 'art/deep/notes.txt', 'words\n')
  await pause(1500)
  assert.equal(read(b, 'art/deep/picture.bin'), null)
  assert.equal(read(a, 'art/deep/picture.bin'), 'a big picture\n')
})

test('private, ignored and huge files stay where they are, and a file that git ignores is not written over', async t => {
  const { a, b, look } = await live(t)
  put('SECRET=1\n', a, '.env')
  put('mine\n', a, 'private.txt')
  put('x\n', a, 'node_modules/left/index.js')
  put('{}\n', a, '.claude/settings.local.json')
  put(Buffer.alloc((10 << 20) + 1), a, 'film.bin')
  put('omar keeps this\n', b, 'notes.log')
  put('notes.log\n', b, '.git/info/exclude')
  put('from Yassin\n', a, 'notes.log')
  put('last\n', a, 'z.js')
  await same(a, b, 'z.js', 'last\n')
  await until('the big one is told', async () => /film\.bin does not go to Omar/.test(await notes(look.a)))
  await until('the one in the way is told', async () => /notes\.log from Yassin's side is not in your copy/.test(await notes(look.b)))
  for (const file of ['.env', 'private.txt', 'node_modules', '.claude/settings.local.json', 'film.bin']) assert.ok(!existsSync(at(b, file)), file)
  assert.equal(read(b, 'notes.log'), 'omar keeps this\n')
  assert.equal(read(a, 'notes.log'), 'from Yassin\n')
})

test('two people in one file: other lines are merged, and an edit wins over a deletion', async t => {
  const { a, b } = await live(t)
  put(TEN, a, 'list.txt')
  await same(a, b, 'list.txt', TEN)
  put(TEN.replace('a\n', 'A\n'), a, 'list.txt')
  put(TEN.replace('j\n', 'J\n'), b, 'list.txt')
  await same(a, b, 'list.txt', TEN.replace('a\n', 'A\n').replace('j\n', 'J\n'))
  rmSync(at(a, 'list.txt'))
  put('still needed\n', b, 'list.txt')
  await same(a, b, 'list.txt', 'still needed\n')
})

test('when both changed the same line nobody loses theirs, and the Claude of the guest combines them', async t => {
  const { a, b, host, guest, look } = await live(t)
  put('left\n', a, 'app.js')
  put('right\n', b, 'app.js')
  const asked = async () => (await feed(look.b)).filter(i => i.kind === 'clash')
  await until('it is asked', async () => (await asked()).length)
  assert.deepEqual((await asked())[0].files, ['app.js'])
  assert.deepEqual((await look.b()).sync.clashes, ['app.js'])
  assert.equal(read(a, 'app.js'), 'left\n')
  assert.equal(read(b, 'app.js'), 'right\n')
  await until('the host hears of it', async () => /changed the same lines in app\.js/.test(await notes(look.a)))

  await assert.rejects(guest.clash(b, 'app.js', 'edited'), /Look at both versions/)
  await assert.rejects(host.clash(a, 'app.js'), /Nothing has to be combined/)
  const { text } = await guest.clash(b, 'app.js')
  assert.match(text, /<<<<<<< your version\nright\n[\s\S]*one\n[\s\S]*left\n>>>>>>> Yassin's version/)
  // More typing does not count as combined.
  put('right again\n', b, 'app.js')
  await pause(1500)
  assert.equal(read(a, 'app.js'), 'left\n')
  // The other version moves on meanwhile, so it has to be looked at again.
  put('left again\n', a, 'app.js')
  await until('the new one is known', async () => { await pause(300); return guest.clash(b, 'app.js').then(c => c.text.includes('left again')) })
  put(text, b, 'app.js')
  await assert.rejects(guest.clash(b, 'app.js', 'edited'), /still has the lines that mark/)
  put('left and right\n', b, 'app.js')
  await guest.clash(b, 'app.js', 'edited')
  await same(a, b, 'app.js', 'left and right\n')
  assert.deepEqual((await look.b()).sync.clashes, [])
  assert.equal((await asked()).length, 1)
  const folder = / is in (.+)$/m.exec((await notes(look.b)).split('\n').findLast(l => /are combined/.test(l)))[1]
  assert.equal(read(folder, 'app.js'), 'left again\n', 'the version that went away is kept')

  // The other way to end it. The session works in a folder inside the project, and names the file from the top.
  put('L\n', a, 'app.js')
  put('R\n', b, 'app.js')
  await until('it is asked again', async () => (await asked()).length === 2)
  mkdirSync(at(b, 'src'))
  await guest.clash(at(b, 'src'), 'app.js')
  await guest.clash(at(b, 'src'), 'app.js', 'theirs')
  await same(a, b, 'app.js', 'L\n')
})

test('what changed while they were apart comes together again, also after both programs started anew', async t => {
  const both = await live(t)
  const { a, b, host, guest, dirs, look, rooms } = both
  put(TEN, a, 'list.txt')
  await same(a, b, 'list.txt', TEN)
  host.stop()
  guest.stop()
  put(TEN.replace('a\n', 'A\n'), a, 'list.txt')
  put(TEN.replace('j\n', 'J\n'), b, 'list.txt')
  rmSync(at(b, 'app.js'))
  put('new\n', a, 'new.js')
  const { Room } = await import('../dist/room.js')
  const again = [new Room(dirs.a, undefined, undefined, 300, at(both.root, 'home')), new Room(dirs.b, undefined, undefined, 300, at(both.root, 'home'))]
  rooms.push(...again)
  for (const room of again) room.start()
  await same(a, b, 'list.txt', TEN.replace('a\n', 'A\n').replace('j\n', 'J\n'))
  await same(a, b, 'new.js', 'new\n')
  await same(a, b, 'app.js', null)
  void look
})

test('a commit moves the branch on both sides, under files that are being worked on', async t => {
  const { a, b, host, guest, look } = await live(t)
  put('two\n', a, 'app.js')
  put('unfinished\n', b, 'other.js')
  await same(a, b, 'app.js', 'two\n')
  await same(a, b, 'other.js', 'unfinished\n')
  await git(a, 'add', 'app.js')
  await review(host, a, guest)
  // Omar goes on in the same file while the commit is on its way.
  put('two\nthree\n', b, 'app.js')
  await same(a, b, 'app.js', 'two\nthree\n')
  const { finish } = await confirmed(host, a, COMMIT)
  await git(a, 'commit', '-q', '-m', 'a change')
  await finish()
  await until('both have the commit', () => tip(a) === tip(b))
  await until('nothing waits', async () => (await look.b()).shared.waiting === null)
  for (const cwd of [a, b]) {
    assert.equal(read(cwd, 'app.js'), 'two\nthree\n')
    assert.equal(await git(cwd, 'show', 'HEAD:app.js'), 'two')
    assert.equal((await git(cwd, 'status', '--porcelain')).replaceAll(/\s+/g, ' '), 'M app.js ?? other.js')
  }
})

test('commits both sides made at once are combined from the files both have', async t => {
  const { a, b, host, guest, look } = await live(t)
  put(TEN, a, 'list.txt')
  await same(a, b, 'list.txt', TEN)
  await agreed(host, a, guest, 'list.txt', '')
  await until('both have it', () => tip(a) === tip(b))
  // Each commits the line as it was at another moment, which git cannot merge by itself.
  put(TEN.replace('a\n', 'A\n'), a, 'list.txt')
  await same(a, b, 'list.txt', TEN.replace('a\n', 'A\n'))
  await git(a, 'add', '.')
  await review(host, a, guest)
  put(TEN.replace('a\n', 'A2\n'), b, 'list.txt')
  await same(a, b, 'list.txt', TEN.replace('a\n', 'A2\n'))
  await git(b, 'add', '.')
  await review(guest, b, host)
  for (const [room, cwd] of [[host, a], [guest, b]]) {
    const { finish } = await confirmed(room, cwd, COMMIT)
    await git(cwd, 'commit', '-q', '-m', 'a change')
    await finish()
  }
  await until('they are one', () => tip(a) === tip(b))
  await until('it is told', async () => /combined now, with list\.txt as it is in both copies/.test(await notes(look.a)))
  for (const cwd of [a, b]) {
    assert.equal(read(cwd, 'list.txt'), TEN.replace('a\n', 'A2\n'))
    await until('git is quiet', async () => await git(cwd, 'status', '--porcelain') === '')
  }
})

test('work that is taken back on the other side is kept in a copy', async t => {
  const { a, b, guest, look } = await live(t)
  put('hours of work\n', b, 'app.js')
  put('more of it\n', b, 'extra.js')
  await same(a, b, 'app.js', 'hours of work\n')
  await same(a, b, 'extra.js', 'more of it\n')
  await git(a, 'reset', '-q', '--hard')
  rmSync(at(a, 'extra.js'))
  await same(a, b, 'app.js', 'one\n')
  await same(a, b, 'extra.js', null)
  let kept = ''
  await until('both are told', async () => {
    kept = await notes(look.b)
    return /app\.js/.test(kept) && /extra\.js/.test(kept)
  })
  const copies = kept.split('\n').flatMap(l => / is in (.+)$/.exec(l)?.[1] ?? []).flatMap(folder => readdirSync(folder).map(f => read(folder, f)))
  assert.deepEqual(copies.sort(), ['hours of work\n', 'more of it\n'])
  guest.leave()
  await pause(300)
  for (const l of kept.split('\n')) if (/ is in (.+)$/.test(l) && /undid/.test(l)) assert.ok(existsSync(/ is in (.+)$/.exec(l)[1]), 'the copies stay when the room ends')
})

test('it rests on another branch, while paused and with limits on, and a folder that goes missing takes nothing along', async t => {
  const { a, b, host, guest, look } = await live(t)
  for (let i = 0; i < 30; i++) put(`${i}\n`, a, `many/${i}.txt`)
  await same(a, b, 'many/29.txt', '29\n')
  await git(a, 'checkout', '-q', '-b', 'other')
  put('on the other branch\n', a, 'app.js')
  await until('it rests', async () => /not on the branch main/.test((await look.a()).sync.why))
  await pause(700)
  assert.equal(read(b, 'app.js'), 'one\n')
  put('one\n', a, 'app.js')
  await git(a, 'checkout', '-q', 'main')
  await until('it goes on', async () => (await look.a()).sync.isLive)

  for (const [stop, go] of [[() => host.setting('sharing', false), () => host.setting('sharing', true)], [() => guest.safe(true), () => guest.safe(false)]]) {
    stop()
    await until('both rest', async () => !(await look.a()).sync.isLive && !(await look.b()).sync.isLive)
    put(`${Math.random()}\n`, a, 'app.js')
    const before = read(b, 'app.js')
    await pause(700)
    assert.equal(read(b, 'app.js'), before)
    go()
    await same(a, b, 'app.js', read(a, 'app.js'))
  }
  // More than half of the project at once.
  await git(a, 'add', '.')
  await git(a, 'commit', '-q', '-m', 'by hand')
  await pause(1500)
  rmSync(at(a, 'many'), { recursive: true })
  await until('it is held back', async () => /files are gone from your copy at once/.test((await look.a()).sync.why))
  assert.equal(read(b, 'many/3.txt'), '3\n')
})

test('an update is not lost when git fails while it comes in', async t => {
  const { a, b, guest } = await live(t)
  const { sync } = guest
  const ready = sync.ready
  let failed = 0
  sync.ready = async function () {
    const got = await ready.call(sync)
    if (got.length && failed < 2) {
      failed++
      once(guest, 'look', () => { throw new Error('git is not well') })
    }
    return got
  }
  put('two\n', a, 'app.js')
  await same(a, b, 'app.js', 'two\n')
  assert.equal(failed, 2)
})

test('a commit made while the files are being read does not pass for one the other side has', async t => {
  const { a, b, guest } = await live(t)
  put(TEN, a, 'list.txt')
  await same(a, b, 'list.txt', TEN)
  await pause(1500)
  // After it has made sure that git did nothing meanwhile.
  once(guest, 'merge', () => {
    put(TEN.replace('j\n', 'J\n'), b, 'list.txt')
    for (const args of [['add', '.'], ['commit', '-q', '-m', 'quick']]) execFileSync('git', ['-C', b, ...args])
    // The host's own change arrives before it hears of this one.
    once(guest, 'look', () => pause(2500))
    setTimeout(() => put(TEN.replace('a\n', 'A\n'), a, 'list.txt'), 500)
  })
  guest.sync.poke(0)
  await same(a, b, 'list.txt', TEN.replace('a\n', 'A\n').replace('j\n', 'J\n'))
})

test('going back to an older version is a change like any other', async t => {
  const { a, b, guest } = await live(t)
  put(TEN, a, 'list.txt')
  await same(a, b, 'list.txt', TEN)
  const short = TEN.replace('j\n', '')
  put(short, a, 'list.txt')
  await same(a, b, 'list.txt', short)
  await pause(1000)
  // Both change it before either has heard of the other.
  once(guest, 'look', () => {
    put(TEN, b, 'list.txt')
    put(short.replace('a\n', 'A\n'), a, 'list.txt')
    return pause(2500)
  })
  await same(a, b, 'list.txt', TEN.replace('a\n', 'A\n'))
})

test('a stop right behind the start is not overtaken by it', async t => {
  const { a, b, host, guest, look } = await live(t)
  const isLive = async who => (await look[who]()).sync.isLive
  host.setting('sharing', false)
  await until('both rest', async () => !await isLive('a') && !await isLive('b'))
  let free
  void guest.sync.inTurn(() => new Promise(done => { free = done }))
  host.setting('sharing', true)
  await until('the host goes on', () => isLive('a'))
  await pause(300)
  host.setting('sharing', false)
  await until('the host rests', async () => !await isLive('a'))
  await pause(300)
  free()
  await pause(500)
  assert.equal(await isLive('b'), false)
  host.setting('sharing', true)
  put('two\n', a, 'app.js')
  await same(a, b, 'app.js', 'two\n')
})

test('a clash can be looked at right after the program started anew', async t => {
  const both = await live(t)
  const { a, b, host, guest, dirs, look, rooms } = both
  put('left\n', a, 'app.js')
  put('right\n', b, 'app.js')
  await until('it is known', async () => (await look.b()).sync.clashes.length)
  guest.stop()
  once(host, 'answer', () => pause(3000))
  const { Room } = await import('../dist/room.js')
  const again = new Room(dirs.b, undefined, undefined, 300, at(both.root, 'home'))
  rooms.push(again)
  again.start()
  let got
  await until('it is shown', async () => {
    if (!again.sync.view().clashes.length) return false
    got = await again.clash(b, 'app.js')
    return true
  })
  assert.match(got.text, /right[\s\S]*left/)
})

test('an answer that never comes is asked for again', async t => {
  const { a, b, host, guest, look } = await live(t)
  guest.sync.quietMs = 2000
  once(host, 'read', () => { throw new Error('a virus scanner has it') })
  put('two\n', a, 'app.js')
  put('three\n', a, 'later.js')
  await same(a, b, 'app.js', 'two\n')
  await same(a, b, 'later.js', 'three\n')

  // The host holds back a big deletion, and so takes nothing for these files. Then they are there again.
  for (let i = 0; i < 30; i++) put(`${i}\n`, a, `many/${i}.txt`)
  await same(a, b, 'many/29.txt', '29\n')
  await git(a, 'add', '.')
  await git(a, 'commit', '-q', '-m', 'by hand')
  await pause(1500)
  rmSync(at(a, 'many'), { recursive: true })
  await until('it is held back', async () => /are gone from your copy at once/.test((await look.a()).sync.why))
  put('changed\n', b, 'many/3.txt')
  await pause(1500)
  await git(a, 'checkout', '-q', '--', 'many')
  await same(a, b, 'many/3.txt', 'changed\n')
})

test('without the news from the system about files, it looks for them often', async t => {
  const both = await pair(t, { isOpen: true })
  const { a, b, host, guest, look } = both
  for (const { sync } of [host, guest]) Object.assign(sync, { watch() {}, sweepMs: 1000 })
  await host.shareProject(a, true)
  await until('live sync runs', async () => (await look.a()).sync?.isLive && (await look.b()).sync?.isLive)
  // Not timed by the clock on the wall, as a busy computer is slow by itself. The room's own round comes every five seconds.
  const looks = [0, 0]
  ;[host, guest].forEach(({ sync }, i) => {
    const { look: real } = sync
    sync.look = top => (looks[i]++, real.call(sync, top))
  })
  await pause(1500)
  looks.fill(0)
  await pause(10_000)
  assert.ok(Math.min(...looks) >= 5, `it looked ${looks} times`)
  put('new\n', a, 'fast.txt')
  await same(a, b, 'fast.txt', 'new\n')
})

test("a friend's edit in a staged file does not stop the commit, and is not part of it", async t => {
  const { a, b, host, guest } = await live(t)
  put(TEN, a, 'list.txt')
  await same(a, b, 'list.txt', TEN)
  await git(a, 'add', 'list.txt')
  put(TEN.replace('j\n', 'unfinished\n'), b, 'list.txt')
  await same(a, b, 'list.txt', TEN.replace('j\n', 'unfinished\n'))
  await review(host, a, guest)
  const { finish } = await confirmed(host, a, COMMIT)
  await git(a, 'commit', '-q', '-m', 'a change')
  await finish()
  assert.equal(await git(a, 'show', 'HEAD:list.txt'), TEN.trim())
  await until('both have the commit', () => tip(a) === tip(b))
  assert.equal(read(b, 'list.txt'), TEN.replace('j\n', 'unfinished\n'))
})

test('a pause counts from the moment it is made', async t => {
  const { a, b, host } = await live(t)
  const sent = []
  const { post } = host
  host.post = function (type, payload) {
    if (['sync.set', 'sync.data'].includes(type)) sent.push(type)
    return post.call(host, type, payload)
  }
  once(host, 'sizesOf', () => host.setting('sharing', false))
  put('private after all\n', a, 'app.js')
  await until('it is paused', () => !host.open.sharing)
  await pause(1500)
  assert.deepEqual(sent, [])
  host.setting('sharing', true)
  await same(a, b, 'app.js', 'private after all\n')
})

test('a file that waits to be combined does not pass for news that never arrived', async t => {
  const { a, b, guest, look } = await live(t)
  put('left\n', a, 'app.js')
  put('right\n', b, 'app.js')
  await until('it is known', async () => (await look.b()).sync.clashes.length)
  // As after a break, when what came before the clash is still to be sent once more.
  guest.sync.state.seq = 0
  guest.sync.poke(0)
  await pause(1500)
  assert.equal(guest.sync.state.seq, 0)
})

test('after a break the first news is the oldest, and news that could not be sent is sent later', async t => {
  const { a, b, host, guest } = await live(t)
  put('1\n', a, 'one.txt')
  await same(a, b, 'one.txt', '1\n')
  await pause(1000)
  const got = []
  const { receive } = guest.sync
  guest.sync.receive = function (type, payload) {
    if (type === 'sync.start') got.length = 0
    if (type === 'sync.set') got.push(...payload.files.map(f => f.path))
    return receive.call(this, type, payload)
  }
  // The connection breaks while a message is made ready.
  once(host, 'sizesOf', async () => {
    guest.sync.state.seq = 0
    host.sync.linked()
    guest.sync.linked()
    await pause(2000)
  })
  put('2\n', a, 'two.txt')
  await same(a, b, 'two.txt', '2\n')
  assert.deepEqual(got.slice(0, 2), ['one.txt', 'two.txt'])

  await pause(1000)
  once(host, 'sizesOf', () => { throw new Error('git is not well') })
  put('3\n', a, 'three.txt')
  await same(a, b, 'three.txt', '3\n')
})

test('a file with a long past that is committed and changed again goes over at once', async t => {
  const { a, b, host, guest } = await live(t)
  put('two\n', b, 'app.js')
  await same(a, b, 'app.js', 'two\n')
  await pause(1000)
  const asks = []
  const { receive } = host.sync
  host.sync.receive = function (type, payload) {
    if (type === 'sync.ask') asks.push(...payload.files)
    return receive.call(this, type, payload)
  }
  // Nobody looks while it is committed and changed again. A message takes no more than 20 versions, and the commit is one on top.
  guest.sync.step = async () => {}
  await pause(1000)
  guest.sync.state.agreed['app.js'].past = Array.from({ length: 20 }, (_, i) => String(i).padStart(40, '0'))
  put('three\n', b, 'app.js')
  await git(b, 'commit', '-q', '-a', '-m', 'by hand')
  const committed = (await git(b, 'rev-parse', 'HEAD:app.js')).trim()
  put('four\n', b, 'app.js')
  delete guest.sync.step
  guest.sync.poke(0)
  await same(a, b, 'app.js', 'four\n')
  assert.equal(asks[0].past.at(-1), committed)
})

test('a commit that was named in a question that got lost is still heard of', async t => {
  const { a, b, host, guest, look } = await live(t)
  put('two\n', b, 'app.js')
  await same(a, b, 'app.js', 'two\n')
  await pause(1000)
  guest.sync.step = async () => {}
  await pause(1000)
  put('three\n', b, 'app.js')
  await git(b, 'commit', '-q', '-a', '-m', 'by hand')
  const committed = (await git(b, 'rev-parse', 'HEAD:app.js')).trim()
  put('four\n', b, 'app.js')
  let isLost = false
  const { sizesOf } = guest.sync
  guest.sync.sizesOf = async function (...args) {
    if (isLost || guest.sync.state.asked['app.js'] === undefined) return sizesOf.apply(this, args)
    isLost = true
    throw new Error('git is not well')
  }
  delete guest.sync.step
  guest.sync.poke(0)
  await same(a, b, 'app.js', 'four\n')
  assert.ok(isLost)
  await until('the other side knows the commit', () => host.sync.state.agreed['app.js'].past.includes(committed))
  assert.equal(read(a, 'app.js'), 'four\n')
  assert.deepEqual([(await look.a()).sync.clashes, (await look.b()).sync.clashes], [[], []])
})

test('once stopped it does not start itself again', async t => {
  const { host } = await live(t)
  const { sync } = host
  await pause(1000)
  // The room itself wakes it now and then, which is not what this is about.
  sync.tick = () => {}
  const starts = async (step, during) => {
    let isIn = false
    const real = sync[step]
    sync[step] = async function (...args) {
      delete sync[step]
      isIn = true
      sync.stop()
      await pause(50)
      return during ? during() : real.apply(sync, args)
    }
    sync.poke(0)
    await until(`${step} runs`, () => isIn)
    await sync.line
    await pause(20)
    const again = [sync.timer !== null, sync.watcher !== null]
    sync.linked()
    await pause(1500)
    return again
  }
  assert.deepEqual(await starts('mark'), [false, false], 'while it looks at the project')
  assert.deepEqual(await starts('mark', () => null), [false, false], 'while git is busy')
  // Another start was asked for while it ran.
  const { mark } = sync
  sync.mark = async function (...args) {
    delete sync.mark
    void sync.run()
    sync.stop()
    return mark.apply(sync, args)
  }
  let isDone = false
  const { run } = sync
  sync.run = async function () { await run.call(sync); isDone = true }
  sync.poke(0)
  await until('it ran', () => isDone)
  await sync.line
  await pause(20)
  assert.equal(sync.timer, null, 'when it was due once more')
})

test('a file whose name is too long for a message stays out, and does not stop the others', () => {
  assert.equal(isSynced(`${'long/'.repeat(204)}four`), true)
  assert.equal(isSynced(`${'long/'.repeat(204)}fives`), false)
})
})
