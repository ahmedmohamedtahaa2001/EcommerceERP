// Reads the text in each image given on the command line, on this machine
// only (Apple's Vision framework; nothing leaves the computer).
// Output, one line per image:
//   OK\t<path>\t<text with lines joined by ' | '>
//   ERR\t<path>\t<reason>        (the check then fails closed)
import AppKit
import Foundation
import Vision

func clean(_ s: String) -> String {
  s.replacingOccurrences(of: "\n", with: " ").replacingOccurrences(of: "\r", with: " ").replacingOccurrences(of: "\t", with: " ")
}

for path in CommandLine.arguments.dropFirst() {
  guard let image = NSImage(contentsOfFile: path),
        let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil)
  else {
    print("ERR\t\(path)\tnot a readable image")
    continue
  }
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.recognitionLanguages = ["en-US", "ar-SA"]
  request.usesLanguageCorrection = false
  do {
    try VNImageRequestHandler(cgImage: cg).perform([request])
  } catch {
    print("ERR\t\(path)\t\(clean(error.localizedDescription))")
    continue
  }
  let lines = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
  print("OK\t\(path)\t" + clean(lines.joined(separator: " | ")))
}
