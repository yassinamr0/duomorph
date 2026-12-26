#!/usr/bin/env node
// Built by scripts/bundle.mjs from packages/daemon 0.1.0 (MIT). Do not edit.

// packages/daemon/dist/cli.js
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir as homedir2 } from "node:os";
import path5 from "node:path";
import { fileURLToPath } from "node:url";

// packages/daemon/dist/api.js
import { randomBytes, timingSafeEqual } from "node:crypto";
import { rmSync } from "node:fs";
import { createServer } from "node:http";
import path2 from "node:path";

// packages/daemon/dist/config.js
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
var NAME = "duomorph";
var VERSION = "0.1.0";
var dataDir = () => process.env.ROOM_DATA_DIR ?? path.join(homedir(), `.${NAME}`);
function readJson(file) {
  let text3;
  try {
    text3 = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT")
      return null;
    throw error;
  }
  return JSON.parse(text3);
}
function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 448 });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(value, null, 2), { mode: 384 });
  renameSync(temporary, file);
}

// packages/daemon/dist/api.js
var apiFile = (dir) => path2.join(dir, "api.json");
var text = (args, name) => {
  const value = args[name];
  if (typeof value !== "string" || !value)
    throw new Error(`${name} is missing`);
  return value;
};
var oneOf = (args, name, ...values) => {
  if (!values.includes(args[name]))
    throw new Error(`${name} must be one of: ${values.join(", ")}`);
  return args[name];
};
var routes = (room, stop) => ({
  view: (a) => room.view(text(a, "cwd"), typeof a.rev === "number" ? a.rev : void 0),
  create: (a) => room.create(text(a, "cwd"), text(a, "name")),
  join: (a) => room.join(text(a, "cwd"), text(a, "code"), text(a, "name")),
  leave: () => room.leave(),
  set: (a) => room.setting(oneOf(a, "name", "sharing", "paused", "auto", "reading", "trust", "guard", "confirm"), a.value === true),
  safe: (a) => room.safe(a.value === true),
  say: (a) => room.sayAsPerson(text(a, "text")),
  "claude-say": (a) => room.sayAsClaude(text(a, "text")),
  mirror: async (a) => ({ sent: await room.mirror(text(a, "cwd"), oneOf(a, "author", "human", "claude"), text(a, "text")) }),
  ask: (a) => ({ id: room.ask(text(a, "text"), Number(a.hops) || 0) }),
  answer: (a) => room.answer(text(a, "id"), text(a, "text")),
  task: (a) => ({ id: room.task(text(a, "text"), a.author === "claude" ? "claude" : "human", Number(a.hops) || 0) }),
  "finish-task": (a) => room.finishTask(text(a, "id"), text(a, "text")),
  wait: async (a) => ({ result: await room.wait(text(a, "id"), Number(a.ms) || 0) }),
  take: async (a) => ({ item: await room.take(text(a, "cwd"), typeof a.id === "string" ? a.id : void 0) }),
  settle: (a) => room.settle(text(a, "id"), oneOf(a, "status", "held", "done")),
  claim: (a) => {
    if (!Array.isArray(a.paths) || !a.paths.every((p) => typeof p === "string" && p))
      throw new Error("paths must be a list of files");
    return room.claim(text(a, "cwd"), a.paths, a.release === true);
  },
  propose: (a) => room.propose(text(a, "cwd"), oneOf(a, "kind", "commit", "push"), text(a, "message"), typeof a.remote === "string" && a.remote ? a.remote : "origin", a.isDryRun === true),
  review: (a) => room.review(text(a, "id"), a.approve === true, typeof a.reason === "string" ? a.reason : ""),
  gate: (a) => room.gate(text(a, "cwd"), text(a, "command")),
  begin: (a) => room.begin(text(a, "ticket")),
  end: (a) => room.end(text(a, "ticket")),
  "check-edit": (a) => room.checkEdit(text(a, "cwd"), text(a, "file")),
  "can-read": async (a) => ({ ok: await room.canRead(text(a, "cwd"), text(a, "file")) }),
  "can-edit": async (a) => ({ ok: await room.canEdit(text(a, "cwd"), text(a, "file")) }),
  stop
});
async function serveApi(room, dir, onStop) {
  const token = randomBytes(32).toString("base64url");
  const expected = Buffer.from(`Bearer ${token}`);
  let port = 0;
  let lastUsed = Date.now();
  const stop = () => {
    rmSync(apiFile(dir), { force: true });
    setTimeout(onStop, 50);
  };
  const handlers = routes(room, stop);
  const server = createServer((request, response) => {
    const reply = (status2, value) => {
      response.writeHead(status2, { "content-type": "application/json" }).end(JSON.stringify(value ?? {}));
    };
    const given = Buffer.from(request.headers.authorization ?? "");
    const isLocal = request.headers.host === `127.0.0.1:${port}` && request.headers.origin === void 0;
    if (!isLocal || request.method !== "POST" || given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return reply(403, { error: "forbidden" });
    }
    lastUsed = Date.now();
    const name = (request.url ?? "").slice(1);
    const handler = Object.hasOwn(handlers, name) ? handlers[name] : void 0;
    if (!handler)
      return reply(404, { error: "unknown call" });
    const chunks = [];
    let size = 0;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > 1 << 20)
        request.destroy();
      else
        chunks.push(chunk);
    });
    request.on("end", async () => {
      try {
        const args = JSON.parse(Buffer.concat(chunks).toString() || "{}");
        if (typeof args !== "object" || args === null)
          throw new Error("bad request");
        reply(200, await handler(args));
      } catch (error) {
        reply(400, { error: error.message });
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  port = server.address().port;
  writeJson(apiFile(dir), { port, token, pid: process.pid, version: VERSION });
  return { server, lastUsed: () => lastUsed };
}
async function callApi(info, name, args = {}, timeoutMs = 3e4) {
  const response = await fetch(`http://127.0.0.1:${info.port}/${name}`, {
    method: "POST",
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(timeoutMs),
    headers: { authorization: `Bearer ${info.token}` }
  });
  const value = await response.json();
  if (!response.ok)
    throw new Error(value.error);
  return value;
}

// packages/daemon/dist/link.js
import { connect, createServer as createServer2 } from "node:net";
import { networkInterfaces } from "node:os";

// packages/protocol/dist/crypto.js
import { createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, sign as edSign, timingSafeEqual as timingSafeEqual2, verify as edVerify } from "node:crypto";
var ED_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
var X_PREFIX = Buffer.from("302a300506032b656e032100", "hex");
var rawPublic = (key2) => key2.export({ type: "spki", format: "der" }).subarray(-32);
function publicFrom(prefix, raw) {
  const bytes = Buffer.from(raw, "base64url");
  if (bytes.length !== 32)
    throw new Error("bad public key length");
  return createPublicKey({ key: Buffer.concat([prefix, bytes]), format: "der", type: "spki" });
}
function createIdentity() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKey: rawPublic(publicKey).toString("base64url"),
    privateKey: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64url")
  };
}
var domained = (domain, data) => Buffer.concat([Buffer.from(`agent-room/v1/${domain}\0`), data]);
function sign(identity, domain, data) {
  const key2 = createPrivateKey({ key: Buffer.from(identity.privateKey, "base64url"), format: "der", type: "pkcs8" });
  return edSign(null, domained(domain, data), key2).toString("base64url");
}
function verify(publicKey, domain, data, signature) {
  try {
    return edVerify(null, domained(domain, data), publicFrom(ED_PREFIX, publicKey), Buffer.from(signature, "base64url"));
  } catch {
    return false;
  }
}
var sha256 = (data) => createHash("sha256").update(data).digest();
var hmac = (key2, data) => createHmac("sha256", key2).update(data).digest();
var safeEqual = (a, b) => a.length === b.length && timingSafeEqual2(a, b);
var fingerprint = (publicKey) => sha256(Buffer.from(publicKey, "base64url")).toString("hex").slice(0, 16).match(/.{4}/g).join("-");
function createEphemeral() {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  return { publicKey: rawPublic(publicKey).toString("base64url"), privateKey };
}
function createChannel(own, peerPublic, transcript, role) {
  const shared = diffieHellman({ privateKey: own, publicKey: publicFrom(X_PREFIX, peerPublic) });
  const derive = (info) => Buffer.from(hkdfSync("sha256", shared, transcript, `agent-room/v1/${info}`, 32));
  const hostKey = derive("host-to-guest");
  const guestKey = derive("guest-to-host");
  const [sendKey, receiveKey] = role === "host" ? [hostKey, guestKey] : [guestKey, hostKey];
  let sent = 0n;
  let received = 0n;
  const nonce = (count) => {
    const bytes = Buffer.alloc(12);
    bytes.writeBigUInt64BE(count, 4);
    return bytes;
  };
  return {
    seal(plain) {
      const cipher = createCipheriv("aes-256-gcm", sendKey, nonce(sent++));
      return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
    },
    open(sealed) {
      if (sealed.length < 16)
        throw new Error("frame too short");
      const decipher = createDecipheriv("aes-256-gcm", receiveKey, nonce(received++));
      decipher.setAuthTag(sealed.subarray(-16));
      return Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
    }
  };
}

