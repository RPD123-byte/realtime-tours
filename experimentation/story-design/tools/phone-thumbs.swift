import Foundation
import ImageCaptureCore
import AppKit

// Usage: phone-thumbs <outdir> <count>   Saves thumbnails of the newest <count> photos on the USB iPhone.
// download <outdir> <name>...            Downloads full files by name.
final class Runner: NSObject, ICDeviceBrowserDelegate, ICCameraDeviceDelegate, ICCameraDeviceDownloadDelegate {
  let browser = ICDeviceBrowser()
  let out: URL; let count: Int; let names: Set<String>
  var pending = 0
  init(out: URL, count: Int, names: Set<String>) { self.out = out; self.count = count; self.names = names }
  func start() { browser.delegate = self; browser.browsedDeviceTypeMask = ICDeviceTypeMask(rawValue: ICDeviceTypeMask.camera.rawValue | ICDeviceLocationTypeMask.local.rawValue)!; browser.start() }
  func deviceBrowser(_ b: ICDeviceBrowser, didAdd d: ICDevice, moreComing: Bool) {
    guard let cam = d as? ICCameraDevice else { return }
    cam.delegate = self; cam.requestOpenSession()
  }
  func deviceBrowser(_ b: ICDeviceBrowser, didRemove d: ICDevice, moreGoing: Bool) {}
  func didRemove(_ d: ICDevice) {}
  func device(_ d: ICDevice, didOpenSessionWithError e: (any Error)?) { if let e { print("open error \(e)"); exit(1) } }
  func device(_ d: ICDevice, didCloseSessionWithError e: (any Error)?) {}
  func deviceDidBecomeReady(withCompleteContentCatalog cam: ICCameraDevice) {
    let files = (cam.mediaFiles ?? []).compactMap { $0 as? ICCameraFile }
      .filter { $0.uti == "public.jpeg" || $0.uti == "public.heic" || $0.uti == "public.png" || ($0.name ?? "").uppercased().hasSuffix(".HEIC") || ($0.name ?? "").uppercased().hasSuffix(".JPG") || ($0.name ?? "").uppercased().hasSuffix(".PNG") }
      .sorted { ($0.creationDate ?? .distantPast) > ($1.creationDate ?? .distantPast) }
    print("photos: \(files.count)")
    if !names.isEmpty {
      let pick = files.filter { names.contains($0.name ?? "") }
      pending = pick.count
      if pending == 0 { exit(0) }
      for f in pick {
        f.requestDownload(options: [.downloadsDirectoryURL: out, .overwrite: true]) { name, err in
          print("got \(name ?? "?") \(err.map { "\($0)" } ?? "")"); self.done() }
      }
      return
    }
    let pick = Array(files.prefix(count)); pending = pick.count
    for (i, f) in pick.enumerated() {
      f.requestThumbnailData(options: [.imageSourceThumbnailMaxPixelSize: 320]) { data, _ in
        if let data { try? data.write(to: self.out.appendingPathComponent(String(format: "%05d__%@.jpg", i, f.name ?? "x"))) }
        self.done()
      }
    }
  }
  func done() { pending -= 1; if pending <= 0 { print("done"); exit(0) } }
  func cameraDevice(_ c: ICCameraDevice, didAdd items: [ICCameraItem]) {}
  func cameraDevice(_ c: ICCameraDevice, didRemove items: [ICCameraItem]) {}
  func cameraDevice(_ c: ICCameraDevice, didReceiveThumbnail t: CGImage?, for item: ICCameraItem, error: (any Error)?) {}
  func cameraDevice(_ c: ICCameraDevice, didReceiveMetadata m: [AnyHashable: Any]?, for item: ICCameraItem, error: (any Error)?) {}
  func cameraDevice(_ c: ICCameraDevice, didRenameItems items: [ICCameraItem]) {}
  func cameraDeviceDidChangeCapability(_ c: ICCameraDevice) {}
  func cameraDevice(_ c: ICCameraDevice, didReceivePTPEvent e: Data) {}
  func cameraDeviceDidRemoveAccessRestriction(_ d: ICDevice) {}
  func cameraDeviceDidEnableAccessRestriction(_ d: ICDevice) {}
}
let a = CommandLine.arguments
let out = URL(fileURLWithPath: a[2]); try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
let r = a[1] == "download" ? Runner(out: out, count: 0, names: Set(a.dropFirst(3))) : Runner(out: out, count: Int(a[3]) ?? 800, names: [])
r.start()
DispatchQueue.main.asyncAfter(deadline: .now() + 600) { print("timeout"); exit(2) }
RunLoop.main.run()
