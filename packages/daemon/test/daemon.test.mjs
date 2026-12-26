import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

// The file the plugin ships, not the one tsc wrote.
const daemon = fileURLToPath(new URL('../../../plugin/daemon/daemon.mjs', import.meta.url))

test('the shipped daemon starts, guards its local door, joins by code and stops', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'daemon-'))
  const env = who => ({ ...process.env, ROOM_LISTEN_HOST: '127.0.0.1', ROOM_DATA_DIR: path.join(root, who) })
  const cli = (who, ...args) => {
    const r = spawnSync(process.execPath, [daemon, ...args], { cwd: path.join(root, 'repo'), env: env(who), encoding: 'utf8', timeout: 30_000 })
    return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() }
  }
  execFileSync('git', ['init', '-q', path.join(root, 'repo')])
  t.after(() => {
    cli('a', 'stop')
    cli('b', 'stop')
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  assert.equal(JSON.parse(cli('a', 'up', '--if-room').out).info, null)
  assert.equal(existsSync(path.join(root, 'a')), false, 'nothing starts or is written before a room exists')

  const created = cli('a', 'create', 'Yassin')
  const code = /room1_\S+/.exec(created.out)?.[0]
  assert.ok(code, created.err)
  const joined = cli('b', 'join', code, 'Omar')
  assert.match(joined.out, /Joined Yassin's room/, joined.err)
  assert.match(cli('a', 'status').out, /Omar: online/)

  const { info } = JSON.parse(cli('a', 'up', '--if-room').out)
  const knock = headers => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: info.port, path: '/view', method: 'POST', headers }, s => (s.resume(), resolve(s.statusCode)))
    r.on('error', reject)
    r.end(JSON.stringify({ cwd: root }))
  })
  const authorization = `Bearer ${info.token}`
  assert.equal(await knock({ authorization }), 200)
  assert.equal(await knock({}), 403)
  assert.equal(await knock({ authorization: authorization.replace(/.$/, c => c === 'A' ? 'B' : 'A') }), 403)
  assert.equal(await knock({ authorization, origin: 'https://example.com' }), 403)
  assert.equal(await knock({ authorization, host: 'evil.example' }), 403)

  renameSync(path.join(root, 'repo'), path.join(root, 'moved')) // fails on Windows if the daemon runs inside it
  renameSync(path.join(root, 'moved'), path.join(root, 'repo'))

  const pretend = version => {
    const file = path.join(root, 'a', 'api.json')
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), version }))
  }
  pretend('99.0.0')
  assert.match(cli('a', 'up').err, /newer/, 'a newer daemon is left alone')
  pretend('0.0.9')
  const updated = JSON.parse(cli('a', 'up').out).info
  assert.notEqual(updated.pid, info.pid, 'an older daemon is replaced')

  assert.equal(cli('a', 'stop').out, 'Stopped.')
  assert.match(cli('a', 'status').out, /Room for/, 'the room survives a restart')
  assert.equal(cli('a', 'leave').out, 'You left the room.')
  assert.equal(cli('a', 'status').out, 'No room is open.')
})
