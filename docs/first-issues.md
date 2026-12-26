# Good first issues

Real, small gaps in 0.1. Open each as a GitHub issue with the `good first issue` label, and remove it from this list when you do.

1. **Tell the user when a question arrives.** Show a toast when something new is waiting and the pane is closed. `plugin/hooks/register.tsx`, `tick`.
2. **Show both keys in `/room status`.** The daemon already sends both fingerprints. Print them so two people can compare over the phone. `statusLine` in `plugin/hooks/register.tsx`.
3. **Let `doctor` test the friend's address.** When a room is open, say whether the other computer can be reached. `packages/daemon/src/cli.ts`.
4. **Release a claim from the pane.** Add a button beside each of your own claims. The `claim` route already supports `release`.
5. **Stop two daemons starting in the same instant.** See the `shortcut:` comment in `run`, `packages/daemon/src/cli.ts`.
6. **Let the user choose how long a claim lasts.** It is fixed at 30 minutes. Agree on the wording in the issue first.
7. **More commands in the gate's test list.** Find a way of writing a commit that should be refused and is not. `packages/daemon/test/command.test.mjs`.
