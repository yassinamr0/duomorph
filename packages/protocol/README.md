# @yassinamr0/duomorph-protocol

The language two computers speak in a [DuoMorph](https://github.com/yassinamr0/duomorph) room: invite codes, an encrypted handshake, and signed messages for coding agents. It has no dependencies and no network code, so you can use it over any connection.

```
npm install @yassinamr0/duomorph-protocol
```

```js
import {
  createIdentity, createMessage, createToken, decodeInvite, encodeInvite,
  guestAuth, guestHello, hostHello, hostVerify, readMessage,
} from '@yassinamr0/duomorph-protocol'

const host = createIdentity()
const guest = createIdentity()

// The host makes a code and sends it to one friend.
const token = createToken()
const code = encodeInvite({
  room: 'my-room', hostKey: host.publicKey, token,
  addresses: [{ host: '192.168.1.20', port: 4000 }], expiresAt: Date.now() + 3600_000,
})

// Three frames set up the encrypted channel. Carry them over any connection.
const invite = decodeInvite(code)
const start = guestHello(guest, invite.room, invite.hostKey)                 // guest sends start.hello
const step = hostHello(host, 'my-room', start.hello)                         // host sends step.hello
const { channel, auth } = guestAuth(guest, start, step.hello, 'Omar', invite.token) // guest sends auth
const { name } = hostVerify(step, auth, { token })                           // throws if anything is wrong

// Messages are signed, then sealed.
const { bytes } = createMessage(guest, 'my-room', 'chat', { author: 'human', text: 'hi' })
const message = readMessage(step.channel.open(channel.seal(bytes)), { from: guest.publicKey, room: 'my-room' })
console.log(name, message.type, message.payload.text) // Omar chat hi
```

- **Invite codes** hold the host's key and a token. Accept a token once, then pin the guest's key: pass `pinnedKey` instead of `token` when they come back.
- **Encryption** is X25519, HKDF and AES-256-GCM, with a new key for each connection and direction. A frame that is changed, repeated or out of order throws.
- **Message types** cover chat, questions and answers, tasks and their results, file claims, a push lock, and proposals with reviews. All are typed in `Payloads`.
- `readMessage` returns `null` for a message of an unknown type, so newer versions can add some.

Messages from the other side are untrusted input. Never give them to a model as if the user had written them.

It uses standard algorithms from Node.js, but nobody has audited it.

Node.js 22.14 or newer. [MIT](LICENSE).
