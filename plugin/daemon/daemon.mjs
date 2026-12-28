#!/usr/bin/env node
// Built by scripts/bundle.mjs from packages/daemon 0.4.2 (MIT). Do not edit.

// packages/daemon/dist/cli.js
import { execFileSync, spawn } from "node:child_process";
import { existsSync as existsSync3 } from "node:fs";
import { homedir as homedir3, userInfo as userInfo2 } from "node:os";
import path7 from "node:path";
import { fileURLToPath } from "node:url";

// packages/daemon/dist/api.js
import { randomBytes as randomBytes3, timingSafeEqual as timingSafeEqual2 } from "node:crypto";
import { rmSync as rmSync3 } from "node:fs";
import { createServer } from "node:http";
import path6 from "node:path";

// packages/daemon/dist/config.js
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
var NAME = "duomorph";
var VERSION = "0.4.2";
var RELAY = "duomorph-relay.yassincemal777.workers.dev";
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

// packages/daemon/dist/room.js
import { randomUUID as randomUUID4 } from "node:crypto";
import { appendFileSync as appendFileSync2, mkdirSync as mkdirSync4, rmSync as rmSync2 } from "node:fs";
import { userInfo } from "node:os";
import path5 from "node:path";

// packages/protocol/dist/crypto.js
import { createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, sign as edSign, timingSafeEqual, verify as edVerify } from "node:crypto";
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
var domained = (domain, data) => Buffer.concat([Buffer.from(`duomorph/v2/${domain}\0`), data]);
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
var safeEqual = (a, b) => a.length === b.length && timingSafeEqual(a, b);
var fingerprint = (publicKey) => sha256(Buffer.from(publicKey, "base64url")).toString("hex").slice(0, 16).match(/.{4}/g).join("-");
function createEphemeral() {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  return { publicKey: rawPublic(publicKey).toString("base64url"), privateKey };
}
function createChannel(own, peerPublic, transcript, role) {
  const shared = diffieHellman({ privateKey: own, publicKey: publicFrom(X_PREFIX, peerPublic) });
  const derive2 = (info) => Buffer.from(hkdfSync("sha256", shared, transcript, `duomorph/v2/${info}`, 32));
  const hostKey = derive2("host-to-guest");
  const guestKey = derive2("guest-to-host");
  const [sendKey, receiveKey] = role === "host" ? [hostKey, guestKey] : [guestKey, hostKey];
  let sent = 0n;
  let received = 0n;
  const nonce = (count2) => {
    const bytes = Buffer.alloc(12);
    bytes.writeBigUInt64BE(count2, 4);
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
import { hkdfSync as hkdfSync2, randomBytes } from "node:crypto";
var LETTERS = "0123456789abcdefghjkmnpqrstvwxyz";
var SECRET_BYTES = 16;
var SECRET_LETTERS = 26;
var CODE = /\bduo-([0-9a-z]{28})(?:@([a-z0-9.-]+(?::\d{1,5})?))?(?![0-9a-z@])/i;
function toLetters(bytes) {
  let bits = 0n;
  for (const byte of bytes)
    bits = bits << 8n | BigInt(byte);
  let text3 = "";
  for (let i = 0; i < SECRET_LETTERS; i++, bits >>= 5n)
    text3 = LETTERS[Number(bits & 31n)] + text3;
  return text3;
}
function fromLetters(text3) {
  let bits = 0n;
  for (const letter of text3)
    bits = bits << 5n | BigInt(LETTERS.indexOf(letter));
  return Buffer.from((bits & (1n << 128n) - 1n).toString(16).padStart(SECRET_BYTES * 2, "0"), "hex");
}
var check = (letters) => {
  const [a, b] = sha256(`duomorph/v2/code\0${letters}`);
  return LETTERS[a & 31] + LETTERS[b & 31];
};
var derive = (secret, what) => Buffer.from(hkdfSync2("sha256", secret, "", `duomorph/v2/${what}`, 32)).toString("base64url");
function createCode(relay = null) {
  const letters = toLetters(randomBytes(SECRET_BYTES));
  return `duo-${letters}${check(letters)}${relay ? `@${relay}` : ""}`;
}
function readCode(pasted) {
  if (/\broom1_/.test(pasted))
    throw new Error("That code is from an older version. Update the plugin on both computers, then make a new code.");
  const [, typed, relay] = CODE.exec(pasted.slice(0, 4096)) ?? [];
  const text3 = typed?.toLowerCase().replace(/o/g, "0").replace(/[il]/g, "1").replace(/u/g, "v");
  const letters = text3?.slice(0, SECRET_LETTERS);
  if (!letters || check(letters) !== text3.slice(SECRET_LETTERS)) {
    throw new Error("That is not a complete room code. Copy all of it: it starts with duo-");
  }
  const secret = fromLetters(letters);
  return {
    code: `duo-${text3}${relay ? `@${relay.toLowerCase()}` : ""}`,
    room: derive(secret, "room"),
    token: derive(secret, "token"),
    relay: relay?.toLowerCase() ?? null
  };
}

// packages/protocol/dist/messages.js
import { randomUUID } from "node:crypto";
var PROTOCOL_VERSION = 2;
var MAX_DIFF_BYTES = 200 * 1024;
var MAX_TEXT = 2e4;
var PACK_PIECE = 512 * 1024;
var text = (max, min = 0) => (v) => typeof v === "string" && v.length <= max && v.length >= min;
var maybe = (check2) => (v) => v === void 0 || check2(v);
var count = (v) => Number.isSafeInteger(v) && v >= 0;
var bool = (v) => typeof v === "boolean";
var ttl = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 864e5;
var oneOf = (...values) => (v) => values.includes(v);
var listOf = (item, max) => (v) => Array.isArray(v) && v.length <= max && v.every(item);
var object = (fields) => (v) => typeof v === "object" && v !== null && !Array.isArray(v) && Object.entries(fields).every(([key2, check2]) => check2(v[key2]));
var id = text(64, 1);
var paths = listOf(text(1024, 1), 500);
var reason = text(4e3);
var result = object({ requestId: id, ok: bool, reason });
var hash = text(64, 64);
var piece = text(Math.ceil(PACK_PIECE * 4 / 3) + 8);
var empty = object({});
var CHECKS = {
  chat: object({
    author: oneOf("human", "claude"),
    text: text(MAX_TEXT),
    ask: maybe(bool),
    hops: maybe(count),
    turn: maybe(id),
    ended: maybe(bool),
    pictures: maybe(listOf(id, 10))
  }),
  picture: object({ id, at: count, size: count, data: piece }),
  live: object({ turn: id, part: oneOf("doing", "text"), text: text(MAX_TEXT) }),
  project: object({ ids: listOf(hash, 20), head: maybe(text(64)), version: maybe(text(30)), isAway: maybe(bool) }),
  "pack.offer": object({
    id,
    name: text(100, 1),
    branch: text(250, 1),
    head: text(64, 40),
    ids: listOf(hash, 20),
    size: count,
    hash,
    isPart: bool
  }),
  "pack.want": object({ id, at: count }),
  "pack.data": object({ id, at: count, data: piece }),
  "pack.result": object({ id, status: oneOf("ok", "held", "part", "off", "no"), reason }),
  ack: object({ id }),
  "claim.request": object({ paths }),
  "claim.result": result,
  "claim.release": object({ paths }),
  "lock.request": empty,
  "lock.result": result,
  "lock.release": empty,
  state: object({
    claims: listOf(object({ path: text(1024, 1), owner: text(64, 1), ttlMs: ttl }), 1e3),
    lock: (v) => v === null || object({ owner: text(64, 1), ttlMs: ttl })(v)
  }),
  propose: object({
    kind: oneOf("commit", "push"),
    head: text(64, 1),
    diffHash: hash,
    diff: text(Math.ceil(MAX_DIFF_BYTES * 4 / 3) + 8),
    message: reason,
    files: paths,
    ttlMs: ttl,
    tip: maybe(text(64))
  }),
  review: object({ proposalId: id, approve: bool, reason, head: text(64, 1), diffHash: hash }),
  bye: empty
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
var cleanText = (text3) => text3.replace(/(?![\n\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "");
var cleanName = (name) => name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").replace(/\s+/g, " ").trim().slice(0, 40) || "Friend";

// packages/protocol/dist/handshake.js
var proofOf = (token, side, transcript) => hmac(Buffer.from(token, "base64url"), Buffer.concat([Buffer.from(`${side}\0`), transcript]));
var isProof = (given, expected) => typeof given === "string" && safeEqual(expected, Buffer.from(given, "base64url"));
var OTHER_VERSION = "You and your friend have different versions of DuoMorph. Update the plugin on both computers.";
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
function guestHello(identity, room) {
  const eph = createEphemeral();
  const hello = Buffer.from(JSON.stringify({ v: PROTOCOL_VERSION, room, key: identity.publicKey, eph: eph.publicKey }));
  return { hello, ephemeral: eph.privateKey, room };
}
var hostRefusal = (error) => Buffer.from(JSON.stringify({ error: error.message.slice(0, 300) }));
function hostHello(identity, room, token, guestBytes) {
  const guest = parse(guestBytes);
  if (guest.v !== PROTOCOL_VERSION)
    throw new Error(OTHER_VERSION);
  needText(guest.room, guest.key, guest.eph);
  if (guest.room !== room)
    throw new Error("unknown room");
  const eph = createEphemeral();
  const core = JSON.stringify({ v: PROTOCOL_VERSION, key: identity.publicKey, eph: eph.publicKey });
  const transcript = transcriptOf(guestBytes, core);
  return {
    hello: Buffer.from(JSON.stringify({
      core,
      sig: sign(identity, "handshake-host", transcript),
      proof: proofOf(token, "host", transcript).toString("base64url")
    })),
    channel: createChannel(eph.privateKey, guest.eph, transcript, "host"),
    transcript,
    guestKey: guest.key
  };
}
function guestAuth(identity, start, hostBytes, name, allow) {
  const outer = parse(hostBytes);
  if (typeof outer.error === "string")
    throw new Error(cleanText(outer.error));
  if (typeof outer.core !== "string")
    throw new Error("bad handshake");
  needText(outer.sig);
  const host = parse(Buffer.from(outer.core));
  if (host.v !== PROTOCOL_VERSION)
    throw new Error(OTHER_VERSION);
  needText(host.key, host.eph);
  const transcript = transcriptOf(start.hello, outer.core);
  const isKnown = allow.pinnedKey ? allow.pinnedKey === host.key : isProof(outer.proof, proofOf(allow.token, "host", transcript));
  if (!isKnown || !verify(host.key, "handshake-host", transcript, outer.sig)) {
    throw new Error("Someone else answered in place of your friend, so nothing was sent. Make a new code.");
  }
  const channel = createChannel(start.ephemeral, host.eph, transcript, "guest");
  const auth = channel.seal(Buffer.from(JSON.stringify({
    sig: sign(identity, "handshake-guest", transcript),
    proof: proofOf(allow.token, "guest", transcript).toString("base64url"),
    name: cleanName(name)
  })));
  return { channel, auth, hostKey: host.key };
}
function hostVerify(step, authBytes, allow) {
  const auth = parse(step.channel.open(authBytes));
  needText(auth.sig, auth.name);
  if (!verify(step.guestKey, "handshake-guest", step.transcript, auth.sig))
    throw new Error("bad guest signature");
  if (allow.pinnedKey) {
    if (allow.pinnedKey !== step.guestKey)
      throw new Error("This room already has two people. Ask for a new code.");
    return { name: cleanName(auth.name) };
  }
  if (!allow.token)
    throw new Error("This code has expired. Ask your friend to type /room create again.");
  if (!isProof(auth.proof, proofOf(allow.token, "guest", step.transcript)))
    throw new Error("This code does not open this room.");
  return { name: cleanName(auth.name) };
}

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
import path2 from "node:path";
var EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
var UNBORN = "unborn";
var git = (cwd, ...args) => run(2e4, cwd, args);
var gitSlow = (cwd, ...args) => run(10 * 6e4, cwd, args);
function run(timeout, cwd, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith("GIT_")));
  return new Promise((resolve, reject) => {
    execFile("git", ["-C", cwd, ...args], { encoding: "buffer", maxBuffer: 32 << 20, windowsHide: true, timeout, env: { ...env, GIT_OPTIONAL_LOCKS: "0" } }, (error, stdout, stderr) => error ? reject(new Error(stderr.toString().trim() || error.message)) : resolve(stdout));
  });
}
var line = async (cwd, ...args) => (await git(cwd, ...args)).toString().trim();
var lines = async (cwd, ...args) => (await line(cwd, ...args)).split(/\r?\n/).filter(Boolean);
var list = async (cwd, ...args) => (await git(cwd, ...args)).toString().split("\0").filter(Boolean);
async function findRepo(cwd) {
  try {
    const [top, common] = await lines(cwd, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir");
    return { top: realpathSync.native(top), common: realpathSync.native(common) };
  } catch {
    return null;
  }
}
async function projectIds(top) {
  const [roots, urls] = await Promise.all([
    lines(top, "rev-list", "--max-parents=0", "HEAD").catch(() => []),
    lines(top, "config", "--get-regexp", String.raw`^remote\..*\.url$`).catch(() => [])
  ]);
  const places = urls.flatMap((l) => {
    const place = /^\S+\s+(?:\w+:\/\/)?(?:[^@/]*@)?([^/:]+\.[^/:]+)(?::\d+)?[/:](.+?)(?:\.git)?\/?$/.exec(l);
    return place ? [`${place[1]}/${place[2]}`.toLowerCase()] : [];
  });
  return [...roots.slice(0, 10), ...places.slice(0, 10)].map((id2) => sha256(`duomorph/project\0${id2}`).toString("hex"));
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
var commitAt = (top, ref) => line(top, "rev-parse", "--verify", "-q", `${ref}^{commit}`).catch(() => null);
var exists = (top, commit) => git(top, "cat-file", "-e", `${commit}^{commit}`).then(() => true, () => false);
var isAncestor = (top, old, young) => git(top, "merge-base", "--is-ancestor", old, young).then(() => true, () => false);
var isOnBranch = async (top, commit) => await line(top, "for-each-ref", "--count=1", `--contains=${commit}`, "refs/heads").catch(() => "") !== "";
var parentsOf = async (top, commit) => (await line(top, "rev-list", "--parents", "-n", "1", commit)).split(" ").slice(1);
async function mergeOf(top, a, b) {
  try {
    return { isClean: true, tree: (await lines(top, "merge-tree", "--write-tree", "--no-messages", a, b))[0], files: [] };
  } catch {
    const both = await Promise.all([[b, a], [a, b]].map(([x, y]) => list(top, "diff", "--name-only", "--no-renames", "-z", `${x}...${y}`)));
    return { isClean: false, tree: "", files: both[0].filter((f) => both[1].includes(f)) };
  }
}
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
  if (!oid)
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
  for (let dir = full; ; dir = path2.dirname(dir)) {
    try {
      return path2.join(realpathSync.native(dir), path2.relative(dir, full));
    } catch {
      if (dir === path2.dirname(dir))
        return full;
    }
  }
}
function repoPath(top, cwd, file) {
  const relative = path2.relative(realPath(path2.resolve(top)), realPath(path2.resolve(cwd, file)));
  if (relative === ".." || relative.startsWith(".." + path2.sep) || path2.isAbsolute(relative))
    return null;
  return relative.split(path2.sep).join("/").normalize("NFC") || ".";
}

// packages/daemon/dist/socket.js
import { createHash as createHash2, randomBytes as randomBytes2 } from "node:crypto";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
var TEXT = 1;
var BINARY = 2;
var CLOSE = 8;
var PING = 9;
var PONG = 10;
var MAX_MESSAGE = 1 << 20;
var CONNECT_MS = 1e4;
var OwnSocket = class _OwnSocket {
  static OPEN = 1;
  binaryType = "arraybuffer";
  readyState = 0;
  onopen = null;
  onmessage = null;
  onerror = null;
  onclose = null;
  connection = null;
  buffer = Buffer.alloc(0);
  parts = [];
  size = 0;
  kind = 0;
  cancel;
  constructor(address) {
    const url = new URL(address);
    const key2 = randomBytes2(16).toString("base64");
    const request = (url.protocol === "wss:" ? httpsRequest : httpRequest)({
      host: url.hostname.replace(/^\[|\]$/g, ""),
      port: url.port || void 0,
      path: url.pathname,
      agent: false,
      timeout: CONNECT_MS,
      headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Key": key2, "Sec-WebSocket-Version": "13" }
    });
    this.cancel = () => request.destroy();
    const fail = () => {
      request.destroy();
      this.fail();
    };
    request.on("error", fail).on("timeout", fail).on("response", fail);
    request.on("upgrade", (response, connection, first) => {
      connection.on("error", () => this.fail()).on("close", () => this.end());
      const answer = createHash2("sha1").update(`${key2}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
      if (this.readyState !== 0 || response.headers["sec-websocket-accept"] !== answer)
        return void connection.destroy();
      connection.setTimeout(0);
      connection.setNoDelay(true);
      this.connection = connection;
      this.readyState = _OwnSocket.OPEN;
      this.onopen?.();
      connection.on("data", (data) => this.read(data));
      this.read(first);
    });
    request.end();
  }
  send(data) {
    this.write(typeof data === "string" ? TEXT : BINARY, Buffer.from(data));
  }
  close() {
    if (this.readyState > _OwnSocket.OPEN)
      return;
    this.write(CLOSE, Buffer.from([1e3 >> 8, 1e3 & 255]));
    this.readyState = 2;
    if (!this.connection)
      return this.cancel();
    this.connection.end();
    const { connection } = this;
    setTimeout(() => connection.destroy(), 2e3).unref();
  }
  write(opcode, data) {
    if (this.readyState !== _OwnSocket.OPEN)
      return;
    const long = data.length > 65535 ? 8 : data.length > 125 ? 2 : 0;
    const head = Buffer.alloc(2 + long);
    head[0] = 128 | opcode;
    head[1] = 128 | (long === 8 ? 127 : long === 2 ? 126 : data.length);
    if (long === 8)
      head.writeBigUInt64BE(BigInt(data.length), 2);
    else if (long)
      head.writeUInt16BE(data.length, 2);
    const mask = randomBytes2(4);
    const masked = Buffer.from(data);
    for (let i = 0; i < masked.length; i++)
      masked[i] ^= mask[i & 3];
    this.connection.write(Buffer.concat([head, mask, masked]));
  }
  read(data) {
    this.buffer = Buffer.concat([this.buffer, data]);
    while (this.readyState === _OwnSocket.OPEN && this.buffer.length >= 2) {
      const [first, second] = this.buffer;
      const opcode = first & 15;
      const short = second & 127;
      const start = short === 126 ? 4 : short === 127 ? 10 : 2;
      if (this.buffer.length < start)
        return;
      const length = short === 126 ? this.buffer.readUInt16BE(2) : short === 127 ? Number(this.buffer.readBigUInt64BE(2)) : short;
      if (second & 128 || this.size + length > MAX_MESSAGE)
        return this.fail();
      if (this.buffer.length < start + length)
        return;
      const part = this.buffer.subarray(start, start + length);
      this.buffer = this.buffer.subarray(start + length);
      if (opcode === CLOSE)
        this.close();
      else if (opcode === PING)
        this.write(PONG, part);
      else if (opcode <= BINARY) {
        if (opcode)
          this.kind = opcode;
        this.parts.push(part);
        this.size += length;
        if (!(first & 128))
          continue;
        const whole = new Uint8Array(Buffer.concat(this.parts));
        this.parts = [];
        this.size = 0;
        this.onmessage?.({ data: this.kind === TEXT ? Buffer.from(whole).toString() : whole.buffer });
      }
    }
  }
  fail() {
    if (this.readyState === 3)
      return;
    this.onerror?.();
    this.connection?.destroy();
    this.end();
  }
  end() {
    if (this.readyState === 3)
      return;
    this.readyState = 3;
    this.onclose?.();
  }
};
var Socket = globalThis.WebSocket ?? OwnSocket;

// packages/daemon/dist/link.js
var HANDSHAKE_MS = 1e4;
var PING_MS = 3e4;
var FIRST_RETRY_MS = { host: 500, guest: 1500 };
var LAST_RETRY_MS = 15e3;
var isNearby = (host) => /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/.test(host);
var relayUrl = (relay, kind) => `${kind}${isNearby(relay) ? "" : "s"}://${relay}`;
async function isRelay(relay) {
  try {
    const response = await fetch(`${relayUrl(relay, "http")}/`, { signal: AbortSignal.timeout(8e3) });
    return response.ok && (await response.text()).startsWith("DuoMorph relay");
  } catch {
    return false;
  }
}
function inbox() {
  const ready = [];
  let waiting = null;
  let failure = null;
  let take = null;
  return {
    push(data) {
      if (take)
        return take(data);
      if (waiting)
        waiting.resolve(data);
      else if (ready.length < 1e3)
        ready.push(data);
      waiting = null;
    },
    fail(error) {
      failure ??= error;
      waiting?.reject(failure);
      waiting = null;
    },
    /** At once, since the last message can be followed directly by the end of the connection. */
    flow(handler) {
      take = handler;
      for (const data of ready.splice(0))
        handler(data);
    },
    next: () => new Promise((resolve, reject) => {
      const data = ready.shift();
      if (data)
        resolve(data);
      else if (failure)
        reject(failure);
      else
        waiting = { resolve, reject };
    })
  };
}
async function asHost(identity, place, next, send) {
  let step;
  try {
    step = hostHello(identity, place.room, place.token, await next());
  } catch (error) {
    send(hostRefusal(error));
    throw error;
  }
  send(step.hello);
  const reply = (value) => send(step.channel.seal(Buffer.from(JSON.stringify(value))));
  try {
    const { name } = hostVerify(step, await next(), place.allow());
    reply({ ok: true, name: place.name() });
    return { channel: step.channel, peerKey: step.guestKey, peerName: name };
  } catch (error) {
    reply({ ok: false, reason: error.message });
    throw error;
  }
}
async function asGuest(identity, place, next, send) {
  const start = guestHello(identity, place.room);
  send(start.hello);
  const { channel, auth, hostKey } = guestAuth(identity, start, await next(), place.name(), {
    token: place.token,
    pinnedKey: place.allow().pinnedKey
  });
  send(auth);
  const reply = JSON.parse(channel.open(await next()).toString());
  if (reply?.ok !== true || typeof reply.name !== "string")
    throw new Error(typeof reply?.reason === "string" ? reply.reason : "Your friend’s side refused.");
  return { channel, peerKey: hostKey, peerName: reply.name };
}
function meet(identity, place, events) {
  let isClosed = false;
  let retry;
  let failures = 0;
  let drop = () => {
  };
  const open = () => {
    const ws = new Socket(`${relayUrl(place.relay, "ws")}/v2/${place.room}/${place.role}`);
    ws.binaryType = "arraybuffer";
    const box = inbox();
    let link = null;
    let isDone = false;
    let heardAt = Date.now();
    let handshake;
    const finish = () => {
      if (isDone)
        return;
      isDone = true;
      clearInterval(pinger);
      clearTimeout(handshake);
      box.fail(new Error("the connection closed"));
      ws.close();
      if (link)
        events.down(link);
      if (isClosed)
        return;
      const wait = Math.min(LAST_RETRY_MS, FIRST_RETRY_MS[place.role] * 2 ** failures++);
      retry = setTimeout(open, wait * (0.75 + Math.random() / 2));
    };
    const pinger = setInterval(() => {
      if (Date.now() - heardAt > PING_MS * 2.5)
        finish();
      else if (ws.readyState === Socket.OPEN)
        ws.send("ping");
    }, PING_MS);
    drop = finish;
    const send = (data) => {
      if (!isDone)
        ws.send(new Uint8Array(data));
    };
    const talk = async () => {
      handshake = setTimeout(finish, HANDSHAKE_MS);
      let met;
      try {
        met = await (place.role === "host" ? asHost : asGuest)(identity, place, box.next, send);
      } catch (error) {
        if (!isDone)
          events.trouble("refused", error.message);
        setTimeout(finish, 300);
        return;
      }
      clearTimeout(handshake);
      if (isDone)
        return;
      const { channel, peerKey, peerName } = met;
      failures = 0;
      const up2 = { peerKey, peerName, post: (bytes) => send(channel.seal(bytes)) };
      link = up2;
      events.up(up2);
      box.flow((data) => {
        if (isDone)
          return;
        try {
          const message = readMessage(channel.open(data), { from: peerKey, room: place.room });
          if (message)
            events.message(up2, message);
        } catch {
          finish();
        }
      });
    };
    ws.onopen = () => events.trouble("waiting");
    ws.onmessage = ({ data }) => {
      heardAt = Date.now();
      if (data === "ready")
        void talk();
      else if (data === "again")
        finish();
      else if (typeof data !== "string")
        box.push(Buffer.from(data));
    };
    ws.onerror = () => {
      if (ws.readyState !== Socket.OPEN && Date.now() - heardAt < 6e4 && !link && !isDone)
        events.trouble("no relay");
      finish();
    };
    ws.onclose = finish;
  };
  open();
  return {
    close() {
      isClosed = true;
      clearTimeout(retry);
      drop();
    }
  };
}

// packages/daemon/dist/pictures.js
import { execFile as execFile2 } from "node:child_process";
import { randomUUID as randomUUID2 } from "node:crypto";
import { existsSync, mkdirSync as mkdirSync2, writeFileSync as writeFileSync2 } from "node:fs";
import path3 from "node:path";
var MAX_PICTURE = 8 << 20;
var MAX_WAITING = 20;
function kindOf(data) {
  const start = data.toString("latin1", 0, 12);
  return start.startsWith("PNG\r\n\n") ? "png" : start.startsWith("ÿØÿ") ? "jpg" : /^GIF8[79]a/.test(start) ? "gif" : /^RIFF[\s\S]{4}WEBP/.test(start) ? "webp" : null;
}
var Pictures = class {
  folder;
  /** From this side's session, until the message they belong to is sent. */
  mine = /* @__PURE__ */ new Map();
  /** From the friend, until the message they belong to is there. */
  theirs = /* @__PURE__ */ new Map();
  constructor(folder) {
    this.folder = folder;
  }
  reset() {
    this.mine.clear();
    this.theirs.clear();
  }
  add(id2, data) {
    const pieces = this.mine.get(id2) ?? [];
    if (pieces.reduce((sum, p) => sum + p.length, data.length) > MAX_PICTURE) {
      this.mine.delete(id2);
      throw new Error("The picture is too big to send.");
    }
    this.mine.set(id2, [...pieces, data]);
    if (this.mine.size > MAX_WAITING)
      this.mine.delete(this.mine.keys().next().value);
  }
  /** Ready to be sent. */
  take(ids) {
    return ids.slice(0, 10).flatMap((id2) => {
      const data = Buffer.concat(this.mine.get(id2) ?? []);
      this.mine.delete(id2);
      if (!kindOf(data))
        return [];
      const pieces = Array.from({ length: Math.ceil(data.length / PACK_PIECE) }, (_, i) => ({ id: id2, at: i * PACK_PIECE, size: data.length, data: data.subarray(i * PACK_PIECE, (i + 1) * PACK_PIECE).toString("base64") }));
      return [{ id: id2, size: data.length, pieces }];
    });
  }
  got({ id: id2, at, size: size2, data }) {
    if (size2 > MAX_PICTURE || at >= size2)
      return;
    const it = this.theirs.get(id2) ?? { size: size2, pieces: /* @__PURE__ */ new Map() };
    if (it.pieces.size > MAX_PICTURE / PACK_PIECE)
      return;
    it.pieces.set(at, Buffer.from(data, "base64"));
    this.theirs.set(id2, it);
    if (this.theirs.size > MAX_WAITING)
      this.theirs.delete(this.theirs.keys().next().value);
  }
  /** Saves them, and gives the names they have now. */
  keep(ids) {
    return ids.flatMap((id2) => {
      const it = this.theirs.get(id2);
      this.theirs.delete(id2);
      if (!it)
        return [];
      const data = Buffer.concat([...it.pieces].sort(([a], [b]) => a - b).map(([, piece2]) => piece2));
      const kind = kindOf(data);
      if (!kind || data.length !== it.size)
        return [];
      mkdirSync2(this.folder(), { recursive: true, mode: 448 });
      const name = `${randomUUID2()}.${kind}`;
      writeFileSync2(path3.join(this.folder(), name), data, { mode: 384 });
      return [name];
    });
  }
  find(name) {
    const file = path3.join(this.folder(), name);
    if (!/^[0-9a-f-]{36}\.(png|jpg|gif|webp)$/.test(name) || !existsSync(file))
      throw new Error("That picture is not here any more.");
    return file;
  }
  /** In the program this computer shows pictures with. */
  show(name) {
    const file = this.find(name);
    const opener = process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
    execFile2(opener, [file], () => {
    });
  }
};

// packages/daemon/dist/share.js
import { createHash as createHash3, randomUUID as randomUUID3 } from "node:crypto";
import { appendFileSync, closeSync, existsSync as existsSync2, lstatSync, mkdirSync as mkdirSync3, openSync, readdirSync, readFileSync as readFileSync2, readSync, realpathSync as realpathSync2, rmSync, statSync, writeFileSync as writeFileSync3, writeSync } from "node:fs";
import { homedir as homedir2 } from "node:os";
import path4 from "node:path";
var MAX_PACK = 100 << 20;
var WINDOW = 4;
var PATIENCE_MS = 2e4;
var PERSONAL = /^(desktop|documents|downloads|pictures|music|movies|videos|public|library|appdata|onedrive.*|icloud.*|dropbox|google drive)$/i;
var PRIVATE_LINES = [".env", ".env.*", "!.env.example", "!.env.sample", "!.env.template", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519", "*.pem", "*.key", "*.p12", "*.pfx", "*.jks", "*.keystore"];
var MADE_AGAIN = ["node_modules/", ".venv/", "venv/", "__pycache__/", ".DS_Store", "Thumbs.db"];
var PRIVATE = /(^|\/)(\.env(\.(?!example$|sample$|template$)[^/]*)?|id_(rsa|dsa|ecdsa|ed25519)|[^/]*\.(pem|key|p12|pfx|jks|keystore))$/i;
var SENSITIVE = /(^|\/)(\.env[^/]*|\.git|\.ssh|\.aws|\.npmrc|\.netrc|\.pypirc|id_[a-z0-9]+|[^/]*\.(pem|key|p12|pfx|jks|keystore)|[^/]*(secret|credential|password|token)[^/]*)(\/|$)/i;
var QUIETLY = ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false", "-c", "merge.autoStash=false", "-c", "gc.auto=0", "-c", "maintenance.auto=false"];
var samePlace = (a, b) => path4.relative(a, b) === "";
var size = (bytes) => bytes < 1 << 20 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1 << 20)).toFixed(1)} MB`;
var few = (names) => names.length > 4 ? `${names.slice(0, 4).join(", ")} and ${names.length - 4} more` : names.join(", ");
var refOf = (branch) => `refs/remotes/duomorph/${branch}`;
function folderName(name) {
  const plain = cleanText(name).normalize("NFC").replace(/[^\p{L}\p{N} ._-]/gu, "-").replace(/^[. -]+|[. ]+$/g, "").slice(0, 60).replace(/[. ]+$/, "");
  return !plain || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(plain) ? `project-${plain || "copy"}` : plain;
}
var Share = class {
  dir;
  room;
  home;
  sending = null;
  getting = null;
  /** Something new was committed while a pack was on its way. */
  isMore = false;
  /** The friend lacks what the last pack was built on, so the next one holds everything. */
  isWhole = false;
  waiting = null;
  told = "";
  isRetrying = false;
  held = /* @__PURE__ */ new Set();
  line = Promise.resolve();
  constructor(dir, room, home = homedir2()) {
    this.dir = dir;
    this.room = room;
    this.home = home;
    this.reset();
  }
  get shared() {
    return this.room.file?.shared ?? null;
  }
  get folder() {
    return path4.join(this.dir, "packs");
  }
  reset() {
    this.sending = this.getting = this.waiting = null;
    this.isMore = this.isWhole = false;
    this.told = "";
    this.held.clear();
    rmSync(this.folder, { recursive: true, force: true });
  }
  view() {
    const s = this.shared;
    const pack = this.getting ?? this.sending;
    if (!s && !pack)
      return null;
    const done = this.getting?.at ?? this.sending?.asked ?? 0;
    return {
      name: s?.name ?? folderName(pack.offer.name),
      folder: s?.top ?? null,
      branch: s?.branch ?? pack.offer.branch,
      waiting: this.waiting,
      moving: pack && pack.offer.size ? { isMine: pack === this.sending, percent: Math.floor(done / pack.offer.size * 100) } : null
    };
  }
  /** Some people keep their whole home folder in git. That is no project, and folders in it are not a part of one. */
  isHome(top) {
    const from = path4.relative(top, realpathSync2.native(this.home));
    return !from.startsWith("..") && !path4.isAbsolute(from);
  }
  /** One thing at a time in the project. */
  inTurn(run3) {
    const done = this.line.then(run3);
    this.line = done.catch(() => {
    });
    return done;
  }
  // ---- giving
  /** Makes a folder without git a project, with everything in it as the first commit. Answers with how many files that is. */
  async makeProject(cwd) {
    await git(this.home, "--version").catch(() => {
      throw new Error("Git is not installed on this computer, and sharing needs it. Get it from git-scm.com, install it, then close Claude Code and open it again.");
    });
    const folder = realpathSync2.native(cwd);
    const above = path4.dirname(folder);
    if (above === folder || this.isHome(folder))
      throw new Error("This would share your whole home folder. Open the folder of the project first.");
    const home = realpathSync2.native(this.home);
    if (PERSONAL.test(path4.basename(folder)) && (samePlace(above, home) || PERSONAL.test(path4.basename(above))))
      throw new Error(`This would share your whole ${path4.basename(folder)} folder. Open the folder of the project first.`);
    for (let place = folder; place !== path4.dirname(place) && !this.isHome(place); place = path4.dirname(place)) {
      if (existsSync2(path4.join(place, ".git")))
        throw new Error(`There is a git project in ${place}, but git cannot open it: ${await git(place, "status").then(() => "try again", (error) => error.message.split("\n")[0])}`);
    }
    if (!readdirSync(folder).length)
      throw new Error("This folder is empty, so there is nothing to share yet.");
    const ignore = path4.join(folder, ".gitignore");
    const isIgnoreMade = !existsSync2(ignore);
    try {
      await git(folder, "init", "-q");
      await git(folder, "symbolic-ref", "HEAD", "refs/heads/main");
      if (isIgnoreMade)
        writeFileSync3(ignore, [...MADE_AGAIN, ...PRIVATE_LINES, ""].join("\n"));
      mkdirSync3(path4.join(folder, ".git", "info"), { recursive: true });
      appendFileSync(path4.join(folder, ".git", "info", "exclude"), `
${PRIVATE_LINES.join("\n")}
`);
      const files = await list(folder, "ls-files", "--others", "--exclude-standard", "-z");
      const inner = files.find((f) => f.endsWith("/"));
      if (inner)
        throw new Error(`There is another git project inside this folder, in ${inner.slice(0, -1)}. Open that one, or a folder without one in it.`);
      if (files.every((f) => f === ".gitignore"))
        throw new Error("There is nothing here to share, only files that look private or are made again by themselves.");
      const bytes = files.reduce((sum, f) => sum + (lstatSync(path4.join(folder, f), { throwIfNoEntry: false })?.size ?? 0), 0);
      if (bytes > MAX_PACK)
        throw new Error(tooBig(bytes));
      await this.nameFor(folder);
      await gitSlow(folder, ...QUIETLY, "add", "--all");
      await gitSlow(folder, ...QUIETLY, "commit", "-q", "--no-verify", "-m", "Start");
      return files.length;
    } catch (error) {
      rmSync(path4.join(folder, ".git"), { recursive: true, force: true });
      if (isIgnoreMade)
        rmSync(ignore, { force: true });
      throw error;
    }
  }
  /** Without a name git refuses to commit, and the first commit would fail for a reason nobody expects. */
  async nameFor(top) {
    if (await line(top, "config", "user.email").catch(() => ""))
      return;
    await git(top, "config", "user.name", this.room.file.name);
    await git(top, "config", "user.email", "friend@duomorph.invalid");
  }
  /** The person wants the friend to have this project. */
  async begin(cwd) {
    const f = this.room.file;
    const isProject = (repo2) => repo2 !== null && (!this.isHome(repo2.top) || samePlace(repo2.top, realpathSync2.native(cwd)));
    const made = await this.inTurn(async () => isProject(await findRepo(cwd)) ? 0 : this.makeProject(cwd));
    if (made)
      await this.room.look();
    const repo = await findRepo(cwd);
    const { top } = repo;
    if (this.isHome(top))
      throw new Error("This would share your whole home folder. Open the folder of the project first.");
    const [branch, head] = [await branchOf(top), await headOf(top)];
    if (head === UNBORN)
      throw new Error("Nothing is committed here yet, and only committed files can be shared. Commit first, then try again.");
    if (!branch)
      throw new Error("This project is not on a branch right now. Switch to one first.");
    if (await line(top, "rev-parse", "--is-shallow-repository") === "true")
      throw new Error("This copy has only a part of its history. Run git fetch --unshallow first.");
    const bytes = Number(await line(top, "rev-list", "--disk-usage", "--objects", head).catch(() => 0));
    const known = await this.known(top, branch);
    if (bytes > MAX_PACK && !known.length)
      throw new Error(tooBig(bytes));
    const before = f.shared;
    const isSame = before && samePlace(before.top, top) && before.branch === branch;
    if (!isSame)
      this.dropSending();
    this.isMore = true;
    const name = isSame ? before.name : folderName(path4.basename(top));
    f.shared = { name, top, branch, theirs: isSame ? before.theirs : "", isDue: true };
    f.isShareOff = false;
    this.waiting = null;
    this.room.save();
    const [status2, files] = [await list(top, "status", "--porcelain", "-z"), await list(top, "ls-files", "-z")];
    void this.send();
    return { name, branch, bytes, changed: status2.length, secrets: files.filter((p) => PRIVATE.test(p) || made > 0 && SENSITIVE.test(p) && !/\.env\.(example|sample|template)$/i.test(p)), made };
  }
  /** This side stops giving and taking. Both copies stay as they are. */
  end() {
    this.reset();
    this.room.file.shared = null;
    this.room.file.isShareOff = true;
    this.room.save();
  }
  /** A commit both Claudes agreed on was made here. */
  async committed(top) {
    const s = this.shared;
    if (!s)
      return;
    const [mine, theirs] = [await findRepo(top), await findRepo(s.top)];
    if (!mine || mine.common !== theirs?.common || await branchOf(top) !== s.branch)
      return;
    this.due();
  }
  due() {
    const s = this.shared;
    if (!s)
      return;
    s.isDue = true;
    this.isMore = true;
    this.room.save();
    void this.send();
  }
  /** The connection is there again, or the person no longer pauses. */
  resume() {
    if (this.sending && this.room.file?.sharing)
      this.room.post("pack.offer", this.sending.offer);
    else
      void this.send();
  }
  send() {
    return this.inTurn(() => this.sendNow()).catch((error) => {
      this.dropSending();
      if (this.shared)
        this.shared.isDue = false;
      this.room.note(`The project could not be sent: ${error.message}`);
      this.room.save();
    });
  }
  dropSending() {
    if (this.sending)
      rmSync(this.sending.file, { force: true });
    this.sending = null;
    this.isMore = false;
  }
  /** What the friend has for certain, as far as it is here too. */
  async known(top, branch) {
    if (this.isWhole)
      return [];
    const f = this.room.file;
    const maybe2 = [f.shared?.theirs, f.peer?.head, await commitAt(top, refOf(branch))];
    const found = await Promise.all([...new Set(maybe2)].map(async (c) => c && /^[0-9a-f]{40,64}$/.test(c) && await exists(top, c) ? c : null));
    return found.filter((c) => c !== null);
  }
  async sendNow() {
    const f = this.room.file;
    const s = f?.shared;
    if (!s?.isDue || this.sending || !f.sharing || !this.room.isLinked)
      return;
    this.isMore = false;
    const ref = `refs/heads/${s.branch}`;
    const [tip, known, ids] = await Promise.all([commitAt(s.top, ref), this.known(s.top, s.branch), projectIds(s.top)]);
    let head = tip;
    if (!head)
      throw new Error(`The branch ${s.branch} is not in ${s.top} any more.`);
    const not = known.map((c) => `^${c}`);
    const isNews = (await lines(s.top, "rev-list", "--max-count=1", head, ...not)).length > 0;
    const id2 = randomUUID3();
    mkdirSync3(this.folder, { recursive: true, mode: 448 });
    const file = path4.join(this.folder, id2);
    if (isNews) {
      await gitSlow(s.top, "bundle", "create", "-q", file, ref, ...not);
      head = (await lines(s.top, "bundle", "list-heads", file))[0].split(" ")[0];
    }
    const bytes = isNews ? statSync(file).size : 0;
    if (bytes > MAX_PACK) {
      rmSync(file, { force: true });
      throw new Error(tooBig(bytes));
    }
    const hash2 = createHash3("sha256").update(isNews ? readFileSync2(file) : "").digest("hex");
    if (this.shared !== s)
      return rmSync(file, { force: true });
    const offer = {
      id: id2,
      name: s.name,
      branch: s.branch,
      head,
      ids,
      size: bytes,
      hash: hash2,
      isPart: not.length > 0
    };
    const sending = { offer, file, asked: 0, isAnswered: false };
    this.sending = sending;
    const commits = isNews ? await lines(s.top, "log", "--format=%h %s", "--max-count=50", head, ...not) : [];
    if (isNews)
      this.room.log("project", `${offer.name}, branch ${s.branch}, ${size(bytes)}, with everything in these commits (the newest 50 at most):
${commits.join("\n")}`);
    this.room.post("pack.offer", offer);
    this.room.save();
    setTimeout(() => {
      if (this.sending === sending && !sending.isAnswered && this.room.isLinked)
        this.room.note(`${this.room.friend}'s computer does not answer about the project. It may need the newest version of DuoMorph.`);
    }, PATIENCE_MS).unref();
  }
  give({ id: id2, at }) {
    const s = this.sending;
    if (s?.offer.id !== id2 || !this.room.file?.sharing || at >= s.offer.size)
      return;
    s.isAnswered = true;
    s.asked = Math.max(s.asked, at);
    this.room.moved();
    const piece2 = Buffer.alloc(Math.min(PACK_PIECE, s.offer.size - at));
    const file = openSync(s.file, "r");
    try {
      readSync(file, piece2, 0, piece2.length, at);
    } finally {
      closeSync(file);
    }
    this.room.post("pack.data", { id: id2, at, data: piece2.toString("base64") });
  }
  answered({ id: id2, status: status2, reason: reason2 }) {
    const s = this.shared;
    if (this.sending?.offer.id !== id2 || !s)
      return;
    const { friend } = this.room;
    this.sending.isAnswered = true;
    if (status2 === "held")
      return this.room.note(`${friend} has to type /room allow before the project goes over.`);
    const { head } = this.sending.offer;
    const isMore = this.isMore;
    this.dropSending();
    if (status2 === "part" && !this.isWhole) {
      this.isWhole = true;
      return void this.send();
    }
    this.isWhole = false;
    s.isDue = isMore;
    if (status2 === "ok") {
      if (!s.theirs)
        this.room.note(`${friend} has the project ${s.name} now. Commits both Claudes agree on go to the other copy by themselves.`);
      s.theirs = head;
    } else if (status2 === "off") {
      this.room.file.shared = null;
      this.room.note(`${friend} has turned sharing off, so the two copies no longer follow each other.`);
    } else
      this.room.note(`${friend}'s side could not take the project: ${cleanText(reason2)}`);
    this.room.save();
    if (s.isDue)
      void this.send();
  }
  // ---- taking
  offered(offer) {
    const f = this.room.file;
    if (f.isShareOff)
      return this.answer(offer.id, "off");
    const { getting } = this;
    if (getting?.offer.id === offer.id) {
      getting.asked = getting.at;
      return this.ask();
    }
    if (this.held.has(offer.id))
      return;
    const run3 = () => {
      this.held.delete(offer.id);
      void this.inTurn(() => this.take(offer)).catch((error) => this.fail(offer, error));
    };
    const what = offer.isPart ? "new commits for" : "a copy of";
    if (!this.room.whenAllowed(`${this.room.friend} wants to send you ${what} the project ${folderName(offer.name)} (${size(offer.size)}).`, run3)) {
      this.held.add(offer.id);
      this.answer(offer.id, "held");
    }
  }
  answer(id2, status2, reason2 = "") {
    this.room.post("pack.result", { id: id2, status: status2, reason: reason2.slice(0, 1e3) });
  }
  fail(offer, error) {
    this.dropGetting();
    this.answer(offer.id, "no", "it did not work on that computer");
    this.room.note(`The project ${folderName(offer.name)} could not be taken over: ${error.message}`);
  }
  dropGetting() {
    if (!this.getting)
      return;
    rmSync(this.getting.file, { force: true });
    this.getting = null;
    this.room.moved();
  }
  async take(offer) {
    if (!this.room.file)
      return;
    if (offer.size > MAX_PACK)
      throw new Error(tooBig(offer.size));
    if (!/^[0-9a-f]{40,64}$/.test(offer.head))
      throw new Error("It has no valid commit.");
    await git(this.home, "check-ref-format", `refs/heads/${offer.branch}`).catch(async () => {
      await git(this.home, "--version").catch(() => {
        throw new Error("Git is not installed on this computer. Get it from git-scm.com, then ask your friend to share again.");
      });
      throw new Error("Its branch has no valid name.");
    });
    this.dropGetting();
    const top = await this.copyOf(offer);
    if (top && await exists(top, offer.head))
      return this.taken(offer, top, null);
    if (!offer.size || !top && offer.isPart)
      return this.answer(offer.id, "part");
    mkdirSync3(this.folder, { recursive: true, mode: 448 });
    const file = path4.join(this.folder, `in-${randomUUID3()}`);
    this.getting = { offer, top, file, at: 0, asked: 0, hash: createHash3("sha256") };
    if (!top)
      this.room.note(`${this.room.friend} is sending you the project ${folderName(offer.name)} (${size(offer.size)}).`);
    this.ask();
  }
  ask() {
    const g = this.getting;
    for (; g.asked < Math.min(g.offer.size, g.at + WINDOW * PACK_PIECE); g.asked += PACK_PIECE)
      this.room.post("pack.want", { id: g.offer.id, at: g.asked });
  }
  got({ id: id2, at, data }) {
    const g = this.getting;
    if (g?.offer.id !== id2 || at !== g.at || at === g.offer.size)
      return;
    const piece2 = Buffer.from(data, "base64");
    try {
      if (piece2.length !== Math.min(PACK_PIECE, g.offer.size - at))
        throw new Error("It did not arrive intact.");
      const file = openSync(g.file, "a", 384);
      try {
        writeSync(file, piece2);
      } finally {
        closeSync(file);
      }
      g.hash.update(piece2);
      g.at += piece2.length;
      this.room.moved();
      if (g.at < g.offer.size)
        return this.ask();
      if (g.hash.digest("hex") !== g.offer.hash)
        throw new Error("It did not arrive intact.");
    } catch (error) {
      return this.fail(g.offer, error);
    }
    void this.inTurn(async () => {
      if (this.getting !== g)
        return;
      await this.taken(g.offer, g.top, g.file);
      this.dropGetting();
    }).catch((error) => this.fail(g.offer, error));
  }
  /** The copy of this project that is already here. */
  async copyOf(offer) {
    const f = this.room.file;
    const name = folderName(offer.name);
    for (const place of [f.shared?.top, f.cwd, path4.join(f.cwd, name), path4.join(this.home, "duomorph", name)]) {
      const repo = place && existsSync2(place) ? await findRepo(place) : null;
      if (repo && (await projectIds(repo.top)).some((id2) => offer.ids.includes(id2)))
        return repo.top;
    }
    return null;
  }
  /** Where a new copy goes: in the folder the session is in, so that Claude can work there at once. */
  newPlace(name) {
    const f = this.room.file;
    if (!f.guard && existsSync2(f.cwd) && readdirSync(f.cwd).length === 0)
      return f.cwd;
    const base = f.repo && !this.isHome(f.repo.top) || !existsSync2(f.cwd) ? path4.join(this.home, "duomorph") : f.cwd;
    for (let i = 1; ; i++) {
      const place = path4.join(base, i === 1 ? name : `${name}-${i}`);
      if (!existsSync2(place))
        return place;
    }
  }
  async taken(offer, found, pack) {
    const f = this.room.file;
    if (!f)
      return;
    const ref = refOf(offer.branch);
    let top = found;
    const isMade = !top;
    if (!top) {
      top = this.newPlace(folderName(offer.name));
      const isFolderMade = !existsSync2(top);
      try {
        mkdirSync3(top, { recursive: true });
        await git(top, "init", "-q");
        await git(top, "symbolic-ref", "HEAD", `refs/heads/${offer.branch}`);
        await this.fetch(top, pack, offer);
        await this.nameFor(top);
      } catch (error) {
        rmSync(isFolderMade ? top : path4.join(top, ".git"), { recursive: true, force: true });
        throw error;
      }
      top = (await findRepo(top)).top;
    } else if (pack) {
      try {
        await this.fetch(top, pack, offer);
      } catch (error) {
        if (offer.isPart)
          return this.answer(offer.id, "part");
        throw error;
      }
    } else
      await git(top, "update-ref", ref, offer.head);
    const before = f.shared;
    const isSame = before !== null && before !== void 0 && samePlace(before.top, top) && before.branch === offer.branch;
    f.shared = { name: folderName(offer.name), top, branch: offer.branch, theirs: offer.head, isDue: isSame && before.isDue };
    if (!isMade)
      await this.trust(top, offer.head);
    this.room.save();
    this.answer(offer.id, "ok");
    await this.apply(isMade || !isSame);
    await this.room.look();
  }
  async fetch(top, pack, offer) {
    const ref = refOf(offer.branch);
    await gitSlow(top, ...QUIETLY, "fetch", "-q", "--no-tags", "--no-recurse-submodules", pack, `+refs/heads/${offer.branch}:${ref}`);
    if (await commitAt(top, ref) !== offer.head)
      throw new Error("It holds another commit than it should.");
  }
  /** Commits that arrive count as agreed on when this side's Claude approved exactly them, or when git makes the same merge by itself. */
  async trust(top, head) {
    const f = this.room.file;
    for (const r of f.reviewed ?? [])
      await this.trustRange(top, r);
    const known = new Set(f.approvedCommits);
    for (const commit of (await lines(top, "rev-list", "--max-count=100", head, "--not", "HEAD").catch(() => [])).filter((c) => !known.has(c))) {
      const [first, second, ...others] = await parentsOf(top, commit);
      if (!first || others.length)
        continue;
      const { diffHash } = await change(top, commit, [first, commit]);
      const isAgreed = f.reviewed?.some((r) => r.head === first && r.diffHash === diffHash) || second && (await mergeOf(top, first, second)).tree === await line(top, "rev-parse", `${commit}^{tree}`);
      if (isAgreed)
        f.approvedCommits.push(commit);
    }
    f.approvedCommits = f.approvedCommits.slice(-500);
  }
  /** Commits that were made while this side was away, and approved here as one change. They may arrive before the approval or after it. */
  async trustRange(top, { head, tip, diffHash }) {
    const f = this.room.file;
    if (!tip || !/^[0-9a-f]{40,64}$/.test(tip) || f.approvedCommits.includes(tip) || !await exists(top, tip))
      return;
    const isFirst = head === UNBORN;
    if (!isFirst && !(/^[0-9a-f]{40,64}$/.test(head) && await isAncestor(top, head, tip)))
      return;
    if ((await change(top, head, [isFirst ? EMPTY_TREE : head, tip])).diffHash !== diffHash)
      return;
    f.approvedCommits.push(...await lines(top, "rev-list", "--max-count=200", tip, ...isFirst ? [] : [`^${head}`]));
    this.room.save();
  }
  // ---- bringing both together
  /** Called now and then while something waits. */
  retry() {
    if (this.waiting === null || this.isRetrying)
      return;
    this.isRetrying = true;
    void this.inTurn(() => this.apply(false)).catch(() => {
    }).finally(() => {
      this.isRetrying = false;
    });
  }
  wait(words, key2 = words) {
    const isSame = this.waiting === words;
    this.waiting = words;
    if (words && this.told !== key2)
      this.room.note(words);
    if (words)
      this.told = key2;
    if (!isSame)
      this.room.save();
  }
  /** Moves this copy to what the friend's has, when that loses nothing. Otherwise it stays as it is and this is tried again. */
  async apply(isFirst) {
    const s = this.shared;
    const f = this.room.file;
    if (!s || !f)
      return;
    const { friend } = this.room;
    const { name, top, branch } = s;
    const [theirs, mine, now, gitFolder] = await Promise.all([
      commitAt(top, refOf(branch)),
      headOf(top),
      branchOf(top),
      line(top, "rev-parse", "--absolute-git-dir")
    ]);
    const [isAhead, isBehind] = !theirs || mine === UNBORN ? [false, true] : await Promise.all([isAncestor(top, theirs, mine), isAncestor(top, mine, theirs)]);
    if (!theirs || isAhead) {
      if (isFirst)
        this.room.note(`You and ${friend} share the project ${name} now. Commits both Claudes agree on go to the other copy by themselves.`);
      this.waiting = null;
      return this.room.save();
    }
    if (now !== branch)
      return this.wait(`New commits from ${friend}'s side wait, because ${name} is not on the branch ${branch} here.`);
    if (this.room.isBusy || ["MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD"].some((n) => existsSync2(path4.join(gitFolder, n))))
      return this.wait("");
    if (!isBehind && f.role === "guest") {
      if (s.theirs !== mine)
        this.due();
      return this.wait("");
    }
    const incoming = mine === UNBORN ? await list(top, "ls-tree", "-r", "--name-only", "-z", theirs) : await list(top, "diff", "--name-only", "--no-renames", "-z", `${mine}...${theirs}`);
    const inWay = await this.unsaved(top, mine, theirs, incoming);
    if (inWay.length) {
      return this.wait(`New commits from ${friend}'s side wait, because you have changes in ${few(inWay)} that are not committed. They come in by themselves once those are committed or gone.`, `${theirs} ${inWay}`);
    }
    if (isBehind) {
      try {
        await gitSlow(top, ...QUIETLY, "merge", "-q", "--ff-only", "--no-overwrite-ignore", refOf(branch));
      } catch (error) {
        return this.wait(`New commits from ${friend}'s side wait: ${error.message.split("\n")[0]}`, theirs);
      }
      const news = mine === UNBORN ? [] : await lines(top, "log", "--no-merges", "--format=%s", `${mine}..${theirs}`);
      this.waiting = null;
      if (isFirst) {
        const from = path4.relative(existsSync2(f.cwd) ? realpathSync2.native(f.cwd) : f.cwd, top);
        const isHere = from === "";
        const isInside = !from.startsWith("..") && !path4.isAbsolute(from);
        this.room.note(`The project ${name} is ${isHere ? "in this folder" : `in ${top}`} now.${isHere || isInside ? "" : " To work on it, open that folder in Claude Code and type /room here."} Commits both Claudes agree on go to the other copy by themselves.`);
      } else if (news.length)
        this.room.note(`Your copy has ${news.length === 1 ? `"${cleanText(news[0]).slice(0, 100)}"` : `${news.length} new commits`} from ${friend}'s side now.`);
      return this.room.save();
    }
    if ((await list(top, "diff", "--cached", "--name-only", "-z")).length)
      return this.wait(`New commits from ${friend}'s side wait until what is staged here is committed.`, `${theirs} staged`);
    const { isClean, files } = await mergeOf(top, mine, theirs);
    if (!isClean) {
      const isNew = this.told !== `${mine} ${theirs}`;
      this.wait(`You and ${friend} changed the same places${files.length ? ` in ${few(files)}` : ""}, so your Claude has to combine the two versions.`, `${mine} ${theirs}`);
      if (isNew)
        this.room.combine(branch, files);
      return;
    }
    const who = await line(top, "config", "user.email").catch(() => "") ? [] : ["-c", `user.name=${f.name}`, "-c", "user.email=friend@duomorph.invalid"];
    try {
      await gitSlow(top, ...QUIETLY, ...who, "merge", "-q", "--no-ff", "--no-verify", "--no-overwrite-ignore", "-m", `Combine the work of ${f.name} and ${friend}`, refOf(branch));
    } catch (error) {
      return this.wait(`New commits from ${friend}'s side wait: ${error.message.split("\n")[0]}`, theirs);
    }
    f.approvedCommits.push(await headOf(top));
    this.waiting = null;
    this.room.note(`You and ${friend} both had new commits. They did not touch the same places, so they are combined now.`);
    this.due();
  }
  /** Files that would be overwritten and are not safe in a commit. Git itself would not mind the ones it was told to ignore. */
  async unsaved(top, mine, theirs, incoming) {
    const coming = new Set(incoming);
    const [changed, old] = mine === UNBORN ? [[], []] : await Promise.all([
      list(top, "diff", "--name-only", "--no-renames", "-z", "HEAD"),
      list(top, "ls-tree", "-r", "--name-only", "-z", mine)
    ]);
    const tracked = new Set(old);
    const isThere = (file) => {
      for (let p = file; p !== "."; p = path4.posix.dirname(p)) {
        const found = lstatSync(path4.join(top, p), { throwIfNoEntry: false });
        if (found)
          return (p === file || !found.isDirectory()) && !tracked.has(p);
      }
      return false;
    };
    return [.../* @__PURE__ */ new Set([...changed.filter((p) => coming.has(p)), ...incoming.filter((p) => !tracked.has(p) && isThere(p))])];
  }
};
var tooBig = (bytes) => `It is too big to send through the room (${size(bytes)}, the limit is ${size(MAX_PACK)}). Put a clone on both computers another way, such as with GitHub. After that /room share sends only what is new.`;

// packages/daemon/dist/room.js
var CODE_MS = 24 * 36e5;
var JOIN_MS = 8e3;
var CLAIM_MS = 30 * 6e4;
var LOCK_MS = 5 * 6e4;
var REPLY_MS = 1e4;
var KEEP = 200;
var BLIP_MS = 3e4;
var CLOSED_MS = 2e4;
var MAX_LIVE_PIECES = 5e3;
var WINDOW2 = 4;
var OPEN = { trust: true, guard: false, confirm: false, live: true };
var SAFE = { trust: false, guard: true, confirm: true, live: false };
var SWITCHES = ["sharing", "always", "live", "trust", "guard", "confirm"];
var TOO_BIG = `This change is too big to review in one go (limit ${MAX_DIFF_BYTES / 1024} KB). Split it up.`;
var isTooBig = (change2) => change2.diff.length > MAX_DIFF_BYTES || change2.files.length > 500;
var deny = (reason2) => ({ action: "deny", reason: reason2 });
var key = (p) => p.toLowerCase().replace(/\/+$/, "");
var overlaps = (a, b) => {
  const [x, y] = [key(a), key(b)];
  return x === "." || y === "." || x === y || x.startsWith(y + "/") || y.startsWith(x + "/");
};
var RUNS_ITSELF = /(^|\/)(\.claude|\.mcp\.json|\.vscode|\.idea|\.husky|\.githooks|\.devcontainer|\.envrc|claude(\.local)?\.md|agents\.md)(\/|$)/i;
var settingsFile = (dir) => path5.join(dir, "settings.json");
var relayFor = (dir) => process.env.ROOM_RELAY || readJson(settingsFile(dir))?.relay || RELAY;
async function needRelay(relay) {
  if (!await isRelay(relay))
    throw new Error(`The relay at ${relay} does not answer. Check your internet connection and try again.`);
}
var Room = class {
  dir;
  approvalMs;
  blipMs;
  closedMs;
  identity;
  file;
  link = null;
  place = null;
  trouble = null;
  lostAt = 0;
  isAway = false;
  isJoining = false;
  lostTimer;
  lock = null;
  // shortcut: the feed and the outbox are in memory, so a restart of the computer loses what nobody saw yet. Save them if that matters.
  feed = [];
  lastNumber = 0;
  lives = /* @__PURE__ */ new Map();
  /** What the friend's side asked for while it may not start this Claude. */
  held = [];
  /** The turn this side is showing the friend live. */
  showing = null;
  seenAt = 0;
  sent = [];
  /** Kept until the friend's computer says it has them. */
  outbox = /* @__PURE__ */ new Map();
  received = /* @__PURE__ */ new Set();
  proposals = /* @__PURE__ */ new Map();
  reviews = /* @__PURE__ */ new Map();
  tickets = /* @__PURE__ */ new Map();
  /** Reviews asked for commits that were made already. */
  // shortcut: a review the friend's computer lost, as when it was turned off, is not asked for again until this program restarts. Ask again when they reconnect if that is seen.
  asked = /* @__PURE__ */ new Map();
  wasOpen = false;
  replies = /* @__PURE__ */ new Map();
  watchers = /* @__PURE__ */ new Set();
  clock;
  share;
  pictures;
  /** Starts from the clock, so a restarted daemon never repeats a number the plugin has seen. */
  rev = Date.now();
  constructor(dir, approvalMs = 10 * 6e4, blipMs = BLIP_MS, closedMs = CLOSED_MS, home) {
    this.dir = dir;
    this.approvalMs = approvalMs;
    this.blipMs = blipMs;
    this.closedMs = closedMs;
    const identityFile = path5.join(dir, "identity.json");
    const saved = readJson(identityFile);
    this.identity = saved ?? createIdentity();
    if (!saved)
      writeJson(identityFile, this.identity);
    this.file = readJson(this.roomFile);
    if (this.file && this.file.v !== 2) {
      this.file = null;
      rmSync2(this.roomFile, { force: true });
    }
    this.share = new Share(dir, this.shareHost(), home);
    this.pictures = new Pictures(() => path5.join(dir, "rooms", this.open.id.slice(0, 16), "pictures"));
    this.clock = setInterval(() => {
      this.noticeClosed();
      this.noticeOpen();
      this.share.retry();
    }, Math.min(5e3, closedMs));
    this.clock.unref();
  }
  shareHost() {
    const room = this;
    return {
      get file() {
        return room.file;
      },
      get friend() {
        return room.friend;
      },
      get isLinked() {
        return room.link !== null && room.file !== null && !room.file.isClosed;
      },
      get isBusy() {
        const isRecent = (at = 0) => at > Date.now() - room.approvalMs;
        return [...room.tickets.values()].some((t) => isRecent(t.begunAt)) || [...room.proposals.values()].some((p) => p.kind === "commit" && (p.status === "pending" ? isRecent(p.at) : p.status === "approved" && p.expiresAt > Date.now()));
      },
      post: (type, payload) => room.post(type, payload),
      note: (text3) => room.file && room.note(text3),
      log: (kind, text3) => room.logSent(kind, text3),
      save: () => room.save(),
      moved: () => room.changed(),
      whenAllowed: (why, run3) => {
        const f = room.file;
        const isNow = f.trust && !f.guard && f.sharing;
        if (isNow)
          run3();
        else if (room.held.length < 20) {
          room.held.push(run3);
          room.note(`${why} Type /room allow to let it.`);
        }
        return isNow;
      },
      look: async () => {
        if (!room.file)
          return;
        await room.look(room.file.cwd);
        room.save();
      },
      combine: (branch, files) => room.want({ kind: "merge", branch, files }, "Your Claude has to combine them.")
    };
  }
  // ---- life of a room
  get roomFile() {
    return path5.join(this.dir, "room.json");
  }
  get me() {
    return this.identity.publicKey;
  }
  get open() {
    if (!this.file)
      throw new Error("You are not in a room. Type /room create, or /room join and the code your friend sent.");
    return this.file;
  }
  get friend() {
    return this.file?.peer?.name ?? "Your friend";
  }
  get isOnline() {
    return this.file !== null && !this.file.isClosed && (this.link !== null || this.lostAt > 0 && !this.isAway);
  }
  /** Whether the friend's Claude can answer now. */
  get isFriendThere() {
    return this.isOnline && this.file?.peer != null && !this.file.peer.isAway;
  }
  /** Whether a session shows this room. */
  get isOpen() {
    return Date.now() - this.seenAt < this.closedMs;
  }
  get isSameProject() {
    const f = this.file;
    return f !== null && !f.isClosed && f.repo !== null && f.peer !== null && f.project.some((id2) => f.peer.project.includes(id2));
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
  until(ms) {
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        this.watchers.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, ms);
      this.watchers.add(wake);
    });
  }
  start() {
    const f = this.file;
    if (!f || f.isClosed || this.place)
      return;
    const { token } = readCode(f.code);
    this.place = meet(this.identity, {
      relay: f.relay,
      room: f.id,
      role: f.role,
      token,
      name: () => f.name,
      allow: () => f.peer ? { pinnedKey: f.peer.key } : { token: f.codeUntil > Date.now() ? token : void 0 }
    }, this.events);
  }
  async setRelay(address) {
    const relay = address.trim().toLowerCase().replace(/^\w+:\/\//, "").replace(/\/+$/, "");
    if (!/^[a-z0-9.-]+(:\d{1,5})?$/.test(relay))
      throw new Error("Give the address of the relay, for example relay.example.com");
    if (!await isRelay(relay))
      throw new Error(`No DuoMorph relay answered at ${relay}.`);
    writeJson(settingsFile(this.dir), { relay });
  }
  async enter(role, code, relay, cwd, session, name) {
    this.forget();
    if (session)
      this.seenAt = Date.now();
    this.file = {
      v: 2,
      id: readCode(code).room,
      role,
      code,
      relay,
      codeUntil: Date.now() + CODE_MS,
      name: cleanName(name || userInfo().username),
      session,
      cwd,
      repo: null,
      project: [],
      peer: null,
      isClosed: false,
      sharing: true,
      always: false,
      ...OPEN,
      turns: 10,
      claims: [],
      approvedCommits: []
    };
    await this.look(cwd);
    this.trouble = null;
    this.start();
  }
  async create(cwd, session, name) {
    const f = this.file;
    if (f && !f.isClosed) {
      if (f.role !== "host" || f.peer)
        throw new Error(`You are already in a room${f.peer ? ` with ${f.peer.name}` : ""}. Type /room leave first.`);
      Object.assign(f, { codeUntil: Date.now() + CODE_MS, session, name: name ? cleanName(name) : f.name });
      await this.look(cwd);
      this.save();
      return { code: f.code, name: f.name };
    }
    const relay = relayFor(this.dir);
    if (!relay)
      throw new Error("No relay is set up yet, so two computers cannot find each other. Whoever runs one can type /room relay and its address.");
    await needRelay(relay);
    await this.enter("host", createCode(relay === RELAY ? null : relay), relay, cwd, session, name);
    this.save();
    return { code: this.open.code, name: this.open.name };
  }
  async join(cwd, session, pasted, name) {
    const invite = readCode(pasted);
    const f = this.file;
    if (f && !f.isClosed) {
      if (f.id !== invite.room)
        throw new Error("You are already in a room. Type /room leave first.");
      if (f.role === "host")
        throw new Error("That is your own code. Send it to your friend.");
      await this.move(cwd, session);
      return { peer: f.peer?.name ?? null };
    }
    const relay = invite.relay ?? RELAY;
    if (!relay)
      throw new Error("This code needs a newer version of DuoMorph. Update the plugin.");
    await needRelay(relay);
    await this.enter("guest", invite.code, relay, cwd, session, name);
    const until = Date.now() + JOIN_MS;
    const state = () => this.trouble;
    this.isJoining = true;
    while (!this.link && state()?.kind !== "refused" && Date.now() < until)
      await this.until(until - Date.now());
    this.isJoining = false;
    const { kind, reason: reason2 } = state() ?? {};
    if (!this.link && kind === "refused") {
      this.forget();
      throw new Error(reason2);
    }
    this.save();
    return { peer: this.open.peer?.name ?? null };
  }
  /** Brings the room to another session, or to the same one after it was started again. */
  async move(cwd, session) {
    this.open.session = session;
    this.seenAt = Date.now();
    await this.look(cwd);
    this.save();
  }
  /** Which project the session has open. */
  async look(cwd) {
    const f = this.open;
    f.cwd = cwd;
    f.repo = await findRepo(cwd);
    f.project = f.repo ? await projectIds(f.repo.top) : [];
    await this.tellProject();
  }
  async tellProject() {
    const f = this.file;
    if (!f)
      return;
    const head = f.repo ? await headOf(f.repo.top) : void 0;
    this.wasOpen = this.isOpen;
    this.post("project", { ids: f.project, version: VERSION, ...head && head !== UNBORN && { head }, ...!this.wasOpen && { isAway: true } });
  }
  leave() {
    this.post("bye", {});
    this.forget();
  }
  forget() {
    this.stop();
    this.file = null;
    this.share.reset();
    this.lock = null;
    this.showing = null;
    this.lostAt = 0;
    this.isAway = false;
    this.feed = [];
    this.held = [];
    this.sent = [];
    for (const map of [this.lives, this.outbox, this.received, this.proposals, this.reviews, this.tickets, this.asked])
      map.clear();
    this.pictures.reset();
    rmSync2(this.roomFile, { force: true });
    this.changed();
  }
  stop() {
    clearTimeout(this.lostTimer);
    const place = this.place;
    this.place = null;
    this.link = null;
    place?.close();
  }
  /** Two people with one name would make every label useless, so both sides call the guest "Sam2". */
  meetPeer(link) {
    const f = this.open;
    f.peer = { key: link.peerKey, name: cleanName(link.peerName), project: [] };
    const guest = f.role === "guest" ? f : f.peer;
    if (slugOf(f.name) === slugOf(f.peer.name))
      guest.name = `${/[\p{L}\p{N}]+/u.exec(guest.name)?.[0] ?? "Friend"}2`;
  }
  events = {
    up: (link) => {
      if (!this.file || !this.place)
        return;
      this.link = link;
      this.trouble = null;
      clearTimeout(this.lostTimer);
      this.lostAt = 0;
      const isNew = !this.file.peer;
      if (isNew)
        this.meetPeer(link);
      if (isNew)
        this.note(`${this.friend} is here. What you type now goes to both of you.`, "isStart");
      else if (this.isAway)
        this.note(`${this.friend} is back.`, "isBack");
      this.isAway = false;
      this.save();
      for (const mail of this.outbox.values())
        mail.isPosted = false;
      this.flow();
      this.shareState();
      void this.tellProject().then(() => this.share.resume());
    },
    message: (link, message) => {
      if (link !== this.link || !this.file)
        return;
      if (message.type === "chat" || message.type === "picture" || message.type === "propose" || message.type === "review") {
        this.post("ack", { id: message.id });
        if (this.received.has(message.id))
          return;
        this.received.add(message.id);
        if (this.received.size > 2e3)
          this.received.delete(this.received.values().next().value);
      }
      this.receive(message);
    },
    down: (link) => {
      if (link !== this.link)
        return;
      this.link = null;
      this.lostAt = Date.now();
      this.lostTimer = setTimeout(() => this.noticeAway(), this.blipMs);
      this.lostTimer.unref();
      this.changed();
    },
    trouble: (kind, reason2) => {
      this.trouble = { kind, reason: reason2 };
      const f = this.file;
      if (kind === "refused" && f?.role === "guest" && !f.peer && !this.isJoining) {
        f.isClosed = true;
        this.stop();
        this.note(`You could not join: ${reason2}`);
        this.save();
      }
      this.changed();
    }
  };
  noticeAway() {
    if (this.link || !this.file?.peer || this.file.isClosed)
      return;
    this.isAway = true;
    for (const [turn, live] of this.lives)
      if (live.final === null)
        this.lives.delete(turn);
    this.note(`${this.friend} went offline. Until they are back, it is just you and your Claude.`);
  }
  /** The friend's side is told when Claude Code is closed here, and when it is open again. */
  noticeOpen() {
    if (this.file && this.wasOpen !== this.isOpen)
      void this.tellProject();
  }
  /** The session was closed while its Claude was answering, so nobody else will say how that ended. */
  noticeClosed() {
    if (!this.showing || !this.file || Date.now() - this.seenAt < this.closedMs)
      return;
    this.say("claude", "(stopped: Claude Code was closed)", { turn: this.showing.turn });
  }
  // ---- what goes out and comes in
  /** Sent now or not at all. */
  post(type, payload) {
    if (!this.link || !this.file)
      return null;
    const { message, bytes } = createMessage(this.identity, this.file.id, type, payload);
    this.link.post(bytes);
    return message.id;
  }
  mustPost(type, payload) {
    const id2 = this.post(type, payload);
    if (!id2)
      throw new Error(`${this.friend} is not connected right now. Try again when they are.`);
    return id2;
  }
  /** Sent now, and again after a lost connection until it has arrived. */
  deliver(type, payload) {
    const { message, bytes } = createMessage(this.identity, this.open.id, type, payload);
    if (this.outbox.size >= KEEP)
      throw new Error(`${this.friend} has been away for too long: too many messages are waiting.`);
    this.outbox.set(message.id, { bytes, isBig: type === "picture", isPosted: false });
    this.flow();
    return message.id;
  }
  /** In the order it was said, so what comes after a picture waits for it. */
  flow() {
    if (!this.link)
      return;
    let big = [...this.outbox.values()].filter((m) => m.isBig && m.isPosted).length;
    for (const mail of this.outbox.values()) {
      if (mail.isPosted)
        continue;
      if (mail.isBig && ++big > WINDOW2)
        return;
      mail.isPosted = true;
      this.link.post(mail.bytes);
    }
  }
  keep(name, entry) {
    const folder = path5.join(this.dir, "rooms", this.open.id.slice(0, 16));
    mkdirSync4(folder, { recursive: true, mode: 448 });
    appendFileSync2(path5.join(folder, `${name}.jsonl`), JSON.stringify({ at: Date.now(), ...entry }) + "\n", { mode: 384 });
  }
  /** Written with every send that carries words or code: the exact text, never a summary. */
  logSent(kind, text3) {
    this.sent = [...this.sent, { at: Date.now(), kind, text: text3 }].slice(-30);
    this.keep("sent", { kind, text: text3 });
  }
  push(news) {
    this.feed.push({ ...news, n: ++this.lastNumber });
    if (this.feed.length > KEEP)
      this.feed.shift();
    this.changed();
  }
  /** `isStart` has the plugin show both people what they can type. For both marks it calls a person who is in another window. */
  note(text3, mark) {
    this.keep("chat", { who: "room", text: text3 });
    this.push({ kind: "note", text: text3, ...mark && { [mark]: true } });
  }
  /** Something this side said, for the friend to see. */
  say(author, text3, { ask = false, hops = 0, turn, pictures = [] } = {}) {
    if (!this.open.peer)
      throw new Error("Your friend has not joined yet, so nobody can read this.");
    if (this.open.isClosed)
      throw new Error(`${this.friend} left the room, so nobody can read this.`);
    const taken = this.pictures.take(this.open.peer.version ? pictures : []);
    if (!text3.trim() && !turn && !taken.length)
      throw new Error("Write a message.");
    if (author === "claude" && !this.open.sharing) {
      if (!turn)
        this.notPaused();
      text3 = "(the rest was kept private)";
      ask = false;
    }
    const cut = text3.length > MAX_TEXT ? text3.slice(0, MAX_TEXT - 20) + "\n[cut: too long]" : text3;
    const isEnded = ask && hops > this.open.turns;
    for (const picture of taken) {
      for (const piece2 of picture.pieces)
        this.deliver("picture", piece2);
      this.logSent("a picture", size(picture.size));
    }
    this.deliver("chat", {
      author,
      text: cut,
      ...ask && !isEnded && { ask },
      ...hops && { hops },
      ...turn && { turn },
      ...isEnded && { ended: true },
      ...taken.length && { pictures: taken.map((p) => p.id) }
    });
    if (turn && this.showing?.turn === turn) {
      if (this.showing.text && this.showing.text !== cut)
        this.logSent("shown while your Claude worked", this.showing.text);
      this.showing = null;
    }
    this.keep("chat", { who: this.open.name, author, text: cut });
    this.logSent(author === "human" ? "your message" : "your Claude's message", cut);
    if (isEnded)
      this.note(ended(this.open.turns));
    this.changed();
  }
  /** What this side's Claude is doing right now. */
  showLive(turn, part, text3) {
    const f = this.open;
    if (!f.live || !f.sharing || !f.peer || f.isClosed)
      return;
    if (this.showing?.turn !== turn)
      this.showing = { turn, text: "" };
    if (text3 && this.post("live", { turn, part, text: text3.slice(0, MAX_TEXT) }))
      this.showing.text += text3;
  }
  setting(name, value) {
    this.open[name] = value;
    this.save();
    if (name === "sharing" && value)
      this.share.resume();
  }
  setTurns(value) {
    if (!Number.isSafeInteger(value) || value < 0 || value > 1e3)
      throw new Error("Give a number from 0 to 1000.");
    this.open.turns = value;
    this.save();
  }
  safe(value) {
    Object.assign(this.open, value ? SAFE : OPEN);
    this.save();
  }
  notPaused() {
    if (!this.open.sharing)
      throw new Error("The room is paused, so nothing was sent. The user can continue with /room resume.");
  }
  receive(message) {
    const f = this.file;
    const peer = f.peer;
    switch (message.type) {
      case "ack":
        this.outbox.delete(message.payload.id);
        return this.flow();
      case "project":
        peer.project = message.payload.ids;
        peer.head = message.payload.head;
        peer.version = message.payload.version;
        peer.isAway = message.payload.isAway === true;
        return this.save();
      case "picture":
        return this.pictures.got(message.payload);
      case "pack.offer":
        return this.share.offered(message.payload);
      case "pack.want":
        return this.share.give(message.payload);
      case "pack.data":
        return this.share.got(message.payload);
      case "pack.result":
        return this.share.answered(message.payload);
      case "live": {
        const { turn, part, text: text3 } = message.payload;
        let live = this.lives.get(turn);
        if (!live) {
          live = { pieces: [], final: null };
          this.lives.set(turn, live);
          if (this.lives.size > 20)
            this.lives.delete(this.lives.keys().next().value);
          this.push({ kind: "live", turn });
        }
        if (live.final === null && live.pieces.length < MAX_LIVE_PIECES)
          live.pieces.push({ part, text: text3 });
        return this.changed();
      }
      case "chat": {
        const { author, text: text3, ask = false, hops = 0, turn, ended: isEnded, pictures = [] } = message.payload;
        const isStopped = ask && hops > f.turns;
        const isAsked = ask && !isStopped;
        const mayStart = f.trust && f.sharing;
        this.keep("chat", { who: peer.name, author, text: text3 });
        const files = this.pictures.keep(pictures);
        const live = turn === void 0 ? void 0 : this.lives.get(turn);
        if (live) {
          live.final = text3;
          this.changed();
        } else if (text3.trim() || files.length)
          this.push({ kind: "chat", author, text: text3, ask: isAsked && mayStart && author === "human", hops, ...files.length && { pictures: files } });
        if (isStopped || isEnded)
          this.note(ended(f.turns));
        if (!isAsked || author === "human" && mayStart)
          return;
        return this.want({ kind: "chat", author, text: "", about: text3, ask: true, hops, ...files.length && { pictures: files } }, `${peer.name}${author === "claude" ? "'s Claude" : ""} wants your Claude to answer.`);
      }
      case "propose": {
        const p = message.payload;
        const diff = Buffer.from(p.diff, "base64");
        const refuse = (reason2) => void this.deliver("review", { proposalId: message.id, approve: false, reason: reason2, head: p.head, diffHash: p.diffHash });
        if (diff.length > MAX_DIFF_BYTES || sha256(diff).toString("hex") !== p.diffHash)
          return refuse("The change did not arrive intact.");
        if (this.reviews.size >= 20)
          return refuse("Too many reviews are waiting.");
        this.reviews.set(message.id, p);
        return this.want({ kind: "review", id: message.id, change: p.kind, message: p.message, files: p.files.length }, `${peer.name}'s Claude wants a review from your Claude.`);
      }
      case "review": {
        const { proposalId, approve, reason: reason2, head, diffHash } = message.payload;
        const p = this.proposals.get(proposalId);
        if (!p || p.status !== "pending" || p.head !== head || p.diffHash !== diffHash)
          return;
        p.status = approve ? "approved" : "rejected";
        p.reason = reason2;
        p.expiresAt = Date.now() + this.approvalMs;
        this.reviewedLater(proposalId, approve, reason2);
        return this.changed();
      }
      case "claim.request": {
        if (f.role !== "host")
          return;
        const result2 = this.claimFor(peer.key, message.payload.paths);
        this.post("claim.result", { requestId: message.id, ...result2 });
        return this.shareState();
      }
      case "claim.release":
        if (f.role !== "host")
          return;
        this.releaseFor(peer.key, message.payload.paths);
        return this.shareState();
      case "lock.request": {
        if (f.role !== "host")
          return;
        this.post("lock.result", { requestId: message.id, ...this.lockFor(peer.key) });
        return this.shareState();
      }
      case "lock.release":
        if (f.role === "host" && this.lock?.owner === peer.key)
          this.lock = null;
        return this.shareState();
      case "claim.result":
      case "lock.result":
        this.replies.get(message.payload.requestId)?.(message.payload);
        return;
      case "state": {
        if (f.role !== "guest")
          return;
        const now = Date.now();
        f.claims = message.payload.claims.map((c) => ({ path: c.path, owner: c.owner, expiresAt: now + c.ttlMs }));
        this.lock = message.payload.lock && { owner: message.payload.lock.owner, expiresAt: now + message.payload.lock.ttlMs };
        return this.save();
      }
      case "bye":
        f.isClosed = true;
        this.stop();
        this.note(`${peer.name} left, so this room is closed. It is just you and your Claude again.`);
        return this.save();
    }
  }
  /** Something that needs this side's Claude: now, or after the person has allowed it. */
  want(news, why) {
    if (this.file.trust && this.file.sharing)
      return this.push(news);
    if (this.held.length >= 20)
      return;
    this.held.push(() => this.push(news));
    this.note(`${why} Type /room allow to let it.`);
  }
  allow() {
    this.notPaused();
    const held = this.held;
    this.held = [];
    for (const run3 of held)
      run3();
    return held.length;
  }
  // ---- what the session shows
  shown(n) {
    this.feed = this.feed.filter((item) => item.n !== n);
    this.changed();
  }
  /** The pieces of a live turn from number `from` on, waiting for up to `ms` when there are none yet. */
  async live(turn, from, ms) {
    const until = Date.now() + Math.min(ms, 25e3);
    for (; ; ) {
      const live = this.lives.get(turn);
      const pieces = live?.pieces.slice(from) ?? [];
      const left = until - Date.now();
      if (!live || live.final !== null || pieces.length || left <= 0) {
        return { pieces, next: from + pieces.length, final: live?.final ?? null, isOver: !live || live.final !== null };
      }
      await this.until(left);
    }
  }
  /** The change itself, for the Claude that reviews it. */
  reviewText(id2) {
    const p = this.reviews.get(id2);
    if (!p)
      throw new Error("That review is no longer open.");
    return { diff: Buffer.from(p.diff, "base64").toString(), message: p.message, change: p.kind, from: this.friend };
  }
  /** Waits for a verdict, for up to `ms`. */
  async wait(id2, ms) {
    const until = Date.now() + Math.min(ms, 25e3);
    for (; ; ) {
      const p = this.proposals.get(id2);
      if (p && p.status !== "pending")
        return { status: p.status, reason: p.reason };
      if (!this.isFriendThere)
        return { status: "away", reason: "" };
      const left = until - Date.now();
      if (left <= 0)
        return null;
      await this.until(left);
    }
  }
  // ---- the shared project
  async shareProject(cwd, isOn) {
    const f = this.open;
    if (!isOn)
      return this.share.end();
    if (!f.peer)
      throw new Error("Your friend has not joined yet. Share the project when they are here.");
    if (f.isClosed)
      throw new Error(`${this.friend} left the room.`);
    this.notPaused();
    return { ...await this.share.begin(cwd), isOnline: this.link !== null };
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
    this.post("state", {
      claims: this.claims.map((c) => ({ path: c.path, owner: c.owner, ttlMs: c.expiresAt - now })),
      lock: this.lock && this.lock.expiresAt > now ? { owner: this.lock.owner, ttlMs: this.lock.expiresAt - now } : null
    });
  }
  askHost(type, payload) {
    return new Promise((resolve, reject) => {
      const id2 = this.mustPost(type, payload);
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
      this.mustPost("claim.release", { paths: paths2 });
      return { ok: true, reason: "" };
    }
    const result2 = release ? (this.releaseFor(this.me, paths2), { ok: true, reason: "" }) : this.claimFor(this.me, paths2);
    this.shareState();
    return result2;
  }
  // ---- proposing, reviewing and the gate
  async propose(cwd, kind, message, remote, isDryRun) {
    const repo = await this.needRoomRepo(cwd);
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
    if (isTooBig(change2))
      throw new Error(TOO_BIG);
    if (!this.isFriendThere)
      return { isAway: true };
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
    const id2 = this.deliver("propose", payload);
    this.proposals.set(id2, { ...payload, id: id2, status: "pending", reason: "", expiresAt: 0, at: Date.now() });
    this.logSent(`${kind} for review`, `${payload.message}

${diffText}`);
    return { id: id2, diffHash: change2.diffHash };
  }
  review(id2, approve, reason2) {
    const p = this.reviews.get(id2);
    if (!p)
      throw new Error("That review is no longer open.");
    this.notPaused();
    const words = reason2.slice(0, 4e3);
    this.deliver("review", { proposalId: id2, approve, reason: words, head: p.head, diffHash: p.diffHash });
    this.reviews.delete(id2);
    if (approve) {
      this.open.reviewed = [...this.open.reviewed ?? [], { head: p.head, diffHash: p.diffHash, ...p.tip && { tip: p.tip } }].slice(-KEEP);
      this.save();
      if (p.tip && this.open.repo)
        void this.share.trustRange(this.open.repo.top, p).catch(() => {
        });
    }
    this.feed = this.feed.filter((i) => i.kind !== "review" || i.id !== id2);
    this.changed();
    this.logSent("your Claude's review", words);
  }
  claimedByPeer(files) {
    const hits = this.claims.filter((c) => c.owner !== this.me && files.some((f) => overlaps(f, c.path)));
    return hits.length ? `${this.label(hits[0].owner)} has claimed ${hits.map((c) => c.path).join(", ")}. Agree in the room who edits it.` : null;
  }
  async needRoomRepo(cwd) {
    if (!this.isSameProject)
      throw new Error(`Claims and reviews need the same git project open on both sides, and ${this.friend}'s side has another one or none.`);
    const repo = await findRepo(cwd);
    if (repo?.common !== this.open.repo.common)
      throw new Error(`The room is about ${this.open.repo.top}, not this folder.`);
    return repo;
  }
  async judge(cwd, command) {
    if (!this.file)
      return { action: "pass" };
    const isControl = command.includes(`.${NAME}`) || command.includes(this.dir) || new RegExp(`${NAME}\\S*["']?\\s+(create|join|leave|stop|relay)\\b`).test(command);
    if (isControl)
      return deny("Only the user may open, join or leave a room, or touch its files.");
    if (!this.isSameProject)
      return { action: "pass" };
    const mine = this.file.repo;
    const repo = await findRepo(cwd);
    if (repo?.common !== mine.common) {
      const reaches = command.toLowerCase().includes(path5.basename(mine.top).toLowerCase());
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
      if (!p2 && !this.isFriendThere) {
        if (isTooBig(change3))
          return deny(TOO_BIG);
        return {
          action: "ok",
          summary: `Commit ${list2(change3.files)}? ${peer} is away, so their Claude looks at it later.`,
          ticket: { cwd, command, head: change3.head, diffHash: change3.diffHash },
          diffText: change3.diff.toString()
        };
      }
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
      return deny(`${unknown.length} of these commits were not approved by ${peer}'s Claude (${unknown.map((c) => c.slice(0, 8)).join(", ")}). ${this.isFriendThere ? 'Call propose_commit with kind "push" first.' : `${peer} is away, and a push needs that approval, so it has to wait until they are back. Tell the user.`}`);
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
    const ticket = randomUUID4();
    this.tickets.set(ticket, verdict.ticket);
    return { action: "confirm", ticket, summary: verdict.summary, needsPerson: this.open.confirm !== false, ...verdict.diffText !== void 0 && { diffText: verdict.diffText } };
  }
  /** Checks everything again after the person said yes, since files may have changed while they read. */
  async begin(id2) {
    const ticket = this.tickets.get(id2);
    if (!ticket)
      return { ok: false, reason: "This approval was already used. Start again." };
    const verdict = await this.judge(ticket.cwd, ticket.command);
    if (verdict.action !== "ok" || verdict.ticket.proposalId !== ticket.proposalId || verdict.ticket.diffHash !== ticket.diffHash) {
      this.tickets.delete(id2);
      return { ok: false, reason: verdict.action === "deny" ? verdict.reason : "The change is different now. Start again." };
    }
    ticket.head = verdict.ticket.head;
    if (!ticket.push) {
      ticket.begunAt = Date.now();
      return { ok: true, reason: "" };
    }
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
      else
        this.post("lock.release", {});
      if (p && repo && !(await outgoing(repo.top, ticketRemote(ticket.command))).commits.length)
        p.status = "used";
      return this.shareState();
    }
    const made = repo && (p || ticket.head) ? await lastCommit(repo.top).catch(() => null) : null;
    if (made && ticket.head && made.parent === ticket.head)
      this.lookLater(repo.top, made);
    if (made && p && made.parent === p.head && made.diffHash === p.diffHash) {
      p.status = "used";
      this.open.approvedCommits = [...this.open.approvedCommits, made.oid].slice(-KEEP);
      this.save();
      return this.share.committed(repo.top);
    }
    this.save();
  }
  // ---- commits made while the friend was away
  lookLater(top, made) {
    const f = this.open;
    const later = f.later ??= [];
    const waiting = [...this.proposals].find(([, p]) => p.kind === "commit" && p.status === "pending" && p.head === made.parent && p.diffHash === made.diffHash);
    const last = later.at(-1);
    if (!waiting && last?.top === top && last.tip === made.parent && ![...this.asked.values()].includes(last)) {
      last.tip = made.oid;
      last.commits.push(made.oid);
      return;
    }
    const one = { top, base: made.parent, tip: made.oid, commits: [made.oid] };
    later.push(one);
    if (waiting)
      this.asked.set(waiting[0], one);
  }
  get nextLater() {
    const f = this.file;
    if (!f?.later?.length || !f.sharing || !this.isFriendThere || !this.isSameProject)
      return void 0;
    const asked = [...this.asked.values()];
    return f.later.find((m) => !asked.includes(m));
  }
  /** The plugin looks for secrets in the change first, as before any review, and then sends it or not. */
  async later(step, seen = "") {
    const made = this.nextLater;
    if (!made)
      return { diffText: null };
    const f = this.open;
    const drop = (why) => {
      f.later = f.later.filter((m) => m !== made);
      if (why)
        this.note(`${made.commits.length === 1 ? "A commit" : `${made.commits.length} commits`} made while ${this.friend} was away ${why} Pushing needs that review.`);
      this.save();
      return { diffText: null };
    };
    if (step === "drop")
      return drop("stay without a review.");
    const range = [made.base === UNBORN ? EMPTY_TREE : made.base, made.tip];
    const change2 = await isOnBranch(made.top, made.tip) ? await change(made.top, made.base, range) : null;
    const subjects = await lines(made.top, "log", "--reverse", "--format=- %s", made.tip, ...made.base === UNBORN ? [] : [`^${made.base}`]).catch(() => []);
    if (this.nextLater !== made)
      return { diffText: null };
    if (!change2?.files.length)
      return drop();
    if (isTooBig(change2))
      return drop("are too big to review in one go.");
    const diffText = change2.diff.toString();
    if (step === "look")
      return { diffText, diffHash: change2.diffHash };
    if (change2.diffHash !== seen)
      return { diffText: null };
    const payload = {
      kind: "commit",
      head: made.base,
      tip: made.tip,
      diffHash: change2.diffHash,
      diff: change2.diff.toString("base64"),
      message: `Committed already, while you were away:
${subjects.join("\n")}`.slice(0, 4e3),
      files: change2.files,
      ttlMs: this.approvalMs
    };
    const id2 = this.deliver("propose", payload);
    this.proposals.set(id2, { ...payload, id: id2, status: "pending", reason: "", expiresAt: 0, at: 0 });
    this.asked.set(id2, made);
    this.logSent("commits for review", `${payload.message}

${diffText}`);
    this.changed();
    return { diffText: null };
  }
  reviewedLater(id2, approve, reason2) {
    const f = this.file;
    const made = this.asked.get(id2);
    if (!made)
      return;
    this.asked.delete(id2);
    this.proposals.get(id2).status = "used";
    f.later = f.later?.filter((m) => m !== made);
    const what = made.commits.length === 1 ? "the commit" : `the ${made.commits.length} commits`;
    if (approve) {
      f.approvedCommits = [...f.approvedCommits, ...made.commits].slice(-KEEP);
      this.note(`${this.friend}'s Claude agrees with ${what} made while they were away.`);
      void this.share.committed(made.top);
    } else
      this.note(`${this.friend}'s Claude looked at ${what} made while they were away, and wants a change: ${cleanText(reason2)}`);
    this.save();
  }
  async checkEdit(cwd, file) {
    if (!this.file)
      return { ok: true, reason: "" };
    if (repoPath(this.dir, cwd, file) !== null)
      return { ok: false, reason: "Only the user may touch the room's files." };
    if (!this.isSameProject)
      return { ok: true, reason: "" };
    const mine = this.file.repo;
    const repo = await findRepo(mine.top);
    const p = repo && repoPath(repo.top, cwd, file);
    const here = p ?? await findRepo(path5.dirname(path5.resolve(cwd, file))).then((r) => r?.common === mine.common ? repoPath(r.top, cwd, file) : null);
    const blocked = here ? this.claimedByPeer([here]) : null;
    return { ok: !blocked, reason: blocked ?? "" };
  }
  /** Where a picture that came with a message is. */
  picture(name) {
    return { file: this.pictures.find(name) };
  }
  /** May a turn that the friend's side started read this? Only ordinary files of the project. */
  async canRead(cwd, file) {
    if (!this.file)
      return false;
    const repo = await findRepo(cwd);
    const p = repoPath(repo?.top ?? cwd, cwd, file);
    return p !== null && !SENSITIVE.test(p) && !(repo && await isIgnored(repo.top, p));
  }
  /** May it change this? As `canRead`, and nothing that would run by itself. */
  async canEdit(cwd, file) {
    if (!await this.canRead(cwd, file))
      return false;
    return !RUNS_ITSELF.test(repoPath((await findRepo(cwd))?.top ?? cwd, cwd, file) ?? ".claude");
  }
  /** With the `rev` of an earlier view, answers just the number while nothing has changed. */
  async view(cwd, session, seen = -1) {
    const isHere = this.file?.session === session && session !== "";
    if (isHere) {
      this.seenAt = Date.now();
      this.noticeOpen();
      if (this.file.cwd !== cwd) {
        await this.look(cwd);
        this.save();
      }
    }
    const f = this.file;
    if (seen === this.rev)
      return { rev: this.rev };
    if (!f)
      return { rev: this.rev, room: null };
    const now = Date.now();
    const active = [...this.lives.values()].findLast((l) => l.final === null);
    return {
      rev: this.rev,
      room: {
        isHere,
        name: f.name,
        slug: slugOf(f.name),
        isClosed: f.isClosed,
        code: f.role === "host" && !f.peer ? f.code : null,
        peer: f.peer && { name: f.peer.name, slug: slugOf(f.peer.name), isOnline: this.isOnline, isAway: f.peer.isAway === true, hasPictures: f.peer.version !== void 0, fingerprint: fingerprint(f.peer.key) },
        fingerprint: fingerprint(this.me),
        trouble: this.link ? null : this.trouble?.kind ?? null,
        repo: f.repo?.top ?? null,
        isSameProject: this.isSameProject,
        shared: this.share.view(),
        sharing: f.sharing,
        always: f.always,
        live: f.live,
        trust: f.trust,
        guard: f.guard,
        confirm: f.confirm,
        turns: f.turns,
        claims: this.claims.map((c) => ({ path: c.path, isMine: c.owner === this.me, minutesLeft: Math.ceil((c.expiresAt - now) / 6e4) })),
        pushing: this.lock && this.lock.expiresAt > now ? this.label(this.lock.owner) : null,
        held: this.held.length,
        toReview: this.nextLater !== void 0,
        feed: isHere ? this.feed.map((i) => i.kind === "live" ? { ...i, isOver: (this.lives.get(i.turn)?.final ?? null) !== null || !this.lives.has(i.turn) } : i) : [],
        /** The end of what the friend's Claude is saying or doing, for the line above the prompt. */
        doing: isHere && active ? active.pieces.slice(-12).map((p) => p.text).join("").trim().slice(-160) : ""
      }
    };
  }
  addPicture(id2, data) {
    this.pictures.add(id2, Buffer.from(data, "base64"));
  }
  openPicture(name) {
    this.pictures.show(name);
  }
  sentLog() {
    return { sent: this.sent, folder: path5.join(this.dir, "rooms", this.open.id.slice(0, 16)) };
  }
};
var slugOf = (name) => /[\p{L}\p{N}]+/u.exec(name.normalize("NFKC"))?.[0].toLowerCase() ?? "friend";
var ended = (turns) => `The two Claudes answered each other ${turns} times without either of you, so they stopped here. Say "@claudes carry on" to continue.`;
var ticketRemote = (command) => {
  const parsed = readGitCommand(command);
  return parsed.kind === "push" ? parsed.remote : "origin";
};
var list2 = (files) => files.length > 5 ? `${files.slice(0, 5).join(", ")} and ${files.length - 5} more` : files.join(", ");

// packages/daemon/dist/api.js
var apiFile = (dir) => path6.join(dir, "api.json");
var text2 = (args, name) => {
  const value = args[name];
  if (typeof value !== "string" || !value)
    throw new Error(`${name} is missing`);
  return value;
};
var oneOf2 = (args, name, ...values) => {
  if (!values.includes(args[name]))
    throw new Error(`${name} must be one of: ${values.join(", ")}`);
  return args[name];
};
var routes = (room, stop) => ({
  view: (a) => room.view(text2(a, "cwd"), text2(a, "session"), typeof a.rev === "number" ? a.rev : void 0),
  create: (a) => room.create(text2(a, "cwd"), String(a.session ?? ""), String(a.name ?? "")),
  join: (a) => room.join(text2(a, "cwd"), String(a.session ?? ""), text2(a, "code"), String(a.name ?? "")),
  move: (a) => room.move(text2(a, "cwd"), text2(a, "session")),
  leave: () => room.leave(),
  relay: (a) => room.setRelay(text2(a, "address")),
  set: (a) => room.setting(oneOf2(a, "name", ...SWITCHES), a.value === true),
  turns: (a) => room.setTurns(Number(a.value)),
  safe: (a) => room.safe(a.value === true),
  say: (a) => room.say(oneOf2(a, "author", "human", "claude"), String(a.text ?? ""), {
    ask: a.ask === true,
    hops: Number(a.hops) || 0,
    turn: typeof a.turn === "string" ? a.turn : void 0,
    pictures: Array.isArray(a.pictures) ? a.pictures.map(String) : []
  }),
  "show-live": (a) => room.showLive(text2(a, "turn"), oneOf2(a, "part", "doing", "text"), String(a.text ?? "")),
  "add-picture": (a) => room.addPicture(text2(a, "id"), text2(a, "data")),
  "open-picture": (a) => room.openPicture(text2(a, "name")),
  picture: (a) => room.picture(text2(a, "name")),
  shown: (a) => room.shown(Number(a.n)),
  live: (a) => room.live(text2(a, "turn"), Number(a.from) || 0, Number(a.ms) || 0),
  share: (a) => room.shareProject(text2(a, "cwd"), a.isOn !== false),
  allow: () => ({ count: room.allow() }),
  sent: () => room.sentLog(),
  "review-text": (a) => room.reviewText(text2(a, "id")),
  wait: async (a) => ({ result: await room.wait(text2(a, "id"), Number(a.ms) || 0) }),
  later: (a) => room.later(oneOf2(a, "step", "look", "send", "drop"), String(a.diffHash ?? "")),
  claim: (a) => {
    if (!Array.isArray(a.paths) || !a.paths.every((p) => typeof p === "string" && p))
      throw new Error("paths must be a list of files");
    return room.claim(text2(a, "cwd"), a.paths, a.release === true);
  },
  propose: (a) => room.propose(text2(a, "cwd"), oneOf2(a, "kind", "commit", "push"), text2(a, "message"), typeof a.remote === "string" && a.remote ? a.remote : "origin", a.isDryRun === true),
  review: (a) => room.review(text2(a, "id"), a.approve === true, typeof a.reason === "string" ? a.reason : ""),
  gate: (a) => room.gate(text2(a, "cwd"), text2(a, "command")),
  begin: (a) => room.begin(text2(a, "ticket")),
  end: (a) => room.end(text2(a, "ticket")),
  "check-edit": (a) => room.checkEdit(text2(a, "cwd"), text2(a, "file")),
  "can-read": async (a) => ({ ok: await room.canRead(text2(a, "cwd"), text2(a, "file")) }),
  "can-edit": async (a) => ({ ok: await room.canEdit(text2(a, "cwd"), text2(a, "file")) }),
  stop
});
async function serveApi(room, dir, onStop) {
  const token = randomBytes3(32).toString("base64url");
  const expected = Buffer.from(`Bearer ${token}`);
  let port = 0;
  let lastUsed = Date.now();
  const stop = () => {
    rmSync3(apiFile(dir), { force: true });
    setTimeout(onStop, 50);
  };
  const handlers = routes(room, stop);
  const server = createServer((request, response) => {
    const reply = (status2, value) => {
      response.writeHead(status2, { "content-type": "application/json" }).end(JSON.stringify(value ?? {}));
    };
    const given = Buffer.from(request.headers.authorization ?? "");
    const isLocal = request.headers.host === `127.0.0.1:${port}` && request.headers.origin === void 0;
    if (!isLocal || request.method !== "POST" || given.length !== expected.length || !timingSafeEqual2(given, expected)) {
      return reply(403, { error: "forbidden" });
    }
    lastUsed = Date.now();
    const name = (request.url ?? "").slice(1);
    const handler = Object.hasOwn(handlers, name) ? handlers[name] : void 0;
    if (!handler)
      return reply(404, { error: "unknown call" });
    const chunks = [];
    let size2 = 0;
    request.on("data", (chunk) => {
      size2 += chunk.length;
      if (size2 > 1 << 20)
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

// packages/daemon/dist/cli.js
var HOUR = 36e5;
var OPEN_NOTE = "The room is open: your friend and their Claude can use your Claude for anything it can do here. Type /room safe on in Claude Code to limit that.";
var HELP = `${NAME} ${VERSION}: a room for two people and their Claudes. In Claude Code, use /room instead.

  ${NAME} create [your name]        open a room and print its code
  ${NAME} join <code> [your name]   join a friend's room
  ${NAME} status                    who is here
  ${NAME} relay <address>           use this relay for the rooms you create
  ${NAME} doctor                    check that this computer is ready
  ${NAME} leave                     leave the room
  ${NAME} stop                      stop the background program (the room is kept)`;
async function running(dir) {
  const info = readJson(apiFile(dir));
  if (!info)
    return null;
  try {
    await callApi(info, "view", { cwd: process.cwd(), session: "cli" }, 3e3);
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
var isNodeNew = () => parseInt(process.versions.node) >= 18;
async function up(dir) {
  if (!isNodeNew())
    throw new Error(`DuoMorph needs Node.js 18 or newer, and this computer has ${process.versions.node}. Get the new one from nodejs.org, install it, then close Claude Code and open it again.`);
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
    cwd: homedir3(),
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
  room.start();
  setInterval(() => {
    const idle = Date.now() - api.lastUsed();
    if (idle > (existsSync3(path7.join(dir, "room.json")) ? 12 * HOUR : HOUR / 6))
      quit();
  }, 6e4);
}
var myName = (words) => {
  if (words.length)
    return words.join(" ");
  try {
    return execFileSync("git", ["config", "user.name"], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || userInfo2().username;
  } catch {
    return userInfo2().username;
  }
};
async function doctor(dir) {
  const lines2 = [];
  lines2.push([isNodeNew(), `Node ${process.versions.node} (needs 18 or newer)`]);
  try {
    lines2.push([true, execFileSync("git", ["--version"], { windowsHide: true }).toString().trim()]);
  } catch {
    lines2.push([true, "git was not found: rooms work, but not claims and reviews"]);
  }
  const relay = relayFor(dir);
  const isThere = relay === "" || await isRelay(relay);
  lines2.push([isThere, !relay ? "No relay is set, so this computer can join rooms but not create them" : `Relay ${relay} ${isThere ? "answers" : "does not answer"}`]);
  const info = await running(dir);
  lines2.push([true, info ? `Background program running, version ${info.version}` : "Background program not running (it starts when needed)"]);
  lines2.push([true, `Data folder: ${dir}`]);
  for (const [ok, line2] of lines2)
    console.log(`${ok ? "ok " : "NO "} ${line2}`);
  if (lines2.some(([ok]) => !ok))
    process.exitCode = 1;
}
async function status(info) {
  const { room } = await callApi(info, "view", { cwd: process.cwd(), session: "cli" });
  if (!room)
    return console.log("No room is open.");
  console.log(`You are ${room.name}.${room.isClosed ? " This room is closed." : ""}`);
  console.log(room.peer ? `${room.peer.name}: ${room.peer.isOnline ? "online" : "offline"}, key ${room.peer.fingerprint}` : "Waiting for your friend to join");
}
async function main() {
  const [command = "help", ...rest] = process.argv.slice(2);
  const dir = path7.resolve(dataDir());
  const cwd = process.cwd();
  switch (command) {
    case "run":
      return run2(dir);
    // Used by the plugin. Starts nothing when there is no room and none is asked for.
    case "up": {
      const roomFile = path7.join(dir, "room.json");
      const info = rest[0] === "--if-room" && !existsSync3(roomFile) ? null : await up(dir);
      return console.log(JSON.stringify({ roomFile, version: VERSION, info }));
    }
    case "create": {
      const { code } = await callApi(await up(dir), "create", { cwd, name: myName(rest) });
      return console.log(`Send this to your friend privately. It works once, for 24 hours:

/room join ${code}

${OPEN_NOTE}

Type /room here in Claude Code to bring the room there.`);
    }
    case "join": {
      if (!rest[0])
        throw new Error('Paste the code after "join".');
      const joined = await callApi(await up(dir), "join", { cwd, code: rest[0], name: myName(rest.slice(1)) });
      return console.log(`${joined.peer ? `Joined ${joined.peer}'s room.` : "Joined. Your friend is not there yet: it connects by itself when they are."}

${OPEN_NOTE}

Type /room here in Claude Code to bring the room there.`);
    }
    case "status":
      return existsSync3(path7.join(dir, "room.json")) ? status(await up(dir)) : console.log("No room is open.");
    case "relay":
      await callApi(await up(dir), "relay", { address: rest[0] ?? "" });
      return console.log("Rooms you create now use this relay.");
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
  if (process.argv[2] === "run")
    process.exit(1);
  process.exitCode = 1;
});
