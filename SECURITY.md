# Security

Please report problems privately with [GitHub's private report form](https://github.com/yassinamr0/duomorph/security/advisories/new), not in a public issue. You will get an answer within a week.

Only the newest version gets fixes. Nobody has audited this project yet.

## How it protects you

- **Between the two computers.** Each has its own key. The invite code carries the host's key and a token that works once, so the guest knows it reached the right host and the host knows who was invited. After that both remember each other's keys and nobody else can join. Traffic uses X25519 and AES-256-GCM with a new key per connection, and every message is signed.
- **On your computer.** The background program answers only on `127.0.0.1`, only with a secret kept in `~/.duomorph`, and refuses requests from web pages.
- **What a friend can do.** Send messages, ask questions, claim files and propose changes. They cannot approve anything on your side. They can have your Claude edit project files only through a task, which you start with a button or allow in advance.
- **What a friend's message can make your Claude do.** It starts a separate turn marked as untrusted. In that turn Claude can read ordinary files of the shared repository and reply, whatever your permission mode. It cannot read ignored files, `.env` files or common key files, or use the shell, the web or other tools.
- **What a task can do.** Edit ordinary files of the repository. Every command is shown to you first, in every permission mode. Files that would run by themselves (`.claude/`, `.mcp.json`, `CLAUDE.md`, editor settings, git hooks) cannot be changed.
- **The plugin.** It runs only the daemon file it was released with and checks its checksum first.

## What it does not protect against

- **A friend you should not trust.** They already have the repository, and they see all you share. Their Claude approves changes, so a dishonest one could approve anything. Your own confirmation is the last check.
- **Code written by a task.** If you allow direct work, whoever controls your friend's side can change your project's code without you seeing it first, and that code runs when you run the project or its tests. Look at the changes before you do.
- **Answers that say too much.** When your Claude answers a question, its answer goes to your friend. It can quote any file it was able to read.
- **Friend's text in normal turns.** Your Claude sees new room messages beside your next prompt, and answers to `ask_peer`, in a normal turn where it has all its tools. A question it answered also stays in the conversation. There, being labelled as untrusted is the only protection, so keep Claude Code's own permission prompts on. `/room read off` keeps the room chat away from Claude.
- **Someone on your computer.** A program that runs as you can read the key and the room log, or run git itself. Another Claude Code mod that you install could also answer the confirmation for you.
- **A Claude set on avoiding the gate.** Commands are checked by reading them. A script that calls git inside is not caught. Use branch protection when a rule must hold.
- **Your network seeing that you connect.** The content is encrypted, but the two addresses are visible.
