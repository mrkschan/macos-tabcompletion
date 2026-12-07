import Foundation

/// Represents a single misspelled word range and its suggested replacements.
struct MisspellingInfo: Codable, Sendable {
    let word: String
    let location: Int
    let length: Int
    let correction: String?
    let guesses: [String]
}

/// Incoming check request payload from the VS Code extension.
struct CheckRequest: Codable, Sendable {
    let requestId: String
    let text: String
    let mode: String?
    let language: String?
    let cursorOffset: Int?
}

/// Outgoing spellcheck/completion result payload to the VS Code extension.
struct CheckResponse: Codable, Sendable {
    let requestId: String
    let text: String
    let language: String
    let misspellings: [MisspellingInfo]
    let completions: [String]
    let completionRangeLocation: Int?
    let completionRangeLength: Int?
}

/// Outgoing ready handshake payload.
struct ReadyPayload: Codable, Sendable {
    let id: String
    let pid: Int32
    let availableLanguages: [String]
}

/// Outgoing error payload.
struct ErrorPayload: Codable, Sendable {
    let requestId: String?
    let message: String
}

/// Generic node-ipc message envelope: {"type":"...","data":...}\f
struct IPCEnvelope<T> {
    let type: String
    let data: T
}

extension IPCEnvelope: Encodable where T: Encodable {}
extension IPCEnvelope: Decodable where T: Decodable {}

/// Minimal header peek to inspect the `type` field of an incoming node-ipc JSON frame.
struct IPCMessageHeader: Decodable {
    let type: String
}
