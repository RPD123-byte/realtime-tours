import SwiftUI
import MapKit
import CoreLocation

// Experiment only: narrated places as interactive Apple Look Around street views. Not the Realtime Tours app.

struct Place: Codable, Identifiable, Hashable {
  let id: String; let appleId: String?; let name: String; let lat: Double; let lng: Double; let category: String; let line: String
  var coordinate: CLLocationCoordinate2D { .init(latitude: lat, longitude: lng) }
  var location: CLLocation { .init(latitude: lat, longitude: lng) }
}
struct Block: Codable { let summary: String; let places: [Place] }

@MainActor @Observable final class Locator: NSObject, CLLocationManagerDelegate {
  var here: CLLocation?
  private let manager = CLLocationManager()
  override init() {
    super.init()
    manager.delegate = self
    manager.desiredAccuracy = kCLLocationAccuracyBest
    manager.requestWhenInUseAuthorization()
    manager.startUpdatingLocation()
  }
  nonisolated func locationManager(_ m: CLLocationManager, didUpdateLocations l: [CLLocation]) {
    guard let last = l.last else { return }
    Task { @MainActor in self.here = last }
  }
}

/// Finds the Look Around scene for the Apple place, or at its coordinate when the place has none.
func lookAroundScene(for p: Place) async -> MKLookAroundScene? {
  if let raw = p.appleId, let id = MKMapItem.Identifier(rawValue: raw),
     let item = try? await MKMapItemRequest(mapItemIdentifier: id).mapItem,
     let scene = try? await MKLookAroundSceneRequest(mapItem: item).scene { return scene }
  return try? await MKLookAroundSceneRequest(coordinate: p.coordinate).scene
}

func distanceText(_ m: Double) -> String { m < 1000 ? "\(Int(m.rounded())) m" : String(format: "%.1f km", m / 1000) }

@main struct StreetViewLabApp: App {
  var body: some Scene { WindowGroup { PlacesView() } }
}

struct PlacesView: View {
  @State private var locator = Locator()
  @State private var open: Place?
  private let block: Block = {
    let url = Bundle.main.url(forResource: "places", withExtension: "json")!
    return try! JSONDecoder().decode(Block.self, from: Data(contentsOf: url))
  }()

  var sorted: [Place] {
    guard let here = locator.here else { return block.places }
    return block.places.sorted { here.distance(from: $0.location) < here.distance(from: $1.location) }
  }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 6) {
        Text("Narrated here").font(.largeTitle.bold())
        Text(block.summary).font(.subheadline).foregroundStyle(.secondary)
      }.frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal)
      LazyVStack(spacing: 16) {
        ForEach(sorted) { p in
          PlaceCard(place: p, distance: locator.here.map { $0.distance(from: p.location) }) { open = p }
        }
      }.padding()
      .animation(.smooth, value: sorted.map(\.id))
    }
    .background(Color(red: 1, green: 0.965, blue: 0.84))
    .fullScreenCover(item: $open) { p in PlaceDetail(place: p, locator: locator) }
  }
}

struct PlaceCard: View {
  let place: Place; let distance: Double?; let onOpen: () -> Void
  @State private var scene: MKLookAroundScene?
  @State private var looked = false

  var body: some View {
    Button(action: onOpen) {
      VStack(alignment: .leading, spacing: 0) {
        ZStack {
          Color(red: 0.94, green: 0.89, blue: 0.77)
          if let scene {
            // preview only; tapping opens the full, movable street view
            LookAroundPreview(initialScene: scene, allowsNavigation: false, badgePosition: .bottomTrailing)
              .allowsHitTesting(false)
          } else {
            Text(looked ? "No street view here" : "Loading street view…").font(.caption).foregroundStyle(.secondary)
          }
        }.frame(height: 190)
        HStack(alignment: .firstTextBaseline) {
          VStack(alignment: .leading, spacing: 2) {
            Text(place.name).font(.headline)
            Text(place.category).font(.caption).foregroundStyle(.secondary)
          }
          Spacer()
          if let distance { Text(distanceText(distance)).font(.title3.bold()).monospacedDigit().contentTransition(.numericText()) }
        }.padding(12)
      }
      .background(Color(red: 1, green: 0.99, blue: 0.96))
      .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
      .foregroundStyle(.primary)
    }
    .buttonStyle(.plain)
    .task { scene = await lookAroundScene(for: place); looked = true }
  }
}

