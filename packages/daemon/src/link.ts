import { connect, createServer, type Server, type Socket } from 'node:net'
import { networkInterfaces } from 'node:os'
import {
  createMessage, guestAuth, guestHello, hostHello, hostVerify, readMessage,
  type Channel, type Identity, type Message, type MessageType, type Payloads,
} from '@yassinamr0/duomorph-protocol'

const MAX_FRAME = 1 << 20
const HANDSHAKE_MS = 5000
const CONNECT_MS = 4000
const PING_MS = 10_000

/** Same Wi-Fi, Tailscale (100.64/10) and this computer. Never the open internet. */
export function isPrivateAddress(address: string): boolean {
  const [a, b] = address.replace(/^::ffff:/, '').split('.').map(Number) as [number, number]
  return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)
}

export function localAddresses(): string[] {
  const only = process.env.ROOM_LISTEN_HOST
  if (only) return [only]
  const found = Object.values(networkInterfaces()).flat()
    .flatMap(i => i && i.family === 'IPv4' && !i.internal && isPrivateAddress(i.address) ? [i.address] : [])
  const rank = (address: string) => address.startsWith('100.') ? 0 : 1
  return found.sort((x, y) => rank(x) - rank(y)).slice(0, 16)
}

/** The addresses that answer at all, tried together: an invite often lists some that lead nowhere. */
export async function reachable(addresses: { host: string; port: number }[]): Promise<{ host: string; port: number }[]> {
  const answers = await Promise.all(addresses.map(address => new Promise<boolean>(resolve => {
    const socket = connect(address)
    const done = (ok: boolean) => {
      clearTimeout(timer)
      socket.destroy()
      resolve(ok)
    }
    const timer = setTimeout(() => done(false), CONNECT_MS)
    socket.once('connect', () => done(true)).once('error', () => done(false))
  })))
  return addresses.filter((_, i) => answers[i])
}

/** Length-prefixed frames, read one at a time, with a hard size limit. */
function frames(socket: Socket) {
  let buffer = Buffer.alloc(0)
  const ready: Buffer[] = []
  let waiting: { resolve(b: Buffer): void; reject(e: Error): void } | null = null
  let failure: Error | null = null
  const fail = (error: Error) => {
    failure ??= error
    waiting?.reject(failure)
    waiting = null
    socket.destroy()
  }
  socket.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length >= 4) {
      const size = buffer.readUInt32BE(0)
      if (size > MAX_FRAME || ready.length > 256) return fail(new Error('too much data'))
      if (buffer.length < 4 + size) break
      const frame = buffer.subarray(4, 4 + size)
      buffer = buffer.subarray(4 + size)
      if (waiting) {
        waiting.resolve(frame)
        waiting = null
      } else ready.push(frame)
    }
  })
  socket.on('error', fail)
  socket.on('close', () => fail(new Error('connection closed')))
  return {
    next: () => new Promise<Buffer>((resolve, reject) => {
      const frame = ready.shift()
      if (frame) resolve(frame)
      else if (failure) reject(failure)
      else waiting = { resolve, reject }
    }),
    send(data: Buffer) {
      const head = Buffer.alloc(4)
      head.writeUInt32BE(data.length)
      socket.write(Buffer.concat([head, data]))
    },
  }
}

export type Link = {
  peerKey: string
  peerName: string
  send<T extends MessageType>(type: T, payload: Payloads[T]): Message<T>
  close(): void
}
export type LinkEvents = { up(link: Link): void; message(link: Link, message: Message): void; down(link: Link): void }

function run(
  socket: Socket, io: ReturnType<typeof frames>, channel: Channel, identity: Identity, room: string,
  peerKey: string, peerName: string, events: LinkEvents,
): void {
  const link: Link = {
    peerKey, peerName,
    send(type, payload) {
      const { message, bytes } = createMessage(identity, room, type, payload)
      io.send(channel.seal(bytes))
      return message
    },
    close: () => void socket.end(),
  }
  socket.setTimeout(PING_MS * 3, () => socket.destroy())
  const pinger = setInterval(() => link.send('ping', {}), PING_MS)
  void (async () => {
    try {
      events.up(link)
      for (;;) {
        const message = readMessage(channel.open(await io.next()), { from: peerKey, room })
        if (message && message.type !== 'ping') events.message(link, message)
      }
    } catch {
      // A closed socket, a frame that does not open and a bad signature all end the connection.
    } finally {
      clearInterval(pinger)
      socket.destroy()
      events.down(link)
    }
  })()
}

export type HostRules = {
  room: string
  name(): string
  allow(): { pinnedKey?: string; token?: string }
  accepted(key: string, name: string): void
}

export function listen(identity: Identity, rules: HostRules, port: number, events: LinkEvents): Promise<Server> {
  let pending = 0
  const server = createServer(socket => {
    if (!isPrivateAddress(socket.remoteAddress ?? '') || pending >= 8) return void socket.destroy()
    pending++
    const timer = setTimeout(() => socket.destroy(), HANDSHAKE_MS)
    const io = frames(socket)
    void (async () => {
      try {
        const step = hostHello(identity, rules.room, await io.next())
        io.send(step.hello)
        const { name } = hostVerify(step, await io.next(), rules.allow())
        rules.accepted(step.guestKey, name)
        io.send(step.channel.seal(Buffer.from(JSON.stringify({ ok: true, name: rules.name() }))))
        run(socket, io, step.channel, identity, rules.room, step.guestKey, name, events)
      } catch {
        socket.destroy()
      } finally {
        clearTimeout(timer)
        pending--
      }
    })()
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, process.env.ROOM_LISTEN_HOST ?? '0.0.0.0', () => resolve(server))
  })
}

export async function dial(
  identity: Identity,
  to: { room: string; hostKey: string; address: { host: string; port: number }; name: string; token?: string },
  events: LinkEvents,
): Promise<void> {
  const socket = connect(to.address)
  const io = frames(socket)
  const timer = setTimeout(() => socket.destroy(), HANDSHAKE_MS)
  try {
    const start = guestHello(identity, to.room, to.hostKey)
    io.send(start.hello)
    const { channel, auth } = guestAuth(identity, start, await io.next(), to.name, to.token)
    io.send(auth)
    const reply = JSON.parse(channel.open(await io.next()).toString())
    if (reply?.ok !== true || typeof reply.name !== 'string') throw new Error('the host refused')
    run(socket, io, channel, identity, to.room, to.hostKey, reply.name, events)
  } catch (error) {
    socket.destroy()
    throw error
  } finally {
    clearTimeout(timer)
  }
}
