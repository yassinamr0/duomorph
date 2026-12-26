# Design

Two people, one room, version 0.1. This says what was decided and why. The code says how.

## Shape

```
Claude Code + plugin  --127.0.0.1-->  daemon  ==encrypted==  daemon  <--127.0.0.1--  Claude Code + plugin
        Yassin's computer                                              Omar's computer
```

- The **plugin** is a Claude Code mod. It draws the pane, adds `/room` and five tools, and hooks prompts and tool calls. It holds no rules of its own.
- The **daemon** holds the rules: identity, room, claims, approvals and the connection. It is one process per computer, so every session on that computer sees one room.
- The **protocol** package is what the two daemons say to each other. It is separate so that other tools can speak it.

A room belongs to one repository on each side. Sessions in other folders are left alone.

## Decisions

**The daemon ships inside the plugin.** The plugin could have run `npx` with an exact version, but that still downloads code on first use. A bundled file with a checksum needs no network, and CI proves that it matches the source.

**The host decides claims and the push lock.** One side has to, or two requests at the same moment could both win. When the host is offline nobody can claim or push. Claims are sent as time left, so the two clocks need not agree.

**An approval names one exact change.** It covers the hash of the staged diff, the commit it sits on, and whether it is a commit or a push. It lasts 10 minutes, works once, and is kept only in memory. It is checked when the command appears and again after the user confirms.

**Pushes are checked by commit.** The commit that comes out of an approved change is remembered. A push passes when every outgoing commit is one of those, so a commit made by hand or changed by a git hook is stopped here. The other Claude can also approve a whole push.

**Only simple git commands pass.** Working out what any shell line does is not possible. The gate accepts two plain forms and refuses other commits and pushes with a reason Claude can act on.

**A room starts fully open.** You only join someone you trust, so it should feel like sitting side by side, not like asking a stranger for permission. Every limit exists as a switch on the computer it protects, and `/room safe on` turns them on together. The cost is plain: in an open room the invite code gives access to whatever your Claude can do. The pane, the README and the text shown on joining all say so.

**A friend's message gets its own turn.** Claude is told who sent it, and it is never shown as the user's words. When the limits are on, the plugin also enforces them for that turn, because a label alone guarantees nothing.

**Claude Code's permission prompts are never answered by the plugin.** They belong to the user, who can choose a mode without them.

**The two Claudes can go back and forth ten times without a person.** Each message carries a count. Without a limit, two agents could keep each other busy until both plans ran out.

**A Claude that waits for the other still sees reviews.** Otherwise one could wait for a task to finish while that task waits for its approval.

**Room chat reaches Claude beside the user's prompt.** It is attached as context, never mixed into the user's words, and does not start a turn. Starting one takes a task or a question.

**When a check cannot run, the answer is no,** but only in the repository the room belongs to. A broken daemon must not stop other work.

**There is no way to say "the human confirmed" through the local API.** The plugin asks the user itself. A tool that finds the port cannot claim it asked.

## Left out on purpose

More than two people, more than one room, a relay for different networks, and voice or file transfer. If a relay comes, people will host it themselves and it will carry only encrypted frames.
