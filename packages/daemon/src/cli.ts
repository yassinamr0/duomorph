#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AGENT, say, watch } from './agent.js'
import { apiFile, callApi, serveApi, type ApiInfo } from './api.js'
import { dataDir, isOlder, logFile, logProblem, NAME, problems, readJson, VERSION } from './config.js'
import { needGit } from './git.js'
import { isRelay } from './link.js'
import { lock } from './lock.js'
import { relayFor, Room } from './room.js'

const HOUR = 3600_000
const OPEN_NOTE = 'The room is open: your friend and their Claude can use your Claude for anything it can do here. Type /room safe on in Claude Code to limit that.'
const HELP = `${NAME} ${VERSION}: a room for two people and their Claudes. In Claude Code, use /room instead.

  ${NAME} create [your name]        open a room and print its code
  ${NAME} join <code> [your name]   join a friend's room
  ${NAME} status                    who is here
  ${NAME} relay <address>           use this relay for the rooms you create
  ${NAME} doctor                    check that this computer is ready
  ${NAME} leave                     leave the room
  ${NAME} stop                      stop the background program (the room is kept)

For an agent that is not Claude Code, see docs/agents.md:
  ${NAME} watch                     print everything that happens in the room, one JSON line each
  ${NAME} say <words>               say something, and tell whether it has arrived (- reads the words from the input)
  ${NAME} review <id> approve|reject <why>
  ${NAME} history [how many]        what was said, the newest last`

async function running(dir: string): Promise<ApiInfo | null> {
  const info = readJson<ApiInfo>(apiFile(dir))
  if (!info) return null
  try {
    await callApi(info, 'view', { cwd: process.cwd(), session: 'cli' }, 3000)
    return info
  } catch {
    return null
  }
}

const isNodeNew = () => parseInt(process.versions.node) >= 18

/** Starts the background program from this very file when it is not running. Nothing is ever downloaded. */
async function up(dir: string): Promise<ApiInfo> {
  if (!isNodeNew()) throw new Error(`DuoMorph needs Node.js 18 or newer, and this computer has ${process.versions.node}. Get the new one from nodejs.org, install it, then close Claude Code and open it again.`)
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
  const why = problems(dir, 1)[0]
  throw new Error(`The background program did not start.${why ? ` The last problem it noted: ${why}` : ''}`)
}

async function run(dir: string) {
  const place = await lock(dir, async () => await running(dir) !== null)
  if (!place) return
  // One from before 0.6 takes no place.
  if (await running(dir)) return place.release()
  const room = new Room(dir)
  const quit = (code = 0) => {
    room.stop()
    place.release()
    process.exit(code)
  }
  // Nobody sees what this program prints. The plugin starts it again when it is needed, and what was not shown yet is on disk.
  process.on('uncaughtException', error => {
    logProblem(dir, 'the background program ended', error)
    quit(1)
  })
  // The computer is turned off.
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => quit())
  process.on('unhandledRejection', error => logProblem(dir, 'something did not work', error))
  const api = await serveApi(room, dir, quit)
  room.start()
  // With a room open it stays up for a friend; with none it is not needed.
  setInterval(() => {
    const idle = Date.now() - api.lastUsed()
    if (!place.isMine() || idle > (existsSync(path.join(dir, 'room.json')) ? 12 * HOUR : HOUR / 6)) quit()
  }, 60_000)
}

