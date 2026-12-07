import AppKit
import Darwin
import Foundation

private func parseSocketPath(arguments: [String]) -> String {
    if let idx = arguments.firstIndex(of: "--socket"), idx + 1 < arguments.count {
        return arguments[idx + 1]
    }
    if let envPath = ProcessInfo.processInfo.environment["TABCOMPLETE_IPC_SOCKET"], !envPath.isEmpty {
        return envPath
    }
    return "/tmp/app.tabcomplete-spellchecker"
}

@MainActor
final class DaemonDelegate: NSObject, NSApplicationDelegate {
    private let socketPath: String
    private let spellChecker = SpellCheckerService()
    private var client: UnixIPCClient?

    init(socketPath: String) {
        self.socketPath = socketPath
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let ipcClient = UnixIPCClient(
            socketPath: socketPath,
            onMessage: { [weak self] frameData in
                Task { @MainActor [weak self] in
                    self?.handleFrame(frameData)
                }
            },
            onDisconnect: { [weak self] in
                Task { @MainActor [weak self] in
                    self?.shutdown()
                }
            }
        )

        do {
            try ipcClient.connect()
            self.client = ipcClient
            ipcClient.send(
                type: "ready",
                data: ReadyPayload(
                    id: "spellchecker-daemon",
                    pid: ProcessInfo.processInfo.processIdentifier,
                    availableLanguages: spellChecker.availableLanguages
                )
            )
        } catch {
            fputs("SpellCheckerDaemon failed to connect to IPC socket \(socketPath): \(error)\n", stderr)
            NSApp.terminate(nil)
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        client?.close()
        spellChecker.close()
    }

    private func handleFrame(_ frameData: Data) {
        let decoder = JSONDecoder()
        guard let header = try? decoder.decode(IPCMessageHeader.self, from: frameData) else {
            client?.send(
                type: "error",
                data: ErrorPayload(requestId: nil, message: "Invalid IPC JSON message")
            )
            return
        }

        switch header.type {
        case "check":
            do {
                let envelope = try decoder.decode(IPCEnvelope<CheckRequest>.self, from: frameData)
                let response = spellChecker.check(request: envelope.data)
                client?.send(type: "result", data: response)
            } catch {
                client?.send(
                    type: "error",
                    data: ErrorPayload(requestId: nil, message: "Invalid check request: \(error.localizedDescription)")
                )
            }

        case "ping":
            client?.send(
                type: "pong",
                data: ["pid": ProcessInfo.processInfo.processIdentifier]
            )

        case "shutdown":
            shutdown()

        default:
            break
        }
    }

    private func shutdown() {
        client?.close()
        spellChecker.close()
        NSApp.terminate(nil)
    }
}

signal(SIGPIPE, SIG_IGN)

let socketPath = parseSocketPath(arguments: CommandLine.arguments)
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let delegate = DaemonDelegate(socketPath: socketPath)
app.delegate = delegate
app.run()
