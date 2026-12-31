import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import path from 'node:path'
import { sha256 } from '@yassinamr0/duomorph-protocol'

export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
export const UNBORN = 'unborn'

/** Raw bytes out, no shell in, and no GIT_* variable that could point it at another repository. */
export const git = (cwd: string, ...args: string[]) => run(20_000, cwd, args)
/** For what moves a whole project. */
export const gitSlow = (cwd: string, ...args: string[]) => run(10 * 60_000, cwd, args)
type Extra = { env?: Record<string, string>; input?: string | Buffer; isFine?: (code: number) => boolean }
/** With variables of its own, something to read, or an exit code that is an answer. */
export const gitWith = (cwd: string, extra: Extra, ...args: string[]) => run(10 * 60_000, cwd, args, extra)
function run(timeout: number, cwd: string, args: string[], { env: more, input, isFine }: Extra = {}): Promise<Buffer> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('GIT_')))
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['-C', cwd, ...args],
      { encoding: 'buffer', maxBuffer: 64 << 20, windowsHide: true, timeout, env: { ...env, GIT_OPTIONAL_LOCKS: '0', ...more } },
      (error, stdout, stderr) => error && !(typeof error.code === 'number' && isFine?.(error.code)) ? reject(Object.assign(new Error(stderr.toString().trim() || error.message), { isMissing: error.code === 'ENOENT' })) : resolve(stdout))
    if (input === undefined) return
    // It may end before it has read everything. How it ended says enough.
    child.stdin!.on('error', () => {})
    child.stdin!.end(input)
  })
}
/** Tried the way everything here calls it: one that is there can still refuse, as a wrapper around it does. */
export async function needGit(folder: string): Promise<string> {
  return git(folder, '--version').then(out => out.toString().trim(), (error: Error & { isMissing: boolean }) => {
    throw new Error(error.isMissing
      ? 'Git is not installed on this computer, and sharing needs it. Get it from git-scm.com, install it, then close Claude Code and open it again.'
      : `Git is on this computer, but it did not work. "git -C ${folder} --version" said: ${error.message.slice(0, 500)}`)
  })
}
export const line = async (cwd: string, ...args: string[]) => (await git(cwd, ...args)).toString().trim()
export const lines = async (cwd: string, ...args: string[]) => (await line(cwd, ...args)).split(/\r?\n/).filter(Boolean)
export const list = async (cwd: string, ...args: string[]) => (await git(cwd, ...args)).toString().split('\0').filter(Boolean)

export type Repo = { top: string; common: string }

/** `common` is shared by every worktree of a clone, so a room covers them all. */
export async function findRepo(cwd: string): Promise<Repo | null> {
  try {
    const [top, common] = await lines(cwd, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir')
    return { top: realpathSync.native(top!), common: realpathSync.native(common!) }
  } catch {
    return null
  }
}

/** What makes two clones the same project: where the history began, or where it is pushed. Hashed, since an address can be private. */
export async function projectIds(top: string): Promise<string[]> {
  const [roots, urls] = await Promise.all([
    lines(top, 'rev-list', '--max-parents=0', 'HEAD').catch(() => []),
    lines(top, 'config', '--get-regexp', String.raw`^remote\..*\.url$`).catch(() => []),
  ])
  const places = urls.flatMap(l => {
    const place = /^\S+\s+(?:\w+:\/\/)?(?:[^@/]*@)?([^/:]+\.[^/:]+)(?::\d+)?[/:](.+?)(?:\.git)?\/?$/.exec(l)
    return place ? [`${place[1]}/${place[2]}`.toLowerCase()] : []
  })
  return [...roots.slice(0, 10), ...places.slice(0, 10)].map(id => sha256(`duomorph/project\0${id}`).toString('hex'))
}

const DIFF = ['-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false', 'diff', '--binary', '--full-index',
  '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--ignore-submodules=none']

export type Change = { head: string; diff: Buffer; diffHash: string; files: string[] }

export async function change(top: string, head: string, range: string[]): Promise<Change> {
  const diff = await git(top, ...DIFF, ...range)
  const files = await list(top, 'diff', '--name-only', '-z', '--no-renames', ...range)
  return { head, diff, diffHash: sha256(diff).toString('hex'), files }
}

export const headOf = (top: string) => line(top, 'rev-parse', '--verify', 'HEAD').catch(() => UNBORN)
export const commitAt = (top: string, ref: string) => line(top, 'rev-parse', '--verify', '-q', `${ref}^{commit}`).catch(() => null)
export const exists = (top: string, commit: string) => git(top, 'cat-file', '-e', `${commit}^{commit}`).then(() => true, () => false)
export const isAncestor = (top: string, old: string, young: string) => git(top, 'merge-base', '--is-ancestor', old, young).then(() => true, () => false)
export const isOnBranch = async (top: string, commit: string) => (await line(top, 'for-each-ref', '--count=1', `--contains=${commit}`, 'refs/heads').catch(() => '')) !== ''
export const parentsOf = async (top: string, commit: string) => (await line(top, 'rev-list', '--parents', '-n', '1', commit)).split(' ').slice(1)
/** What git makes of two commits without touching a file, and where they clash. A git before 2.38 cannot say, which counts as a clash. */
export async function mergeOf(top: string, a: string, b: string): Promise<{ isClean: boolean; tree: string; files: string[] }> {
  try {
    return { isClean: true, tree: (await lines(top, 'merge-tree', '--write-tree', '--no-messages', a, b))[0]!, files: [] }
  } catch {
    const both = await Promise.all([[b, a], [a, b]].map(([x, y]) => list(top, 'diff', '--name-only', '--no-renames', '-z', `${x}...${y}`)))
    return { isClean: false, tree: '', files: both[0]!.filter(f => both[1]!.includes(f)) }
  }
}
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

/** What HEAD's commit changed. For a merge that is what it brought to the branch it was made on, as its reviewer saw it. */
export async function lastCommit(top: string): Promise<{ parent: string; diffHash: string; oid: string } | null> {
  const [oid, ...parents] = (await line(top, 'rev-list', '--parents', '-n', '1', 'HEAD')).split(' ')
  if (!oid) return null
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
