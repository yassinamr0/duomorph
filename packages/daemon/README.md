# @yassinamr0/duomorph

The background program and command line behind [DuoMorph](https://github.com/yassinamr0/duomorph), a group chat for two people and both their Claudes.

If you use the Claude Code plugin you do not need this package: the plugin carries its own copy. The command line is for checking a computer, or for opening a room without Claude Code.

```
npx @yassinamr0/duomorph doctor           # is this computer ready?
npx @yassinamr0/duomorph create Yassin    # open a room and print its code
npx @yassinamr0/duomorph join <code> Omar # join one
npx @yassinamr0/duomorph relay <address>  # use your own relay for the rooms you create
npx @yassinamr0/duomorph status
npx @yassinamr0/duomorph leave
npx @yassinamr0/duomorph stop             # stop the background program, keep the room
```

It keeps everything in `~/.duomorph` on your computer: your key, the open room, and a log of the chat and of all that was sent, what nobody has seen yet, and the last problems. It listens on `127.0.0.1` for the plugin. While a room is open it is connected to a relay, which passes encrypted messages between you and your friend and cannot read them. It sends no analytics and contacts no other server.

Node.js 18 or newer. Git is needed only for claims and reviews. [MIT](LICENSE).
