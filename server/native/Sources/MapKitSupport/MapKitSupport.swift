import Foundation
import MapKit

/// Shared MapKit CLI utilities: unified Apple throttle backoff and JSON I/O.
public enum MapKitSupport {
  /// Retries an operation when MapKit responds with `.loadingThrottled` (MKError code 3, ~50 req/min per client).
  @MainActor
  public static func withThrottleRetry<T>(
    maxAttempts: Int = 8,
    delay: Duration = .seconds(8),
    _ operation: () async throws -> T
  ) async throws -> T {
    var attempt = 0
    while true {
      do {
        return try await operation()
      } catch let error as MKError where error.code == .loadingThrottled && attempt < maxAttempts {
        attempt += 1
        try await Task.sleep(for: delay)
      }
    }
  }

  public static func writeJSON<T: Encodable>(_ value: T) throws {
    let data = try JSONEncoder().encode(value)
    FileHandle.standardOutput.write(data)
  }

  public static func fail(_ message: String, code: Int32 = 1) -> Never {
    FileHandle.standardError.write(Data("\(message)\n".utf8))
    exit(code)
  }
}
