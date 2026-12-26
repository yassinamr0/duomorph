# Contributing

Thank you for helping. Small pull requests are welcome, and so are questions in an issue.

New here? Look for issues labelled [`good first issue`](https://github.com/yassinamr0/duomorph/labels/good%20first%20issue). Say in the issue that you are taking it. For anything big, open an issue first so we can agree on it before you spend the time.

## Set up

You need Node.js 22.14 or newer and git.

```
git clone https://github.com/yassinamr0/duomorph.git
cd duomorph
npm ci --ignore-scripts
npm test
```

`npm test` builds everything and plays two people with two clones on your computer. It takes about half a minute and needs no Claude account.

If you change the plugin, also run `npm run test:plugin`. It needs Claude Code installed, but no login.

## Where things are

- `packages/protocol`: messages, invite codes, encryption. No network and no files.
- `packages/daemon`: the background program. `room.ts` holds the rules, `command.ts` reads git commands, `git.ts` asks git, `link.ts` talks to the friend, `api.ts` talks to the plugin.
- `plugin`: the pane, the `/room` command, Claude's tools and the hooks.
- [`docs/design.md`](docs/design.md): why it works the way it does.

**After changing `packages/`, run `npm run build` and commit `plugin/daemon/daemon.mjs` and `plugin/hooks/pin.ts` too.** The plugin ships that built file, and CI checks that it matches the source.

## Try it with two people on one computer

Give each person their own clone and their own data folder. In two terminals:

```
ROOM_DATA_DIR=/tmp/person-a claude --plugin-dir /path/to/duomorph/plugin
ROOM_DATA_DIR=/tmp/person-b claude --plugin-dir /path/to/duomorph/plugin
```

## Rules we keep

- Everything that leaves the computer appears in the pane's sent log, and each kind has a switch that stops it.
- What the friend's side sends never answers a Claude Code permission prompt and is never shown to Claude as the user's words.
- New powers for the friend's side come with a limit that `/room safe on` turns on.
- When a check fails to run, the answer is no.
- No new runtime dependencies without a very good reason, no install scripts, and no downloading code.
- A change to a rule comes with a test.

By contributing you agree that your work is under the [MIT licence](LICENSE).
