import ExpoModulesCore
import MapKit

/// Apple Look Around for one place, as a native view you can pan and walk through (MKLookAroundViewController).
/// The scene is looked up by the place's Apple Maps id (iOS 18+), at its coordinate, then at the nearest street with
/// imagery up to 300 m away. It reports what happened through onLookAroundState: loading, ready (with `away`, metres
/// from the place), unavailable (no imagery anywhere near) or error.
public final class LookAroundModule: Module {
  public func definition() -> ModuleDefinition {
    Name("LookAround")

    // Opens the place in the Apple Maps app: its own place card when it has an Apple Maps id (iOS 18+), otherwise a pin
    // at its coordinate with its name. Resolves false when Maps couldn't be opened.
    AsyncFunction("openInMaps") { (placeId: String?, latitude: Double, longitude: Double, name: String) async -> Bool in
      var item: MKMapItem?
      if #available(iOS 18.0, *), let raw = placeId, let id = MKMapItem.Identifier(rawValue: raw) {
        item = try? await MKMapItemRequest(mapItemIdentifier: id).mapItem
      }
      return await MainActor.run {
        let target = item ?? {
          let pin = MKMapItem(placemark: MKPlacemark(coordinate: CLLocationCoordinate2D(latitude: latitude, longitude: longitude)))
          pin.name = name
          return pin
        }()
        return target.openInMaps(launchOptions: nil)
      }
    }

    View(LookAroundView.self) {
      Events("onLookAroundState")
      Prop("placeId") { (view: LookAroundView, id: String?) in view.placeId = id }
      Prop("latitude") { (view: LookAroundView, v: Double) in view.latitude = v }
      Prop("longitude") { (view: LookAroundView, v: Double) in view.longitude = v }
      // bumped by the page to try again after an error
      Prop("attempt") { (view: LookAroundView, n: Int) in view.attempt = n }
      Prop("navigation") { (view: LookAroundView, on: Bool) in view.setNavigation(on) }
      OnViewDidUpdateProps { (view: LookAroundView) in view.reload() }
    }
  }
}

final class LookAroundView: ExpoView {
  let onLookAroundState = EventDispatcher()
  var placeId: String?
  var latitude = 0.0
  var longitude = 0.0
  var attempt = 0
  private var loadedKey = ""
  private let controller = MKLookAroundViewController()
  private var task: Task<Void, Never>?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = true
    backgroundColor = UIColor(red: 0.85, green: 0.84, blue: 0.81, alpha: 1)
    controller.isNavigationEnabled = true
    controller.showsRoadLabels = true
    controller.badgePosition = .bottomTrailing
    controller.view.frame = bounds
    controller.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    controller.view.isHidden = true
    addSubview(controller.view)
  }

  func setNavigation(_ on: Bool) { controller.isNavigationEnabled = on }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil {
      // the controller's gestures and badge need it to be a child of the screen's controller
      if controller.parent == nil, let parent = hostController {
        parent.addChild(controller)
        controller.didMove(toParent: parent)
      }
    } else {
      task?.cancel()
      controller.willMove(toParent: nil)
      controller.removeFromParent()
    }
  }

  private var hostController: UIViewController? {
    var r: UIResponder? = self
    while let n = r?.next { if let vc = n as? UIViewController { return vc }; r = n }
    return nil
  }

  func reload() {
    let key = "\(placeId ?? "")|\(latitude)|\(longitude)|\(attempt)"
    guard key != loadedKey, latitude != 0 || longitude != 0 else { return }
    loadedKey = key
    task?.cancel()
    controller.scene = nil
    controller.view.isHidden = true
    onLookAroundState(["state": "loading"])
    let id = placeId, coordinate = CLLocationCoordinate2D(latitude: latitude, longitude: longitude)
    task = Task { [weak self] in
      do {
        let found = try await LookAroundView.scene(placeId: id, coordinate: coordinate)
        guard let self, !Task.isCancelled else { return }
        if let (scene, away) = found {
          self.controller.scene = scene
          self.controller.view.isHidden = false
          self.onLookAroundState(["state": "ready", "away": away])
        } else {
          self.onLookAroundState(["state": "unavailable"])
        }
      } catch {
        guard let self, !Task.isCancelled else { return }
        self.onLookAroundState(["state": "error", "message": error.localizedDescription])
      }
    }
  }

  /// Rings searched around the place when Apple has no imagery at it: a shop set back from the road, or a street Apple
  /// drove only at its ends, still gets the nearest street view there is (the page says how far away it is).
  static let rings: [Double] = [40, 100, 200, 300]

  /// The place's own scene (by its Apple Maps id, then at its coordinate), else the nearest one in the rings, with how far
  /// from the place it is. Nil only when Apple answered and had nothing; when every request failed (offline,
  /// throttled) it throws, so the page offers to try again instead of saying there's no Look Around.
  static func scene(placeId: String?, coordinate: CLLocationCoordinate2D) async throws -> (MKLookAroundScene, Double)? {
    if #available(iOS 18.0, *), let raw = placeId, let id = MKMapItem.Identifier(rawValue: raw),
       let item = try? await MKMapItemRequest(mapItemIdentifier: id).mapItem,
       let scene = try? await MKLookAroundSceneRequest(mapItem: item).scene {
      return (scene, 0)
    }
    var failure: Error?
    var answered = false
    do {
      if let scene = try await MKLookAroundSceneRequest(coordinate: coordinate).scene { return (scene, 0) }
      answered = true
    } catch { failure = error }
    for r in rings {
      try Task.checkCancellation()
      let results = await withTaskGroup(of: (Int, MKLookAroundScene?, Error?).self) { group in
        for k in 0..<8 {
          let point = offset(coordinate, metres: r, bearing: Double(k) * 45)
          group.addTask {
            do { return (k, try await MKLookAroundSceneRequest(coordinate: point).scene, nil) } catch { return (k, nil, error) }
          }
        }
        var all: [(Int, MKLookAroundScene?, Error?)] = []
        for await x in group { all.append(x) }
        return all
      }
      for (_, scene, error) in results {
        if let error { failure = error } else if scene == nil { answered = true }
      }
      if let hit = results.filter({ $0.1 != nil }).min(by: { $0.0 < $1.0 }), let scene = hit.1 { return (scene, r) }
    }
    if !answered, let failure { throw failure }
    return nil
  }

  static func offset(_ c: CLLocationCoordinate2D, metres r: Double, bearing deg: Double) -> CLLocationCoordinate2D {
    let b = deg * .pi / 180
    return CLLocationCoordinate2D(latitude: c.latitude + r * cos(b) / 111_320,
                                  longitude: c.longitude + r * sin(b) / (111_320 * cos(c.latitude * .pi / 180)))
  }
}
