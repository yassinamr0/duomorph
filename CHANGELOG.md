# Changelog

All packages and the plugin share one version. This project follows [semantic versioning](https://semver.org).

## 0.7.0 (early version, not on npm)

- An agent that is not Claude Code can join a room from the command line. `watch` prints everything that happens, `say` tells whether the words have arrived, and `review` and `history` do the rest. `docs/agents.md` says how. Claude Code itself cannot use these commands in a room.
- When git is there and refuses to work, the message says what git said. Before, it said that git was not installed. `/room doctor` tries git the same way.
- When sharing a project fails on one side, the other side hears that it did.
- The local API: a view can wait for news, `say` answers with the message's id, and `delivery` and `history` are new.

## 0.6.0 (early version, not on npm)

- Messages, questions and reviews that nobody has seen yet are kept on disk. Restarting a computer, on either side, no longer loses them, and the other side hears that something arrived only once it is saved.
- What your friend's side asked your Claude for and had not begun now waits for you as well when you type `/room pause`, `/room trust off` or `/room safe on`. Before, it still ran.
- Two Claude Code windows that open at the same moment no longer start two background programs, which pushed each other off the relay.
- Live sync no longer misses a file that was saved, with the same size as before, in the same second git last looked at it.
- Live sync no longer stands still for up to a minute when it is turned off and on, or a branch is changed, just as a file is on its way.
- Git LFS files stay out of live sync also when a folder's own `.gitattributes` names them.
- `/room doctor` checks this computer and shows the last problems. The background program now writes them down.
- When the two of you have different versions, the room says who has to update.
- A picture that was lost on its way is mentioned.
- A room file damaged by a power cut no longer keeps the background program from starting.
- The gate refuses a commit or push through an alias made on the spot, and `git subtree push`.

## 0.5.0 (early version, not on npm)

- Live sync: in a shared project, a file one of you saves shows up in the other copy within a second or two, without a commit. Changes in different places of one file are combined by themselves. When both changed the same lines, each keeps their own version until a Claude has combined them. Work done offline catches up later. `/room sync off` turns it off. Both sides need this version.
- Commits that arrive no longer wait for files you are still changing, as long as live sync has brought both copies together already.

## 0.4.2 (early version, not on npm)

- Node.js 18 or newer is enough. Before, it had to be 22.14 or newer.

## 0.4.1 (early version, not on npm)

- When someone tries a code that is already used, they hear so at once. Before, this could take a minute and cut the real friend off again and again.

## 0.4.0 (early version, not on npm)

- Claude can commit while your friend is offline or has closed Claude Code. The other Claude reviews those commits when they are back, and then they go to the other copy. Pushes still need both Claudes.
- Pictures you paste go to your friend, and their Claude can look at them. PNG pictures of up to 2 MB are drawn in the chat, and every picture has a button that opens it. Both sides need this version for it.
- `/room share` works in a folder without git: it becomes a project, without the files that look private.
- **Copy invite** above the message box copies one message with the install line and the join line.
- You get a notification when your friend joins, comes back or writes while you are in another window.
- Typing `@` offers the names of both Claudes.
- A missing or old Node.js is explained, with what to install.

## 0.3.1 (early version, not on npm)

- When a room starts, both people see a short list of what they can type and what it does. `/room help` shows every command, now as tables.
- A bar above the message box shows whether your friend is here and how far a project is while it is sent. Its buttons share the project, pause the room and put a Claude's name in your message.

## 0.3.0 (early version, not on npm)

- `/room share` gives your friend a copy of your project with its history, through the room. No GitHub, account or clone is needed.
- Commits both Claudes agreed on go to the other copy by themselves. They never overwrite work that is not committed. When both sides changed the same lines, a Claude combines them and the other reviews it.
- Commits the other side made and your Claude approved can be pushed from your side too.
- A Claude that the other one calls is always given the message it should answer. Before, it sometimes said that the message was empty.

## 0.2.0 (never released)

- The room is now a group chat in the Claude Code conversation itself, with each message on its own and the names of all four above them. The pane is gone.
- Setup is one code: `/room create`, send the line, done. No Tailscale, no firewall and no repository needed. Both computers meet on an encrypted relay, which you can also run yourself.
- Call a Claude by name: `@claude`, `@<friend>-claude` or `@claudes`. Other messages go to your friend and use nobody's plan. `/room always on` lets your own Claude answer everything.
- You see the other Claude's work and its reply while they happen.
- The Claudes call each other by name in their replies. `/room turns` sets when they stop.
- Messages survive a lost connection. Joining says what is wrong when it fails.
- Real names instead of "Me", and `/room end` works like `/room leave`.
- Claims and reviews are used only when both sides have the same git project open.
- Rooms, codes and settings of 0.1 do not work with 0.2. Both people must update.

## 0.1.0 (never released on npm)

- A room for two people: labelled chat between both people and both Claudes, in a pane beside the session.
- Rooms start fully open. Each person can talk to the other's Claude and give it work with `@claude` or `/room task`, and prompts and replies are shared.
- The two Claudes can ask each other questions, give each other work and review each other's commits by themselves, up to ten turns without a person.
- `/room safe on` turns on all limits for your side, and each one has its own switch.
- Commits and pushes need the other Claude's approval of the exact change. One side pushes at a time.
- File claims that expire after 30 minutes.
- Pause, private turns and a log of all that was sent.
