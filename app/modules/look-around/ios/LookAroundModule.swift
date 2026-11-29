import ExpoModulesCore
import MapKit

/// Apple Look Around for one place, as a native view you can pan and walk through (MKLookAroundViewController).
/// The scene is looked up by the place's Apple Maps id (iOS 18+), or at its coordinate when that finds none.
/// It reports what happened through onLookAroundState: loading, ready, unavailable (no imagery there) or error.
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
        let scene = try await LookAroundView.scene(placeId: id, coordinate: coordinate)
        guard let self, !Task.isCancelled else { return }
        if let scene {
          self.controller.scene = scene
          self.controller.view.isHidden = false
          self.onLookAroundState(["state": "ready"])
        } else {
          self.onLookAroundState(["state": "unavailable"])
        }
      } catch {
        guard let self, !Task.isCancelled else { return }
        self.onLookAroundState(["state": "error", "message": error.localizedDescription])
      }
    }
  }

  static func scene(placeId: String?, coordinate: CLLocationCoordinate2D) async throws -> MKLookAroundScene? {
    if #available(iOS 18.0, *), let raw = placeId, let id = MKMapItem.Identifier(rawValue: raw),
       let item = try? await MKMapItemRequest(mapItemIdentifier: id).mapItem,
       let scene = try? await MKLookAroundSceneRequest(mapItem: item).scene {
      return scene
    }
    return try await MKLookAroundSceneRequest(coordinate: coordinate).scene
  }
}
