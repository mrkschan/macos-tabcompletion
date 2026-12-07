import AppKit
import Foundation

/// Wraps AppKit's `NSSpellChecker` on the main actor.
@MainActor
final class SpellCheckerService {
    private let checker = NSSpellChecker.shared
    private let documentTag: Int

    init() {
        self.documentTag = NSSpellChecker.uniqueSpellDocumentTag()
    }

    func close() {
        checker.closeSpellDocument(withTag: documentTag)
    }

    var availableLanguages: [String] {
        checker.availableLanguages
    }

    func check(request: CheckRequest) -> CheckResponse {
        let text = request.text
        let nsText = text as NSString
        let totalLength = nsText.length
        let mode = (request.mode ?? "all").lowercased()

        let requestedLanguage = request.language?.trimmingCharacters(in: .whitespacesAndNewlines)
        let languageArg: String? = (requestedLanguage?.isEmpty == false) ? requestedLanguage : nil
        let effectiveLanguage = languageArg ?? checker.language()

        var misspellings: [MisspellingInfo] = []
        if mode == "spell" || mode == "all" {
            var offset = 0
            while offset < totalLength {
                let range = checker.checkSpelling(
                    of: text,
                    startingAt: offset,
                    language: languageArg,
                    wrap: false,
                    inSpellDocumentWithTag: documentTag,
                    wordCount: nil
                )
                if range.location == NSNotFound || range.length == 0 {
                    break
                }
                if range.location + range.length <= offset {
                    break
                }

                let word = nsText.substring(with: range)
                let guesses = checker.guesses(
                    forWordRange: range,
                    in: text,
                    language: languageArg,
                    inSpellDocumentWithTag: documentTag
                ) ?? []
                let correction = checker.correction(
                    forWordRange: range,
                    in: text,
                    language: effectiveLanguage,
                    inSpellDocumentWithTag: documentTag
                )

                misspellings.append(
                    MisspellingInfo(
                        word: word,
                        location: range.location,
                        length: range.length,
                        correction: correction,
                        guesses: guesses
                    )
                )
                offset = range.location + range.length
            }
        }

        var completions: [String] = []
        var completionRangeLocation: Int?
        var completionRangeLength: Int?

        if mode == "complete" || mode == "all" {
            let endOffset = max(0, min(request.cursorOffset ?? totalLength, totalLength))
            let partialRange = trailingWordRange(in: nsText, endingAt: endOffset)
            if partialRange.length > 0 {
                completionRangeLocation = partialRange.location
                completionRangeLength = partialRange.length
                completions = checker.completions(
                    forPartialWordRange: partialRange,
                    in: text,
                    language: languageArg,
                    inSpellDocumentWithTag: documentTag
                ) ?? []
            }
        }

        return CheckResponse(
            requestId: request.requestId,
            text: text,
            language: effectiveLanguage,
            misspellings: misspellings,
            completions: completions,
            completionRangeLocation: completionRangeLocation,
            completionRangeLength: completionRangeLength
        )
    }

    private func trailingWordRange(in nsText: NSString, endingAt endOffset: Int) -> NSRange {
        guard endOffset > 0 else {
            return NSRange(location: 0, length: 0)
        }
        var start = endOffset
        let wordChars = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "'’-"))
        while start > 0 {
            let codeUnit = nsText.character(at: start - 1)
            guard let scalar = UnicodeScalar(codeUnit), wordChars.contains(scalar) else {
                break
            }
            start -= 1
        }
        return NSRange(location: start, length: endOffset - start)
    }
}
