import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import path from 'node:path'
import { sha256 } from '@yassinamr0/duomorph-protocol'

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
export const UNBORN = 'unborn'

/** Raw bytes out, no shell in, and no GIT_* variable that could point it at another repository. */
export function git(cwd: string, ...args: string[]): Promise<Buffer> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('GIT_')))
  return new Promise((resolve, reject) => {
    execFile('git', ['-C', cwd, ...args],
      { encoding: 'buffer', maxBuffer: 32 << 20, windowsHide: true, timeout: 20_000, env: { ...env, GIT_OPTIONAL_LOCKS: '0' } },
      (error, stdout, stderr) => error ? reject(new Error(stderr.toString().trim() || error.message)) : resolve(stdout))
  })
}
const line = async (cwd: string, ...args: string[]) => (await git(cwd, ...args)).toString().trim()
const lines = async (cwd: string, ...args: string[]) => (await line(cwd, ...args)).split(/\r?\n/).filter(Boolean)
const list = async (cwd: string, ...args: string[]) => (await git(cwd, ...args)).toString().split('\0').filter(Boolean)

export type Repo = { top: string; common: string }

/** `common` is shared by every worktree of a clone, so a room covers them all. */
export async function findRepo(cwd: string): Promise<Repo | null> {
  try {
    const top = await line(cwd, 'rev-parse', '--show-toplevel')
    const common = await line(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir')
    return { top: realpathSync.native(top), common: realpathSync.native(common) }
  } catch {
    return null
  }
}

const DIFF = ['-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false', 'diff', '--binary', '--full-index',
  '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--ignore-submodules=none']

export type Change = { head: string; diff: Buffer; diffHash: string; files: string[] }

async function change(top: string, head: string, range: string[]): Promise<Change> {
  const diff = await git(top, ...DIFF, ...range)
  const files = await list(top, 'diff', '--name-only', '-z', '--no-renames', ...range)
  return { head, diff, diffHash: sha256(diff).toString('hex'), files }
}

export const headOf = (top: string) => line(top, 'rev-parse', '--verify', 'HEAD').catch(() => UNBORN)
export const branchOf = (top: string) => line(top, 'symbolic-ref', '--short', 'HEAD').catch(() => '')

export async function stagedChange(top: string): Promise<Change> {
  const head = await headOf(top)
  return change(top, head, ['--cached', head === UNBORN ? EMPTY_TREE : head])
}

/** The files of `files` whose working copy no longer matches what is staged. */
export async function editedSinceStaged(top: string, files: string[]): Promise<string[]> {
  const edited = new Set(await list(top, 'diff', '--name-only', '-z', '--no-renames'))
  return files.filter(f => edited.has(f))
}

/** What HEAD's commit changed, or null for a merge, which has no single change. */
export async function lastCommit(top: string): Promise<{ parent: string; diffHash: string; oid: string } | null> {
  const [oid, ...parents] = (await line(top, 'rev-list', '--parents', '-n', '1', 'HEAD')).split(' ')
  if (!oid || parents.length > 1) return null
  const { diffHash } = await change(top, oid, [parents[0] ?? EMPTY_TREE, oid])
  return { parent: parents[0] ?? UNBORN, diffHash, oid }
}

export const hasRemote = async (top: string, remote: string) => (await lines(top, 'remote')).includes(remote)

/** Commits a push would send, and the change they add up to. */
export async function outgoing(top: string, remote: string): Promise<{ commits: string[]; change: Change }> {
  const head = await headOf(top)
  if (head === UNBORN) throw new Error('There is nothing to push yet.')
  const range = ['HEAD', '--not', `--remotes=${remote}`]
  const commits = await lines(top, 'rev-list', ...range)
  const edges = (await lines(top, 'rev-list', '--boundary', ...range)).filter(l => l.startsWith('-'))
  // After a merge there are several edges. The last listed is the oldest, which shows the reviewer the most.
  const base = commits.length === 0 ? head : edges.at(-1)?.slice(1) ?? EMPTY_TREE
  return { commits, change: await change(top, head, [base, head]) }
}

export async function gatedAliases(top: string): Promise<string[]> {
  const found = await lines(top, 'config', '--get-regexp', '^alias\\.').catch(() => [])
  return found.flatMap(l => {
    const [, name, value] = /^alias\.(\S+)\s+(.*)$/.exec(l) ?? []
    return name && value && /^!|\b(commit|push|update-ref|send-pack)\b/.test(value) ? [name] : []
  })
}

export const isIgnored = (top: string, file: string) =>
  git(top, 'check-ignore', '-q', '--', file).then(() => true, () => false)

/** The true place of a path that may not exist yet: links are resolved on the nearest folder that does. */
function realPath(full: string): string {
  for (let dir = full; ; dir = path.dirname(dir)) {
    try {
      return path.join(realpathSync.native(dir), path.relative(dir, full))
    } catch {
      if (dir === path.dirname(dir)) return full
    }
  }
}

/** A path as both computers would write it, or null when it is outside `top`. */
export function repoPath(top: string, cwd: string, file: string): string | null {
  const relative = path.relative(realPath(path.resolve(top)), realPath(path.resolve(cwd, file)))
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return null
  return relative.split(path.sep).join('/').normalize('NFC') || '.'
}
