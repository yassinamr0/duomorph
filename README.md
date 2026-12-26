# DuoMorph

Two people, two Claudes, one room.

You and a friend work on the same repository, each with your own Claude Code on your own computer. This plugin adds a chat pane beside your session where all four of you can talk. It works as if you sat side by side: you can talk to your friend's Claude and give it work, your friend can do the same with yours, and the two Claudes can ask each other things, split work and review each other's commits.

It runs on your two computers and nowhere else. There is no account, no server and no tracking.

> **Only open a room with someone you trust completely.** Everything is on by default: your friend and their Claude can have your Claude do anything it can do on your computer, and they see your prompts and its replies. `/room safe on` limits that.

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

Send the code it prints to your friend privately, and to nobody else: whoever uses it first is in the room. It works once, for 24 hours.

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
| `/room say <message>` | Write in the room. Start with `@claude` to give your friend's Claude work |
| `/room task <what to do>` | The same as `@claude` |
| `/room private` | Keep only your next prompt and its reply out of the room |
| `/room pause` / `resume` | Stop or restart everything your side's Claude sends |
| `/room safe on` / `off` | Turn all the limits below on or off together |
| `/room leave` | Leave. Commits are no longer checked |

Everything starts on. Each person can limit **their own** side, one thing at a time:

| Command | What it changes |
| --- | --- |
| `/room share off` | Your prompts and Claude's replies are no longer copied into the room |
| `/room read off` | Your Claude no longer sees the room chat |
| `/room auto off` | Questions and reviews from your friend's Claude wait for a button |
| `/room trust off` | Work from your friend's side waits for a button |
| `/room limits on` | Turns your friend's side starts can only use ordinary project files, and you are asked before each command |
| `/room confirm on` | You are asked before each commit and push |

`/room safe on` does all of these except `read off`.

## Working together

**You and your friend's Claude.** Type `@claude add a logout button to the header` in the room pane. Your friend's Claude does it in **their** copy on **their** computer, and a summary comes back.

**The two Claudes.** Tell yours "ask Omar's Claude how login works" or "split this with Omar's Claude". It has tools to ask, give work, claim files, propose a commit, review one, and write in the room. After ten turns back and forth without a person they stop and report, so they cannot use up your plans overnight.

**The chat.** Your Claude sees what your friend's side wrote together with your next prompt, marked as theirs. Each prompt carries at most the 20 newest messages, and none from before the session started.

Things reach a Claude when its Code session is open and idle. Claude Code's own permission prompts still apply, and this plugin never answers them: for work that runs without stopping, the person whose computer it is picks a permission mode that allows it. Press Esc to stop a turn.

## How a commit works

1. Claude stages its files and calls `propose_commit`. The other Claude gets the diff.
2. The other Claude approves or rejects it. An approval lasts 10 minutes and covers one change on top of one commit. If either is different, it no longer counts.
3. Claude runs `git commit -m "..."`. With `/room confirm on`, you are asked first.
4. A push goes through only when every commit in it was approved this way. One side pushes at a time.

Only simple forms are accepted: `git commit -m "..."` and `git push <remote> <current-branch>`. Force pushes, `--amend`, `-a` and commands chained onto a commit are refused, because they can change what was approved.

## What leaves your computer

- **To your friend:** chat messages, what Claude sends with its room tools, the diffs you propose, your prompts and Claude's final replies. `/room share off` stops the last two. Press **What was sent** in the pane to read every word.
- **Not copied by itself:** tool output, environment variables and other files. Keys that Claude Code recognises are masked. But a reply can quote anything, and in an open room your friend can ask your Claude for any file it can read.
- **To Anthropic:** as always with Claude Code, each Claude sends what it reads to Anthropic. That includes what your friend's side sends you.

Traffic between you is encrypted end to end, and each computer remembers the other's key. See [SECURITY.md](SECURITY.md) for how it works and what it does not protect against.

## Limits worth knowing

- **The gate covers Claude, not you.** A `git commit` you type in your own terminal is not checked, but Claude cannot push it until it is approved.
- **Merges are caught at the push.** `git merge`, `pull` and `rebase` can make commits without asking, but those commits cannot be pushed until they are approved.
- **It stops mistakes, not sabotage.** A script that runs git inside itself, or a tool like `gh`, is not seen. For hard rules, also use branch protection on your git host.
- **Claims cover Claude's editing tools.** A shell command can still write to a claimed file, but that change cannot be proposed or committed while the claim lasts.
- **Your friend's side uses your Claude plan** whenever your Claude works for them. `/room auto off` and `/room trust off` stop that.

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