const myName = (words: string[]) => {
  if (words.length) return words.join(' ')
  try {
    return execFileSync('git', ['config', 'user.name'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || userInfo().username
  } catch {
    return userInfo().username
  }
}

async function doctor(dir: string) {
  const lines: [boolean, string][] = []
  lines.push([isNodeNew(), `Node ${process.versions.node} (needs 18 or newer)`])
  try {
    lines.push([true, await needGit(homedir())])
  } catch (error) {
    const { message } = error as Error
    const isMissing = message.startsWith('Git is not installed')
    lines.push([isMissing, isMissing ? 'git was not found: rooms work, but not sharing, claims and reviews' : message])
  }
  const relay = relayFor(dir)
  const isThere = relay === '' || await isRelay(relay)
  lines.push([isThere, !relay ? 'No relay is set, so this computer can join rooms but not create them' : `Relay ${relay} ${isThere ? 'answers' : 'does not answer'}`])
  const info = await running(dir)
  lines.push([true, info ? `Background program running, version ${info.version}` : 'Background program not running (it starts when needed)'])
  lines.push([true, `Data folder: ${dir}`])
  const last = problems(dir, 5)
  lines.push([true, last.length ? `Last problems, from ${logFile(dir)}:\n   ${last.join('\n   ')}` : 'No problems were noted'])
  for (const [ok, line] of lines) console.log(`${ok ? 'ok ' : 'NO '} ${line}`)
  if (lines.some(([ok]) => !ok)) process.exitCode = 1
}

async function status(info: ApiInfo) {
  const { room } = await callApi(info, 'view', { cwd: process.cwd(), session: 'cli' })
  if (!room) return console.log('No room is open.')
  console.log(`You are ${room.name}.${room.isClosed ? ' This room is closed.' : ''}`)
  console.log(room.peer ? `${room.peer.name}: ${!room.peer.isOnline ? 'offline' : room.peer.isAway ? 'online, without a session' : 'online'}, key ${room.peer.fingerprint}` : 'Waiting for your friend to join')
  if (!room.sharing) console.log('Paused: nothing is sent.')
  if (room.unsent) console.log(`Not arrived yet: ${room.unsent}`)
  if (room.held) console.log(`Waiting for your /room allow: ${room.held}`)
  if (room.shared) console.log(`Shared project: ${room.shared.name}, branch ${room.shared.branch}${room.shared.folder ? `, in ${room.shared.folder}` : ''}${room.shared.waiting ? `. ${room.shared.waiting}` : ''}`)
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
      const { code } = await callApi(await up(dir), 'create', { cwd, name: myName(rest) })
      return console.log(`Send this to your friend privately. It works once, for 24 hours:\n\n/room join ${code}\n\n${OPEN_NOTE}\n\nType /room here in Claude Code to bring the room there.`)
    }
    case 'join': {
      if (!rest[0]) throw new Error('Paste the code after "join".')
      const joined = await callApi(await up(dir), 'join', { cwd, code: rest[0], name: myName(rest.slice(1)) })
      return console.log(`${joined.peer ? `Joined ${joined.peer}'s room.` : 'Joined. Your friend is not there yet: it connects by itself when they are.'}\n\n${OPEN_NOTE}\n\nType /room here in Claude Code to bring the room there.`)
    }
    case 'status': return existsSync(path.join(dir, 'room.json')) ? status(await up(dir)) : console.log('No room is open.')
    case 'watch': return watch(() => up(dir))
    case 'say': {
      const words = rest[0] === '-' ? readFileSync(0, 'utf8') : rest.join(' ')
      return console.log(JSON.stringify(await say(await up(dir), words)))
    }
    case 'review': {
      const [id, verdict, ...why] = rest
      if (!id || !['approve', 'reject'].includes(verdict ?? '') || !why.length) throw new Error('Say which one, "approve" or "reject", and why.')
      await callApi(await up(dir), 'review', { id, approve: verdict === 'approve', reason: why.join(' ') })
      return console.log('Your review was sent.')
    }
    case 'history': {
      const { lines } = await callApi(await up(dir), 'history', { session: AGENT, count: Number(rest[0]) || 50 })
      for (const line of lines) console.log(JSON.stringify(line))
      return
    }
    case 'relay':
      await callApi(await up(dir), 'relay', { address: rest[0] ?? '' })
      return console.log('Rooms you create now use this relay.')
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
  if (process.argv[2] === 'run') logProblem(path.resolve(dataDir()), 'the background program did not start', error)
  // Leaving at once while a web request is still closing crashes Node on Windows. Only the background program has something open that would keep it alive.
  if (process.argv[2] === 'run') process.exit(1)
  process.exitCode = 1
})
