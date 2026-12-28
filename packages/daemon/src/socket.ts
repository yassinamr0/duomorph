import { createHash, randomBytes } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type { Socket as Connection } from 'node:net'

const TEXT = 1, BINARY = 2, CLOSE = 8, PING = 9, PONG = 10
/** The relay passes on at most this much at a time. */
const MAX_MESSAGE = 1 << 20
const CONNECT_MS = 10_000

/** The part of the standard WebSocket that a room needs (RFC 6455). Node.js has one of its own since version 22. */
export class OwnSocket {
  static readonly OPEN = 1
  binaryType = 'arraybuffer'
  readyState = 0
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string | ArrayBuffer }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null
  private connection: Connection | null = null
  private buffer = Buffer.alloc(0)
  private parts: Buffer[] = []
  private size = 0
  private kind = 0
  private readonly cancel: () => void

  constructor(address: string) {
    const url = new URL(address)
    const key = randomBytes(16).toString('base64')
    const request = (url.protocol === 'wss:' ? httpsRequest : httpRequest)({
      host: url.hostname.replace(/^\[|\]$/g, ''), port: url.port || undefined, path: url.pathname, agent: false, timeout: CONNECT_MS,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13' },
    })
    this.cancel = () => request.destroy()
    const fail = () => {
      request.destroy()
      this.fail()
    }
    request.on('error', fail).on('timeout', fail).on('response', fail)
    request.on('upgrade', (response, connection: Connection, first: Buffer) => {
      connection.on('error', () => this.fail()).on('close', () => this.end())
      const answer = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
      if (this.readyState !== 0 || response.headers['sec-websocket-accept'] !== answer) return void connection.destroy()
      connection.setTimeout(0)
      connection.setNoDelay(true)
      this.connection = connection
      this.readyState = OwnSocket.OPEN
      this.onopen?.()
      connection.on('data', data => this.read(data))
      this.read(first)
    })
    request.end()
  }

  send(data: string | Uint8Array): void {
    this.write(typeof data === 'string' ? TEXT : BINARY, Buffer.from(data as Uint8Array))
  }

  close(): void {
    if (this.readyState > OwnSocket.OPEN) return
    this.write(CLOSE, Buffer.from([1000 >> 8, 1000 & 255]))
    this.readyState = 2
    if (!this.connection) return this.cancel()
    this.connection.end()
    // The other side may be gone and never answer.
    const { connection } = this
    setTimeout(() => connection.destroy(), 2000).unref()
  }

  private write(opcode: number, data: Buffer) {
    if (this.readyState !== OwnSocket.OPEN) return
    const long = data.length > 65_535 ? 8 : data.length > 125 ? 2 : 0
    const head = Buffer.alloc(2 + long)
    head[0] = 0x80 | opcode
    // Everything from a client is masked.
    head[1] = 0x80 | (long === 8 ? 127 : long === 2 ? 126 : data.length)
    if (long === 8) head.writeBigUInt64BE(BigInt(data.length), 2)
    else if (long) head.writeUInt16BE(data.length, 2)
    const mask = randomBytes(4)
    const masked = Buffer.from(data)
    for (let i = 0; i < masked.length; i++) masked[i]! ^= mask[i & 3]!
    this.connection!.write(Buffer.concat([head, mask, masked]))
  }

  private read(data: Buffer) {
    this.buffer = Buffer.concat([this.buffer, data])
    while (this.readyState === OwnSocket.OPEN && this.buffer.length >= 2) {
      const [first, second] = this.buffer as unknown as [number, number]
      const opcode = first & 15
      const short = second & 127
      const start = short === 126 ? 4 : short === 127 ? 10 : 2
      if (this.buffer.length < start) return
      const length = short === 126 ? this.buffer.readUInt16BE(2) : short === 127 ? Number(this.buffer.readBigUInt64BE(2)) : short
      if (second & 128 || this.size + length > MAX_MESSAGE) return this.fail()
      if (this.buffer.length < start + length) return
      const part = this.buffer.subarray(start, start + length)
      this.buffer = this.buffer.subarray(start + length)
      if (opcode === CLOSE) this.close()
      else if (opcode === PING) this.write(PONG, part)
      else if (opcode <= BINARY) {
        if (opcode) this.kind = opcode
        this.parts.push(part)
        this.size += length
        if (!(first & 128)) continue
        // A copy, so that the message has an ArrayBuffer to itself.
        const whole = new Uint8Array(Buffer.concat(this.parts))
        this.parts = []
        this.size = 0
        this.onmessage?.({ data: this.kind === TEXT ? Buffer.from(whole).toString() : whole.buffer as ArrayBuffer })
      }
    }
  }

  private fail() {
    if (this.readyState === 3) return
    this.onerror?.()
    this.connection?.destroy()
    this.end()
  }
  private end() {
    if (this.readyState === 3) return
    this.readyState = 3
    this.onclose?.()
  }
}

export const Socket = (globalThis.WebSocket ?? OwnSocket) as unknown as typeof OwnSocket
