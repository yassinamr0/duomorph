#!/usr/bin/env node
// The DuoMorph relay for your own computer or server: node relay/server.mjs [port]
// It behaves like worker.js and needs no packages. For use over the internet, put it behind a proxy that adds HTTPS.
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

const ROOM = /^\/v2\/([\w-]{43})\/(host|guest)$/
const MAX_MESSAGE = 1 << 20
const SILENT_MS = 80_000
const MAX_ROOMS = 10_000
const TEXT = 1, BINARY = 2, CLOSE = 8, PING = 9, PONG = 10

function frame(opcode, data) {
  const head = data.length < 126 ? Buffer.from([0x80 | opcode, data.length])
    : data.length < 65_536 ? Buffer.from([0x80 | opcode, 126, data.length >> 8, data.length & 255])
    : Buffer.alloc(10, 0)
  if (data.length >= 65_536) {
    head[0] = 0x80 | opcode
    head[1] = 127
    head.writeBigUInt64BE(BigInt(data.length), 2)
  }
  return Buffer.concat([head, data])
}

/** One side's WebSocket, as far as a relay needs it (RFC 6455). */
function accept(socket, on) {
  let buffer = Buffer.alloc(0)
  let parts = []
  let size = 0
  let kind = 0
  let isOpen = true
  const side = {
    heard: Date.now(),
    send: (opcode, data) => void (isOpen && socket.write(frame(opcode, Buffer.from(data)))),
    end() {
      if (!isOpen) return
      side.send(TEXT, 'again')
      const reason = Buffer.from('xxstart again')
      reason.writeUInt16BE(4000)
      side.send(CLOSE, reason)
      isOpen = false
      socket.end()
      setTimeout(() => socket.destroy(), 2000).unref()
    },
  }
  const gone = () => {
    isOpen = false
    socket.destroy()
    on.close()
  }
  socket.on('data', chunk => {
    if (!isOpen) return
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length >= 2) {
      const opcode = buffer[0] & 15
      const short = buffer[1] & 127
      const start = (short === 126 ? 4 : short === 127 ? 10 : 2) + 4
      if (buffer.length < start) return
      const length = short === 126 ? buffer.readUInt16BE(2) : short === 127 ? Number(buffer.readBigUInt64BE(2)) : short
      // Every frame from a client is masked.
      if (!(buffer[1] & 128) || size + length > MAX_MESSAGE) return gone()
      if (buffer.length < start + length) return
      const mask = buffer.subarray(start - 4, start)
      const data = Buffer.from(buffer.subarray(start, start + length))
      for (let i = 0; i < length; i++) data[i] ^= mask[i & 3]
      const isLast = (buffer[0] & 128) !== 0
      buffer = buffer.subarray(start + length)
      side.heard = Date.now()
      if (opcode === CLOSE) return gone()
      if (opcode === PING) side.send(PONG, data)
      else if (opcode <= BINARY) {
        if (opcode) kind = opcode
        parts.push(data)
        size += length
        if (!isLast) continue
        const whole = Buffer.concat(parts)
        parts = []
        size = 0
        if (kind === BINARY) on.message(whole)
        else if (whole.toString() === 'ping') side.send(TEXT, 'pong')
      }
    }
  })
  socket.on('error', gone)
  socket.on('close', gone)
  return side
}

export function createRelay() {
  const rooms = new Map()
  const server = createServer((request, response) => {
    response.writeHead(request.url === '/' ? 200 : 404).end(request.url === '/' ? 'DuoMorph relay\n' : 'Not found\n')
  })
  server.on('upgrade', (request, socket) => {
    const [, id, role] = ROOM.exec(request.url) ?? []
    const key = request.headers['sec-websocket-key']
    if (!id || !key || (!rooms.has(id) && rooms.size >= MAX_ROOMS)) return void socket.end('HTTP/1.1 404 Not Found\r\n\r\n')
    const answer = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${answer}\r\n\r\n`)
    socket.setNoDelay(true)

    const end = room => {
      if (rooms.get(id) === room) rooms.delete(id)
      for (const side of Object.values(room)) side.end()
    }
    // The same person again. Both start over: a session cannot be resumed.
    if (rooms.get(id)?.[role]) end(rooms.get(id))
    const room = rooms.get(id) ?? {}
    rooms.set(id, room)
    const other = role === 'host' ? 'guest' : 'host'
    room[role] = accept(socket, {
      message(data) {
        if (!room[other] || rooms.get(id) !== room) return
        if (Date.now() - room[other].heard > SILENT_MS) end(room)
        else room[other].send(BINARY, data)
      },
      close: () => end(room),
    })
    if (room[other]) for (const side of Object.values(room)) side.send(TEXT, 'ready')
  })
  return server
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const port = Number(process.argv[2] ?? process.env.PORT ?? 8787)
  const relay = createRelay().listen(port, () => console.log(`DuoMorph relay on port ${relay.address().port}. Stop it with Ctrl+C.`))
}
