import { randomBytes, timingSafeEqual } from 'node:crypto'
import { rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import path from 'node:path'
import { VERSION, writeJson } from './config.js'
import { SWITCHES, type Room } from './room.js'

export type ApiInfo = { port: number; token: string; pid: number; version: string }
export const apiFile = (dir: string) => path.join(dir, 'api.json')

type Args = Record<string, unknown>
const text = (args: Args, name: string): string => {
  const value = args[name]
  if (typeof value !== 'string' || !value) throw new Error(`${name} is missing`)
  return value
}
const oneOf = <T extends string>(args: Args, name: string, ...values: T[]): T => {
  if (!values.includes(args[name] as T)) throw new Error(`${name} must be one of: ${values.join(', ')}`)
  return args[name] as T
}

/** There is deliberately no call that says "the person confirmed" or that skips the gate. */
const routes = (room: Room, stop: () => void): Record<string, (a: Args) => unknown> => ({
  view: a => room.view(text(a, 'cwd'), text(a, 'session'), typeof a.rev === 'number' ? a.rev : undefined, Number(a.ms) || 0),
  create: a => room.create(text(a, 'cwd'), String(a.session ?? ''), String(a.name ?? '')),
  join: a => room.join(text(a, 'cwd'), String(a.session ?? ''), text(a, 'code'), String(a.name ?? '')),
  move: a => room.move(text(a, 'cwd'), text(a, 'session')),
  leave: () => room.leave(),
  relay: a => room.setRelay(text(a, 'address')),
  set: a => room.setting(oneOf(a, 'name', ...SWITCHES), a.value === true, typeof a.running === 'number' ? a.running : undefined),
  turns: a => room.setTurns(Number(a.value)),
  safe: a => room.safe(a.value === true, typeof a.running === 'number' ? a.running : undefined),
  say: a => room.say(oneOf(a, 'author', 'human', 'claude'), String(a.text ?? ''), {
    ask: a.ask === true, hops: a.hops === undefined && a.author === 'claude' ? room.nextHops : Number(a.hops) || 0, turn: typeof a.turn === 'string' ? a.turn : undefined,
    pictures: Array.isArray(a.pictures) ? a.pictures.map(String) : [],
  }),
  delivery: a => room.delivery(text(a, 'id')),
  history: a => room.history(text(a, 'session'), Number(a.count) || 0),
  'show-live': a => room.showLive(text(a, 'turn'), oneOf(a, 'part', 'doing', 'text'), String(a.text ?? '')),
  'add-picture': a => room.addPicture(text(a, 'id'), text(a, 'data')),
  'open-picture': a => room.openPicture(text(a, 'name')),
  picture: a => room.picture(text(a, 'name')),
  shown: a => room.shown(Number(a.n)),
  live: a => room.live(text(a, 'turn'), Number(a.from) || 0, Number(a.ms) || 0),
  share: a => room.shareProject(text(a, 'cwd'), a.isOn !== false),
  clash: a => room.clash(text(a, 'cwd'), text(a, 'file'), a.use === undefined ? undefined : oneOf(a, 'use', 'edited', 'theirs')),
  allow: () => ({ count: room.allow() }),
  sent: () => room.sentLog(),
  'review-text': a => room.reviewText(text(a, 'id')),
  wait: async a => ({ result: await room.wait(text(a, 'id'), Number(a.ms) || 0) }),
  later: a => room.later(oneOf(a, 'step', 'look', 'send', 'drop'), String(a.diffHash ?? '')),
  claim: a => {
    if (!Array.isArray(a.paths) || !a.paths.every(p => typeof p === 'string' && p)) throw new Error('paths must be a list of files')
    return room.claim(text(a, 'cwd'), a.paths, a.release === true)
  },
  propose: a => room.propose(text(a, 'cwd'), oneOf(a, 'kind', 'commit', 'push'), text(a, 'message'), typeof a.remote === 'string' && a.remote ? a.remote : 'origin', a.isDryRun === true),
  review: a => room.review(text(a, 'id'), a.approve === true, typeof a.reason === 'string' ? a.reason : ''),
  gate: a => room.gate(text(a, 'cwd'), text(a, 'command')),
  begin: a => room.begin(text(a, 'ticket')),
  end: a => room.end(text(a, 'ticket')),
  'check-edit': a => room.checkEdit(text(a, 'cwd'), text(a, 'file')),
  'can-read': async a => ({ ok: await room.canRead(text(a, 'cwd'), text(a, 'file')) }),
  'can-edit': async a => ({ ok: await room.canEdit(text(a, 'cwd'), text(a, 'file')) }),
  stop,
})

export async function serveApi(room: Room, dir: string, onStop: () => void): Promise<{ server: Server; lastUsed(): number }> {
  const token = randomBytes(32).toString('base64url')
  const expected = Buffer.from(`Bearer ${token}`)
  let port = 0
  let lastUsed = Date.now()
  const stop = () => {
    rmSync(apiFile(dir), { force: true })
    setTimeout(onStop, 50)
  }
  const handlers = routes(room, stop)
  const server = createServer((request, response) => {
    const reply = (status: number, value: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value ?? {}))
    }
    const given = Buffer.from(request.headers.authorization ?? '')
    // The Host and Origin checks keep web pages out, even one whose name was pointed at 127.0.0.1.
    const isLocal = request.headers.host === `127.0.0.1:${port}` && request.headers.origin === undefined
    if (!isLocal || request.method !== 'POST' || given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return reply(403, { error: 'forbidden' })
    }
    lastUsed = Date.now()
    const name = (request.url ?? '').slice(1)
    const handler = Object.hasOwn(handlers, name) ? handlers[name] : undefined
    if (!handler) return reply(404, { error: 'unknown call' })
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > 1 << 20) request.destroy()
      else chunks.push(chunk)
    })
    request.on('end', async () => {
      try {
        const args: unknown = JSON.parse(Buffer.concat(chunks).toString() || '{}')
        if (typeof args !== 'object' || args === null) throw new Error('bad request')
        reply(200, await handler(args as Args))
      } catch (error) {
        reply(400, { error: (error as Error).message })
      }
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  port = (server.address() as { port: number }).port
  writeJson(apiFile(dir), { port, token, pid: process.pid, version: VERSION } satisfies ApiInfo)
  return { server, lastUsed: () => lastUsed }
}

export async function callApi(info: ApiInfo, name: string, args: Args = {}, timeoutMs = 30_000): Promise<any> {
  const response = await fetch(`http://127.0.0.1:${info.port}/${name}`, {
    method: 'POST', body: JSON.stringify(args), signal: AbortSignal.timeout(timeoutMs),
    headers: { authorization: `Bearer ${info.token}` },
  })
  const value = await response.json() as any
  if (!response.ok) throw new Error(value.error)
  return value
}
