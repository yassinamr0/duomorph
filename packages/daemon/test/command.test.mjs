import assert from 'node:assert/strict'
import test from 'node:test'
import { readGitCommand } from '../dist/command.js'

const kind = (c, a) => readGitCommand(c, a).kind

test('plain commits and pushes can be approved', () => {
  for (const c of ['git commit -m "fix: it"', "git commit -s -m 'a; b && $(c)'", 'git commit --message=x', ' git commit -m a -m b '])
    assert.equal(kind(c), 'commit', c)
  assert.deepEqual(readGitCommand('git push -u origin feature/x'), { kind: 'push', remote: 'origin', branch: 'feature/x' })
})

test('everything that could change or hide the work is refused', () => {
  for (const c of [
    'git commit', 'git commit -a -m x', 'git commit -am x', 'git commit --amend -m x', 'git commit -m x file.txt', 'git commit --no-verify -m x',
    'git commit -m "$(cat x)"', 'git commit -m "`x`"', 'git add . && git commit -m x', 'git commit -m x; echo', 'git commit -m x\nrm y',
    'cd x && git commit -m y', 'git -C ../x commit -m y', 'git -c user.name=x commit -m y', 'git --git-dir x commit -m y', 'GIT_DIR=x git commit -m y',
    'bash -c "git commit -m x"', 'git.exe commit -m x', '& "C:/Program Files/Git/cmd/git.exe" commit -m x', 'git "commit" -m x | cat', 'git \\\ncommit -m x',
    "git commit -m 'a\u2019; git push origin main'", "g'i't push; git pu''sh", 'git commit-tree x', 'git update-ref refs/heads/main x',
    'git push', 'git push origin', 'git push -f origin main', 'git push --force-with-lease origin main', 'git push origin +main', 'git push origin a:b',
    'git push origin --delete main', 'git push --all origin', 'git push https://x.y/z main', 'git push origin main --no-verify', 'git push origin main &',
    'git -c alias.x=commit x -m y', 'git -c "alias.x=push" x origin main', 'git -calias.x=push x origin main', "git -c 'alias.x=!git push' x", 'git --config-env=alias.x=X x', 'git subtree push --prefix a origin main',
  ]) assert.equal(kind(c), 'refuse', c)
  assert.equal(kind('git ci -m x', ['ci']), 'refuse')
})

test('other git and shell work is left alone', () => {
  for (const c of ['git status', 'git log --grep commit', 'git stash push -m x', 'git add . && git status', 'git commit-graph write', 'npm test', 'ls .git', 'git diff | cat', 'git show commit', 'git config --get-regexp alias', 'git -c color.ui=never log', 'git subtree split --prefix a'])
    assert.equal(kind(c), 'none', c)
})

test('a hostile command is read quickly', () => {
  const started = Date.now()
  readGitCommand('git ' + '-c "a" '.repeat(5000) + 'x')
  assert.ok(Date.now() - started < 1000)
})