/// Full-screen Apple Look Around you can drag and walk through, plus a map with walking directions.
struct PlaceDetail: View {
  let place: Place; let locator: Locator
  @Environment(\.dismiss) private var dismiss
  @State private var scene: MKLookAroundScene?
  @State private var route: MKRoute?
  @State private var routing = false
  @State private var showMap = false

  var body: some View {
    ZStack(alignment: .topTrailing) {
      VStack(spacing: 0) {
        Group {
          if let scene { LookAroundView(scene: scene) } else { Color.black.overlay(ProgressView().tint(.white)) }
        }
        .frame(maxHeight: showMap ? 340 : .infinity)
        if showMap { routeMap.transition(.move(edge: .bottom)) }
        panel
      }.ignoresSafeArea(edges: .top)

      Button { dismiss() } label: {
        Image(systemName: "xmark").font(.headline).frame(width: 40, height: 40)
          .background(.thinMaterial, in: Circle())
      }.padding(.trailing, 16).padding(.top, 8).accessibilityLabel("Close")
    }
    .task { scene = await lookAroundScene(for: place) }
  }

  private var panel: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(place.name).font(.title2.bold())
      Text(place.line).font(.subheadline).foregroundStyle(.secondary).lineLimit(3)
      HStack {
        if let route {
          Label("\(max(1, Int((route.expectedTravelTime / 60).rounded()))) min walk · \(distanceText(route.distance))", systemImage: "figure.walk")
            .font(.headline)
        } else if let here = locator.here {
          Text(distanceText(here.distance(from: place.location)) + " away").font(.headline)
        }
        Spacer()
        Button { Task { await directions() } } label: {
          Label(routing ? "Finding…" : "Directions", systemImage: "arrow.triangle.turn.up.right.diamond.fill")
        }.buttonStyle(.borderedProminent).tint(.orange).disabled(routing)
      }
      Button("Open in Apple Maps") {
        let item = MKMapItem(location: place.location, address: nil); item.name = place.name
        item.openInMaps(launchOptions: [MKLaunchOptionsDirectionsModeKey: MKLaunchOptionsDirectionsModeWalking])
      }.font(.footnote)
    }
    .padding(16).frame(maxWidth: .infinity, alignment: .leading).background(.background)
  }

  private var routeMap: some View {
    Map(initialPosition: .automatic) {
      UserAnnotation()
      Marker(place.name, coordinate: place.coordinate).tint(.orange)
      if let route { MapPolyline(route.polyline).stroke(.orange, lineWidth: 5) }
    }
  }

  private func directions() async {
    guard let here = locator.here else { return }
    routing = true; defer { routing = false }
    let req = MKDirections.Request()
    req.source = MKMapItem(location: here, address: nil)
    req.destination = MKMapItem(location: place.location, address: nil)
    req.transportType = .walking
    route = try? await MKDirections(request: req).calculate().routes.first
    withAnimation(.smooth) { showMap = route != nil }
  }
}

/// Apple's own interactive Look Around: drag to look around, tap the street to move along it.
struct LookAroundView: UIViewControllerRepresentable {
  let scene: MKLookAroundScene
  func makeUIViewController(context: Context) -> MKLookAroundViewController {
    let vc = MKLookAroundViewController(scene: scene)
    vc.isNavigationEnabled = true
    vc.showsRoadLabels = true
    return vc
  }
  func updateUIViewController(_ vc: MKLookAroundViewController, context: Context) {}
}