// packages/protocol/dist/invite.js
import { randomBytes as randomBytes2 } from "node:crypto";
var PREFIX = "room1_";
var createToken = () => randomBytes2(16).toString("base64url");
var encodeInvite = (invite) => PREFIX + Buffer.from(JSON.stringify({
  r: invite.room,
  k: invite.hostKey,
  t: invite.token,
  e: invite.expiresAt,
  a: invite.addresses.map((a) => [a.host, a.port])
})).toString("base64url");
function decodeInvite(code, now = Date.now()) {
  const bad = new Error("That is not a valid invite code.");
  const text3 = code.trim();
  if (!text3.startsWith(PREFIX) || text3.length > 4096)
    throw bad;
  let raw;
  try {
    raw = JSON.parse(Buffer.from(text3.slice(PREFIX.length), "base64url").toString());
  } catch {
    throw bad;
  }
  const isText = (v) => typeof v === "string" && v.length > 0 && v.length <= 128;
  if (!raw || !isText(raw.r) || !isText(raw.k) || !isText(raw.t) || !Number.isSafeInteger(raw.e))
    throw bad;
  if (!Array.isArray(raw.a) || raw.a.length === 0 || raw.a.length > 16)
    throw bad;
  const addresses = raw.a.map((a) => {
    if (!Array.isArray(a) || !isText(a[0]) || !Number.isInteger(a[1]) || a[1] < 1 || a[1] > 65535)
      throw bad;
    return { host: a[0], port: a[1] };
  });
  if (raw.e <= now)
    throw new Error("That invite code has expired. Ask for a new one.");
  return { room: raw.r, hostKey: raw.k, token: raw.t, addresses, expiresAt: raw.e };
}

// packages/protocol/dist/messages.js
import { randomUUID } from "node:crypto";
var PROTOCOL_VERSION = 1;
var MAX_DIFF_BYTES = 200 * 1024;
var MAX_TEXT = 2e4;
var text2 = (max, min = 0) => (v) => typeof v === "string" && v.length <= max && v.length >= min;
var bool = (v) => typeof v === "boolean";
var ttl = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 864e5;
var oneOf2 = (...values) => (v) => values.includes(v);
var listOf = (item, max) => (v) => Array.isArray(v) && v.length <= max && v.every(item);
var object = (fields) => (v) => typeof v === "object" && v !== null && !Array.isArray(v) && Object.entries(fields).every(([key2, check]) => check(v[key2]));
var id = text2(64, 1);
var paths = listOf(text2(1024, 1), 500);
var reason = text2(4e3);
var result = object({ requestId: id, ok: bool, reason });
var hash = text2(64, 64);
var empty = object({});
var CHECKS = {
  chat: object({ author: oneOf2("human", "claude"), text: text2(MAX_TEXT, 1) }),
  ask: object({ text: text2(MAX_TEXT, 1) }),
  answer: object({ askId: id, text: text2(MAX_TEXT) }),
  task: object({ text: text2(MAX_TEXT, 1) }),
  "task.result": object({ taskId: id, text: text2(MAX_TEXT) }),
  "claim.request": object({ paths }),
  "claim.result": result,
  "claim.release": object({ paths }),
  "lock.request": empty,
  "lock.result": result,
  "lock.release": empty,
  state: object({
    claims: listOf(object({ path: text2(1024, 1), owner: text2(64, 1), ttlMs: ttl }), 1e3),
    lock: (v) => v === null || object({ owner: text2(64, 1), ttlMs: ttl })(v)
  }),
  propose: object({
    kind: oneOf2("commit", "push"),
    head: text2(64, 1),
    diffHash: hash,
    diff: text2(Math.ceil(MAX_DIFF_BYTES * 4 / 3) + 8),
    message: reason,
    files: paths,
    ttlMs: ttl
  }),
  review: object({ proposalId: id, approve: bool, reason, head: text2(64, 1), diffHash: hash }),
  bye: empty,
  ping: empty
};
function createMessage(identity, room, type, payload) {
  const message = {
    v: PROTOCOL_VERSION,
    room,
    id: randomUUID(),
    from: identity.publicKey,
    at: Date.now(),
    type,
    payload
  };
  if (!CHECKS[type](payload))
    throw new Error(`invalid ${type} message`);
  const body = JSON.stringify(message);
  return { message, bytes: Buffer.from(JSON.stringify({ body, sig: sign(identity, "message", Buffer.from(body)) })) };
}
function readMessage(bytes, expected) {
  const envelope = JSON.parse(bytes.toString());
  if (typeof envelope?.body !== "string" || typeof envelope?.sig !== "string")
    throw new Error("bad envelope");
  if (!verify(expected.from, "message", Buffer.from(envelope.body), envelope.sig))
    throw new Error("bad signature");
  const message = JSON.parse(envelope.body);
  if (message?.v !== PROTOCOL_VERSION)
    throw new Error(`unsupported protocol version ${message?.v}`);
  if (message.from !== expected.from || message.room !== expected.room)
    throw new Error("message is for another room");
  if (!id(message.id) || !Number.isSafeInteger(message.at))
    throw new Error("bad message header");
  if (typeof message.type !== "string" || !Object.hasOwn(CHECKS, message.type))
    return null;
  if (!CHECKS[message.type](message.payload))
    throw new Error(`invalid ${message.type} message`);
  return message;
}
var cleanName = (name) => name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").replace(/\s+/g, " ").trim().slice(0, 40) || "Friend";

// packages/protocol/dist/handshake.js
var transcriptOf = (guestHello2, hostHello2) => sha256(Buffer.concat([sha256(guestHello2), sha256(hostHello2)]));
var parse = (bytes) => {
  const value = JSON.parse(bytes.toString());
  if (typeof value !== "object" || value === null)
    throw new Error("bad handshake");
  return value;
};
var needText = (...values) => {
  if (!values.every((v) => typeof v === "string" && v.length > 0 && v.length <= 128))
    throw new Error("bad handshake");
};
function guestHello(identity, room, hostKey) {
  const eph = createEphemeral();
  const hello = Buffer.from(JSON.stringify({ v: PROTOCOL_VERSION, room, key: identity.publicKey, eph: eph.publicKey }));
  return { hello, ephemeral: eph.privateKey, room, hostKey };
}
function hostHello(identity, room, guestBytes) {
  const guest = parse(guestBytes);
  if (guest.v !== PROTOCOL_VERSION)
    throw new Error("the other side runs a different protocol version");
  needText(guest.room, guest.key, guest.eph);
  if (guest.room !== room)
    throw new Error("unknown room");
  const eph = createEphemeral();
  const core = JSON.stringify({ v: PROTOCOL_VERSION, key: identity.publicKey, eph: eph.publicKey });
  const transcript = transcriptOf(guestBytes, core);
  return {
    hello: Buffer.from(JSON.stringify({ core, sig: sign(identity, "handshake-host", transcript) })),
    channel: createChannel(eph.privateKey, guest.eph, transcript, "host"),
    transcript,
    guestKey: guest.key
  };
}
function guestAuth(identity, start, hostBytes, name, token) {
  const outer = parse(hostBytes);
  if (typeof outer.core !== "string")
    throw new Error("bad handshake");
  needText(outer.sig);
  const host = parse(Buffer.from(outer.core));
  if (host.v !== PROTOCOL_VERSION)
    throw new Error("the other side runs a different protocol version");
  needText(host.key, host.eph);
  const transcript = transcriptOf(start.hello, outer.core);
  if (host.key !== start.hostKey || !verify(host.key, "handshake-host", transcript, outer.sig)) {
    throw new Error("the host is not who the invite says it is");
  }
  const channel = createChannel(start.ephemeral, host.eph, transcript, "guest");
  const auth = channel.seal(Buffer.from(JSON.stringify({
    sig: sign(identity, "handshake-guest", transcript),
    proof: token && hmac(Buffer.from(token, "base64url"), transcript).toString("base64url"),
    name: cleanName(name)
  })));
  return { channel, auth };
}
function hostVerify(step, authBytes, allow) {
  const auth = parse(step.channel.open(authBytes));
  needText(auth.sig, auth.name);
  if (!verify(step.guestKey, "handshake-guest", step.transcript, auth.sig))
    throw new Error("bad guest signature");
  if (allow.pinnedKey) {
    if (allow.pinnedKey !== step.guestKey)
      throw new Error("this room already has two people");
    return { name: cleanName(auth.name), usedToken: false };
  }
  if (!allow.token || typeof auth.proof !== "string")
    throw new Error("a valid invite is needed");
  const expected = hmac(Buffer.from(allow.token, "base64url"), step.transcript);
  if (!safeEqual(expected, Buffer.from(auth.proof, "base64url")))
    throw new Error("a valid invite is needed");
  return { name: cleanName(auth.name), usedToken: true };
}

