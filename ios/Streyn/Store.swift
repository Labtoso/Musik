import Foundation

/// Everything the app keeps between starts (the page keeps its own data in the web view).
enum Store {
    private static let d = UserDefaults.standard

    static var server: String? {
        get { d.string(forKey: "server").flatMap { $0.isEmpty ? nil : $0 } }
        set { d.set(newValue, forKey: "server") }
    }
    /// The address for on the go (e.g. Tailscale) the server reports.
    static var remote: String? {
        get { d.string(forKey: "remote").flatMap { $0.isEmpty ? nil : $0 } }
        set { d.set(newValue, forKey: "remote") }
    }
    /// The address that answered last time: opened right away on the next start.
    static var lastTarget: String? {
        get { d.string(forKey: "lastTarget") }
        set { d.set(newValue, forKey: "lastTarget") }
    }
    /// Only a language the person picked.
    static var lang: String {
        get { d.string(forKey: "langChosen") ?? "" }
        set { if newValue == "de" || newValue == "en" { d.set(newValue, forKey: "langChosen") } }
    }
    /// Where the player was: {id, i, pos (ms), at (ms)}, also after the app was closed completely.
    static var lastSpot: String {
        get { d.string(forKey: "lastSpot") ?? "" }
        set { d.set(newValue, forKey: "lastSpot") }
    }
    static var volume: Float {
        get { d.object(forKey: "userVol") == nil ? 1 : d.float(forKey: "userVol") }
        set { d.set(newValue, forKey: "userVol") }
    }
    static var playOptions: String {
        get { d.string(forKey: "playopts") ?? "{}" }
        set { d.set(newValue, forKey: "playopts") }
    }

    static let playPrefKeys = ["pauseOnDisconnect", "resumeOnConnect", "keepWithApps"]
    static func playPref(_ k: String) -> Bool {
        d.object(forKey: "play_" + k) == nil ? (k == "pauseOnDisconnect" || k == "keepWithApps") : d.bool(forKey: "play_" + k)
    }
    static func setPlayPref(_ k: String, _ on: Bool) {
        if playPrefKeys.contains(k) { d.set(on, forKey: "play_" + k) }
    }
    static var playPrefs: [String: Bool] {
        Dictionary(uniqueKeysWithValues: playPrefKeys.map { ($0, playPref($0)) })
    }

    /// "192.168.1.50" → "http://192.168.1.50:8484"; a bare host without a domain gets the server's port.
    static func normalize(_ input: String) -> String? {
        var s = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { return nil }
        if s.range(of: "^https?://", options: [.regularExpression, .caseInsensitive]) == nil { s = "http://" + s }
        guard let u = URLComponents(string: s), let host = u.host, !host.isEmpty, let scheme = u.scheme?.lowercased() else { return nil }
        var port = u.port
        if port == nil && scheme == "http" && host.range(of: "\\.[a-zA-Z]{2,}$", options: .regularExpression) == nil { port = 8484 }
        let h = host.contains(":") ? "[\(host)]" : host
        return "\(scheme)://\(h)" + (port.map { ":\($0)" } ?? "")
    }

    /// Same scheme, host and port.
    static func sameOrigin(_ a: URL, _ b: URL) -> Bool {
        guard let sa = a.scheme?.lowercased(), let sb = b.scheme?.lowercased(), sa == sb,
              let ha = a.host?.lowercased(), let hb = b.host?.lowercased(), ha == hb else { return false }
        func port(_ u: URL, _ s: String) -> Int { u.port ?? (s == "https" ? 443 : 80) }
        return port(a, sa) == port(b, sb)
    }
}
