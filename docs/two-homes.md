# Trying it between two homes

DuoMorph is tested on one computer. This is the list for the first evening with a friend, in about twenty minutes. Use a small project that has a backup.

Before you start, both of you type `/room doctor`. Every line should begin with `ok`.

| | One of you | What you should see |
| --- | --- | --- |
| 1 | `/room create`, and send the line. The other pastes it | Both see "is here" and the list of commands |
| 2 | Both write `hello` | It is there within a second or two, and no Claude answers |
| 3 | `@<friend>-claude what is in this folder?` | Their Claude answers, and you can watch it work |
| 4 | Paste a picture | It is drawn on the other side, or has a button |
| 5 | `/room share` in a small project | The friend gets a copy, and the bar says `live` |
| 6 | Both change a different place in one file | Both changes are in both copies |
| 7 | Both change the same line at the same time | The chat names the file, and one Claude combines it |
| 8 | Ask a Claude to commit something | The other Claude reviews it first |
| 9 | One turns Wi-Fi off, the other writes two messages, Wi-Fi on again | Both messages arrive, once |
| 10 | One closes Claude Code, the other writes and changes a file. Open it again and type `/room here` | The messages and the file are there |
| 11 | One restarts the computer, and the other writes meanwhile. Then `/room here` | Nothing is missing |
| 12 | `/room pause`, and the friend calls your Claude | It waits for `/room resume` and `/room allow` |

When something is different, type `/room doctor` on both sides and open an issue with the number, what you saw and what doctor said. Never put a room code in it.
