import type { ApiInfo } from './api.js'
import { callApi } from './api.js'
import type { FeedItem } from './room.js'

/** The session of an agent that has no Claude Code around it. There is one, so that it finds the room again after a restart. */
export const AGENT = 'agent'
const WAIT_MS = 10_000
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** One event on a line of its own. It is out before anybody is told that it was seen, so what a program that ends did not get comes again. */
function print(event: object): Promise<void> {
  return new Promise((resolve, reject) => process.stdout.write(JSON.stringify(event) + '\n', error => error ? reject(error) : resolve()))
}

/** What the other side can do here, and whether it is there. */
const statusOf = (room: any) => ({
  kind: 'status', you: room.name, friend: room.peer?.name ?? null, isOnline: room.peer?.isOnline ?? false, isAway: room.peer?.isAway ?? false, isClosed: room.isClosed,
  isPaused: !room.sharing, mayAskYou: room.trust, hasLimits: room.guard, onHold: room.held, notArrived: room.unsent,
  project: room.shared && { name: room.shared.name, folder: room.shared.folder, branch: room.shared.branch, isLive: room.sync?.isLive ?? false, waiting: room.shared.waiting || room.sync?.why || null },
})

async function eventFor(info: ApiInfo, room: any, item: FeedItem & { isOver?: boolean }): Promise<object | null> {
  const from = room.peer?.name ?? 'Friend'
  switch (item.kind) {
    case 'note': return { n: item.n, kind: 'note', text: item.text }
    // Shown whole once it is over.
    case 'live': {
      const { final } = await callApi(info, 'live', { turn: item.turn })
      return { n: item.n, kind: 'chat', from, by: 'claude', text: final ?? '(went offline before it finished)', ask: false, hops: 0 }
    }
    case 'review': {
      const { diff } = await callApi(info, 'review-text', { id: item.id })
      return { n: item.n, kind: 'review', from, id: item.id, change: item.change, message: item.message, diff }
    }
    case 'chat': {
      const files = await Promise.all((item.pictures ?? []).map(name => callApi(info, 'picture', { name }).then(p => p.file as string, () => null)))
      return {
        n: item.n, kind: 'chat', from, by: item.author === 'human' ? 'person' : 'claude', text: item.text || item.about || '', ask: item.ask, hops: item.hops,
        // The words came before, and now they want an answer.
        ...(item.about && { isRepeated: true }), ...(files.length && { pictures: files.filter(Boolean) }),
      }
    }
    default: return { ...item }
  }
}

/** Everything that happens in the room, until it is over. `up` finds the background program, or starts it again. */
export async function watch(up: () => Promise<ApiInfo>): Promise<void> {
  const cwd = process.cwd()
  let info = await up()
  const { room: first } = await callApi(info, 'view', { cwd, session: AGENT })
  if (!first) throw new Error('No room is open here. Join one first.')
  if (first.isInUse) throw new Error('The room is open in Claude Code on this computer. Close it there first.')
  if (!first.isHere) await callApi(info, 'move', { cwd, session: AGENT })
  let rev = -1
  let last = ''
  for (;;) {
    let seen: any
    try {
      seen = await callApi(info, 'view', { cwd, session: AGENT, rev, ms: WAIT_MS })
    } catch {
      // It was stopped, or replaced by a newer one.
      await pause(1000)
      info = await up().catch(() => info)
      rev = -1
      continue
    }
    rev = seen.rev
    if (seen.room === undefined) continue
    const { room } = seen
    if (!room) return print({ kind: 'over', text: 'You are not in the room any more.' })
    if (!room.isHere) return print({ kind: 'over', text: 'The room was brought to another session.' })
    const status = JSON.stringify(statusOf(room))
    if (status !== last) await print(JSON.parse(last = status))
    for (const item of room.feed) {
      if (item.kind === 'live' && !item.isOver) continue
      const event = await eventFor(info, room, item).catch(() => null)
      if (event) await print(event)
      await callApi(info, 'shown', { n: item.n }).catch(() => {})
    }
    if (room.isClosed) return print({ kind: 'over', text: 'The room is closed.' })
  }
}

/** Says something as this computer's agent, and tells whether it has arrived. */
export async function say(info: ApiInfo, words: string): Promise<{ id: string; state: string }> {
  const { room } = await callApi(info, 'view', { cwd: process.cwd(), session: 'cli' })
  if (!room) throw new Error('No room is open here.')
  const isCalled = (name: string) => new RegExp(`(?<![\\p{L}\\p{N}])@${name}(?![\\p{L}\\p{N}_-])`, 'iu').test(words)
  const { id } = await callApi(info, 'say', { author: 'claude', text: words, ask: isCalled('claudes') || (room.peer !== null && isCalled(`${room.peer.slug}-claude`)) })
  let state = 'waiting'
  for (let i = 0; i < 30 && state !== 'arrived'; i++) {
    if (i) await pause(100)
    state = (await callApi(info, 'delivery', { id })).state
  }
  return { id, state }
}
