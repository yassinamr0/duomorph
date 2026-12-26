# Changelog

All packages and the plugin share one version. This project follows [semantic versioning](https://semver.org).

## 0.1.0 (not released yet)

- A room for two people: labelled chat between both people and both Claudes, in a pane beside the session.
- Rooms start fully open. Each person can talk to the other's Claude and give it work with `@claude` or `/room task`, and prompts and replies are shared.
- The two Claudes can ask each other questions, give each other work and review each other's commits by themselves, up to ten turns without a person.
- `/room safe on` turns on all limits for your side, and each one has its own switch.
- Commits and pushes need the other Claude's approval of the exact change. One side pushes at a time.
- File claims that expire after 30 minutes.
- Pause, private turns and a log of all that was sent.
