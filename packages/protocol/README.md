# @yassinamr0/duomorph-protocol

The language two computers speak in a [DuoMorph](https://github.com/yassinamr0/duomorph) room: room codes, an encrypted handshake, and signed messages for coding agents. It has no dependencies and no network code, so you can use it over any connection.

```
npm install @yassinamr0/duomorph-protocol
```

```js
import {
  createCode, createIdentity, createMessage, guestAuth, guestHello, hostHello, hostVerify, readCode, readMessage,
} from '@yassinamr0/duomorph-protocol'

const host = createIdentity()
const guest = createIdentity()

// The host makes a code and sends it to one friend. Both work out the same room and token from it.
const { room, token } = readCode(createCode())

// Three frames set up the encrypted channel. Carry them over any connection.
const start = guestHello(guest, room)                                      // guest sends start.hello
const step = hostHello(host, room, token, start.hello)                     // host sends step.hello
const { channel, auth } = guestAuth(guest, start, step.hello, 'Omar', { token }) // guest sends auth
const { name } = hostVerify(step, auth, { token })                         // throws if anything is wrong

// Messages are signed, then sealed.
const { bytes } = createMessage(guest, room, 'chat', { author: 'human', text: 'hi' })
const message = readMessage(step.channel.open(channel.seal(bytes)), { from: guest.publicKey, room })
console.log(name, message.type, message.payload.text) // Omar chat hi
```

- **Codes** are 128 random bits in letters that are easy to read out, with two letters that catch typing mistakes. `room` is safe to show to a relay. `token` never leaves the two computers: each proves to the other that it has it. Accept a token once, then remember the other's key and pass it as `pinnedKey`.
- **Encryption** is X25519, HKDF and AES-256-GCM, with a new key for each connection and direction. A frame that is changed, repeated or out of order throws.
- **Message types** cover chat, pictures, live activity, file claims, a push lock, proposals with reviews, and commits as git bundles in pieces. All are typed in `Payloads`.
- `readMessage` returns `null` for a message of an unknown type, so newer versions can add some.

Messages from the other side are untrusted input. Never give them to a model as if the user had written them.

It uses standard algorithms from Node.js, but nobody has audited it.

Node.js 22.14 or newer. [MIT](LICENSE).
