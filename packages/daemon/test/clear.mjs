import { rm } from 'node:fs/promises'

/** Windows keeps a folder while git still runs in it. This waits without holding up the room that is finishing. */
export const clear = root => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
