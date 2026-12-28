# Good first issues

Real, small gaps in 0.4. Open each as a GitHub issue with the `good first issue` label, and remove it from this list when you do.

1. **Keep waiting messages through a restart.** See the `shortcut:` comment above `feed` in `packages/daemon/src/room.ts`.
2. **Stop two daemons starting in the same instant.** See the `shortcut:` comment in `run`, `packages/daemon/src/cli.ts`.
3. **Better words for more tools.** What the friend sees while a Claude works. `doing` in `plugin/hooks/words.ts`.
4. **Let the user choose how long a claim lasts.** It is fixed at 30 minutes. Agree on the wording in the issue first.
5. **Share Git LFS files.** `/room share` sends only the pointers. `packages/daemon/src/share.ts`.
6. **More commands in the gate's test list.** Find a way of writing a commit that should be refused and is not. `packages/daemon/test/command.test.mjs`.
