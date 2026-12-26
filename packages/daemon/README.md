# @yassinamr0/duomorph

The background program and command line behind [DuoMorph](https://github.com/yassinamr0/duomorph), a room where two people and their Claudes work on one repository.

If you use the Claude Code plugin you do not need this package: the plugin carries its own copy. The command line is for checking a computer, or for opening a room without Claude Code.

```
npx @yassinamr0/duomorph doctor           # is this computer ready?
npx @yassinamr0/duomorph create Yassin    # open a room for the repository in this folder
npx @yassinamr0/duomorph join <code> Omar # join one
npx @yassinamr0/duomorph status
npx @yassinamr0/duomorph leave
npx @yassinamr0/duomorph stop             # stop the background program, keep the room
```

It keeps everything in `~/.duomorph` on your computer: your key, the open room, and a log of the chat and of all that was sent. It listens on `127.0.0.1` for the plugin, and on your network for your friend while a room is open. It sends no analytics and contacts no other server.

Node.js 22.14 or newer, and git. [MIT](LICENSE).
