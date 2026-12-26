# DuoMorph

Two people, two Claudes, one room.

You and a friend work on the same repository, each with your own Claude Code on your own computer. This plugin adds a chat pane beside your session where all four of you can talk. The two Claudes can ask each other questions and claim files. While a room is open, a Claude can commit only when the other Claude has approved that exact change and you have confirmed it.

It runs on your two computers and nowhere else. There is no account, no server and no tracking.

> **Status: 0.1, early.** Two people, one room, on the same network or over [Tailscale](https://tailscale.com).

## Quick start

You both need Claude Code with plugin mods, [Node.js](https://nodejs.org) 22.14 or newer, git, and your own clone of the same repository.

**1. Both of you install the plugin.** In the terminal:

```
/plugin install duomorph --marketplace yassinamr0/duomorph
```

In the desktop app, press **+**, then **Plugins**, then **Add marketplace**, and enter `yassinamr0/duomorph`.

**2. One of you opens the room:**

```
/room create Yassin
```

Send the code it prints to your friend privately. It works once, for 24 hours.

**3. The other joins, in their own clone:**

```
/room join room1_... Omar
```

The room pane opens. Type in it to chat.

If joining fails, run `npx @yassinamr0/duomorph doctor` on both computers. On Windows, allow Node.js on private networks when the firewall asks. Many public and office networks block computers from reaching each other; Tailscale gets around that.

## Commands

| Command | What it does |
| --- | --- |
| `/room` | Open the pane and show who is here |
| `/room say <message>` | Write in the room |
| `/room share on` / `off` | Copy your prompts and Claude's replies into the room. **Starts off** |
| `/room private` | Keep only your next prompt and its reply out |
| `/room pause` / `resume` | Stop or restart everything your side's Claude sends |
| `/room auto on` / `off` | Let Claude answer your friend's questions and reviews by itself. **Starts off** |
| `/room leave` | Leave. Commits are no longer checked |

Claude gets five tools: `room_send`, `ask_peer`, `claim_files`, `propose_commit` and `review_commit`. You can just say "ask Omar's Claude how login works".

## How a commit works

1. Claude stages its files and calls `propose_commit`. The other Claude gets the diff.
2. The other Claude approves or rejects it. An approval lasts 10 minutes and covers one change on top of one commit. If either is different, it no longer counts.
3. Claude runs `git commit -m "..."`, and you are asked to confirm.
4. A push goes through only when every commit in it was approved this way. One side pushes at a time.

Only simple forms are accepted: `git commit -m "..."` and `git push <remote> <current-branch>`. Force pushes, `--amend`, `-a` and commands chained onto a commit are refused, because they can change what was approved.

## What leaves your computer

- **To your friend:** chat messages, what Claude sends with its room tools, and the diffs you propose. If you turn sharing on, also your prompts and Claude's final replies. Press **What was sent** in the pane to read every word.
- **Never copied by the plugin:** tool output, environment variables and other files. Keys that Claude Code recognises are masked. A reply can still *quote* a file or a command's output, so keep sharing off when that matters.
- **To Anthropic:** as always with Claude Code, each Claude sends what it reads to Anthropic. That includes what your friend's side sends you.

Traffic between you is encrypted end to end, and each computer remembers the other's key. See [SECURITY.md](SECURITY.md) for how it works and what it does not protect against.

## Limits worth knowing

- **The gate covers Claude, not you.** A `git commit` you type in your own terminal is not checked, but Claude cannot push it until it is approved.
- **Merges are caught at the push.** `git merge`, `pull` and `rebase` can make commits without asking, but those commits cannot be pushed until they are approved.
- **It stops mistakes, not sabotage.** A script that runs git inside itself, or a tool like `gh`, is not seen. For hard rules, also use branch protection on your git host.
- **Claims cover Claude's editing tools.** A shell command can still write to a claimed file, but that change cannot be proposed or committed while the claim lasts.
- **Answering your friend uses your Claude plan.** That is why it starts off.

## Similar projects

[claude-duet](https://github.com/EliranG/claude-duet) and [coclaude](https://github.com/adechassey/coclaude) let several people share **one** Claude session. Here each person keeps their own Claude, files and plan, and the two Claudes check each other.

## In this repository

| Folder | What it is |
| --- | --- |
| [`packages/protocol`](packages/protocol) | The messages, invite codes and encryption. On npm as `@yassinamr0/duomorph-protocol`, for other tools to use |
| [`packages/daemon`](packages/daemon) | The background program and command line. On npm as `@yassinamr0/duomorph` |
| [`plugin`](plugin) | The Claude Code plugin. It carries its own exact copy of the daemon and downloads nothing |

Want to help? Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[MIT](LICENSE)
