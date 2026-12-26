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
| `/room task <what to do>` | Give your friend's Claude work |
| `/room trust on` / `off` | Let your friend's tasks start on your Claude without a button press. You are asked once when you open or join a room |
| `/room share on` / `off` | Copy your prompts and Claude's replies into the room. **Starts off** |
| `/room private` | Keep only your next prompt and its reply out |
| `/room pause` / `resume` | Stop or restart everything your side's Claude sends |
| `/room read on` / `off` | Let your Claude see what your friend's side writes in the room. **Starts on** |
| `/room auto on` / `off` | Let Claude answer your friend's questions and reviews by itself. **Starts off** |
| `/room leave` | Leave. Commits are no longer checked |

Claude gets five tools: `room_send`, `ask_peer`, `claim_files`, `propose_commit` and `review_commit`. You can just say "ask Omar's Claude how login works".

Your Claude sees new messages from your friend's side together with your next prompt. They are marked as coming from your friend, not from you. Each prompt carries at most the 20 newest, and they use a little of your plan. Messages from before the session started are left out.

## Giving each other's Claude work

`/room task add a logout button to the header` sends work to your friend's Claude, which does it in **their** copy on **their** computer. You get a short summary when it is done.

The person whose computer it is decides how a task starts. When you open or join a room you are asked once whether your friend may give your Claude work directly. If you say no, each task waits for you to press a button. Either way, during a task Claude:

- can read and edit ordinary files of the shared repository, and nothing else. Ignored files, `.env` files, keys, and files that tools run by themselves, such as `.claude/` and git hooks, are off limits;
- shows you each command and runs it only if you allow it, even if you normally let Claude skip permission prompts;
- cannot use the web, subagents or other tools.

Claude Code's own permission prompts still apply, so in its default mode it also asks before edits. Press Esc to stop a task. **Allow direct work only for someone you would let use your keyboard:** code they have written into your project runs when you next run the project.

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
