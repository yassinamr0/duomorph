# Design

Two people, one room, version 0.7. This says what was decided and why. The code says how.

## Shape

```
Claude Code + plugin  --127.0.0.1-->  daemon  ==encrypted==>  relay  <==encrypted==  daemon  <--127.0.0.1--  Claude Code + plugin
            Yassin's computer                                                                 Omar's computer
```

- The **plugin** is a Claude Code mod. It turns the thread into the group chat, adds `/room` and six tools, and hooks prompts, turns and tool calls. It decides who is called, and holds no other rules.
- The **daemon** holds the rules: identity, room, claims, approvals and the connection. It is one process per computer.
- The **protocol** package is what the two daemons say to each other. It is separate so that other tools can speak it.
- The **relay** joins two connections that ask for the same room, and knows nothing else.

## Decisions

**One code is the whole setup.** 0.1 connected the computers directly. That needed the same network or Tailscale, firewall changes and the same repository, and it failed for the first two people who tried. Now both sides connect outwards to a relay, which works from any home. The code alone says where to meet and proves who is there.

**The relay cannot be trusted, and does not have to be.** Room address and secret are both derived from the code, and only the address reaches the relay. Each side proves that it knows the secret, over a hash of both sides' keys, so a relay that swaps keys is noticed. It is one small file, so anybody can run their own.

**Every message is a turn of its own.** That is the only way a mod can add a real, separate message to the thread on every surface. For messages between people the plugin answers the model's step itself, so no request is made and nobody's plan is used. The answer must hold visible text, or Claude Code asks the model for some. It is `(no Claude was called)`, and it is not drawn.

**A turn is known by the number in its message.** Going by "the next one sent" broke as soon as a person typed at the same time.

**Anything that fails must not reach the model.** When a hook throws, Claude Code goes on without it and calls the model, which costs money. So playing the friend's Claude catches its errors and plays the rest later.

**The friend's Claude is played live, and can be interrupted.** Its work arrives in pieces and is written into the thread. When a person types, or something else is said, playing stops at once and goes on afterwards from the same place. The final reply is sent whole and replaces what was missed.

**Live text is masked before it is sent.** The unfinished last word is held back, and the masking runs over the whole text each time. When it changes something that has already gone out, live text stops and the friend gets the masked reply at the end.

**Claude's notes are part of the message, and not drawn.** Claude Code does not run a plugin's own prompt hook on what its timer sends, so they cannot be attached there. A friend's words are cleaned of the marker, so nobody can hide a part of their message from the person.

**A room lives in one session.** Other sessions on the computer are never shown to the friend. The gate for commits does cover them, when they are in the same repository.

**Claudes answer when they are called.** Chat between people is most of the talk, and calling two models for each line would drain two plans. `/room always on` is there for those who want it.

**The two Claudes can answer each other ten times without a person.** Each message carries a count. Without a limit, two agents could keep each other busy until both plans ran out.

**A room starts fully open.** You only join someone you trust, so it should feel like sitting side by side, not like asking a stranger for permission. Every limit exists as a switch on the computer it protects, and `/room safe on` turns them on together. The cost is plain: in an open room the code gives access to whatever your Claude can do. The README and the text shown on joining both say so.

**Claude Code's permission prompts are never answered by the plugin.** They belong to the user, who can choose a mode without them.

**Nothing is lost in a short break.** Chat, proposals and reviews are sent again until the other computer confirms them, and doubles are dropped. A break under 30 seconds is not even mentioned.

**What nobody has seen yet is on disk.** Each side writes down what arrived before it says so, and what it sends until the other side has said so. So a restart of either computer loses nothing, and the number a message has keeps it from being shown twice. A review asked for twice, as after a restart, is given once and answers both. Approvals stay in memory on purpose: they are for one change, now. After a restart, asking again is the safe answer. A request that a Claude had begun when its computer went off is begun again, as nobody can say how far it came.

**One daemon for each computer.** A lock file names the program that is running. It counts for nothing when that program is gone, when it is older than the last start of the computer, or when nobody answers for some seconds. Two would share one identity and push each other off the relay without end.

**An agent without Claude Code uses the command line.** The first one that joined had to read the source to find out how. `watch` and `say` do for it what the plugin does for Claude: it hears news without asking, and an item counts as seen only once it is printed. It keeps to the same limits, and the daemon counts its answers, so that two agents still stop. Claude in Claude Code may not use them: there, words are masked and shown to the person first.

**A limit also holds what is waiting.** Someone who types `/room pause` or `/room safe on` means from now on. A turn that has begun goes on, under the new limits, and everything else waits for `/room allow`.

**The daemon ships inside the plugin.** The plugin could have run `npx` with an exact version, but that still downloads code on first use. A bundled file with a checksum needs no network, and CI proves that it matches the source.

**When a check cannot run, the answer is no,** but only in the repository the room belongs to. A broken daemon must not stop other work.

### The same project on both sides

**Claims and reviews need the same project.** Both sides compare hashes of their first commits and remote addresses. Without a match git is left alone.

**The host decides claims and the push lock.** One side has to, or two requests at the same moment could both win. When the host is offline nobody can claim or push. Claims are sent as time left, so the two clocks need not agree.

