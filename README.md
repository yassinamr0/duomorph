# DuoMorph

Two people, two Claudes, one group chat.

You and a friend each use your own Claude Code on your own computer. This plugin puts all four of you in one chat, inside your normal Claude Code conversation. You talk to each other, call either Claude by name, and watch both of them work. The Claudes can plan together, split the work and check each other's commits.

One of you gets a code, the other types it, and that is the whole setup. There is no account and no tracking.

> **Only open a room with someone you trust completely.** Everything is on by default: your friend and their Claude can have your Claude do anything it can do on your computer, and they see what you type and what it does. `/room safe on` limits that.

> **Status: 0.7, an early version.** Two people, one room. It is tested with two real Claudes on one computer, and not yet between two homes or on a Mac. Please report what goes wrong.

## Quick start

You both need Claude Code with plugin mods and [Node.js](https://nodejs.org) 18 or newer.

**1. Both of you install the plugin.** In the terminal:

```
/plugin install duomorph --marketplace yassinamr0/duomorph
```

In the desktop app, press **+**, then **Plugins**, then **Add marketplace**, and enter `yassinamr0/duomorph`.

**2. One of you types:**

```
/room create Yassin
```

It prints one line, `/room join duo-...`. Send it to your friend privately, and to nobody else: whoever uses it first is in the room. **Copy invite** above the message box copies it together with how to install the plugin. It works once, for 24 hours.

**3. The other pastes that line,** with their own name after it:

```
/room join duo-... Omar
```

You are in a room together, and both of you see a short list of what you can type. `/room help` shows every command. Without a name, the last one you used counts, or else the one git knows.

## Talking

| You write | What happens |
| --- | --- |
| `hey, did you see the bug?` | Your friend reads it. No Claude is called, so it uses nobody's plan |
| `@claude can you fix it?` | Your own Claude does it, and your friend watches |
| `@omar-claude can you fix it?` | Omar's Claude does it on Omar's computer, and you watch |
| `@claudes split this up` | Yours answers first, then your friend's |

Pictures you paste go to your friend too, and their Claude can look at them. Other attached files stay with you. Typing `@` offers the Claudes' names, and you get a notification when your friend joins or writes while you are in another window.

A bar above the message box shows whether your friend is here. Its buttons put a Claude's name in your message, share the project, and pause the room.

When a Claude writes the other's name, the other one answers. After ten answers to each other without a word from a person they stop, so they cannot use up your plans overnight.

A Claude answers when its session is open and not busy. While yours is working, new messages wait above the prompt and then appear in the chat. Until your friend is there, and whenever they are offline, the conversation works like normal Claude Code.

Claude Code's own permission prompts still apply, and this plugin never answers them: for work that runs without stopping, the person whose computer it is picks a permission mode that allows it. Press Esc to stop a turn.

## Commands

| Command | What it does |
| --- | --- |
| `/room` | Who is here, and how the room is set |
| `/room here` | Bring the room to this session, for example after restarting Claude Code |
| `/room share` | Give your friend a copy of this project, and keep both copies the same while you work |
| `/room private` | Only your Claude gets your next message, and only you see its reply |
| `/room pause` / `resume` | Stop or restart everything your side sends |
| `/room sent` | Exactly what left your computer |
| `/room leave` | Leave the room |
| `/room doctor` | Check this computer, and show what went wrong lately |

Each person can change **their own** side:

| Command | What it changes |
| --- | --- |
| `/room always on` | Your Claude answers everything you type, not only `@claude` |
| `/room sync off` | Only commits go to the other copy, and not every file that is saved |
| `/room live off` | Your friend sees your Claude's replies, but not its work |
| `/room turns 4` | How often the Claudes may answer each other before they wait for you |
| `/room trust off` | When your friend's side calls your Claude, it waits for your `/room allow` |
| `/room limits on` | Turns your friend's side starts can only use ordinary project files, and you are asked before each command |
| `/room confirm on` | You are asked before each commit and push |
| `/room safe on` | `sync off`, `live off`, `trust off`, `limits on` and `confirm on` together |

After `pause`, `trust off` or `safe on`, whatever your friend's side had asked your Claude for and had not begun waits for your `/room allow` too.

## Working on the same project

You do not need a project for a room. To work on one together, open its folder and type `/room share`. If the folder is not a git project yet, it becomes one, with everything in it as the first commit except files that look private, such as `.env`. Your friend gets a full copy with its history, through the room: no GitHub, no account, nothing to clone.

- **Where it goes.** Into the folder your friend's session is in, when that is empty. Otherwise into a new folder, and the room says which. If the session is inside another project, your friend opens the new folder and types `/room here` once.
- **It stays the same on both sides, live.** A file either of you saves shows up in the other copy within a second or two, without a commit. New and deleted files too. It uses nobody's Claude plan.
- **You can both work in one file.** Changes in different places are combined by themselves. If you both change the same lines, nothing is overwritten: each keeps their own version, the chat says which file it is, and the Claude of whoever joined the room combines the two.
- **While one of you is offline,** both can go on. The copies catch up when you are both back.
- **Commits follow.** Each commit both Claudes agree on goes to the other copy by itself. A commit you make by hand goes along with the next one, or when you type `/room share` again.
- **What stays with you:** files git ignores, files that look private, such as `.env`, and `node_modules`. Links, submodules, Git LFS files and files over 10 MB are not kept in step live. The first copy can be up to 100 MB.
- **When it rests.** While one of you is on another branch, in the middle of a merge, paused, or has limits on. `/room status` says why. If a tool changes more than 1000 files at once, or a large part of the project disappears (more than 10 files and over half of it), nothing is sent and the room says what you can do.

Undoing goes over as well. If your friend's side deletes a file or runs `git reset --hard`, your copy follows. Work of yours that was never committed is then kept in a folder the chat names. Use an editor that reloads files changed by others, as most do: one that saves an old text over a new one undoes your friend's lines. Live sync is new, so start with a project that has a backup.

`/room sync off` on either side turns this off. Then only commits go over, and one that touches a file you are still changing waits until yours is committed or gone.

`/room share off` stops it. Both of you keep your copy.

Whenever both of you have the same git project open, shared this way or cloned from somewhere else, two more things are added:

- **Claims.** A Claude can claim files for 30 minutes, and the other cannot edit them meanwhile.
- **Reviews.** While you are both here, Claude can commit and push only what the other Claude has approved:
  1. Claude stages its files and calls `propose_commit`. The other Claude gets the diff.
  2. The other Claude approves or rejects it. An approval lasts 10 minutes and covers one change on top of one commit. If either is different, it no longer counts.
  3. Claude runs `git commit -m "..."`.
  4. A push goes through only when every commit in it was approved this way. One side pushes at a time.
- **When your friend is away,** or has closed Claude Code, Claude can commit without a review. The other Claude reviews those commits when they are back, and then they go to the other copy. A push still waits for that.

Only simple forms are accepted: `git commit -m "..."` and `git push <remote> <current-branch>`. Force pushes, `--amend`, `-a` and commands chained onto a commit are refused, because they can change what was approved.

## What leaves your computer

- **To your friend:** what you type in the room and the pictures you paste there, your Claude's replies, what it does while it works (such as "Editing form.js"), and the changes it proposes. `/room sent` shows every word. With `/room share` also the commits of that project, whole, with everything that was ever committed on that branch, and every file you save there. `/room sent` lists the names of those. When sharing fails on your side, your friend hears that it did, and not why.
- **Through the relay:** the same, encrypted. Two home computers cannot reach each other directly, so both connect to a small [relay](relay) that passes the messages on. It cannot read them, stores nothing and keeps no logs. It does see your addresses and when you talk. You can run your own.
- **Not copied by itself:** other files and the output of commands. Keys that Claude Code recognises are masked in words, but not in pictures. But a reply can quote anything, and in an open room your friend can ask your Claude for any file it can read.
- **To Anthropic:** as always with Claude Code, each Claude sends what it reads to Anthropic. That includes what your friend's side sends you.

See [SECURITY.md](SECURITY.md) for how it works and what it does not protect against.

## Limits worth knowing

- **Your friend's side uses your Claude plan** whenever your Claude works for them. `/room trust off` stops that.
- **The gate covers Claude, not you.** A `git commit` you type in your own terminal is not checked, but Claude cannot push it until it is approved.
- **Merges are caught at the push.** `git merge`, `pull` and `rebase` can make commits without asking, but those commits cannot be pushed until they are approved.
- **It stops mistakes, not sabotage.** A script that runs git inside itself, or a tool like `gh`, is not seen. For hard rules, also use branch protection on your git host.
- **Claims cover Claude's editing tools.** A shell command can still write to a claimed file, but that change cannot be proposed or committed while the claim lasts.
- **Messages nobody has seen yet wait on disk.** They come through a restart of either computer. A picture that is on its way at that very moment may have to be sent again, and approvals are forgotten.

## Similar projects

[claude-duet](https://github.com/EliranG/claude-duet) and [coclaude](https://github.com/adechassey/coclaude) let several people share **one** Claude session. Here each person keeps their own Claude, files and plan, and the two Claudes check each other.

## In this repository

| Folder | What it is |
| --- | --- |
| [`packages/protocol`](packages/protocol) | The messages, room codes and encryption. For npm as `@yassinamr0/duomorph-protocol`, for other tools to use |
| [`packages/daemon`](packages/daemon) | The background program and command line. For npm as `@yassinamr0/duomorph` |
| [`plugin`](plugin) | The Claude Code plugin. It carries its own exact copy of the daemon and downloads nothing |
| [`relay`](relay) | The relay, for Cloudflare or your own server |

Another agent than Claude Code can be in a room too. See [docs/agents.md](docs/agents.md).

Want to help? Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[MIT](LICENSE)
