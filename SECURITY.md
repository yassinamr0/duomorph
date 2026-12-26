# Security

Please report problems privately with [GitHub's private report form](https://github.com/yassinamr0/duomorph/security/advisories/new), not in a public issue. You will get an answer within a week.

Only the newest version gets fixes. Nobody has audited this project yet.

## How it protects you

- **Between the two computers.** Each has its own key. The invite code carries the host's key and a token that works once, so the guest knows it reached the right host and the host knows who was invited. After that both remember each other's keys and nobody else can join. Traffic uses X25519 and AES-256-GCM with a new key per connection, and every message is signed.
- **On your computer.** The background program answers only on `127.0.0.1`, only with a secret kept in `~/.duomorph`, and refuses requests from web pages.
- **What a friend can do.** Send messages, ask questions, claim files and propose changes. They cannot run commands, edit files, or approve anything on your side.
- **What a friend's message can make your Claude do.** It starts a separate turn marked as untrusted. In that turn Claude can read ordinary files of the shared repository and reply, whatever your permission mode. It cannot read ignored files, `.env` files or common key files, or use the shell, the web or other tools.
- **The plugin.** It runs only the daemon file it was released with and checks its checksum first.

## What it does not protect against

- **A friend you should not trust.** They already have the repository, and they see all you share. Their Claude approves changes, so a dishonest one could approve anything. Your own confirmation is the last check.
- **Answers that say too much.** When your Claude answers a question, its answer goes to your friend. It can quote any file it was able to read.
- **Text that stays.** Your friend's message remains in the conversation after its turn ends, and an answer to `ask_peer` arrives in a normal turn, where Claude has all its tools. There, being labelled as untrusted is the only protection. Keep Claude Code's own permission prompts on.
- **Someone on your computer.** A program that runs as you can read the key and the room log, or run git itself. Another Claude Code mod that you install could also answer the confirmation for you.
- **A Claude set on avoiding the gate.** Commands are checked by reading them. A script that calls git inside is not caught. Use branch protection when a rule must hold.
- **Your network seeing that you connect.** The content is encrypted, but the two addresses are visible.
