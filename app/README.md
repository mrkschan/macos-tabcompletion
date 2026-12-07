# Native AppKit process calling NSSpellChecker

Native macOS Swift (`AppKit`) daemon (`SpellCheckerDaemon`) that connects to a `node-ipc` Unix domain socket started by the VS Code extension and handles `NSSpellChecker` requests (spelling checks, guesses, autocorrections, and word completions).

## Build

```bash
swift build -c release
```

The VS Code extension spawns `.build/release/SpellCheckerDaemon` (or `.build/debug/SpellCheckerDaemon`) with `--socket <unix-socket-path>`.