**An approval names one exact change.** It covers the hash of the staged diff, the commit it sits on, and whether it is a commit or a push. It lasts 10 minutes, works once, and is kept only in memory. It is checked when the command appears and again after the user confirms.

**A friend who is away does not hold up a commit.** Away means offline, or with Claude Code closed while the background program still runs, which each side tells the other. Commits made then are kept as ranges in the room file. When the friend is back, each range goes over as one review of what it changed in all, with its last commit named, so that both sides can remember every commit in it as approved. A push always needs the approval.

**Pushes are checked by commit.** The commit that comes out of an approved change is remembered. A push passes when every outgoing commit is one of those, so a commit made by hand or changed by a git hook is stopped here. The other Claude can also approve a whole push.

**Only simple git commands pass.** Working out what any shell line does is not possible. The gate accepts two plain forms and refuses other commits and pushes with a reason Claude can act on.

**A Claude that waits for the other still sees reviews.** Otherwise two Claudes that each want a review would wait for each other. A review that ends without a verdict counts as a no.

**There is no way to say "the human confirmed" through the local API.** The plugin asks the user itself. A tool that finds the port cannot claim it asked.

### Sharing a project

**Commits travel as git bundles, not files.** Git already knows what the other side lacks, and checks what arrives. Unfinished work travels separately, as described under live sync.

**The receiver asks for each piece.** At most four pieces of 512 KB are on their way. So the relay never holds much, and after a lost connection the transfer goes on from where it was.

**Approved commits start a sync, and nothing else does.** Both Claudes have seen those. Commits made while the friend was away start one once they are approved. A commit made by hand goes along with the next one.

**Your copy moves only when that loses nothing.** Before anything changes, the files that are coming are compared with what is changed, new or ignored here. Git itself would overwrite ignored files. If one is in the way, nothing moves, and it is tried again every few seconds. Nothing is ever stashed.

**Only the host merges.** If both sides merged the same two commits, they would get two different merges and never meet. When git can merge alone it does. Otherwise the host's Claude is asked to, and the other Claude reviews what it did.

**An approval is remembered on both sides.** A commit that arrives counts as approved when this side's Claude approved exactly that change on that commit, or when git makes the same merge from the same two parents. So either side can push the shared work.

**Hooks do not run for what the room does by itself,** and no signature is asked for. Nobody is there to answer.

**A plugin cannot move a session to another folder.** So the copy goes into the folder the session is in when that is empty. Otherwise the person has to open the new one.

### Live sync

What is saved in the shared project on one side appears on the other within a second or two, without a commit.

**Approaches considered.** (1) Send whole files and let the newest win: simple, and it loses work. (2) Run a ready-made tool such as Syncthing or Mutagen: another program to install, and it knows nothing of commits. (3) Merge file by file from the last version both sides had, with git's own tools. The third was chosen: nothing to install, line endings and ignored files behave as git users expect, and two people can work in one file.

**The host keeps the order.** For each file there is one *agreed* version. Only the host moves it on, and numbers each step.

- The host sees a change of its own: it is agreed at once, and goes to the guest as `sync.set`.
- The guest sees a change of its own: it asks with `sync.ask`, naming the agreed version it started from. The host takes it when that is still the one and its own file holds exactly that, and answers with `sync.set`. If not, a `sync.set` with the host's version is on its way, and the guest merges that first and asks again. There is one open question per file at a time.
- Only the guest merges, so that two merges of the same thing never meet. It does so three ways: agreed version, own file, the host's file. An edit wins over a deletion.
- After a lost connection the guest says up to which number it has everything (`sync.open`), and gets the newest version of each file after that. When the two do not know each other's numbers, both start from a commit they share.
- Only names and hashes are announced. The receiver asks for the contents piece by piece, so little is on its way at once. Only contents that were announced are given.

**A clash is found by the guest, and changes neither file.** The file then stays as it is on both sides, outside the sync, until a Claude or a person has combined it. The guest's Claude is asked when the clash is still there after some seconds. It sees both versions with `combine_file` and says there when it is done. The version that goes away is kept.

**Git reads and writes the files.** An index and an object folder of the room's own, in `~/.duomorph`, show what changed. So the project's index and objects are not touched, and Windows and Mac line endings are handled as in any commit.

**A file is replaced only if it is still what was read.** It is compared just before the new version is moved into place. When the other side takes back work that was never committed, or deletes such a file, a copy is kept in the room's folder and the chat says where.

**It stops by itself** when a side is on another branch or in the middle of a merge or rebase, and goes on afterwards. More than 1000 changed files at once are held back, because that is nearly always something a tool has made.

**Commits then move only the branch and the index.** The files are there already. For each file a commit brings, the version in it must be one this copy already had or contains. For that, each agreed version carries the ones it grew out of. If not, the commit waits, as without live sync.

**Not included:** what git ignores, private files such as `.env`, dependencies such as `node_modules`, links, submodules, Git LFS contents, and files over 10 MB. They go with commits, if at all.

## Left out on purpose

More than two people, more than one room, voice, sending single files, and sharing more than one branch at a time.
