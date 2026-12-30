export type RoomPerson = { name: string; slug: string; isOnline: boolean; isAway: boolean; hasPictures: boolean; fingerprint: string }
export type RoomNote = { n: number; kind: 'note'; text: string; isStart?: boolean; isBack?: boolean }
export type RoomChat = { n: number; kind: 'chat'; author: 'human' | 'claude'; text: string; ask: boolean; hops: number; about?: string; pictures?: string[] }
export type RoomLive = { n: number; kind: 'live'; turn: string; isOver: boolean }
export type RoomReview = { n: number; kind: 'review'; id: string; change: 'commit' | 'push'; message: string; files: number }
export type RoomMerge = { n: number; kind: 'merge'; branch: string; files: string[] }
export type RoomClash = { n: number; kind: 'clash'; files: string[] }
export type RoomItem = RoomNote | RoomChat | RoomLive | RoomReview | RoomMerge | RoomClash
export type RoomShared = {
  name: string
  folder: string | null
  branch: string
  waiting: string | null
  moving: { isMine: boolean; percent: number } | null
}
/** `why`: what it waits for. `clashes`: files this side's Claude has to combine. */
export type RoomSync = { isOn: boolean; isLive: boolean; why: string; clashes: string[] }
export type RoomView = {
  isHere: boolean
  name: string
  slug: string
  isClosed: boolean
  code: string | null
  peer: RoomPerson | null
  fingerprint: string
  trouble: string | null
  repo: string | null
  isSameProject: boolean
  shared: RoomShared | null
  sync: RoomSync | null
  sharing: boolean
  always: boolean
  live: boolean
  trust: boolean
  guard: boolean
  confirm: boolean
  turns: number
  claims: { path: string; isMine: boolean; minutesLeft: number }[]
  pushing: string | null
  held: number
  toReview: boolean
  feed: RoomItem[]
  doing: string
}

declare module 'claude-code' {
  interface PluginState {
    'duomorph': { room: Shaped<RoomView | null> }
  }
}
