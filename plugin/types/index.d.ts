export type RoomChat = { id: string; at: number; who: 'me' | 'peer' | 'room'; author: 'human' | 'claude' | 'room'; text: string }
export type RoomView = {
  inRepo: boolean
  repo: string
  role: 'host' | 'guest'
  name: string
  peer: { name: string; online: boolean; fingerprint: string } | null
  fingerprint: string
  sharing: boolean
  paused: boolean
  auto: boolean
  reading: boolean
  trust: boolean
  guard: boolean
  confirm: boolean
  claims: { path: string; mine: boolean; minutesLeft: number }[]
  pushing: string | null
  waiting: { id: string; kind: 'ask' | 'review' | 'task'; text: string }[]
  chat: RoomChat[]
  sent: { at: number; kind: string; text: string; length: number }[]
  logFolder: string
}

declare module 'claude-code' {
  interface PluginState {
    'duomorph': { room: Shaped<RoomView | null>; tab: Shaped<'chat' | 'sent'> }
  }
}
