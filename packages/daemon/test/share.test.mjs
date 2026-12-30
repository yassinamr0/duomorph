import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'
import { Room, agreed, git, notes, openSessions, until, clear } from './pair.mjs'
import { folderName, Share } from '../dist/share.js'

// A computer on which git knows nobody's name.
process.env.HOME = process.env.XDG_CONFIG_HOME = mkdtempSync(path.join(tmpdir(), 'room-nobody-'))

const read = (...parts) => readFileSync(path.join(...parts), 'utf8')
const put = (text, ...parts) => writeFileSync(path.join(...parts), text)
const head = cwd => git(cwd, 'rev-parse', 'HEAD')
/** Read from the file, since this is asked again and again and git is slow to start. */
const tip = cwd => existsSync(path.join(cwd, '.git/refs/heads/main')) ? read(cwd, '.git/refs/heads/main').trim() : null

/** Yassin has a project, and Omar has only a folder. */
async function apart(t, prepare = () => {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'share-'))
  const [a, b, home] = ['shop', 'omar', 'home'].map(n => path.join(root, n))
  for (const dir of [a, b, home]) mkdirSync(dir)
  await git(a, 'init', '-q', '-b', 'main')
  for (const [k, v] of [['user.name', 'yassin'], ['user.email', 'y@example.com'], ['core.autocrlf', 'false']]) await git(a, 'config', k, v)
  put('one\n', a, 'app.js')
  put('private.txt\n', a, '.gitignore')
  await git(a, 'add', '.')
  await git(a, 'commit', '-q', '-m', 'start')
  await prepare({ a, b, home })
  const host = new Room(path.join(root, 'data-a'), undefined, undefined, 300, home)
  const guest = new Room(path.join(root, 'data-b'), undefined, undefined, 300, home)
  t.after(() => {
    host.stop()
    guest.stop()
    return clear(root)
  })
  openSessions(host, guest)
  const { code } = await host.create(a, 'A', 'Yassin')
  await guest.join(b, 'B', code, 'Omar')
  const look = { a: async () => (await host.view(a, 'A')).room, b: async () => (await guest.view(b, 'B')).room }
  await until('both are here', async () => (await look.a()).peer && (await look.b()).peer)
  return { root, a, b, home, host, guest, look }
}
describe('sharing a project', { concurrency: 5 }, () => {
test('a friend with an empty folder gets the project in it, and can commit back', async t => {
  const { a, b, host, guest, look } = await apart(t, ({ a }) => {
    put('not committed\n', a, 'draft.txt')
    put('secret\n', a, 'private.txt')
  })
  const told = await host.shareProject(a, true)
  assert.deepEqual([told.name, told.branch, told.changed, told.secrets], ['shop', 'main', 1, []])
  await until('it is there', async () => (await look.b()).isSameProject && (await look.a()).isSameProject)
  assert.equal(await head(b), await head(a))
  assert.deepEqual(readdirSync(b).sort(), ['.git', '.gitignore', 'app.js'], 'only what was committed')
  assert.equal(await git(b, 'status', '--porcelain'), '')
  assert.equal(await git(b, 'remote'), '')
  assert.match(await notes(look.b), /The project shop is in this folder now/)
  await until('the giver is told', async () => /Omar has the project shop now/.test(await notes(look.a)))
  assert.match(host.sentLog().sent.map(l => l.text).join(), /start/)

  await agreed(guest, b, host, 'app.js', 'two\n')
  await until('it comes back', () => tip(a) === tip(b))
  assert.match(read(a, 'app.js'), /one\r?\ntwo/)
  assert.equal(read(a, 'draft.txt'), 'not committed\n')
  await until('it is said', async () => /Your copy has "a change" from Omar's side now/.test(await notes(look.a)))
  await until('nothing is left over', () => ['data-a', 'data-b'].every(d => !readdirSync(path.join(path.dirname(a), d, 'packs')).length))
})

test('a session that reached its folder through a link is not sent elsewhere', async t => {
  const { a, b, root, host, guest, look } = await apart(t)
  const link = path.join(root, 'link')
  symlinkSync(b, link, 'junction')
  await guest.move(link, 'B')
  await host.shareProject(a, true)
  await until('it is said', async () => /The project shop is in this folder now/.test((await guest.view(link, 'B')).room.feed.map(i => i.text).join()))
  assert.equal(await head(b), await head(a))
})

test('a folder with things in it is left alone', async t => {
  const { a, b, host, look } = await apart(t, ({ b }) => put('mine\n', b, 'notes.txt'))
  mkdirSync(path.join(b, 'shop'))
  await host.shareProject(a, true)
  await until('it is there', async () => (await look.b()).shared)
  await until('it is said', async () => /is in .*shop-2 now/.test(await notes(look.b)))
  assert.deepEqual(readdirSync(b).sort(), ['notes.txt', 'shop', 'shop-2'])
  assert.deepEqual(readdirSync(path.join(b, 'shop')), [])
  assert.equal(await head(path.join(b, 'shop-2')), await head(a))
})

test('inside another project it goes to a place of its own', async t => {
  const { a, b, home, host, guest, look } = await apart(t, async ({ b }) => {
    await git(b, 'init', '-q')
    put('x', b, 'other.txt')
  })
  await host.shareProject(a, true)
  await until('it is said', async () => /open that folder in Claude Code and type \/room here/.test(await notes(look.b)))
  const copy = path.join(home, 'duomorph', 'shop')
  assert.equal(await head(copy), await head(a))
  assert.equal((await look.b()).isSameProject, false)
  await guest.move(copy, 'B2')
  assert.equal((await guest.view(copy, 'B2')).room.isSameProject, true)
  assert.deepEqual(readdirSync(b).sort(), ['.git', 'other.txt'])
})

test('a folder without git becomes a project, without what is private', async t => {
  const { b, root, look, host } = await apart(t)
  const plain = path.join(root, 'plain')
  mkdirSync(path.join(plain, 'node_modules'), { recursive: true })
  for (const [name, text] of [['index.html', 'hi\n'], ['.env', 'KEY=1'], ['.env.example', 'KEY='], ['node_modules/x.js', 'x'], ['server.pem', 'x'], ['credentials.json', '{}']]) put(text, plain, name)
  await host.move(plain, 'A')
  // The button pressed twice.
  const [one, two] = await Promise.all([host.shareProject(plain, true), host.shareProject(plain, true)])
  assert.deepEqual([one.made + two.made, one.name, two.branch, one.changed], [4, 'plain', 'main', 0])
  assert.deepEqual((one.made ? one : two).secrets, ['credentials.json'], 'it goes along, and that is said')
  await until('it is there', async () => (await look.b()).isSameProject && existsSync(path.join(b, 'index.html')))
  assert.deepEqual(readdirSync(b).sort(), ['.env.example', '.git', '.gitignore', 'credentials.json', 'index.html'])
  await until('this side knows it', async () => (await host.view(plain, 'A')).room.isSameProject)
  assert.ok(existsSync(path.join(plain, '.env')) && existsSync(path.join(plain, 'node_modules/x.js')), 'nothing here is touched')
})

test('a folder that is no project is left as it was', async t => {
  const { root, home, host } = await apart(t)
  const tree = dir => readdirSync(dir, { recursive: true }).sort()
  const refuse = async (dir, why, files = {}) => {
    mkdirSync(dir, { recursive: true })
    for (const [name, text] of Object.entries(files)) put(text, dir, name)
    const before = tree(dir)
    await assert.rejects(host.shareProject(dir, true), why)
    assert.deepEqual(tree(dir), before)
  }
  await refuse(path.join(home, 'Desktop'), /whole Desktop folder/, { 'a.txt': 'x' })
  await refuse(path.join(home, 'OneDrive', 'Documents'), /whole Documents folder/, { 'a.txt': 'x' })
  await refuse(home, /whole home folder/)
  await refuse(root, /whole home folder/)
  await refuse(path.join(root, 'secrets'), /nothing here to share/, { '.env': 'x' })
  await refuse(path.join(root, 'own-ignore'), /nothing here to share/, { '.gitignore': '*.txt\n', 'a.txt': 'x' })
  await refuse(path.join(root, 'huge'), /too big/, { 'video.bin': Buffer.alloc(101 << 20) })
  await refuse(path.join(root, 'broken'), /git cannot open it/, { '.git': 'gitdir: nowhere', 'a.txt': 'x' })
  const outer = path.join(root, 'outer')
  mkdirSync(path.join(outer, 'inner'), { recursive: true })
  await git(path.join(outer, 'inner'), 'init', '-q')
  await refuse(outer, /another git project inside this folder, in inner/, { 'a.txt': 'x' })
})

test('both sessions see how far a project is, and when it is done', async t => {
  const { a, b, host, guest } = await apart(t, async ({ a }) => {
    put(randomBytes(9 << 20), a, 'big.bin')
    await git(a, 'add', '.')
    await git(a, 'commit', '-q', '-m', 'big')
  })
  // As the plugin asks: with the number of what it has, it hears only of changes.
  const watch = (room, ...place) => {
    const it = { rev: -1, percents: new Set(), moving: null }
    it.look = async () => {
      const got = await room.view(...place, it.rev)
      it.rev = got.rev
      if (got.room) it.moving = got.room.shared?.moving ?? null
      if (it.moving) it.percents.add(it.moving.percent)
    }
    return it
  }
  const [mine, theirs] = [watch(host, a, 'A'), watch(guest, b, 'B')]
  await host.shareProject(a, true)
  await until('it is there and neither shows it as moving', async () => {
    await Promise.all([mine.look(), theirs.look()])
    return existsSync(path.join(b, 'big.bin')) && !mine.moving && !theirs.moving
  })
  await new Promise(r => setTimeout(r, 300))
  await Promise.all([mine.look(), theirs.look()])
  assert.deepEqual([mine.moving, theirs.moving], [null, null])
  for (const { percents } of [mine, theirs]) {
    assert.ok(percents.size > 2, `${[...percents]}`)
    assert.deepEqual([...percents], [...percents].sort((x, y) => x - y))
  }
})

test('a big project survives a lost connection and a pause', async t => {
  const big = randomBytes(9 << 20)
  const { a, b, host, look } = await apart(t, async ({ a }) => {
    put(big, a, 'big.bin')
    await git(a, 'add', '.')
    await git(a, 'commit', '-q', '-m', 'big')
  })
  await host.shareProject(a, true)
  const percent = async () => (await look.b()).shared?.moving?.percent ?? 0
  await until('it began', async () => await percent() > 5)
  host.stop()
  host.start()
  host.setting('sharing', false)
  await until('they are connected again', async () => (await look.b()).trouble === null && (await look.a()).trouble === null)
  // What was sent before the pause still arrives.
  let at = -1
  await until('nothing moves during a pause', async () => {
    const before = at
    await new Promise(r => setTimeout(r, 300))
    return (at = await percent()) === before
  })
  assert.ok(at > 0 && at < 100, `${at}`)
  // One more commit while the first pack is still on its way.
  put('two\n', a, 'late.txt')
  await git(a, 'add', '.')
  await git(a, 'commit', '-q', '-m', 'late')
  host.setting('sharing', true)
  await host.shareProject(a, true)
  await until('it is there', async () => (await look.b()).isSameProject && existsSync(path.join(b, 'late.txt')))
  assert.ok(readFileSync(path.join(b, 'big.bin')).equals(big))
})

test('a side with limits is asked first, and one that turned it off gets nothing', async t => {
  const { a, b, host, guest, look } = await apart(t)
  guest.safe(true)
  await host.shareProject(a, true)
  await until('it is asked', async () => /wants to send you a copy of the project shop .*\/room allow/.test(await notes(look.b)))
  await until('the giver knows', async () => /Omar has to type \/room allow/.test(await notes(look.a)))
  assert.deepEqual(readdirSync(b), [])
  assert.equal(guest.allow(), 1)
  await until('it is there', async () => existsSync(path.join(b, 'shop', 'app.js')))
  assert.ok(!existsSync(path.join(b, '.git')), 'not in the folder of the open session')

  await guest.shareProject(b, false)
  await host.shareProject(a, true)
  await until('the giver is told', async () => /Omar has turned sharing off/.test(await notes(look.a)))
  assert.equal((await look.a()).shared, null)
})

test('what cannot be shared is refused with a reason', async t => {
  const { a, b, root, home, host, look } = await apart(t)
  await assert.rejects(host.shareProject(b, true), /folder is empty/)
  await git(b, 'init', '-q')
  await assert.rejects(host.shareProject(b, true), /Nothing is committed/)
  const homely = new Share(path.join(root, 'data-c'), { file: {} }, a)
  await assert.rejects(homely.begin(a), /whole home folder/)
  assert.equal((await look.a()).shared, null)
  put('KEY=1', a, '.env')
  put('KEY=', a, '.env.example')
  await git(a, 'add', '-f', '.env', '.env.example')
  await git(a, 'commit', '-q', '-m', 'oops')
  assert.deepEqual((await host.shareProject(a, true)).secrets, ['.env'])
})
})

test('nothing the other side says can leave the folder or fill the disk', async t => {
  for (const [name, safe] of [['../../x', 'x'], ['C:\\Windows', 'C--Windows'], ['.git', 'git'], ['nul', 'project-nul'], ['..', 'project-copy'], ['a/b. ', 'a-b'], ['Büro 2', 'Büro 2']]) {
    assert.equal(folderName(name), safe)
  }
  const root = mkdtempSync(path.join(tmpdir(), 'share-bad-'))
  t.after(() => clear(root))
  const cwd = path.join(root, 'here')
  mkdirSync(cwd)
  const said = []
  const posted = []
  const share = new Share(path.join(root, 'data'), {
    file: { cwd, repo: null, guard: false, sharing: true, approvedCommits: [], role: 'guest', name: 'Omar' }, friend: 'Yassin', isLinked: true, isBusy: false,
    post: (type, payload) => posted.push([type, payload]), note: text => said.push(text), log() {}, save() {}, moved() {}, whenAllowed: (_, run) => (run(), true), look: async () => {}, combine() {},
  }, root)
  const data = randomBytes(1000)
  const offer = { id: 'p', name: 'x', branch: 'main', head: 'a'.repeat(40), ids: [], size: data.length, hash: createHash('sha256').update(data).digest('hex'), isPart: false }
  const after = async change => {
    posted.length = said.length = 0
    share.offered({ ...offer, ...change })
    await until('an answer', () => posted.length)
    return posted[0]
  }
  assert.equal((await after({ size: 200 << 20 }))[1].status, 'no')
  assert.match(said[0], /too big/)
  assert.equal((await after({ branch: '../../config' }))[1].status, 'no')
  assert.equal((await after({ head: `--upload-pack=x${'a'.repeat(30)}` }))[1].status, 'no')
  for (const [bytes, why] of [[Buffer.from(data).fill(0), /intact/], [data.subarray(1), /intact/], [data, /./]]) {
    assert.equal((await after({}))[0], 'pack.want')
    share.got({ id: 'p', at: 500, data: 'AAAA' })
    share.got({ id: 'p', at: 0, data: bytes.toString('base64') })
    await until('it is refused', () => posted.at(-1)[1].status === 'no')
    await until('it is said', () => said.length === 2)
    assert.match(said[1], why)
  }
  assert.deepEqual(readdirSync(cwd), [], 'nothing is left of it')
  assert.deepEqual(readdirSync(path.join(root, 'data', 'packs')), [])
})
