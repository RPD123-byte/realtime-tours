import Foundation
import MapKit

// Usage: apple-lookaround <apple map item identifier> <out.jpg>
// Renders an Apple Look Around street-level view framed on the place, or, when Apple has none at the place, from the
// nearest street with imagery up to 300 m away (as the app's Look Around card does). Exit 2 = no coverage near it.
@main struct AppleLookAround {
  @MainActor static func main() async {
    let args = CommandLine.arguments
    guard args.count == 3, let id = MKMapItem.Identifier(rawValue: args[1]) else {
      FileHandle.standardError.write(Data("usage: apple-lookaround <identifier> <out.jpg>\n".utf8)); exit(1)
    }
    do {
      let item = try await MKMapItemRequest(mapItemIdentifier: id).mapItem
      guard let scene = try await nearestScene(item) else { exit(2) }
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

  static let rings: [Double] = [40, 100, 200, 300]

  @MainActor static func nearestScene(_ item: MKMapItem) async throws -> MKLookAroundScene? {
    if let scene = try await MKLookAroundSceneRequest(mapItem: item).scene { return scene }
    let c = item.location.coordinate
    if let scene = try await MKLookAroundSceneRequest(coordinate: c).scene { return scene }
    for r in rings {
      for k in 0..<8 {
        let b = Double(k) * 45 * .pi / 180
        let p = CLLocationCoordinate2D(latitude: c.latitude + r * cos(b) / 111_320,
                                       longitude: c.longitude + r * sin(b) / (111_320 * cos(c.latitude * .pi / 180)))
        if let scene = try await MKLookAroundSceneRequest(coordinate: p).scene { return scene }
      }
    }
    return nil
  }
}
