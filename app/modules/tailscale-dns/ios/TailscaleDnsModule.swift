import Darwin
import ExpoModulesCore

/// Resolves a Tailscale MagicDNS short name (e.g. "realtime-tours" or "macbook-pro-5") to its full `.ts.net` FQDN
/// so iOS HTTPS/WSS requests match Tailscale's Let's Encrypt TLS certificate.
private func resolveTailscaleFQDN(_ shortHost: String) -> String? {
  var hints = addrinfo()
  hints.ai_flags = AI_CANONNAME
  hints.ai_family = AF_UNSPEC
  hints.ai_socktype = SOCK_STREAM

  var res: UnsafeMutablePointer<addrinfo>?
  guard getaddrinfo(shortHost, "443", &hints, &res) == 0, let first = res else { return nil }
  defer { freeaddrinfo(res) }

  if let cname = first.pointee.ai_canonname {
    let name = String(cString: cname).trimmingCharacters(in: CharacterSet(charactersIn: "."))
    if name.contains(".") { return name }
  }

  var cur: UnsafeMutablePointer<addrinfo>? = first
  while let ptr = cur {
    var hostBuf = [CChar](repeating: 0, count: Int(NI_MAXHOST))
    let rc = getnameinfo(ptr.pointee.ai_addr, ptr.pointee.ai_addrlen, &hostBuf, socklen_t(hostBuf.count), nil, 0, NI_NAMEREQD)
    if rc == 0 {
      let name = String(cString: hostBuf).trimmingCharacters(in: CharacterSet(charactersIn: "."))
      if name.contains(".") { return name }
    }
    cur = ptr.pointee.ai_next
  }
  return nil
}

public final class TailscaleDnsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("TailscaleDns")

    AsyncFunction("resolveTailscaleHost") { (host: String) async -> String? in
      let trimmed = host.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !trimmed.isEmpty, trimmed.count <= 253 else { return nil }
      return await Task.detached(priority: .userInitiated) {
        resolveTailscaleFQDN(trimmed)
      }.value
    }
  }
}
