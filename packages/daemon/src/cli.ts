#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { apiFile, callApi, serveApi, type ApiInfo } from './api.js'
import { dataDir, NAME, readJson, VERSION } from './config.js'
import { localAddresses } from './link.js'
import { Room } from './room.js'

const HOUR = 3600_000
const OPEN_NOTE = 'The room is open: your friend and their Claude can use your Claude for anything it can do here. Type /room safe on in Claude Code to limit that.'
const HELP = `${NAME} ${VERSION}: a room for two people and their Claudes, on your own computers.

  ${NAME} create [your name]        open a room for this repository and print an invite code
  ${NAME} join <code> [your name]   join a friend's room for this repository
  ${NAME} status                    who is here, what is claimed, what is shared
  ${NAME} doctor                    check that this computer is ready
  ${NAME} leave                     leave the room
  ${NAME} stop                      stop the background program (the room is kept)`

async function running(dir: string): Promise<ApiInfo | null> {
  const info = readJson<ApiInfo>(apiFile(dir))
  if (!info) return null
  try {
    await callApi(info, 'view', { cwd: process.cwd() }, 3000)
    return info
  } catch {
    return null
  }
}

const isOlder = (a: string, b: string) => {
  const [x, y] = [a, b].map(v => v.split('.').map(Number)) as [number[], number[]]
  const i = x.findIndex((n, at) => n !== y[at])
  return i >= 0 && x[i]! < y[i]!
}

/** Starts the background program from this very file when it is not running. Nothing is ever downloaded. */
async function up(dir: string): Promise<ApiInfo> {
  const found = await running(dir)
  if (found?.version === VERSION) return found
  if (found) {
    // Only ever replaced by a newer one, so that two sessions cannot keep swapping it.
    if (!isOlder(found.version, VERSION)) {
      throw new Error(`A newer ${NAME} (${found.version}) is running, and this is ${VERSION}. Update the plugin and restart Claude Code.`)
    }
    await callApi(found, 'stop')
    for (let i = 0; i < 50 && await running(dir); i++) await new Promise(resolve => setTimeout(resolve, 100))
  }
  // Not from the repository: Windows would keep that folder locked for as long as this runs.
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'run'], {
    cwd: homedir(), env: { ...process.env, ROOM_DATA_DIR: dir }, detached: true, stdio: 'ignore', windowsHide: true,
  })
  child.unref()
  for (let i = 0; i < 80; i++) {
    await new Promise(resolve => setTimeout(resolve, 100))
    const info = await running(dir)
    if (info) return info
  }
  throw new Error('The background program did not start. Run doctor.')
}

async function run(dir: string) {
  // shortcut: two starts in the same instant could both run, use an OS lock if that is ever seen
  if (await running(dir)) return
  const room = new Room(dir)
  const quit = () => {
    room.stop()
    process.exit(0)
  }
  const api = await serveApi(room, dir, quit)
  await room.start()
  // With a room open it stays up for a friend; with none it is not needed.
  setInterval(() => {
    const idle = Date.now() - api.lastUsed()
    if (idle > (existsSync(path.join(dir, 'room.json')) ? 12 * HOUR : HOUR / 6)) quit()
  }, 60_000)
}

const gitName = () => {
  try {
    return execFileSync('git', ['config', 'user.name'], { windowsHide: true }).toString().trim()
  } catch {
    return ''
  }
}

async function doctor(dir: string) {
  const lines: [boolean, string][] = []
  const [major, minor] = process.versions.node.split('.').map(Number) as [number, number]
  lines.push([major > 22 || (major === 22 && minor >= 14), `Node ${process.versions.node} (needs 22.14 or newer)`])
  try {
    lines.push([true, execFileSync('git', ['--version'], { windowsHide: true }).toString().trim()])
  } catch {
    lines.push([false, 'git was not found'])
  }
  const addresses = localAddresses()
  lines.push([addresses.length > 0, addresses.length ? `Addresses a friend could use: ${addresses.join(', ')}` : 'No Wi-Fi or Tailscale address found'])
  lines.push([true, addresses.some(a => a.startsWith('100.')) ? 'Tailscale address found: works between homes' : 'No Tailscale address: only works on the same network'])
  const info = await running(dir)
  lines.push([true, info ? `Background program running, version ${info.version}` : 'Background program not running (it starts when needed)'])
  lines.push([true, `Data folder: ${dir}`])
  for (const [ok, line] of lines) console.log(`${ok ? 'ok ' : 'NO '} ${line}`)
  if (process.platform === 'win32') console.log('    If a friend cannot join, allow Node.js on private networks in Windows Firewall.')
  if (lines.some(([ok]) => !ok)) process.exitCode = 1
}

async function status(info: ApiInfo) {
  const { room } = await callApi(info, 'view', { cwd: process.cwd() })
  if (!room) return console.log('No room is open.')
  console.log(`Room for ${room.repo}, you are ${room.name} (${room.role})`)
  console.log(room.peer ? `${room.peer.name}: ${room.peer.online ? 'online' : 'offline'}, key ${room.peer.fingerprint}` : 'Waiting for your friend to join')
  console.log(`Sharing your session: ${room.sharing ? room.paused ? 'paused' : 'on' : 'off'}`)
  for (const c of room.claims) console.log(`claimed by ${c.mine ? 'you' : room.peer?.name}: ${c.path} (${c.minutesLeft} min left)`)
}

async function main() {
  const [command = 'help', ...rest] = process.argv.slice(2)
  const dir = path.resolve(dataDir())
  const cwd = process.cwd()
  switch (command) {
    case 'run': return run(dir)
    // Used by the plugin. Starts nothing when there is no room and none is asked for.
    case 'up': {
      const roomFile = path.join(dir, 'room.json')
      const info = rest[0] === '--if-room' && !existsSync(roomFile) ? null : await up(dir)
      return console.log(JSON.stringify({ roomFile, version: VERSION, info }))
    }
    case 'create': {
      const { invite } = await callApi(await up(dir), 'create', { cwd, name: rest.join(' ') || gitName() || 'Host' })
      return console.log(`Send this code to your friend privately. It works once, for 24 hours:\n\n${invite}\n\n${OPEN_NOTE}`)
    }
    case 'join': {
      if (!rest[0]) throw new Error('Paste the invite code after "join".')
      const joined = await callApi(await up(dir), 'join', { cwd, code: rest[0], name: rest.slice(1).join(' ') || gitName() || 'Guest' }, 90_000)
      return console.log(`Joined ${joined.peer}'s room. Their key is ${joined.fingerprint}.\n\n${OPEN_NOTE}`)
    }
    case 'status': return existsSync(path.join(dir, 'room.json')) ? status(await up(dir)) : console.log('No room is open.')
    case 'doctor': return doctor(dir)
    case 'leave':
      await callApi(await up(dir), 'leave')
      return console.log('You left the room.')
    case 'stop': {
      const info = await running(dir)
      if (info) await callApi(info, 'stop')
      return console.log(info ? 'Stopped.' : 'It was not running.')
    }
    default:
      console.log(HELP)
      if (!['help', '--help', '-h'].includes(command)) process.exitCode = 1
  }
}

main().catch(error => {
  console.error((error as Error).message)
  process.exit(1)
})
