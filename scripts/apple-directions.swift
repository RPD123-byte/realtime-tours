import Foundation
import MapKit

// Walking route between two points from Apple Maps: prints each step's end point and length as JSON.
// Usage: apple-directions <fromLat> <fromLng> <toLat> <toLng>
// toward_*: a point about 25 m into the step, so the phone can tell which way the step starts (streets bend).
struct Step: Encodable { let lat: Double; let lng: Double; let distance_m: Double; let toward_lat: Double; let toward_lng: Double }

@main struct AppleDirections {
  @MainActor static func main() async {
    do {
      let v = CommandLine.arguments.dropFirst().compactMap(Double.init)
      guard v.count == 4 else { throw Bad.args }
      let request = MKDirections.Request()
      request.source = MKMapItem(location: CLLocation(latitude: v[0], longitude: v[1]), address: nil)
      request.destination = MKMapItem(location: CLLocation(latitude: v[2], longitude: v[3]), address: nil)
      request.transportType = .walking
      let response = try await MKDirections(request: request).calculate()
      guard let route = response.routes.first else { throw Bad.noRoute }
      var steps: [Step] = []
      for step in route.steps where step.distance > 0 {
        let n = step.polyline.pointCount
        guard n > 0 else { continue }
        let pts = step.polyline.points()
        let end = pts[n - 1].coordinate
        var toward = end
        var walked = 0.0
        for i in 1..<max(n, 1) {
          walked += pts[i - 1].distance(to: pts[i])
          if walked >= 25 { toward = pts[i].coordinate; break }
        }
        steps.append(Step(lat: end.latitude, lng: end.longitude, distance_m: step.distance, toward_lat: toward.latitude, toward_lng: toward.longitude))
      }
      FileHandle.standardOutput.write(try JSONEncoder().encode(steps))
    } catch {
      FileHandle.standardError.write(Data("Apple Maps directions failed: \(error)\n".utf8))
      exit(1)
    }
  }
  enum Bad: Error { case args, noRoute }
}
