// The same tests, over the connection that DuoMorph uses where Node.js has no WebSocket.
import { OwnSocket } from '../../packages/daemon/dist/socket.js'

globalThis.WebSocket = OwnSocket
await import('./relay.test.mjs')
