import AppKit
import Foundation
import MapKit
import MapKitSupport

// Usage: apple-lookaround <apple map item identifier> <out.jpg>
// Renders an Apple Look Around street-level view framed on the place, or from the nearest street with
// imagery up to 300 m away. Exit 2 = no coverage near it.
@main struct AppleLookAround {
  @MainActor static func main() async {
    let args = CommandLine.arguments
    guard args.count == 3, let id = MKMapItem.Identifier(rawValue: args[1]) else {
      MapKitSupport.fail("usage: apple-lookaround <identifier> <out.jpg>")
    }
    do {
      let item = try await MapKitSupport.withThrottleRetry(maxAttempts: 4, delay: .seconds(4)) {
        try await MKMapItemRequest(mapItemIdentifier: id).mapItem
      }
      guard let scene = try await nearestScene(item) else { exit(2) }
      let options = MKLookAroundSnapshotter.Options()
      options.size = CGSize(width: 900, height: 600)
      let snapshot = try await MapKitSupport.withThrottleRetry(maxAttempts: 3, delay: .seconds(4)) {
        try await MKLookAroundSnapshotter(scene: scene, options: options).snapshot
      }
      guard let tiff = snapshot.image.tiffRepresentation,
            let rep = NSBitmapImageRep(data: tiff),
            let jpeg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.72]) else {
        exit(1)
      }
      try jpeg.write(to: URL(fileURLWithPath: args[2]), options: .atomic)
    } catch {
      MapKitSupport.fail("Look Around failed: \(error)")
    }
  }

  static let rings: [Double] = [40, 100, 200, 300]

  @MainActor static func nearestScene(_ item: MKMapItem) async throws -> MKLookAroundScene? {
    if let scene = try await MapKitSupport.withThrottleRetry(maxAttempts: 4, delay: .seconds(4), {
      try await MKLookAroundSceneRequest(mapItem: item).scene
    }) { return scene }
    let c = item.location.coordinate
    if let scene = try await MapKitSupport.withThrottleRetry(maxAttempts: 4, delay: .seconds(4), {
      try await MKLookAroundSceneRequest(coordinate: c).scene
    }) { return scene }
    for r in rings {
      for k in 0..<8 {
        let b = Double(k) * 45 * .pi / 180
        let p = CLLocationCoordinate2D(
          latitude: c.latitude + r * cos(b) / 111_320,
          longitude: c.longitude + r * sin(b) / (111_320 * cos(c.latitude * .pi / 180))
        )
        if let scene = try await MapKitSupport.withThrottleRetry(maxAttempts: 3, delay: .seconds(4), {
          try await MKLookAroundSceneRequest(coordinate: p).scene
        }) { return scene }
      }
    }
    return nil
  }
}
