import Foundation
import MapKit

// Usage: apple-lookaround <apple map item identifier> <out.jpg>
// Renders an Apple Look Around street-level view framed on the place. Exit 2 = no Look Around coverage.
@main struct AppleLookAround {
  @MainActor static func main() async {
    let args = CommandLine.arguments
    guard args.count == 3, let id = MKMapItem.Identifier(rawValue: args[1]) else {
      FileHandle.standardError.write(Data("usage: apple-lookaround <identifier> <out.jpg>\n".utf8)); exit(1)
    }
    do {
      let item = try await MKMapItemRequest(mapItemIdentifier: id).mapItem
      guard let scene = try await MKLookAroundSceneRequest(mapItem: item).scene else { exit(2) }
      let options = MKLookAroundSnapshotter.Options()
      options.size = CGSize(width: 900, height: 600)
      let snapshot = try await MKLookAroundSnapshotter(scene: scene, options: options).snapshot
      guard let tiff = snapshot.image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
            let jpeg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.72]) else { exit(1) }
      try jpeg.write(to: URL(fileURLWithPath: args[2]), options: .atomic)
    } catch {
      FileHandle.standardError.write(Data("Look Around failed: \(error)\n".utf8)); exit(1)
    }
  }
}
