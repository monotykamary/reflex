import Foundation
import Vision

// The test transcript has exactly 90 numbered lines. Use OCR to catch
// clipping even when the relative line spacing looks correct.
func visibleRows(_ path: String) throws -> [Int] {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = false
  request.recognitionLanguages = ["en-US"]
  request.minimumTextHeight = 0.005
  try VNImageRequestHandler(url: URL(fileURLWithPath: path)).perform([request])
  let lines = (request.results ?? []).compactMap { observation -> Int? in
    guard let text = observation.topCandidates(1).first?.string else { return nil }
    let tokens = text.lowercased().split(separator: " ")
    guard tokens.count > 1, tokens[0] == "line" else { return nil }
    return Int(tokens[1])
  }.sorted()
  print(path, lines.first ?? 0, "through", lines.last ?? 0, "detected", lines.count)
  return lines
}

var failed = false
for file in CommandLine.arguments.dropFirst() {
  let lines = try visibleRows(file)
  if lines.count < 5 || (file.hasSuffix("-scroll.png") ? (lines.last ?? 90) >= 90 : lines.last != 90) {
    print("Inspect", file)
    failed = true
  }
}
if failed { exit(1) }
