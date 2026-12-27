import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'

// In a process of its own, as the commands below are waited for.
const relay = spawn(process.execPath, [fileURLToPath(new URL('../../../relay/server.mjs', import.meta.url)), '0'], { stdio: ['ignore', 'pipe', 'inherit'] })
after(() => relay.kill())
const relayPort = /port (\d+)/.exec(await new Promise(resolve => relay.stdout.once('data', d => resolve(String(d)))))[1]

// The file the plugin ships, not the one tsc wrote.
const daemon = fileURLToPath(new URL('../../../plugin/daemon/daemon.mjs', import.meta.url))

test('the shipped daemon starts, guards its local door, joins by code and stops', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'daemon-'))
  const env = who => ({ ...process.env, ROOM_RELAY: `127.0.0.1:${relayPort}`, ROOM_DATA_DIR: path.join(root, who) })
  const cli = (who, ...args) => new Promise(resolve => {
    execFile(process.execPath, [daemon, ...args], { cwd: path.join(root, 'folder'), env: env(who), timeout: 30_000 },
      (error, stdout, stderr) => resolve({ code: error ? 1 : 0, out: stdout.trim(), err: stderr.trim() }))
  })
  mkdirSync(path.join(root, 'folder'))
  t.after(async () => {
    await Promise.all([cli('a', 'stop'), cli('b', 'stop')])
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  assert.equal(JSON.parse((await cli('a', 'up', '--if-room')).out).info, null)
  assert.equal(existsSync(path.join(root, 'a')), false, 'nothing starts or is written before a room exists')

  const created = (await cli('a', 'create', 'Yassin'))
  const code = /duo-\S+/.exec(created.out)?.[0]
  assert.ok(code, created.err)
  const joined = (await cli('b', 'join', code, 'Omar'))
  assert.match(joined.out, /Joined Yassin's room/, joined.err)
  assert.match((await cli('a', 'status')).out, /Omar: online/)

  const { info } = JSON.parse((await cli('a', 'up', '--if-room')).out)
  const knock = headers => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: info.port, path: '/view', method: 'POST', headers }, s => (s.resume(), resolve(s.statusCode)))
    r.on('error', reject)
    r.end(JSON.stringify({ cwd: root, session: 'x' }))
  })
  const authorization = `Bearer ${info.token}`
  assert.equal(await knock({ authorization }), 200)
  assert.equal(await knock({}), 403)
  assert.equal(await knock({ authorization: authorization.replace(/.$/, c => c === 'A' ? 'B' : 'A') }), 403)
  assert.equal(await knock({ authorization, origin: 'https://example.com' }), 403)
  assert.equal(await knock({ authorization, host: 'evil.example' }), 403)

  renameSync(path.join(root, 'folder'), path.join(root, 'moved')) // fails on Windows if the daemon runs inside it
  renameSync(path.join(root, 'moved'), path.join(root, 'folder'))

  const pretend = version => {
    const file = path.join(root, 'a', 'api.json')
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), version }))
  }
  pretend('99.0.0')
  assert.match((await cli('a', 'up')).err, /newer/, 'a newer daemon is left alone')
  pretend('0.0.9')
  const updated = JSON.parse((await cli('a', 'up')).out).info
  assert.notEqual(updated.pid, info.pid, 'an older daemon is replaced')

  assert.equal((await cli('a', 'stop')).out, 'Stopped.')
  assert.match((await cli('a', 'status')).out, /You are Yassin/, 'the room survives a restart')
  assert.equal((await cli('a', 'leave')).out, 'You left the room.')
  assert.equal((await cli('a', 'status')).out, 'No room is open.')
})
