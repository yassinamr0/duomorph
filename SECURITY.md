# Security

Please report problems privately with [GitHub's private report form](https://github.com/yassinamr0/duomorph/security/advisories/new), not in a public issue. You will get an answer within a week.

Only the newest version gets fixes. Nobody has audited this project yet.

## An open room is full access

A new room has no limits between the two sides. Your friend and their Claude can make your Claude read files, change them and run commands, as far as your Claude Code permission mode allows. If that mode skips prompts, nothing asks you first. They also see what you type in the room, your Claude's replies and what it does while it works.

So the code is as sensitive as a password to your computer. Anyone who takes over your friend's computer or Claude gets the same access.

`/room safe on` limits your side:

- When your friend's side calls your Claude, it waits until you type `/room allow`. Your friend sees finished replies only.
- In turns your friend's side starts, Claude can use only ordinary files of the project. Ignored files, `.env` files, common key files and files that run by themselves (`.claude/`, `.mcp.json`, `CLAUDE.md`, editor settings, git hooks) are off limits, and so are the web and other tools. Every command is shown to you first, in every permission mode.
- You confirm each commit and push.
- Live sync is off, so only commits go over.

Turn it on **before** something goes wrong. It cannot undo what was already done.

## How it protects you

- **Between the two computers.** Everything is encrypted from one computer to the other, with X25519 and AES-256-GCM and a new key per connection, and every message is signed. The code holds 128 random bits. Both sides prove to each other that they know it, without sending it, so nobody in between can take the place of either. After that both remember each other's keys, the code stops working and nobody else can join.
- **From the relay.** It gets an address worked out from the code, and the code cannot be worked out from that. It passes on frames it cannot read. It stores nothing.
- **On your computer.** The background program answers only on `127.0.0.1`, only with a secret kept in `~/.duomorph`, and refuses requests from web pages. What nobody has seen yet, and changes that wait for a review, are kept there too, readable by you alone, until they are shown or the room is left. Approvals are never written down.
- **Every limit is yours to set.** Only the person at a computer can change that side's settings, with `/room`.
- **The plugin.** It runs only the daemon file it was released with and checks its checksum first.

## What it does not protect against

- **A friend you should not trust.** They see all you share. Their Claude approves changes, so a dishonest one could approve anything. With `/room confirm on`, you are the last check. While your friend is away, commits are made without a review, and it comes later.
- **Code written for the other side.** In an open room, whoever controls your friend's side can change your project's code without you seeing it first, and that code runs when you run the project or its tests. Look at the changes before you do.
- **A shared project brings its settings along.** `/room share` copies all that is committed, and in a new copy that can include `.claude/` settings, `CLAUDE.md` and `.mcp.json`, which Claude Code uses once you open the folder. Git hooks never come along, and the room runs none by itself. With `limits` on, a new copy waits for `/room allow` and gets a folder of its own.
- **A key in a file you have just saved.** With live sync, files go over when they are saved. Nobody looks through them for keys first, as happens with commits. Files that git ignores and names that look private stay with you, so keep keys there, or use `/room sync off`.
- **Files that arrive while you work.** Live sync writes what your friend's side saves straight into your copy, also settings such as `.claude/` and `package.json`. It runs only while neither side has limits on. It writes nothing outside the project, into `.git` or through links.
- **Old secrets in a shared project.** Your friend gets the whole history of the branch, so also a key that was committed once and deleted later. `/room share` names committed files that look private, but only by their file names.
- **What a picture shows.** Pictures you paste go to your friend as they are. Keys are masked in words only.
- **Answers that say too much.** Your Claude's replies go to your friend. They can quote any file it was able to read.
- **Friend's words in your conversation.** All four write in one conversation, so your Claude has read your friend's messages when it works for you, in turns where it has all its tools. It is told who wrote what, and that is the only protection there. Keep Claude Code's own permission prompts on if that worries you.
- **Text only Claude reads.** When your friend's side calls your Claude, the plugin adds notes for it, such as who is in the room, or the change to review. They are kept out of the chat. Your friend's own words are always shown to you.
- **Someone on your computer.** A program that runs as you can read the key and the room log, or run git itself. Another Claude Code mod that you install could also answer the confirmation for you.
- **A Claude set on avoiding the gate.** Commands are checked by reading them. A script that calls git inside is not caught. Use branch protection when a rule must hold.
- **What the relay and your network can see.** That you connect, from which address, when and how much. Whoever runs the relay can also cut you off. Someone else who has a used code cannot join, but can disturb the connection for a moment.
