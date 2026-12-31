/** What the gate makes of one shell command. Only the exact shapes below can ever be approved. */
export type GitCommand =
  | { kind: 'none' }
  | { kind: 'commit' }
  | { kind: 'push'; remote: string; branch: string }
  | { kind: 'refuse'; reason: string }

const COMMIT_FORM = 'Run it as its own command, exactly like: git commit -m "message". Stage files first in a separate command.'
const PUSH_FORM = 'Run it as its own command, exactly like: git push origin my-branch'
const GATED = ['commit', 'commit-tree', 'fast-import', 'http-push', 'push', 'send-pack', 'update-ref']

/** The words of a command with no shell syntax at all, or null when there is any. */
function plainWords(command: string): string[] | null {
  // PowerShell also reads curly quotes as quotes, so text that is safe in Bash could end early there.
  if (/[\u2018-\u201f]/.test(command)) return null
  const words: string[] = []
  let word: string | null = null
  const text = command.trim()
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (c === "'" || c === '"') {
      const end = text.indexOf(c, i + 1)
      if (end < 0) return null
      const inside = text.slice(i + 1, end)
      if (c === '"' && /[$`\\]/.test(inside)) return null
      word = (word ?? '') + inside
      i = end
    } else if (c === ' ' || c === '\t') {
      if (word !== null) words.push(word)
      word = null
    } else if (/[\w./=+-]/.test(c)) {
      word = (word ?? '') + c
    } else return null
  }
  if (word !== null) words.push(word)
  return words
}

function readCommit(args: string[]): GitCommand {
  let hasMessage = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '-m' || arg === '--message') {
      if (args[++i] === undefined) return { kind: 'refuse', reason: COMMIT_FORM }
      hasMessage = true
    } else if (arg.startsWith('--message=')) hasMessage = true
    else if (!['-s', '--signoff', '-q', '--quiet'].includes(arg)) {
      return { kind: 'refuse', reason: `"${arg}" is not allowed on a commit in a room. ${COMMIT_FORM}` }
    }
  }
  return hasMessage ? { kind: 'commit' } : { kind: 'refuse', reason: COMMIT_FORM }
}

function readPush(args: string[]): GitCommand {
  const places: string[] = []
  for (const arg of args) {
    if (['-u', '--set-upstream', '-q', '--quiet'].includes(arg)) continue
    if (!/^\w[\w./-]*$/.test(arg)) {
      return { kind: 'refuse', reason: `"${arg}" is not allowed on a push in a room. ${PUSH_FORM}` }
    }
    places.push(arg)
  }
  const [remote, branch] = places
  if (!remote || !branch || places.length !== 2) {
    return { kind: 'refuse', reason: `Name the remote and the branch. ${PUSH_FORM}` }
  }
  return { kind: 'push', remote, branch }
}

/** `aliases` are the git aliases that reach a gated subcommand, such as "ci" for "commit". */
export function readGitCommand(command: string, aliases: string[] = []): GitCommand {
  if (!/git/i.test(command)) return { kind: 'none' }
  const words = plainWords(command)
  if (words?.[0] === 'git') {
    if (words[1] === 'commit') return readCommit(words.slice(2))
    if (words[1] === 'push') return readPush(words.slice(2))
  }
  // An alias made on the spot can stand for anything.
  if (/(-c\s*|--config-env[=\s]\s*)["']?alias\./i.test(command.replace(/["'\\`^]/g, ''))) return { kind: 'refuse', reason: 'Name the git command itself, without an alias made for it.' }
  const names = [...[...GATED, ...aliases].map(n => n.replace(/[^\w-]/g, '\\$&')), 'subtree\\s+push'].join('|')
  // At most 8 options, so a crafted command cannot make this pattern run for ages.
  const options = String.raw`(?:\s+(?:-[cC]\s*(?:"[^"]*"|'[^']*'|\S+)|--(?:git-dir|work-tree|namespace)\s+\S+|--?[\w-]+(?:=\S+)?)){0,8}`
  const gated = new RegExp(String.raw`\bgit(?:\.exe|\.cmd)?["']?${options}\s+["']?(${names})(?![\w-])`, 'i')
  const joined = command.replace(/[\\`^]\r?\n/g, ' ')
  const hit = gated.exec(joined) ?? gated.exec(joined.replace(/["'\\`]/g, ''))
  if (!hit) return { kind: 'none' }
  const isPush = /push|send-pack/i.test(hit[1]!)
  return { kind: 'refuse', reason: `This room only allows a plain "git ${isPush ? 'push' : 'commit'}". ${isPush ? PUSH_FORM : COMMIT_FORM}` }
}