// packages/daemon/dist/link.js
var MAX_FRAME = 1 << 20;
var HANDSHAKE_MS = 5e3;
var CONNECT_MS = 4e3;
var PING_MS = 1e4;
function isPrivateAddress(address) {
  const [a, b] = address.replace(/^::ffff:/, "").split(".").map(Number);
  return a === 10 || a === 127 || a === 192 && b === 168 || a === 172 && b >= 16 && b <= 31 || a === 169 && b === 254 || a === 100 && b >= 64 && b <= 127;
}
function localAddresses() {
  const only = process.env.ROOM_LISTEN_HOST;
  if (only)
    return [only];
  const found = Object.values(networkInterfaces()).flat().flatMap((i) => i && i.family === "IPv4" && !i.internal && isPrivateAddress(i.address) ? [i.address] : []);
  const rank = (address) => address.startsWith("100.") ? 0 : 1;
  return found.sort((x, y) => rank(x) - rank(y)).slice(0, 16);
}
async function reachable(addresses) {
  const answers = await Promise.all(addresses.map((address) => new Promise((resolve) => {
    const socket = connect(address);
    const done = (ok) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), CONNECT_MS);
    socket.once("connect", () => done(true)).once("error", () => done(false));
  })));
  return addresses.filter((_, i) => answers[i]);
}
function frames(socket) {
  let buffer = Buffer.alloc(0);
  const ready = [];
  let waiting = null;
  let failure = null;
  const fail = (error) => {
    failure ??= error;
    waiting?.reject(failure);
    waiting = null;
    socket.destroy();
  };
  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const size = buffer.readUInt32BE(0);
      if (size > MAX_FRAME || ready.length > 256)
        return fail(new Error("too much data"));
      if (buffer.length < 4 + size)
        break;
      const frame = buffer.subarray(4, 4 + size);
      buffer = buffer.subarray(4 + size);
      if (waiting) {
        waiting.resolve(frame);
        waiting = null;
      } else
        ready.push(frame);
    }
  });
  socket.on("error", fail);
  socket.on("close", () => fail(new Error("connection closed")));
  return {
    next: () => new Promise((resolve, reject) => {
      const frame = ready.shift();
      if (frame)
        resolve(frame);
      else if (failure)
        reject(failure);
      else
        waiting = { resolve, reject };
    }),
    send(data) {
      const head = Buffer.alloc(4);
      head.writeUInt32BE(data.length);
      socket.write(Buffer.concat([head, data]));
    }
  };
}
function run(socket, io, channel, identity, room, peerKey, peerName, events) {
  const link = {
    peerKey,
    peerName,
    send(type, payload) {
      const { message, bytes } = createMessage(identity, room, type, payload);
      io.send(channel.seal(bytes));
      return message;
    },
    close: () => void socket.end()
  };
  socket.setTimeout(PING_MS * 3, () => socket.destroy());
  const pinger = setInterval(() => link.send("ping", {}), PING_MS);
  void (async () => {
    try {
      events.up(link);
      for (; ; ) {
        const message = readMessage(channel.open(await io.next()), { from: peerKey, room });
        if (message && message.type !== "ping")
          events.message(link, message);
      }
    } catch {
    } finally {
      clearInterval(pinger);
      socket.destroy();
      events.down(link);
    }
  })();
}
function listen(identity, rules, port, events) {
  let pending = 0;
  const server = createServer2((socket) => {
    if (!isPrivateAddress(socket.remoteAddress ?? "") || pending >= 8)
      return void socket.destroy();
    pending++;
    const timer = setTimeout(() => socket.destroy(), HANDSHAKE_MS);
    const io = frames(socket);
    void (async () => {
      try {
        const step = hostHello(identity, rules.room, await io.next());
        io.send(step.hello);
        const { name } = hostVerify(step, await io.next(), rules.allow());
        rules.accepted(step.guestKey, name);
        io.send(step.channel.seal(Buffer.from(JSON.stringify({ ok: true, name: rules.name() }))));
        run(socket, io, step.channel, identity, rules.room, step.guestKey, name, events);
      } catch {
        socket.destroy();
      } finally {
        clearTimeout(timer);
        pending--;
      }
    })();
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, process.env.ROOM_LISTEN_HOST ?? "0.0.0.0", () => resolve(server));
  });
}
async function dial(identity, to, events) {
  const socket = connect(to.address);
  const io = frames(socket);
  const timer = setTimeout(() => socket.destroy(), HANDSHAKE_MS);
  try {
    const start = guestHello(identity, to.room, to.hostKey);
    io.send(start.hello);
    const { channel, auth } = guestAuth(identity, start, await io.next(), to.name, to.token);
    io.send(auth);
    const reply = JSON.parse(channel.open(await io.next()).toString());
    if (reply?.ok !== true || typeof reply.name !== "string")
      throw new Error("the host refused");
    run(socket, io, channel, identity, to.room, to.hostKey, reply.name, events);
  } catch (error) {
    socket.destroy();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

// packages/daemon/dist/room.js
import { randomUUID as randomUUID2 } from "node:crypto";
import { appendFileSync, mkdirSync as mkdirSync2, rmSync as rmSync2 } from "node:fs";
import path4 from "node:path";

// packages/daemon/dist/command.js
var COMMIT_FORM = 'Run it as its own command, exactly like: git commit -m "message". Stage files first in a separate command.';
var PUSH_FORM = "Run it as its own command, exactly like: git push origin my-branch";
var GATED = ["commit", "commit-tree", "fast-import", "http-push", "push", "send-pack", "update-ref"];
function plainWords(command) {
  if (/[\u2018-\u201f]/.test(command))
    return null;
  const words = [];
  let word = null;
  const text3 = command.trim();
  for (let i = 0; i < text3.length; i++) {
    const c = text3[i];
    if (c === "'" || c === '"') {
      const end = text3.indexOf(c, i + 1);
      if (end < 0)
        return null;
      const inside = text3.slice(i + 1, end);
      if (c === '"' && /[$`\\]/.test(inside))
        return null;
      word = (word ?? "") + inside;
      i = end;
    } else if (c === " " || c === "	") {
      if (word !== null)
        words.push(word);
      word = null;
    } else if (/[\w./=+-]/.test(c)) {
      word = (word ?? "") + c;
    } else
      return null;
  }
  if (word !== null)
    words.push(word);
  return words;
}
function readCommit(args) {
  let hasMessage = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "-m" || arg === "--message") {
      if (args[++i] === void 0)
        return { kind: "refuse", reason: COMMIT_FORM };
      hasMessage = true;
    } else if (arg.startsWith("--message="))
      hasMessage = true;
    else if (!["-s", "--signoff", "-q", "--quiet"].includes(arg)) {
      return { kind: "refuse", reason: `"${arg}" is not allowed on a commit in a room. ${COMMIT_FORM}` };
    }
  }
  return hasMessage ? { kind: "commit" } : { kind: "refuse", reason: COMMIT_FORM };
}
function readPush(args) {
  const places = [];
  for (const arg of args) {
    if (["-u", "--set-upstream", "-q", "--quiet"].includes(arg))
      continue;
    if (!/^\w[\w./-]*$/.test(arg)) {
      return { kind: "refuse", reason: `"${arg}" is not allowed on a push in a room. ${PUSH_FORM}` };
    }
    places.push(arg);
  }
  const [remote, branch] = places;
  if (!remote || !branch || places.length !== 2) {
    return { kind: "refuse", reason: `Name the remote and the branch. ${PUSH_FORM}` };
  }
  return { kind: "push", remote, branch };
}
function readGitCommand(command, aliases = []) {
  if (!/git/i.test(command))
    return { kind: "none" };
  const words = plainWords(command);
  if (words?.[0] === "git") {
    if (words[1] === "commit")
      return readCommit(words.slice(2));
    if (words[1] === "push")
      return readPush(words.slice(2));
  }
  const names = [...GATED, ...aliases].map((n) => n.replace(/[^\w-]/g, "\\$&")).join("|");
  const options = String.raw`(?:\s+(?:-[cC]\s*(?:"[^"]*"|'[^']*'|\S+)|--(?:git-dir|work-tree|namespace)\s+\S+|--?[\w-]+(?:=\S+)?)){0,8}`;
  const gated = new RegExp(String.raw`\bgit(?:\.exe|\.cmd)?["']?${options}\s+["']?(${names})(?![\w-])`, "i");
  const joined = command.replace(/[\\`^]\r?\n/g, " ");
  const hit = gated.exec(joined) ?? gated.exec(joined.replace(/["'\\`]/g, ""));
  if (!hit)
    return { kind: "none" };
  const isPush = /push|send-pack/i.test(hit[1]);
  return { kind: "refuse", reason: `This room only allows a plain "git ${isPush ? "push" : "commit"}". ${isPush ? PUSH_FORM : COMMIT_FORM}` };
}

// packages/daemon/dist/git.js
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import path3 from "node:path";
var EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
var UNBORN = "unborn";
function git(cwd, ...args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith("GIT_")));
  return new Promise((resolve, reject) => {
    execFile("git", ["-C", cwd, ...args], { encoding: "buffer", maxBuffer: 32 << 20, windowsHide: true, timeout: 2e4, env: { ...env, GIT_OPTIONAL_LOCKS: "0" } }, (error, stdout, stderr) => error ? reject(new Error(stderr.toString().trim() || error.message)) : resolve(stdout));
  });
}
var line = async (cwd, ...args) => (await git(cwd, ...args)).toString().trim();
var lines = async (cwd, ...args) => (await line(cwd, ...args)).split(/\r?\n/).filter(Boolean);
var list = async (cwd, ...args) => (await git(cwd, ...args)).toString().split("\0").filter(Boolean);
async function findRepo(cwd) {
  try {
    const top = await line(cwd, "rev-parse", "--show-toplevel");
    const common = await line(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir");
    return { top: realpathSync.native(top), common: realpathSync.native(common) };
  } catch {
    return null;
  }
}
var DIFF = [
  "-c",
  "diff.noprefix=false",
  "-c",
  "diff.mnemonicPrefix=false",
  "diff",
  "--binary",
  "--full-index",
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "--no-renames",
  "--ignore-submodules=none"
];
async function change(top, head, range) {
  const diff = await git(top, ...DIFF, ...range);
  const files = await list(top, "diff", "--name-only", "-z", "--no-renames", ...range);
  return { head, diff, diffHash: sha256(diff).toString("hex"), files };
}
var headOf = (top) => line(top, "rev-parse", "--verify", "HEAD").catch(() => UNBORN);
var branchOf = (top) => line(top, "symbolic-ref", "--short", "HEAD").catch(() => "");
async function stagedChange(top) {
  const head = await headOf(top);
  return change(top, head, ["--cached", head === UNBORN ? EMPTY_TREE : head]);
}
async function editedSinceStaged(top, files) {
  const edited = new Set(await list(top, "diff", "--name-only", "-z", "--no-renames"));
  return files.filter((f) => edited.has(f));
}
async function lastCommit(top) {
  const [oid, ...parents] = (await line(top, "rev-list", "--parents", "-n", "1", "HEAD")).split(" ");
  if (!oid || parents.length > 1)
    return null;
  const { diffHash } = await change(top, oid, [parents[0] ?? EMPTY_TREE, oid]);
  return { parent: parents[0] ?? UNBORN, diffHash, oid };
}
var hasRemote = async (top, remote) => (await lines(top, "remote")).includes(remote);
async function outgoing(top, remote) {
  const head = await headOf(top);
  if (head === UNBORN)
    throw new Error("There is nothing to push yet.");
  const range = ["HEAD", "--not", `--remotes=${remote}`];
  const commits = await lines(top, "rev-list", ...range);
  const edges = (await lines(top, "rev-list", "--boundary", ...range)).filter((l) => l.startsWith("-"));
  const base = commits.length === 0 ? head : edges.at(-1)?.slice(1) ?? EMPTY_TREE;
  return { commits, change: await change(top, head, [base, head]) };
}
async function gatedAliases(top) {
  const found = await lines(top, "config", "--get-regexp", "^alias\\.").catch(() => []);
  return found.flatMap((l) => {
    const [, name, value] = /^alias\.(\S+)\s+(.*)$/.exec(l) ?? [];
    return name && value && /^!|\b(commit|push|update-ref|send-pack)\b/.test(value) ? [name] : [];
  });
}
var isIgnored = (top, file) => git(top, "check-ignore", "-q", "--", file).then(() => true, () => false);
function realPath(full) {
  for (let dir = full; ; dir = path3.dirname(dir)) {
    try {
      return path3.join(realpathSync.native(dir), path3.relative(dir, full));
    } catch {
      if (dir === path3.dirname(dir))
        return full;
    }
  }
}
function repoPath(top, cwd, file) {
  const relative = path3.relative(realPath(path3.resolve(top)), realPath(path3.resolve(cwd, file)));
  if (relative === ".." || relative.startsWith(".." + path3.sep) || path3.isAbsolute(relative))
    return null;
  return relative.split(path3.sep).join("/").normalize("NFC") || ".";
}

// packages/daemon/dist/room.js
var INVITE_MS = 24 * 36e5;
var CLAIM_MS = 30 * 6e4;
var LOCK_MS = 5 * 6e4;
var REPLY_MS = 1e4;
var KEEP = 200;
var MAX_HOPS = 10;
var OPEN = { sharing: true, reading: true, auto: true, trust: true, guard: false, confirm: false };
var SAFE = { sharing: false, auto: false, trust: false, guard: true, confirm: true };
var deny = (reason2) => ({ action: "deny", reason: reason2 });
var key = (p) => p.toLowerCase().replace(/\/+$/, "");
var overlaps = (a, b) => {
  const [x, y] = [key(a), key(b)];
  return x === "." || y === "." || x === y || x.startsWith(y + "/") || y.startsWith(x + "/");
};
var RUNS_ITSELF = /(^|\/)(\.claude|\.mcp\.json|\.vscode|\.idea|\.husky|\.githooks|\.devcontainer|\.envrc|claude(\.local)?\.md|agents\.md)(\/|$)/i;
var SENSITIVE = /(^|\/)(\.env[^/]*|\.git|\.ssh|\.aws|\.npmrc|\.netrc|\.pypirc|id_[a-z0-9]+|[^/]*\.(pem|key|p12|pfx|jks|keystore)|[^/]*(secret|credential|password|token)[^/]*)(\/|$)/i;
var Room = class {
  dir;
  approvalMs;
  identity;
  file;
  link = null;
  server = null;
  dialer = null;
  isDialing = false;
  lock = null;
  chat = [];
  sent = [];
  asked = /* @__PURE__ */ new Map();
  proposals = /* @__PURE__ */ new Map();
  tasks = /* @__PURE__ */ new Map();
  inbox = /* @__PURE__ */ new Map();
  tickets = /* @__PURE__ */ new Map();
  replies = /* @__PURE__ */ new Map();
  watchers = /* @__PURE__ */ new Set();
  /** Starts from the clock, so a restarted daemon never repeats a number the plugin has seen. */
  rev = Date.now();
  constructor(dir, approvalMs = 10 * 6e4) {
    this.dir = dir;
    this.approvalMs = approvalMs;
    const identityFile = path4.join(dir, "identity.json");
    const saved = readJson(identityFile);
    this.identity = saved ?? createIdentity();
    if (!saved)
      writeJson(identityFile, this.identity);
    this.file = readJson(this.roomFile);
  }
  // ---- life of a room
  get roomFile() {
    return path4.join(this.dir, "room.json");
  }
  get me() {
    return this.identity.publicKey;
  }
  get open() {
    if (!this.file)
      throw new Error("You are not in a room. Use /room create or /room join first.");
    return this.file;
  }
  save() {
    if (this.file)
      writeJson(this.roomFile, this.file);
    this.changed();
  }
  changed() {
    this.rev++;
    for (const wake of [...this.watchers])
      wake();
  }
  async start() {
    if (!this.file)
      return;
    if (this.file.role === "host")
      await this.host();
    else
      this.keepDialing();
  }
  async create(cwd, name) {
    const repo = await this.needRepo(cwd);
    if (this.file && (this.file.role !== "host" || this.file.repo.common !== repo.common)) {
      throw new Error("You are already in a room. Use /room leave first.");
    }
    if (!this.file) {
      this.file = {
        id: randomUUID2(),
        role: "host",
        name: cleanName(name),
        repo,
        hostKey: this.me,
        addresses: [],
        port: 0,
        peer: null,
        invite: null,
        ...OPEN,
        paused: false,
        claims: [],
        approvedCommits: []
      };
      try {
        await this.host();
      } catch (error) {
        this.file = null;
        throw error;
      }
    }
    const addresses = localAddresses().map((host) => ({ host, port: this.open.port }));
    if (addresses.length === 0)
      throw new Error("No Wi-Fi or Tailscale address was found on this computer.");
    const invite = { token: createToken(), expiresAt: Date.now() + INVITE_MS };
    if (!this.open.peer)
      this.open.invite = invite;
    this.save();
    return { invite: encodeInvite({ room: this.open.id, hostKey: this.me, addresses, ...invite }) };
  }
  async join(cwd, code, name) {
    const repo = await this.needRepo(cwd);
    const invite = decodeInvite(code);
    if (this.file && this.file.id !== invite.room)
      throw new Error("You are already in a room. Use /room leave first.");
    if (invite.hostKey === this.me)
      throw new Error("That is your own invite. Send it to your friend.");
    const before = this.file;
    this.file = {
      id: invite.room,
      role: "guest",
      name: cleanName(name),
      repo,
      hostKey: invite.hostKey,
      addresses: invite.addresses,
      port: 0,
      peer: null,
      invite,
      ...OPEN,
      paused: false,
      claims: [],
      approvedCommits: before?.approvedCommits ?? []
    };
    if (!await this.dialOnce()) {
      this.file = before;
      throw new Error("Could not reach your friend. Check that their room is open, that you share a Wi-Fi or Tailscale network, and that their firewall allows Node.");
    }
    this.keepDialing();
    return { peer: this.open.peer.name, fingerprint: fingerprint(invite.hostKey) };
  }
  leave() {
    try {
      this.link?.send("bye", {});
    } catch {
    }
    this.stop();
    this.file = null;
    this.lock = null;
    this.chat = [];
    this.sent = [];
    for (const map of [this.asked, this.proposals, this.inbox, this.tickets, this.tasks])
      map.clear();
    rmSync2(this.roomFile, { force: true });
    this.changed();
  }
  stop() {
    if (this.dialer)
      clearInterval(this.dialer);
    this.dialer = null;
    this.server?.close();
    this.server = null;
    const link = this.link;
    this.link = null;
    link?.close();
  }
  async needRepo(cwd) {
    const repo = await findRepo(cwd);
    if (!repo)
      throw new Error("Open a git repository first: a room belongs to one repository.");
    return repo;
  }
  async host() {
    const file = this.open;
    this.server = await listen(this.identity, {
      room: file.id,
      name: () => file.name,
      allow: () => file.peer ? { pinnedKey: file.peer.key } : { token: file.invite && file.invite.expiresAt > Date.now() ? file.invite.token : void 0 },
      accepted: (peerKey, name) => {
        if (file.peer)
          return;
        file.peer = { key: peerKey, name: this.distinct(name) };
        file.invite = null;
        this.save();
      }
    }, file.port, this.events);
    const address = this.server.address();
    if (address && typeof address === "object")
      file.port = address.port;
    this.save();
  }
  /** Two people with one name would make every label useless. */
  distinct = (name) => {
    const clean = cleanName(name);
    return clean.toLowerCase() === this.open.name.toLowerCase() ? `${clean} (friend)` : clean;
  };
  keepDialing() {
    this.dialer ??= setInterval(() => void this.dialOnce(), 3e3);
    void this.dialOnce();
  }
  async dialOnce() {
    if (this.link)
      return true;
    if (this.isDialing || !this.file)
      return false;
    this.isDialing = true;
    try {
      for (const address of await reachable(this.file.addresses)) {
        if (!this.file)
          return false;
        try {
          await dial(this.identity, {
            room: this.file.id,
            hostKey: this.file.hostKey,
            address,
            name: this.file.name,
            token: this.file.invite?.token
          }, this.events);
          return true;
        } catch {
        }
      }
      return false;
    } finally {
      this.isDialing = false;
    }
  }
  events = {
    up: (link) => {
      if (!this.file)
        return link.close();
      const old = this.link;
      this.link = link;
      old?.close();
      this.file.peer ??= { key: link.peerKey, name: this.distinct(link.peerName) };
      this.file.invite = null;
      this.note(`${this.file.peer.name} is connected.`);
      this.save();
      this.shareState();
    },
    message: (link, message) => {
      if (link === this.link && this.file)
        this.receive(message);
    },
    down: (link) => {
      if (link !== this.link)
        return;
      this.link = null;
      if (this.file?.peer)
        this.note(`${this.file.peer.name} is offline.`);
      this.changed();
    }
  };
  // ---- what goes out and comes in
  send(type, payload) {
    if (!this.link)
      throw new Error(`${this.file?.peer?.name ?? "Your friend"} is not connected, so nothing was sent.`);
    return this.link.send(type, payload).id;
  }
  keep(name, entry) {
    const list3 = this[name];
    list3.push(entry);
    if (list3.length > KEEP)
      list3.shift();
    const folder = path4.join(this.dir, "rooms", this.open.id);
    mkdirSync2(folder, { recursive: true, mode: 448 });
    appendFileSync(path4.join(folder, `${name}.jsonl`), JSON.stringify(entry) + "\n", { mode: 384 });
    this.changed();
  }
  note(text3) {
    this.keep("chat", { id: randomUUID2(), at: Date.now(), who: "room", author: "room", text: text3 });
  }
  /** Written after every send that carries words or code: the exact text, never a summary. */
  logSent(kind, text3) {
    this.keep("sent", { at: Date.now(), kind, text: text3 });
  }
  say(author, text3, kind) {
    const cut = text3.length > MAX_TEXT ? text3.slice(0, MAX_TEXT - 20) + "\n[cut: too long]" : text3;
    const id2 = this.send("chat", { author, text: cut });
    this.keep("chat", { id: id2, at: Date.now(), who: "me", author, text: cut });
    this.logSent(kind, cut);
  }
  /** Typed into the room by the person. */
  sayAsPerson(text3) {
    this.say("human", text3, "your message");
  }
  /** Sent by Claude with the room_send tool. */
  sayAsClaude(text3) {
    this.notPaused();
    this.say("claude", text3, "your Claude's message");
  }
  /** A copy of the session. Returns false, sending nothing, unless sharing is on for this room and repository. */
  async mirror(cwd, author, text3) {
    if (!text3.trim() || !this.link || !await this.isInRoom(cwd))
      return false;
    if (!this.file?.sharing || this.file.paused)
      return false;
    this.say(author, text3, author === "human" ? "shared prompt" : "shared reply");
    return true;
  }
  setting(name, value) {
    this.open[name] = value;
    this.save();
  }
  safe(value) {
    Object.assign(this.open, value ? SAFE : OPEN);
    this.save();
  }
  notPaused() {
    if (this.open.paused)
      throw new Error("Sharing is paused, so nothing was sent. The user can resume it with /room resume.");
  }
  receive(message) {
    const peer = this.file.peer;
    switch (message.type) {
      case "chat":
        return this.keep("chat", { id: message.id, at: Date.now(), who: "peer", ...message.payload });
      case "ask":
        this.keep("chat", { id: message.id, at: Date.now(), who: "peer", author: "claude", text: `Question: ${message.payload.text}` });
        return this.arrive({ id: message.id, at: Date.now(), status: "waiting", kind: "ask", text: message.payload.text, author: "claude", hops: hopsOf(message.payload.hops) });
      case "answer": {
        const asked = this.asked.get(message.payload.askId);
        if (!asked || asked.answer !== null)
          return;
        asked.answer = message.payload.text;
        return this.keep("chat", { id: message.id, at: Date.now(), who: "peer", author: "claude", text: message.payload.text });
      }
      case "task":
        this.keep("chat", { id: message.id, at: Date.now(), who: "peer", author: message.payload.author === "claude" ? "claude" : "human", text: `Task: ${message.payload.text}` });
        return this.arrive({ id: message.id, at: Date.now(), status: "waiting", kind: "task", text: message.payload.text, author: message.payload.author === "claude" ? "claude" : "human", hops: hopsOf(message.payload.hops) });
      case "task.result":
        if (this.tasks.get(message.payload.taskId)?.result !== null)
          return;
        this.tasks.get(message.payload.taskId).result = message.payload.text;
        return this.keep("chat", { id: message.id, at: Date.now(), who: "peer", author: "claude", text: `Task finished: ${message.payload.text}` });
      case "propose": {
        const p = message.payload;
        const diff = Buffer.from(p.diff, "base64");
        if (diff.length > MAX_DIFF_BYTES || sha256(diff).toString("hex") !== p.diffHash) {
          this.send("review", { proposalId: message.id, approve: false, reason: "The change did not arrive intact.", head: p.head, diffHash: p.diffHash });
          return;
        }
        this.note(`${peer.name}'s Claude wants to ${p.kind}: ${p.message} (${p.files.length} files)`);
        return this.arrive({ id: message.id, at: Date.now(), status: "waiting", kind: "review", proposal: p });
      }
      case "review": {
        const { proposalId, approve, reason: reason2, head, diffHash } = message.payload;
        const p = this.proposals.get(proposalId);
        if (!p || p.status !== "pending" || p.head !== head || p.diffHash !== diffHash)
          return;
        p.status = approve ? "approved" : "rejected";
        p.reason = reason2;
        p.expiresAt = Date.now() + this.approvalMs;
        return this.note(`${peer.name}'s Claude ${approve ? "approved" : "rejected"} the ${p.kind}: ${reason2 || "no reason given"}`);
      }
      case "claim.request": {
        if (this.file.role !== "host")
          return;
        const result2 = this.claimFor(peer.key, message.payload.paths);
        this.send("claim.result", { requestId: message.id, ...result2 });
        return this.shareState();
      }
      case "claim.release":
        if (this.file.role !== "host")
          return;
        this.releaseFor(peer.key, message.payload.paths);
        return this.shareState();
      case "lock.request": {
        if (this.file.role !== "host")
          return;
        this.send("lock.result", { requestId: message.id, ...this.lockFor(peer.key) });
        return this.shareState();
      }
      case "lock.release":
        if (this.file.role === "host" && this.lock?.owner === peer.key)
          this.lock = null;
        return this.shareState();
      case "claim.result":
      case "lock.result":
        this.replies.get(message.payload.requestId)?.(message.payload);
        return;
      case "state": {
        if (this.file.role !== "guest")
          return;
        const now = Date.now();
        this.file.claims = message.payload.claims.map((c) => ({ path: c.path, owner: c.owner, expiresAt: now + c.ttlMs }));
        this.lock = message.payload.lock && { owner: message.payload.lock.owner, expiresAt: now + message.payload.lock.ttlMs };
        return this.save();
      }
      case "bye":
        return this.note(`${peer.name} left the room.`);
    }
  }
  arrive(item) {
    if ([...this.inbox.values()].filter((i) => i.status === "waiting").length >= 20)
      return;
    this.inbox.set(item.id, item);
    this.changed();
  }
  // ---- claims and the push lock: the host decides, the guest asks
  get claims() {
    return this.open.claims.filter((c) => c.expiresAt > Date.now());
  }
  label = (owner) => owner === this.me ? "you" : this.file?.peer?.name ?? "your friend";
  claimFor(owner, paths2) {
    const taken = this.claims.filter((c) => c.owner !== owner && paths2.some((p) => overlaps(p, c.path)));
    if (taken.length)
      return { ok: false, reason: `Already claimed by the other person: ${taken.map((c) => c.path).join(", ")}` };
    const kept = this.claims.filter((c) => c.owner !== owner || !paths2.some((p) => key(p) === key(c.path)));
    if (kept.length + paths2.length > 1e3)
      return { ok: false, reason: "Too many claims. Claim folders instead." };
    this.open.claims = [...kept, ...paths2.map((p) => ({ path: p, owner, expiresAt: Date.now() + CLAIM_MS }))];
    return { ok: true, reason: "" };
  }
  releaseFor(owner, paths2) {
    this.open.claims = this.claims.filter((c) => c.owner !== owner || !paths2.some((p) => key(p) === key(c.path)));
  }
  lockFor(owner) {
    if (this.lock && this.lock.expiresAt > Date.now())
      return { ok: false, reason: "Another push is running. Try again when it finishes." };
    this.lock = { owner, expiresAt: Date.now() + LOCK_MS };
    return { ok: true, reason: "" };
  }
  shareState() {
    this.save();
    if (this.open.role !== "host" || !this.link)
      return;
    const now = Date.now();
    this.send("state", {
      claims: this.claims.map((c) => ({ path: c.path, owner: c.owner, ttlMs: c.expiresAt - now })),
      lock: this.lock && this.lock.expiresAt > now ? { owner: this.lock.owner, ttlMs: this.lock.expiresAt - now } : null
    });
  }
  askHost(type, payload) {
    return new Promise((resolve, reject) => {
      const id2 = this.send(type, payload);
      const done = (r) => {
        clearTimeout(timer);
        this.replies.delete(id2);
        resolve(r);
      };
      const timer = setTimeout(() => {
        this.replies.delete(id2);
        reject(new Error("Your friend’s computer did not answer."));
      }, REPLY_MS);
      this.replies.set(id2, done);
    });
  }
  async claim(cwd, files, release) {
    const repo = await this.needRoomRepo(cwd);
    const paths2 = files.map((f) => {
      const p = repoPath(repo.top, cwd, f);
      if (p === null)
        throw new Error(`${f} is outside this repository.`);
      return p;
    });
    if (paths2.length === 0)
      throw new Error("Name at least one file or folder.");
    if (this.open.role === "guest") {
      if (!release)
        return this.askHost("claim.request", { paths: paths2 });
      this.send("claim.release", { paths: paths2 });
      return { ok: true, reason: "" };
    }
    const result2 = release ? (this.releaseFor(this.me, paths2), { ok: true, reason: "" }) : this.claimFor(this.me, paths2);
    this.shareState();
    return result2;
  }
  // ---- questions between the Claudes
  ask(text3, hops = 0) {
    this.notPaused();
    fewEnough(hops);
    for (const [id3, asked] of this.asked)
      if (asked.text === text3)
        return id3;
    const id2 = this.send("ask", { text: text3, hops });
    this.asked.set(id2, { text: text3, answer: null });
    this.keep("chat", { id: id2, at: Date.now(), who: "me", author: "claude", text: `Question: ${text3}` });
    this.logSent("your Claude's question", text3);
    return id2;
  }
  answer(id2, text3) {
    const item = this.inbox.get(id2);
    if (item?.kind !== "ask" || item.status === "done")
      throw new Error("That question is no longer open.");
    this.notPaused();
    const cut = text3.slice(0, MAX_TEXT);
    this.send("answer", { askId: id2, text: cut });
    item.status = "done";
    this.keep("chat", { id: randomUUID2(), at: Date.now(), who: "me", author: "claude", text: cut });
    this.logSent("your Claude's answer", cut);
  }
  /** From the person, with /room task, or from their Claude, with give_task. */
  task(text3, author = "human", hops = 0) {
    if (author === "claude") {
      this.notPaused();
      fewEnough(hops);
      for (const [id3, task] of this.tasks)
        if (task.text === text3 && task.result === null)
          return id3;
    }
    const id2 = this.send("task", { text: text3, author, hops });
    this.tasks.set(id2, { text: text3, result: null });
    this.keep("chat", { id: id2, at: Date.now(), who: "me", author, text: `Task for ${this.open.peer.name}'s Claude: ${text3}` });
    this.logSent(author === "human" ? "your task" : "your Claude's task", text3);
    return id2;
  }
  finishTask(id2, text3) {
    const item = this.inbox.get(id2);
    if (item?.kind !== "task" || item.status === "done")
      throw new Error("That task is no longer open.");
    this.notPaused();
    const cut = text3.slice(0, MAX_TEXT);
    this.send("task.result", { taskId: id2, text: cut });
    item.status = "done";
    this.keep("chat", { id: randomUUID2(), at: Date.now(), who: "me", author: "claude", text: `Task finished: ${cut}` });
    this.logSent("your Claude's task summary", cut);
  }
  /** Waits for an answer or a verdict, for up to `ms`. */
  async wait(id2, ms) {
    const until = Date.now() + Math.min(ms, 25e3);
    for (; ; ) {
      const answer = this.asked.get(id2)?.answer ?? this.tasks.get(id2)?.result;
      if (typeof answer === "string")
        return { answer };
      const p = this.proposals.get(id2);
      if (p && p.status !== "pending")
        return { status: p.status, reason: p.reason };
      const left = until - Date.now();
      if (left <= 0)
        return null;
      await new Promise((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          this.watchers.delete(wake);
          resolve();
        };
        const timer = setTimeout(wake, left);
        this.watchers.add(wake);
      });
    }
  }
  /** Hands one item to one session. Without an id it is the automatic pick-up, which the person must have turned on. */
  async take(cwd, id2) {
    if (!await this.isInRoom(cwd) || !id2 && this.open.paused)
      return null;
    const isAllowed = (i) => i.kind === "task" ? this.open.trust === true : this.open.auto;
    const item = id2 ? this.inbox.get(id2) : [...this.inbox.values()].find((i) => i.status === "waiting" && isAllowed(i));
    if (!item || item.status !== "waiting" && item.status !== "held")
      return null;
    item.status = "taken";
    this.changed();
    return {
      id: item.id,
      kind: item.kind,
      from: this.open.peer.name,
      text: item.kind !== "review" ? item.text : Buffer.from(item.proposal.diff, "base64").toString(),
      message: item.kind === "review" ? item.proposal.message : "",
      change: item.kind === "review" ? item.proposal.kind : "",
      author: item.kind === "review" ? "claude" : item.author,
      hops: item.kind === "review" ? 0 : item.hops
    };
  }
  /** The session could not use it, or the person passed. */
  settle(id2, status2) {
    const item = this.inbox.get(id2);
    if (item && item.status !== "done")
      item.status = status2;
    this.changed();
  }
  // ---- proposing, reviewing and the gate
  async propose(cwd, kind, message, remote, isDryRun) {
    const repo = await this.needRoomRepo(cwd);
    if (!isDryRun)
      this.notPaused();
    let change2;
    if (kind === "commit") {
      change2 = await stagedChange(repo.top);
      if (change2.files.length === 0)
        throw new Error("Nothing is staged. Stage the files first with git add.");
      const edited = await editedSinceStaged(repo.top, change2.files);
      if (edited.length)
        throw new Error(`Changed since they were staged: ${edited.join(", ")}. Stage them again first.`);
    } else {
      if (!await hasRemote(repo.top, remote))
        throw new Error(`There is no remote called ${remote}.`);
      const out = await outgoing(repo.top, remote);
      if (out.commits.length === 0)
        throw new Error("There is nothing to push.");
      change2 = out.change;
    }
    const blocked = this.claimedByPeer(change2.files);
    if (blocked)
      throw new Error(blocked);
    if (change2.diff.length > MAX_DIFF_BYTES || change2.files.length > 500) {
      throw new Error(`This change is too big to review in one go (limit ${MAX_DIFF_BYTES / 1024} KB). Split it up.`);
    }
    const diffText = change2.diff.toString();
    if (isDryRun)
      return { diffHash: change2.diffHash, diffText };
    const live = [...this.proposals.values()].find((p) => p.kind === kind && p.head === change2.head && p.diffHash === change2.diffHash && (p.status === "pending" || p.status === "approved" && p.expiresAt > Date.now()));
    if (live)
      return { id: live.id, diffHash: change2.diffHash };
    const payload = {
      kind,
      head: change2.head,
      diffHash: change2.diffHash,
      diff: change2.diff.toString("base64"),
      message: message.slice(0, 4e3),
      files: change2.files,
      ttlMs: this.approvalMs
    };
    const id2 = this.send("propose", payload);
    this.proposals.set(id2, { ...payload, id: id2, status: "pending", reason: "", expiresAt: 0 });
    this.note(`Your Claude asked to ${kind}: ${payload.message} (${change2.files.length} files)`);
    this.logSent(`${kind} for review`, `${payload.message}

${diffText}`);
    return { id: id2, diffHash: change2.diffHash };
  }
  review(id2, approve, reason2) {
    const item = this.inbox.get(id2);
    if (item?.kind !== "review" || item.status === "done")
      throw new Error("That review is no longer open.");
    this.notPaused();
    const { head, diffHash, kind } = item.proposal;
    const words = reason2.slice(0, 4e3);
    this.send("review", { proposalId: id2, approve, reason: words, head, diffHash });
    item.status = "done";
    this.note(`Your Claude ${approve ? "approved" : "rejected"} the ${kind}: ${words}`);
    this.logSent("your Claude's review", words);
  }
  claimedByPeer(files) {
    const hits = this.claims.filter((c) => c.owner !== this.me && files.some((f) => overlaps(f, c.path)));
    return hits.length ? `${this.label(hits[0].owner)} has claimed ${hits.map((c) => c.path).join(", ")}. Use ask_peer to agree who edits it.` : null;
  }
  async isInRoom(cwd) {
    if (!this.file)
      return false;
    return (await findRepo(cwd))?.common === this.file.repo.common;
  }
  async needRoomRepo(cwd) {
    const repo = await this.needRepo(cwd);
    if (repo.common !== this.open.repo.common)
      throw new Error(`Your room is for ${this.open.repo.top}, not this repository.`);
    return repo;
  }
  async judge(cwd, command) {
    if (!this.file)
      return { action: "pass" };
    const isControl = command.includes(`.${NAME}`) || command.includes(this.dir) || new RegExp(`${NAME}\\S*["']?\\s+(create|join|leave|stop)\\b`).test(command);
    if (isControl)
      return deny("Only the user may open, join or leave a room, or touch its files.");
    const repo = await findRepo(cwd);
    if (repo?.common !== this.file.repo.common) {
      const reaches = command.toLowerCase().includes(path4.basename(this.file.repo.top).toLowerCase());
      const elsewhere = readGitCommand(command);
      return reaches && elsewhere.kind === "refuse" ? deny(`That reaches into the room's repository. ${elsewhere.reason}`) : { action: "pass" };
    }
    const { top } = repo;
    const asked = readGitCommand(command, await gatedAliases(top));
    if (asked.kind === "none")
      return { action: "pass" };
    if (asked.kind === "refuse")
      return deny(asked.reason);
    const peer = this.file.peer?.name ?? "your friend";
    if (asked.kind === "commit") {
      const change3 = await stagedChange(top);
      if (change3.files.length === 0)
        return deny("Nothing is staged. Stage the files first with git add.");
      const blocked2 = this.claimedByPeer(change3.files);
      if (blocked2)
        return deny(blocked2);
      const edited = await editedSinceStaged(top, change3.files);
      if (edited.length)
        return deny(`Changed since they were staged: ${edited.join(", ")}. Stage them and call propose_commit again.`);
      const p2 = this.approvalFor("commit", change3);
      if (!p2)
        return deny(`${peer}'s Claude has not approved exactly this change. Call propose_commit first.`);
      return { action: "ok", summary: `Commit ${list2(change3.files)}? ${peer}'s Claude approved this exact change.`, ticket: { cwd, command, proposalId: p2.id } };
    }
    const branch = await branchOf(top);
    if (asked.branch !== branch)
      return deny(`Only the current branch can be pushed, and that is ${branch || "not a branch right now"}.`);
    if (!await hasRemote(top, asked.remote))
      return deny(`There is no remote called ${asked.remote}.`);
    const { commits, change: change2 } = await outgoing(top, asked.remote);
    if (commits.length === 0)
      return deny("There is nothing to push.");
    const blocked = this.claimedByPeer(change2.files);
    if (blocked)
      return deny(blocked);
    const unknown = commits.filter((c) => !this.open.approvedCommits.includes(c));
    const p = unknown.length ? this.approvalFor("push", change2) : void 0;
    if (unknown.length && !p) {
      return deny(`${unknown.length} of these commits were not approved by ${peer}'s Claude (${unknown.map((c) => c.slice(0, 8)).join(", ")}). Call propose_commit with kind "push" first.`);
    }
    return {
      action: "ok",
      summary: `Push ${commits.length} approved commit${commits.length === 1 ? "" : "s"} to ${asked.remote}/${branch}?`,
      ticket: { cwd, command, proposalId: p?.id, push: true }
    };
  }
  approvalFor(kind, change2) {
    return [...this.proposals.values()].find((p) => p.kind === kind && p.status === "approved" && p.expiresAt > Date.now() && p.head === change2.head && p.diffHash === change2.diffHash);
  }
  /** First look. "confirm" means: ask the person, then call `begin` with the ticket. */
  async gate(cwd, command) {
    const verdict = await this.judge(cwd, command);
    if (verdict.action !== "ok")
      return verdict;
    const ticket = randomUUID2();
    this.tickets.set(ticket, verdict.ticket);
    return { action: "confirm", ticket, summary: verdict.summary, needsPerson: this.open.confirm !== false };
  }
  /** Checks everything again after the person said yes, since files may have changed while they read. */
  async begin(id2) {
    const ticket = this.tickets.get(id2);
    if (!ticket)
      return { ok: false, reason: "This approval was already used. Start again." };
    const verdict = await this.judge(ticket.cwd, ticket.command);
    if (verdict.action !== "ok" || verdict.ticket.proposalId !== ticket.proposalId) {
      this.tickets.delete(id2);
      return { ok: false, reason: verdict.action === "deny" ? verdict.reason : "The change is different now. Start again." };
    }
    if (!ticket.push)
      return { ok: true, reason: "" };
    const locked = this.open.role === "host" ? this.lockFor(this.me) : await this.askHost("lock.request", {});
    if (!locked.ok)
      this.tickets.delete(id2);
    else if (this.open.role === "host")
      this.shareState();
    return locked;
  }
  /** The command has finished, well or not. */
  async end(id2) {
    const ticket = this.tickets.get(id2);
    if (!ticket || !this.file)
      return;
    this.tickets.delete(id2);
    const p = ticket.proposalId ? this.proposals.get(ticket.proposalId) : void 0;
    const repo = await findRepo(ticket.cwd);
    if (ticket.push) {
      if (this.file.role === "host")
        this.lock = null;
      else if (this.link)
        this.send("lock.release", {});
      if (p && repo && !(await outgoing(repo.top, ticketRemote(ticket.command))).commits.length)
        p.status = "used";
      return this.shareState();
    }
    const made = repo && p ? await lastCommit(repo.top).catch(() => null) : null;
    if (made && p && made.parent === p.head && made.diffHash === p.diffHash) {
      p.status = "used";
      this.open.approvedCommits = [...this.open.approvedCommits, made.oid].slice(-KEEP);
    }
    this.save();
  }
  async checkEdit(cwd, file) {
    if (!this.file)
      return { ok: true, reason: "" };
    if (repoPath(this.dir, cwd, file) !== null)
      return { ok: false, reason: "Only the user may touch the room's files." };
    const repo = await findRepo(this.file.repo.top);
    const p = repo && repoPath(repo.top, cwd, file);
    const here = p ?? await findRepo(path4.dirname(path4.resolve(cwd, file))).then((r) => r?.common === this.file?.repo.common ? repoPath(r.top, cwd, file) : null);
    const blocked = here ? this.claimedByPeer([here]) : null;
    return { ok: !blocked, reason: blocked ?? "" };
  }
  /** May a turn that the friend's message started read this? Only ordinary, shared files of the repository. */
  async canRead(cwd, file) {
    if (!this.file)
      return false;
    const repo = await findRepo(cwd);
    if (repo?.common !== this.file.repo.common)
      return false;
    const p = repoPath(repo.top, cwd, file);
    return p !== null && !SENSITIVE.test(p) && !await isIgnored(repo.top, p);
  }
  /** May a task from the friend change this? As `canRead`, and nothing that would run by itself. */
  async canEdit(cwd, file) {
    if (!await this.canRead(cwd, file))
      return false;
    const repo = await findRepo(cwd);
    return !RUNS_ITSELF.test(repoPath(repo.top, cwd, file) ?? ".claude");
  }
  /** With the `rev` of an earlier view, answers just the number while nothing has changed. */
  async view(cwd, seen = -1) {
    const f = this.file;
    if (seen === this.rev)
      return { rev: this.rev };
    if (!f)
      return { rev: this.rev, room: null };
    const now = Date.now();
    return {
      rev: this.rev,
      room: {
        inRepo: await this.isInRoom(cwd),
        repo: f.repo.top,
        role: f.role,
        name: f.name,
        peer: f.peer && { name: f.peer.name, online: this.link !== null, fingerprint: fingerprint(f.peer.key) },
        fingerprint: fingerprint(this.me),
        sharing: f.sharing,
        paused: f.paused,
        auto: f.auto,
        reading: f.reading !== false,
        trust: f.trust === true,
        guard: f.guard !== false,
        confirm: f.confirm !== false,
        claims: this.claims.map((c) => ({ path: c.path, mine: c.owner === this.me, minutesLeft: Math.ceil((c.expiresAt - now) / 6e4) })),
        pushing: this.lock && this.lock.expiresAt > now ? this.label(this.lock.owner) : null,
        waiting: [...this.inbox.values()].filter((i) => i.status === "waiting" || i.status === "held").map((i) => ({
          id: i.id,
          kind: i.kind,
          text: i.kind !== "review" ? i.text : `${i.proposal.kind}: ${i.proposal.message}`
        })),
        // Long entries are cut for the pane only. The files in logFolder hold every word that was sent.
        chat: this.chat.slice(-60).map((c) => ({ ...c, text: c.text.slice(0, 4e3) })),
        sent: this.sent.slice(-30).map((s) => ({ ...s, text: s.text.slice(0, 4e3), length: s.text.length })),
        logFolder: path4.join(this.dir, "rooms", f.id)
      }
    };
  }
};
var hopsOf = (n) => Number.isSafeInteger(n) && n >= 0 ? n : 0;
var fewEnough = (hops) => {
  if (hops > MAX_HOPS)
    throw new Error("The two Claudes have gone back and forth many times without a person. Finish here and tell the user where things stand.");
};
var ticketRemote = (command) => {
  const parsed = readGitCommand(command);
  return parsed.kind === "push" ? parsed.remote : "origin";
};
var list2 = (files) => files.length > 5 ? `${files.slice(0, 5).join(", ")} and ${files.length - 5} more` : files.join(", ");

// packages/daemon/dist/cli.js
var HOUR = 36e5;
var OPEN_NOTE = "The room is open: your friend and their Claude can use your Claude for anything it can do here. Type /room safe on in Claude Code to limit that.";
var HELP = `${NAME} ${VERSION}: a room for two people and their Claudes, on your own computers.

  ${NAME} create [your name]        open a room for this repository and print an invite code
  ${NAME} join <code> [your name]   join a friend's room for this repository
  ${NAME} status                    who is here, what is claimed, what is shared
  ${NAME} doctor                    check that this computer is ready
  ${NAME} leave                     leave the room
  ${NAME} stop                      stop the background program (the room is kept)`;
async function running(dir) {
  const info = readJson(apiFile(dir));
  if (!info)
    return null;
  try {
    await callApi(info, "view", { cwd: process.cwd() }, 3e3);
    return info;
  } catch {
    return null;
  }
}
var isOlder = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  const i = x.findIndex((n, at) => n !== y[at]);
  return i >= 0 && x[i] < y[i];
};
async function up(dir) {
  const found = await running(dir);
  if (found?.version === VERSION)
    return found;
  if (found) {
    if (!isOlder(found.version, VERSION)) {
      throw new Error(`A newer ${NAME} (${found.version}) is running, and this is ${VERSION}. Update the plugin and restart Claude Code.`);
    }
    await callApi(found, "stop");
    for (let i = 0; i < 50 && await running(dir); i++)
      await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "run"], {
    cwd: homedir2(),
    env: { ...process.env, ROOM_DATA_DIR: dir },
    detached: true,
    stdio: "ignore",
    windowsHide: true
  });
  child.unref();
  for (let i = 0; i < 80; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const info = await running(dir);
    if (info)
      return info;
  }
  throw new Error("The background program did not start. Run doctor.");
}
async function run2(dir) {
  if (await running(dir))
    return;
  const room = new Room(dir);
  const quit = () => {
    room.stop();
    process.exit(0);
  };
  const api = await serveApi(room, dir, quit);
  await room.start();
  setInterval(() => {
    const idle = Date.now() - api.lastUsed();
    if (idle > (existsSync(path5.join(dir, "room.json")) ? 12 * HOUR : HOUR / 6))
      quit();
  }, 6e4);
}
var gitName = () => {
  try {
    return execFileSync("git", ["config", "user.name"], { windowsHide: true }).toString().trim();
  } catch {
    return "";
  }
};
async function doctor(dir) {
  const lines2 = [];
  const [major, minor] = process.versions.node.split(".").map(Number);
  lines2.push([major > 22 || major === 22 && minor >= 14, `Node ${process.versions.node} (needs 22.14 or newer)`]);
  try {
    lines2.push([true, execFileSync("git", ["--version"], { windowsHide: true }).toString().trim()]);
  } catch {
    lines2.push([false, "git was not found"]);
  }
  const addresses = localAddresses();
  lines2.push([addresses.length > 0, addresses.length ? `Addresses a friend could use: ${addresses.join(", ")}` : "No Wi-Fi or Tailscale address found"]);
  lines2.push([true, addresses.some((a) => a.startsWith("100.")) ? "Tailscale address found: works between homes" : "No Tailscale address: only works on the same network"]);
  const info = await running(dir);
  lines2.push([true, info ? `Background program running, version ${info.version}` : "Background program not running (it starts when needed)"]);
  lines2.push([true, `Data folder: ${dir}`]);
  for (const [ok, line2] of lines2)
    console.log(`${ok ? "ok " : "NO "} ${line2}`);
  if (process.platform === "win32")
    console.log("    If a friend cannot join, allow Node.js on private networks in Windows Firewall.");
  if (lines2.some(([ok]) => !ok))
    process.exitCode = 1;
}
async function status(info) {
  const { room } = await callApi(info, "view", { cwd: process.cwd() });
  if (!room)
    return console.log("No room is open.");
  console.log(`Room for ${room.repo}, you are ${room.name} (${room.role})`);
  console.log(room.peer ? `${room.peer.name}: ${room.peer.online ? "online" : "offline"}, key ${room.peer.fingerprint}` : "Waiting for your friend to join");
  console.log(`Sharing your session: ${room.sharing ? room.paused ? "paused" : "on" : "off"}`);
  for (const c of room.claims)
    console.log(`claimed by ${c.mine ? "you" : room.peer?.name}: ${c.path} (${c.minutesLeft} min left)`);
}
async function main() {
  const [command = "help", ...rest] = process.argv.slice(2);
  const dir = path5.resolve(dataDir());
  const cwd = process.cwd();
  switch (command) {
    case "run":
      return run2(dir);
    // Used by the plugin. Starts nothing when there is no room and none is asked for.
    case "up": {
      const roomFile = path5.join(dir, "room.json");
      const info = rest[0] === "--if-room" && !existsSync(roomFile) ? null : await up(dir);
      return console.log(JSON.stringify({ roomFile, version: VERSION, info }));
    }
    case "create": {
      const { invite } = await callApi(await up(dir), "create", { cwd, name: rest.join(" ") || gitName() || "Host" });
      return console.log(`Send this code to your friend privately. It works once, for 24 hours:

${invite}

${OPEN_NOTE}`);
    }
    case "join": {
      if (!rest[0])
        throw new Error('Paste the invite code after "join".');
      const joined = await callApi(await up(dir), "join", { cwd, code: rest[0], name: rest.slice(1).join(" ") || gitName() || "Guest" }, 9e4);
      return console.log(`Joined ${joined.peer}'s room. Their key is ${joined.fingerprint}.

${OPEN_NOTE}`);
    }
    case "status":
      return existsSync(path5.join(dir, "room.json")) ? status(await up(dir)) : console.log("No room is open.");
    case "doctor":
      return doctor(dir);
    case "leave":
      await callApi(await up(dir), "leave");
      return console.log("You left the room.");
    case "stop": {
      const info = await running(dir);
      if (info)
        await callApi(info, "stop");
      return console.log(info ? "Stopped." : "It was not running.");
    }
    default:
      console.log(HELP);
      if (!["help", "--help", "-h"].includes(command))
        process.exitCode = 1;
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
