# DuoMorph plugin

A room for two people and their Claudes, for Claude Code in the terminal and in the desktop app's Code tab. It adds a chat pane, the `/room` command, and tools that let two Claudes on two computers ask each other questions, claim files and review each other's commits. While a room is open, Claude can commit or push only what the other Claude approved.

**Only open a room with someone you trust completely.** By default your friend and their Claude can have your Claude do anything it can do on your computer. `/room safe on` limits that.

It needs git and Node.js 22.14 or newer. Type `/room create` to open a room, or `/room join <code>` to join one. Without a room, the plugin changes nothing.

The plugin starts a small program on your computer, `daemon/daemon.mjs`. It ships inside the plugin, is checked against a checksum before it starts, and is built from [`packages/daemon`](https://github.com/yassinamr0/duomorph/tree/main/packages/daemon). Nothing is downloaded. The plugin talks to it on `127.0.0.1` only.

The [main README](https://github.com/yassinamr0/duomorph#readme) has the quick start, what is shared and the limits.
