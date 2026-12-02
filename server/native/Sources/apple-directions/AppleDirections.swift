import Foundation
import MapKit
import MapKitSupport

// Walking route between two points from Apple Maps: prints each step's end point and length as JSON.
// Usage: apple-directions <fromLat> <fromLng> <toLat> <toLng>
struct Step: Encodable {
  let lat: Double
  let lng: Double
  let distance_m: Double
  let toward_lat: Double
  let toward_lng: Double
}

enum RouteError: Error { case args, noRoute }

@main struct AppleDirections {
  @MainActor static func main() async {
    do {
      let v = CommandLine.arguments.dropFirst().compactMap(Double.init)
      guard v.count == 4 else { throw RouteError.args }
      let request = MKDirections.Request()
      request.source = MKMapItem(location: CLLocation(latitude: v[0], longitude: v[1]), address: nil)
      request.destination = MKMapItem(location: CLLocation(latitude: v[2], longitude: v[3]), address: nil)
      request.transportType = .walking
      let response = try await MapKitSupport.withThrottleRetry(maxAttempts: 3, delay: .seconds(3)) {
        try await MKDirections(request: request).calculate()
      }
      guard let route = response.routes.first else { throw RouteError.noRoute }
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
        steps.append(Step(
          lat: end.latitude,
          lng: end.longitude,
          distance_m: step.distance,
          toward_lat: toward.latitude,
          toward_lng: toward.longitude
        ))
      }
      try MapKitSupport.writeJSON(steps)
    } catch {
      MapKitSupport.fail("Apple Maps directions failed: \(error)")
    }
  }
}
