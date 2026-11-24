import Foundation
import MapKit

// Usage: lookaround-coord <lat> <lng> <out.jpg>. Look Around at a coordinate (for streets with no Apple place id). Exit 2 = no coverage.
@main struct LookAroundCoord {
  @MainActor static func main() async {
    let a = CommandLine.arguments
    guard a.count == 4, let lat = Double(a[1]), let lng = Double(a[2]) else { exit(1) }
    do {
      guard let scene = try await MKLookAroundSceneRequest(coordinate: CLLocationCoordinate2D(latitude: lat, longitude: lng)).scene else { exit(2) }
      let o = MKLookAroundSnapshotter.Options(); o.size = CGSize(width: 900, height: 600)
      let snap = try await MKLookAroundSnapshotter(scene: scene, options: o).snapshot
      guard let t = snap.image.tiffRepresentation, let r = NSBitmapImageRep(data: t),
            let j = r.representation(using: .jpeg, properties: [.compressionFactor: 0.72]) else { exit(1) }
      try j.write(to: URL(fileURLWithPath: a[3]), options: .atomic)
    } catch { FileHandle.standardError.write(Data("\(error)\n".utf8)); exit(1) }
  }
}
