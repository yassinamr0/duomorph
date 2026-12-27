# DuoMorph plugin

A group chat for two people and both their Claudes, inside your Claude Code conversation, in the terminal and in the desktop app's Code tab. Call a Claude by name, watch both work, and let them plan together, split work and review each other's commits. `/room share` gives your friend a copy of your project and keeps both copies the same.

**Only open a room with someone you trust completely.** By default your friend and their Claude can have your Claude do anything it can do on your computer. `/room safe on` limits that.

Install it in the terminal:

```
/plugin install duomorph --marketplace yassinamr0/duomorph
```

It needs Node.js 22.14 or newer. Type `/room create` to get a code, and your friend types `/room join <code>`. Without a room, the plugin changes nothing.

The plugin starts a small program on your computer, `daemon/daemon.mjs`. It ships inside the plugin, is checked against a checksum before it starts, and is built from [`packages/daemon`](https://github.com/yassinamr0/duomorph/tree/main/packages/daemon). Nothing is downloaded. The plugin talks to it on `127.0.0.1` only, and it talks to your friend's computer, encrypted, through a relay.

The [main README](https://github.com/yassinamr0/duomorph#readme) has the quick start, what is shared and the limits.
