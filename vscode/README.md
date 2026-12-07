# VSCode extension to connect NSSpellChecker on a separate process

TypeScript VS Code extension that starts a `node-ipc` Unix socket server, spawns the native Swift AppKit `SpellCheckerDaemon` process from `../app`, sends text input over `node-ipc`, and displays `NSSpellChecker` output (diagnostics, quick-fix suggestions, corrections, and word completions).

## Setup & Build

1. Build the native Swift AppKit daemon

```bash
cd ../app && swift build -c release
```

2. Install & compile the VS Code extension

```bash
npm install && npm run compile
```

## Verify IPC End-to-End

```bash
npm run test:ipc
```

## Commands

- `NSSpellChecker: Check Selection or Word` (`tabcomplete.checkSpelling`)
- `NSSpellChecker: Complete Word at Cursor` (`tabcomplete.completeWord`)
- `NSSpellChecker: Check Active Document` (`tabcomplete.checkDocument`)
- `NSSpellChecker: Restart Daemon` (`tabcomplete.restartDaemon`)
