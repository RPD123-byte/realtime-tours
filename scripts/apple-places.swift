import Foundation
import MapKit

struct ApplePlace: Encodable {
  let id: String
  let name: String
  let lat: Double
  let lng: Double
  let category: String
  let website: String?
  let phone: String?
  let address: String?
  let mapURL: String
}

@main struct ApplePlaces {
  @MainActor static func main() async {
    do {
      let values = CommandLine.arguments.dropFirst().compactMap(Double.init)
      guard values.count == 4 else { throw SearchError.invalidBounds }
      let south = values[0], west = values[1], north = values[2], east = values[3]
      guard south < north, west < east, south >= -90, north <= 90, west >= -180, east <= 180 else { throw SearchError.invalidBounds }
      var found: [String: ApplePlace] = [:]
      let midLat = (south + north) / 2, midLng = (west + east) / 2
      let padLat = 15.0 / 111_320
      let padLng = padLat / cos(midLat * .pi / 180)

      @MainActor func search(_ s: Double, _ w: Double, _ n: Double, _ e: Double, depth: Int) async throws {
        let region = MKCoordinateRegion(center: CLLocationCoordinate2D(latitude: (s + n) / 2, longitude: (w + e) / 2),
          span: MKCoordinateSpan(latitudeDelta: n - s + padLat, longitudeDelta: e - w + padLng))
        let request = MKLocalPointsOfInterestRequest(coordinateRegion: region)
        let response: MKLocalSearch.Response
        var attempt = 0
        while true {
          do {
            response = try await MKLocalSearch(request: request).start()
            break
          } catch let error as MKError where error.code == .placemarkNotFound {
            // MapKit reports an empty search region as an error; the other cells can still contain venues.
            return
          } catch let error as MKError where error.code == .loadingThrottled && attempt < 8 {
            // Apple rate-limits searches per app (roughly 50 a minute); wait for the window to reopen.
            attempt += 1
            try await Task.sleep(for: .seconds(8))
          }
        }
        for item in response.mapItems {
          guard let name = item.name, !name.isEmpty else { continue }
          let coordinate = item.location.coordinate
          let lat = coordinate.latitude, lng = coordinate.longitude
          guard lat >= south - padLat, lat <= north + padLat, lng >= west - padLng, lng <= east + padLng else { continue }
          let identity = item.identifier?.rawValue ?? "\(name.lowercased()):\(lat):\(lng)"
          var link = URLComponents(string: "https://maps.apple.com/")!
          link.queryItems = [URLQueryItem(name: "ll", value: "\(lat),\(lng)"), URLQueryItem(name: "q", value: name)]
          found[identity] = ApplePlace(id: "apple:\(identity)", name: name, lat: lat, lng: lng,
            category: item.pointOfInterestCategory?.rawValue.replacingOccurrences(of: "MKPOICategory", with: "") ?? "Place",
            website: item.url?.absoluteString, phone: item.phoneNumber, address: item.address?.fullAddress, mapURL: link.string!)
        }
        // Smaller searches reduce the effect of Apple's ranked response limits in dense blocks.
        if response.mapItems.count >= 40 && depth < 1 {
          let a = (s + n) / 2, b = (w + e) / 2
          for (cs, cw, cn, ce) in [(s, w, a, b), (s, b, a, e), (a, w, n, b), (a, b, n, e)] {
            try await search(cs, cw, cn, ce, depth: depth + 1)
          }
        }
      }
      for (s, w, n, e) in [(south, west, midLat, midLng), (south, midLng, midLat, east),
        (midLat, west, north, midLng), (midLat, midLng, north, east)] {
        try await search(s, w, n, e, depth: 0)
      }
      let places = found.values.sorted { $0.id < $1.id }
      let output = try JSONEncoder().encode(places)
      FileHandle.standardOutput.write(output)
    } catch {
      FileHandle.standardError.write(Data("Apple Maps search failed: \(error)\n".utf8))
      exit(1)
    }
  }
  enum SearchError: Error { case invalidBounds }
}
