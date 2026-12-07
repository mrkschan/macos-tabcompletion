import Darwin
import Foundation

enum IPCClientError: Error, CustomStringConvertible {
    case socketPathTooLong(String)
    case socketCreationFailed(Int32)
    case connectFailed(String, Int32)

    var description: String {
        switch self {
        case .socketPathTooLong(let path):
            return "Unix socket path exceeds sun_path limit: \(path)"
        case .socketCreationFailed(let code):
            return "Failed to create AF_UNIX socket: \(String(cString: strerror(code)))"
        case .connectFailed(let path, let code):
            return "Failed to connect to \(path): \(String(cString: strerror(code)))"
        }
    }
}

/// Unix domain socket client implementing node-ipc's `\f`-delimited JSON framing.
final class UnixIPCClient: @unchecked Sendable {
    private static let delimiter: UInt8 = 0x0C // '\f'

    private let socketPath: String
    private let ioQueue = DispatchQueue(label: "tabcomplete.ipc.io")
    private var fd: Int32 = -1
    private var readSource: DispatchSourceRead?
    private var buffer = Data()
    private var isClosed = false

    private let onMessage: @Sendable (Data) -> Void
    private let onDisconnect: @Sendable () -> Void

    init(
        socketPath: String,
        onMessage: @escaping @Sendable (Data) -> Void,
        onDisconnect: @escaping @Sendable () -> Void
    ) {
        self.socketPath = socketPath
        self.onMessage = onMessage
        self.onDisconnect = onDisconnect
    }

    func connect(maxAttempts: Int = 20, retryDelaySeconds: TimeInterval = 0.05) throws {
        var lastErrno: Int32 = 0

        for attempt in 0..<maxAttempts {
            let socketFD = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
            if socketFD < 0 {
                throw IPCClientError.socketCreationFailed(errno)
            }

            var addr = sockaddr_un()
            addr.sun_family = sa_family_t(AF_UNIX)

            let pathBytes = Array(socketPath.utf8CString)
            let maxPathLen = MemoryLayout.size(ofValue: addr.sun_path)
            if pathBytes.count > maxPathLen {
                Darwin.close(socketFD)
                throw IPCClientError.socketPathTooLong(socketPath)
            }

            withUnsafeMutablePointer(to: &addr.sun_path) { sunPathPtr in
                sunPathPtr.withMemoryRebound(to: CChar.self, capacity: maxPathLen) { dest in
                    pathBytes.withUnsafeBufferPointer { src in
                        dest.initialize(from: src.baseAddress!, count: src.count)
                    }
                }
            }

            let addrLen = socklen_t(MemoryLayout<sa_family_t>.size + pathBytes.count)
            let result = withUnsafePointer(to: &addr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                    Darwin.connect(socketFD, sockPtr, addrLen)
                }
            }

            if result == 0 {
                self.fd = socketFD
                startReading()
                return
            }

            lastErrno = errno
            Darwin.close(socketFD)

            if attempt + 1 < maxAttempts {
                Thread.sleep(forTimeInterval: retryDelaySeconds)
            }
        }

        throw IPCClientError.connectFailed(socketPath, lastErrno)
    }

    func send<T: Encodable>(type: String, data: T) {
        let envelope = IPCEnvelope(type: type, data: data)
        let encoder = JSONEncoder()
        guard var mutablePayload = try? encoder.encode(envelope) else {
            return
        }
        mutablePayload.append(Self.delimiter)
        let payload = mutablePayload

        ioQueue.async { [weak self] in
            guard let self, !self.isClosed, self.fd >= 0 else { return }
            self.writeAll(payload)
        }
    }

    func close() {
        ioQueue.async { [weak self] in
            self?.teardown(notifyDisconnect: false)
        }
    }

    private func startReading() {
        let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: ioQueue)
        source.setEventHandler { [weak self] in
            self?.handleReadable()
        }
        source.setCancelHandler { [weak self] in
            guard let self else { return }
            if self.fd >= 0 {
                Darwin.close(self.fd)
                self.fd = -1
            }
        }
        self.readSource = source
        source.resume()
    }

    private func handleReadable() {
        guard !isClosed, fd >= 0 else { return }
        var chunk = [UInt8](repeating: 0, count: 8192)
        let bytesRead = Darwin.read(fd, &chunk, chunk.count)

        if bytesRead > 0 {
            buffer.append(contentsOf: chunk[0..<bytesRead])
            drainFrames()
        } else if bytesRead == 0 {
            teardown(notifyDisconnect: true)
        } else if errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR {
            teardown(notifyDisconnect: true)
        }
    }

    private func drainFrames() {
        while let delimiterIndex = buffer.firstIndex(of: Self.delimiter) {
            let frame = buffer.subdata(in: buffer.startIndex..<delimiterIndex)
            let nextStart = buffer.index(after: delimiterIndex)
            buffer.removeSubrange(buffer.startIndex..<nextStart)

            if !frame.isEmpty {
                onMessage(frame)
            }
        }
    }

    private func writeAll(_ data: Data) {
        data.withUnsafeBytes { rawBuffer in
            guard let base = rawBuffer.baseAddress else { return }
            var totalSent = 0
            while totalSent < data.count {
                let sent = Darwin.write(fd, base.advanced(by: totalSent), data.count - totalSent)
                if sent > 0 {
                    totalSent += sent
                } else if sent < 0 && errno == EINTR {
                    continue
                } else {
                    teardown(notifyDisconnect: true)
                    return
                }
            }
        }
    }

    private func teardown(notifyDisconnect: Bool) {
        guard !isClosed else { return }
        isClosed = true
        if let source = readSource {
            readSource = nil
            source.cancel()
        } else if fd >= 0 {
            Darwin.close(fd)
            fd = -1
        }
        if notifyDisconnect {
            onDisconnect()
        }
    }
}
