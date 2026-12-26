# Changelog

All packages and the plugin share one version. This project follows [semantic versioning](https://semver.org).

## 0.1.0 (not released yet)

- A room for two people: labelled chat between both people and both Claudes, in a pane beside the session.
- `ask_peer` lets one Claude ask the other.
- Each Claude sees the other side's new room messages with its user's next prompt. On by default; `/room read off` stops it.
- `/room task` gives the friend's Claude work. It starts directly if the owner of that computer allowed it, and otherwise after a button press. Commands always ask.
- File claims that expire after 30 minutes.
- Commits and pushes need the other Claude's approval of the exact change and the user's confirmation. One side pushes at a time.
- Sharing prompts and replies starts off, with pause, private turns and a log of all that was sent.
