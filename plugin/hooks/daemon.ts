import type { EngineInterface } from 'claude-code'
import { DAEMON_SHA256, DAEMON_VERSION } from './pin'

type Json = Record<string, unknown>
let api: { port: number; token: string } | null = null
let roomFile: string | null = null
let isVerified = false

const needsNode = (why: string) => new Error(`DuoMorph needs Node.js 18 or newer, and it could not be started on this computer (${why}). Get it from nodejs.org, install it, then close Claude Code and open it again.`)

/** The daemon file this plugin ships with, after checking it is that exact file. */
async function daemonFile($: EngineInterface): Promise<string> {
  const file = `${$.plugin.root}/daemon/daemon.mjs`
  if (!isVerified) {
    const { base64 } = await $.fs.read(file, { as: 'bytes' })
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0))
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    if ([...hash].map(b => b.toString(16).padStart(2, '0')).join('') !== DAEMON_SHA256) {
      throw new Error('The daemon file is not the one this plugin was released with. Reinstall the plugin.')
    }
    isVerified = true
  }
  return file
}

/** Starts it. False when no room needs it. */
async function start($: EngineInterface, isRoomNeeded: boolean): Promise<boolean> {
  const file = await daemonFile($)
  // It cannot be started at all where there is no Node.js.
  const ran = await $.process.run(['node', file, 'up', ...(isRoomNeeded ? ['--if-room'] : [])]).catch(error => { throw needsNode(error instanceof Error ? error.message : String(error)) })
  // A very old one cannot even read the file.
  if (/^SyntaxError|ERR_UNKNOWN_BUILTIN_MODULE/m.test(ran.stderr) && ran.exitCode !== 0) throw needsNode('it is too old')
  if (ran.exitCode !== 0) throw new Error(ran.stderr.trim() || 'The daemon did not start.')
  const up = JSON.parse(ran.stdout)
  if (up.version !== DAEMON_VERSION) throw new Error('The daemon has the wrong version. Reinstall the plugin.')
  roomFile = up.roomFile
  api = up.info
  return api !== null
}

/** Whether this computer has a room open, without starting anything when it does not. */
export async function hasRoom($: EngineInterface): Promise<boolean> {
  if (roomFile === null) return start($, true)
  return $.fs.exists(roomFile)
}

/** Whether this computer is ready, and what went wrong lately. It works without the background program. */
export async function doctor($: EngineInterface): Promise<string> {
  const ran = await $.process.run(['node', await daemonFile($), 'doctor']).catch(error => { throw needsNode(error instanceof Error ? error.message : String(error)) })
  return [ran.stdout.trim(), ran.stderr.trim()].filter(Boolean).join('\n')
}

async function post($: EngineInterface, name: string, args: Json) {
  return $.http.fetch(`http://127.0.0.1:${api!.port}/${name}`, {
    method: 'POST', body: JSON.stringify(args), headers: { authorization: `Bearer ${api!.token}` },
  })
}

export async function call($: EngineInterface, name: string, args: Json = {}): Promise<any> {
  if (!api) await start($, false)
  let response
  try {
    response = await post($, name, args)
    if (response.status === 403) throw new Error('the daemon was restarted')
  } catch (error) {
    const before = api!
    api = null
    await start($, false)
    // The same daemon is still there, so it was only slow: asking again could do the thing twice.
    if (before.port === api!.port && before.token === api!.token) throw error
    response = await post($, name, args)
  }
  const value = JSON.parse(response.text || '{}')
  if (!response.ok) throw new Error(value.error ?? 'The daemon refused.')
  return value
}
