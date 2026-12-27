# Good first issues

Real, small gaps in 0.3. Open each as a GitHub issue with the `good first issue` label, and remove it from this list when you do.

1. **Say when a message had a picture.** Only text is sent. Tell the friend that something was attached. `prompt.submit` in `plugin/hooks/register.tsx`.
2. **Keep waiting messages through a restart.** See the `shortcut:` comment above `feed` in `packages/daemon/src/room.ts`.
3. **Stop two daemons starting in the same instant.** See the `shortcut:` comment in `run`, `packages/daemon/src/cli.ts`.
4. **Better words for more tools.** What the friend sees while a Claude works. `doing` in `plugin/hooks/words.ts`.
5. **Let the user choose how long a claim lasts.** It is fixed at 30 minutes. Agree on the wording in the issue first.
6. **Share Git LFS files.** `/room share` sends only the pointers. `packages/daemon/src/share.ts`.
7. **More commands in the gate's test list.** Find a way of writing a commit that should be refused and is not. `packages/daemon/test/command.test.mjs`.
