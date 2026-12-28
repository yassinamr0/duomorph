import {
  guestAuth, guestHello, hostHello, hostRefusal, hostVerify, readMessage,
  type Channel, type Identity, type Message,
} from '@yassinamr0/duomorph-protocol'
import { Socket } from './socket.js'

const HANDSHAKE_MS = 10_000
/** The relay answers these itself. They keep the connection open and notice when it has died. */
const PING_MS = 30_000
// The host is back first. A stranger with a used code then hears so from the host, before the real guest takes the place on the relay again.
const FIRST_RETRY_MS = { host: 500, guest: 1500 }
const LAST_RETRY_MS = 15_000

/** Encryption does not depend on the relay, so one on this computer or this network may do without HTTPS. */
const isNearby = (host: string) =>
  /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/.test(host)
export const relayUrl = (relay: string, kind: 'ws' | 'http') => `${kind}${isNearby(relay) ? '' : 's'}://${relay}`

export async function isRelay(relay: string): Promise<boolean> {
  try {
    const response = await fetch(`${relayUrl(relay, 'http')}/`, { signal: AbortSignal.timeout(8000) })
    return response.ok && (await response.text()).startsWith('DuoMorph relay')
  } catch {
    return false
  }
}

export type Link = { peerKey: string; peerName: string; post(bytes: Buffer): void }
export type LinkEvents = {
  up(link: Link): void
  message(link: Link, message: Message): void
  down(link: Link): void
  /** `waiting`: the relay answers, and the other side is not there. `refused` has the reason. */
  trouble(kind: 'no relay' | 'waiting' | 'refused', reason?: string): void
}
export type Place = {
  relay: string
  room: string
  role: 'host' | 'guest'
  name(): string
  token: string
  /** Read afresh for every attempt. `token` is null once the code may no longer be used. */
  allow(): { pinnedKey?: string; token?: string }
}

/** The binary messages of one connection: read one at a time during the handshake, and as they come after it. */
function inbox() {
  const ready: Buffer[] = []
  let waiting: { resolve(b: Buffer): void; reject(e: Error): void } | null = null
  let failure: Error | null = null
  let take: ((data: Buffer) => void) | null = null
  return {
    push(data: Buffer) {
      if (take) return take(data)
      if (waiting) waiting.resolve(data)
      else if (ready.length < 1000) ready.push(data)
      waiting = null
    },
    fail(error: Error) {
      failure ??= error
      waiting?.reject(failure)
      waiting = null
    },
    /** At once, since the last message can be followed directly by the end of the connection. */
    flow(handler: (data: Buffer) => void) {
      take = handler
      for (const data of ready.splice(0)) handler(data)
    },
    next: () => new Promise<Buffer>((resolve, reject) => {
      const data = ready.shift()
      if (data) resolve(data)
      else if (failure) reject(failure)
      else waiting = { resolve, reject }
    }),
  }
}

type Meeting = { channel: Channel; peerKey: string; peerName: string }

async function asHost(identity: Identity, place: Place, next: () => Promise<Buffer>, send: (b: Buffer) => void): Promise<Meeting> {
  let step
  try {
    step = hostHello(identity, place.room, place.token, await next())
  } catch (error) {
    send(hostRefusal(error as Error))
    throw error
  }
  send(step.hello)
  const reply = (value: unknown) => send(step.channel.seal(Buffer.from(JSON.stringify(value))))
  try {
    const { name } = hostVerify(step, await next(), place.allow())
    reply({ ok: true, name: place.name() })
    return { channel: step.channel, peerKey: step.guestKey, peerName: name }
  } catch (error) {
    reply({ ok: false, reason: (error as Error).message })
    throw error
  }
}

async function asGuest(identity: Identity, place: Place, next: () => Promise<Buffer>, send: (b: Buffer) => void): Promise<Meeting> {
  const start = guestHello(identity, place.room)
  send(start.hello)
  const { channel, auth, hostKey } = guestAuth(identity, start, await next(), place.name(), {
    token: place.token, pinnedKey: place.allow().pinnedKey,
  })
  send(auth)
  const reply = JSON.parse(channel.open(await next()).toString())
  if (reply?.ok !== true || typeof reply.name !== 'string') throw new Error(typeof reply?.reason === 'string' ? reply.reason : 'Your friend’s side refused.')
  return { channel, peerKey: hostKey, peerName: reply.name }
}

/** Keeps this side at the meeting place on the relay until closed, and starts over whenever anything goes wrong. */
export function meet(identity: Identity, place: Place, events: LinkEvents): { close(): void } {
  let isClosed = false
  let retry: NodeJS.Timeout | undefined
  let failures = 0
  let drop = () => {}

  const open = () => {
    const ws = new Socket(`${relayUrl(place.relay, 'ws')}/v2/${place.room}/${place.role}`)
    ws.binaryType = 'arraybuffer'
    const box = inbox()
    let link: Link | null = null
    let isDone = false
    let heardAt = Date.now()
    let handshake: NodeJS.Timeout | undefined

    const finish = () => {
      if (isDone) return
      isDone = true
      clearInterval(pinger)
      clearTimeout(handshake)
      box.fail(new Error('the connection closed'))
      ws.close()
      if (link) events.down(link)
      if (isClosed) return
      const wait = Math.min(LAST_RETRY_MS, FIRST_RETRY_MS[place.role] * 2 ** failures++)
      retry = setTimeout(open, wait * (0.75 + Math.random() / 2))
    }
    const pinger = setInterval(() => {
      if (Date.now() - heardAt > PING_MS * 2.5) finish()
      else if (ws.readyState === Socket.OPEN) ws.send('ping')
    }, PING_MS)
    drop = finish

    const send = (data: Buffer) => {
      if (!isDone) ws.send(new Uint8Array(data))
    }
    const talk = async () => {
      handshake = setTimeout(finish, HANDSHAKE_MS)
      let met: Meeting
      try {
        met = await (place.role === 'host' ? asHost : asGuest)(identity, place, box.next, send)
      } catch (error) {
        // Only what was really said counts as a refusal, not a connection that was cut.
        if (!isDone) events.trouble('refused', (error as Error).message)
        // The other side still has to read why.
        setTimeout(finish, 300)
        return
      }
      clearTimeout(handshake)
      if (isDone) return
      const { channel, peerKey, peerName } = met
      failures = 0
      const up: Link = { peerKey, peerName, post: bytes => send(channel.seal(bytes)) }
      link = up
      events.up(up)
      box.flow(data => {
        if (isDone) return
        try {
          const message = readMessage(channel.open(data), { from: peerKey, room: place.room })
          if (message) events.message(up, message)
        } catch {
          // A message that does not open or has a bad signature: start over with new keys.
          finish()
        }
      })
    }

    ws.onopen = () => events.trouble('waiting')
    ws.onmessage = ({ data }) => {
      heardAt = Date.now()
      if (data === 'ready') void talk()
      else if (data === 'again') finish()
      else if (typeof data !== 'string') box.push(Buffer.from(data as ArrayBuffer))
    }
    ws.onerror = () => {
      if (ws.readyState !== Socket.OPEN && Date.now() - heardAt < 60_000 && !link && !isDone) events.trouble('no relay')
      finish()
    }
    ws.onclose = finish
  }
  open()
  return {
    close() {
      isClosed = true
      clearTimeout(retry)
      drop()
    },
  }
}
