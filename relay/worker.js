// The DuoMorph relay for Cloudflare: it joins two computers that cannot reach each other, and passes on what they send.
// It never holds a key, a name or a stored message. server.mjs does the same with Node.js; keep the two alike.
import { DurableObject } from 'cloudflare:workers'

const ROOM = /^\/v2\/([\w-]{43})\/(host|guest)$/
const MAX_MESSAGE = 1 << 20
/** Clients say "ping" every 30 seconds. One that has been silent this long is a sleeping computer or a dead connection. */
const SILENT_MS = 80_000

export default {
  fetch(request, env) {
    const { pathname } = new URL(request.url)
    const [, room] = ROOM.exec(pathname) ?? []
    if (!room) return new Response(pathname === '/' ? 'DuoMorph relay\n' : 'Not found\n', { status: pathname === '/' ? 200 : 404 })
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return new Response('This address is for DuoMorph.\n', { status: 426 })
    return env.ROOMS.get(env.ROOMS.idFromName(room)).fetch(request)
  },
}

/** One room: at most one host and one guest. Nothing is kept in fields, because a sleeping room loses them. */
export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    // Answered without waking the room, so an idle room costs nothing.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }

  fetch(request) {
    const [, , role] = ROOM.exec(new URL(request.url).pathname)
    // The same person again, after sleep or a lost network. The other side starts over too: a session cannot be resumed.
    if (this.people(role).length) this.end()
    const { 0: client, 1: server } = new WebSocketPair()
    this.ctx.acceptWebSocket(server, [role])
    server.serializeAttachment({ since: Date.now() })
    const all = this.people()
    if (all.length === 2) for (const ws of all) ws.send('ready')
    return new Response(null, { status: 101, webSocket: client })
  }

  webSocketMessage(ws, data) {
    if (typeof data === 'string' || ws.deserializeAttachment().isOver) return
    if (data.byteLength > MAX_MESSAGE) return this.end()
    const other = this.people().find(o => o !== ws)
    if (!other) return
    const heard = this.ctx.getWebSocketAutoResponseTimestamp(other)?.getTime() ?? other.deserializeAttachment().since
    if (Date.now() - heard > SILENT_MS) return this.end()
    other.send(data)
  }
  webSocketClose(ws) {
    if (!ws.deserializeAttachment().isOver) this.end()
  }
  webSocketError(ws) {
    this.webSocketClose(ws)
  }

  people(role) {
    return this.ctx.getWebSockets(role).filter(ws => ws.readyState === 1 && !ws.deserializeAttachment().isOver)
  }
  end() {
    for (const ws of this.people()) {
      ws.serializeAttachment({ since: 0, isOver: true })
      // Said as well, because a close can take ten seconds to reach the second side.
      ws.send('again')
      ws.close(4000, 'start again')
    }
  }
}
