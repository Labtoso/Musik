import AVKit
import UIKit
import WebKit

/// Shows the web app of the user's own Streyn server, like the Android app: connect page first, then the
/// server's page full screen behind the status bar and the home indicator.
final class WebController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    private var web: WKWebView!
    private let player = Player.shared
    private var statusStyle: UIStatusBarStyle = .lightContent
    private var keyboardUp = false
    /// The page shown now is Streyn's own (connect page or a saved server): only it may use the app's functions.
    private var trusted = false
    /// The last time an address was picked (a failure right after it shows the connect page instead of looping).
    private var lastOpen: Date?
    private var firstOpen = true
    private var lanRetried = false
    /// Raised by every choice of a page: a probe started before it does not navigate any more.
    private var selection = 0
    private let routePicker = AVRoutePickerView(frame: .zero)

    override var preferredStatusBarStyle: UIStatusBarStyle { statusStyle }

    override func loadView() {
        let root = UIView()
        root.backgroundColor = Theme.base
        view = root

        let cfg = WKWebViewConfiguration()
        cfg.allowsInlineMediaPlayback = true
        cfg.mediaTypesRequiringUserActionForPlayback = []
        cfg.allowsAirPlayForMediaPlayback = true
        cfg.userContentController.add(WeakHandler(self), name: "streyn")
        web = WKWebView(frame: .zero, configuration: cfg)
        web.isOpaque = false
        web.backgroundColor = Theme.base
        web.scrollView.backgroundColor = Theme.base
        // the page draws behind the bars itself (--safe-t / --safe-b) and scrolls its own panes
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces = false
        web.allowsLinkPreview = false
        web.navigationDelegate = self
        web.uiDelegate = self
        root.addSubview(web)

        // the system's output picker: tiny and see-through, but on screen so it can open its menu
        routePicker.alpha = 0.02
        routePicker.isUserInteractionEnabled = false
        root.addSubview(routePicker)

        // swipe from the left edge: back, like the Android back gesture
        let edge = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(edgeBack(_:)))
        edge.edges = .left
        root.addGestureRecognizer(edge)
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        player.emit = { [weak self] e in self?.send(e) }
        let nc = NotificationCenter.default
        nc.addObserver(self, selector: #selector(keyboard(_:)), name: UIResponder.keyboardWillShowNotification, object: nil)
        nc.addObserver(self, selector: #selector(keyboard(_:)), name: UIResponder.keyboardWillHideNotification, object: nil)
        nc.addObserver(self, selector: #selector(devicesChanged), name: Player.devicesChanged, object: nil)
        nc.addObserver(self, selector: #selector(foreground), name: UIApplication.didBecomeActiveNotification, object: nil)
        if Store.server == nil { showConnect("") } else { openBest() }
    }

    // MARK: - layout

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let b = view.bounds, s = view.safeAreaInsets
        // the wide (desktop) layout from 900 points has no room for the bars: there the frame keeps them clear
        let wide = b.width - s.left - s.right >= 900
        let f = wide ? b.inset(by: s) : CGRect(x: s.left, y: 0, width: b.width - s.left - s.right, height: b.height)
        if web.frame != f { web.frame = f }
        routePicker.frame = CGRect(x: b.midX, y: b.maxY - s.bottom - 60, width: 1, height: 1)
        pushSafeArea()
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        view.setNeedsLayout()
    }

    private var pushed = ""
    private func pushSafeArea(force: Bool = false) {
        let b = view.bounds, s = view.safeAreaInsets
        let wide = b.width - s.left - s.right >= 900
        let top = wide ? 0 : s.top
        let bottom = wide || keyboardUp ? 0 : s.bottom
        let js = "(function(s){s.setProperty('--safe-t','\(top)px');s.setProperty('--safe-b','\(bottom)px');window.dispatchEvent(new Event('resize'));})(document.documentElement.style)"
        if js == pushed && !force { return }
        pushed = js
        web.evaluateJavaScript(js)
    }

    @objc private func keyboard(_ n: Notification) {
        keyboardUp = n.name == UIResponder.keyboardWillShowNotification
        pushSafeArea()
    }

    // MARK: - pages

    private func isTrusted(_ u: URL?) -> Bool {
        guard let u else { return false }
        if u.isFileURL { return u.path.hasPrefix(Bundle.main.bundlePath) }
        return [Store.server, Store.remote].compactMap { $0.flatMap { URL(string: $0) } }.contains { Store.sameOrigin($0, u) }
    }

    private func state() -> [String: Any] {
        [
            "lang": Store.lang,
            "version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "",
            "lastSpot": Store.lastSpot,
            "server": Store.server ?? "",
            "latency": Player.latency(),
            "devices": Player.devices(),
            "prefs": Store.playPrefs,
            "model": UIDevice.current.model,
        ]
    }

    /// The bridge with fresh values, for the next page; another site gets none of it.
    private func refreshScript(for target: URL?) {
        let ucc = web.configuration.userContentController
        ucc.removeAllUserScripts()
        guard isTrusted(target) else { return }
        ucc.addUserScript(WKUserScript(source: Bridge.script(state: state()), injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    private func load(_ u: URL) {
        refreshScript(for: u)
        web.load(URLRequest(url: u))
    }

    private func loadFile(_ name: String, query: [URLQueryItem] = []) {
        guard let f = Bundle.main.url(forResource: name, withExtension: "html") else { return }
        refreshScript(for: f)
        var c = URLComponents(url: f, resolvingAgainstBaseURL: false)
        if !query.isEmpty { c?.queryItems = query }
        web.loadFileURL(c?.url ?? f, allowingReadAccessTo: Bundle.main.bundleURL)
    }

    private func showConnect(_ error: String) {
        selection += 1
        loadFile("connect", query: [URLQueryItem(name: "server", value: Store.server ?? ""), URLQueryItem(name: "error", value: error)])
    }

    /// Home address first, then the address for on the go; the first that answers wins.
    private func openBest() {
        let now = Date()
        if let l = lastOpen, now.timeIntervalSince(l) < 8 { return showConnect("offline") }
        let first = firstOpen
        firstOpen = false
        lastOpen = now
        guard let server = Store.server else { return showConnect("") }
        let remote = Store.remote
        // fast start: the address that worked last time, right away; only if it fails, look again
        if first, let last = Store.lastTarget, last == server || last == remote, let u = URL(string: last + "/") {
            lastOpen = now.addingTimeInterval(-8)
            return load(u)
        }
        if web.url == nil { loadFile("loading") }
        selection += 1
        let gen = selection
        let tries = [server, remote].compactMap { $0 }.reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
        var pending = tries.count
        var done = false
        for o in tries {
            Self.probe(o, timeout: o == server ? 3 : 6) { [weak self] st, rem in
                guard let self, !done, gen == self.selection else { return }
                pending -= 1
                if st == "ok", let u = URL(string: o + "/") {
                    done = true
                    if o == server, let rem, rem != server { Store.remote = rem }
                    self.load(u)
                } else if pending == 0 {
                    done = true
                    if first && !self.lanRetried {
                        // the very first start: iOS asks for local network access meanwhile and the first try fails
                        self.lanRetried = true
                        self.lastOpen = nil
                        DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [weak self] in
                            guard let self, gen == self.selection else { return }
                            self.openBest()
                        }
                    } else {
                        self.showConnect("offline")
                    }
                }
            }
        }
    }

    /// State of a server ("ok", "notmusik", "offline") and the address for on the go it reports. Main thread.
    static func probe(_ origin: String, timeout: TimeInterval = 6, _ done: @escaping (String, String?) -> Void) {
        guard let u = URL(string: origin + "/api/info") else { return done("offline", nil) }
        var r = URLRequest(url: u)
        r.timeoutInterval = timeout
        r.cachePolicy = .reloadIgnoringLocalCacheData
        URLSession.shared.dataTask(with: r) { data, _, _ in
            var st = "offline", rem: String?
            if let data, let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                if o["app"] as? String == "musik" {
                    st = "ok"
                    let r = (o["remote"] as? String ?? "").trimmingCharacters(in: CharacterSet(charactersIn: "/"))
                    rem = r.hasPrefix("http") ? r : nil
                } else {
                    st = "notmusik"
                }
            }
            let state = st, remote = rem
            DispatchQueue.main.async { done(state, remote) }
        }.resume()
    }

    // MARK: - navigation

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let u = action.request.url else { return decisionHandler(.cancel) }
        let scheme = u.scheme?.lowercased() ?? ""
        let main = action.targetFrame?.isMainFrame ?? true
        if !["http", "https", "file", "about", "blob", "data"].contains(scheme) {
            // spotify:, mailto:, … belong to their apps, opened only by a tap on Streyn's own pages
            if main && action.navigationType == .linkActivated && isTrusted(webView.url) { UIApplication.shared.open(u) }
            return decisionHandler(.cancel)
        }
        guard main else { return decisionHandler(.allow) }
        if action.targetFrame == nil {
            openOutside(u)
            return decisionHandler(.cancel)
        }
        if !isTrusted(u) && scheme != "about" {
            // the Spotify sign-in runs inside the app and comes back to the server address;
            // a song, album or artist page of Spotify (and every other site) opens outside, so the player stays
            let host = u.host?.lowercased() ?? ""
            let spotifySignIn = (host == "spotify.com" || host.hasSuffix(".spotify.com")) && host != "open.spotify.com"
            if !spotifySignIn {
                openOutside(u)
                return decisionHandler(.cancel)
            }
        }
        // every page (also a reload, e.g. after a language switch): the bridge with fresh values
        refreshScript(for: u)
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        // a file the page can't show (an export, a download link): Safari takes it, the app stays where it is
        if !response.canShowMIMEType, response.isForMainFrame, let u = response.response.url {
            openOutside(u)
            return decisionHandler(.cancel)
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        trusted = isTrusted(webView.url)
        // a new page never inherits "screen stays on" from the room of the page before
        UIApplication.shared.isIdleTimerDisabled = false
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        trusted = isTrusted(webView.url)
        statusStyle = .lightContent
        setNeedsStatusBarAppearanceUpdate()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        trusted = isTrusted(webView.url)
        pushSafeArea(force: true)
        if let u = webView.url, !u.isFileURL, trusted, let s = u.scheme, let h = u.host {
            let origin = "\(s)://\(h.contains(":") ? "[\(h)]" : h)" + (u.port.map { ":\($0)" } ?? "")
            if origin == Store.server || origin == Store.remote { Store.lastTarget = origin }
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let e = error as NSError
        // only a server that can't be reached counts (not a stopped load, a download or a frame WebKit interrupted)
        guard e.domain == NSURLErrorDomain, e.code != NSURLErrorCancelled else { return }
        if let u = e.userInfo[NSURLErrorFailingURLErrorKey] as? URL, u.isFileURL || !isTrusted(u) { return }
        openBest()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // the system took the page away (memory): the music plays on, the page comes back and takes the queue over
        if let u = webView.url, isTrusted(u) { load(u) } else { openBest() }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let u = action.request.url { openOutside(u) }
        return nil
    }

    private func openOutside(_ u: URL) {
        guard ["http", "https"].contains(u.scheme?.lowercased() ?? "") else { return }
        UIApplication.shared.open(u)
    }

    @objc private func edgeBack(_ g: UIScreenEdgePanGestureRecognizer) {
        guard g.state == .recognized else { return }
        web.evaluateJavaScript("(window.musikBack ? window.musikBack() : false)") { [weak self] r, _ in
            guard let self, (r as? Bool) != true, self.web.canGoBack else { return }
            self.web.goBack()
        }
    }

    // MARK: - bridge

    private func send(_ e: [String: Any]) {
        // the page sleeps in the background: positions would only pile up, the rest is handed over at once
        if e["type"] as? String == "time" && UIApplication.shared.applicationState == .background { return }
        guard trusted, let d = try? JSONSerialization.data(withJSONObject: e), let s = String(data: d, encoding: .utf8) else { return }
        web.evaluateJavaScript("window.__musikNative && window.__musikNative(\(s))")
    }

    private func setState(_ k: String, _ v: Any) {
        guard trusted, let d = try? JSONSerialization.data(withJSONObject: [v]), let s = String(data: d, encoding: .utf8) else { return }
        web.evaluateJavaScript("window.__streynState && window.__streynState('\(k)', \(s)[0])")
    }

    @objc private func foreground() {
        player.refresh()
        devicesChanged()
    }

    @objc private func devicesChanged() {
        guard trusted else { return }
        setState("devices", Player.devices())
        setState("latency", Player.latency())
        web.evaluateJavaScript("window.musikDevices && window.musikDevices()")
    }

    /// The document that sent the message is Streyn's own: judged by its origin, not by the address the
    /// web view is loading meanwhile (a page that is being left could still send).
    private func fromOwnPage(_ f: WKFrameInfo) -> Bool {
        let o = f.securityOrigin
        if o.protocol == "file" { return f.request.url.map { isTrusted($0) } ?? false }
        var c = URLComponents()
        c.scheme = o.protocol
        c.host = o.host
        if o.port != 0 { c.port = o.port }
        return isTrusted(c.url)
    }

    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        // only Streyn's own pages, never a frame or another site
        guard message.frameInfo.isMainFrame, trusted, fromOwnPage(message.frameInfo),
              let body = message.body as? [String: Any], let c = body["c"] as? String else { return }
        let a = body["a"] as? [Any] ?? []
        func str(_ i: Int) -> String { a.indices.contains(i) ? (a[i] as? String ?? "") : "" }
        func num(_ i: Int) -> Double { a.indices.contains(i) ? ((a[i] as? NSNumber)?.doubleValue ?? 0) : 0 }
        func int(_ i: Int) -> Int { let v = num(i); return v.isFinite ? Int(max(-1_000_000, min(1_000_000, v))) : 0 }
        func flag(_ i: Int) -> Bool { a.indices.contains(i) ? ((a[i] as? NSNumber)?.boolValue ?? false) : false }
        switch c {
        case "setQueue": player.setQueue(str(0), int(1), num(2), flag(3))
        case "insert": player.insert(int(0), str(1))
        case "remove": player.remove(int(0))
        case "move": player.move(int(0), int(1))
        case "jump": player.jump(int(0))
        case "play": player.play()
        case "pause": player.pause()
        case "seek": player.seek(num(0))
        case "next": player.next()
        case "prev": player.prev()
        case "setVolume": player.setVolume(num(0))
        case "setSpeed": player.setSpeed(num(0))
        case "setRepeat": player.setRepeat(str(0))
        case "resync": player.announce()
        case "setPlayOptions": player.setOptions(str(0))
        case "setPlayPref":
            Store.setPlayPref(str(0), flag(1))
            setState("prefs", Store.playPrefs)
        case "setLang":
            Store.lang = str(0)
            setState("lang", Store.lang)
        case "openOutput":
            // the system's own output picker (AirPlay, Bluetooth, car)
            (routePicker.subviews.first { $0 is UIButton } as? UIButton)?.sendActions(for: .touchUpInside)
        case "updateApp":
            // a sideloaded app can't replace itself: the new file is on the download page (AltStore / SideStore update by themselves)
            web.evaluateJavaScript("window.musikAppUpdate && window.musikAppUpdate('ios', 0)")
            if let u = URL(string: "https://musik.labtoso.de/#download") { UIApplication.shared.open(u) }
        case "share":
            let title = str(0), link = str(1)
            var items: [Any] = []
            if let u = URL(string: link), ["http", "https"].contains(u.scheme ?? "") { items.append(u) } else if !link.isEmpty { items.append(link) }
            if !title.isEmpty && items.isEmpty { items.append(title) }
            share(items)
        case "shareImage":
            if let d = Data(base64Encoded: str(0).components(separatedBy: ",").last ?? ""), let img = UIImage(data: d) { share([img]) }
        case "copy": UIPasteboard.general.string = str(0)
        case "openExternal": if let u = URL(string: str(0)) { openOutside(u) }
        case "keepAwake": UIApplication.shared.isIdleTimerDisabled = flag(0)
        case "setBars":
            if let col = Theme.color(str(0)) {
                statusStyle = Theme.isLight(col) ? .darkContent : .lightContent
                setNeedsStatusBarAppearanceUpdate()
            }
        case "setNavBar":
            if let col = Theme.color(str(0)) { view.backgroundColor = col }
        case "changeServer": showConnect("")
        case "connect": connect(str(0))
        case "setRemote": setRemote(str(0))
        case "goOnline":
            lastOpen = nil
            openBest()
        default: break
        }
    }

    private func share(_ items: [Any]) {
        guard !items.isEmpty else { return }
        let vc = UIActivityViewController(activityItems: items, applicationActivities: nil)
        // iPad: the sheet hangs off the middle of the screen
        vc.popoverPresentationController?.sourceView = view
        vc.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        vc.popoverPresentationController?.permittedArrowDirections = []
        present(vc, animated: true)
    }

    private func connect(_ input: String) {
        guard let origin = Store.normalize(input) else { return connectResult("offline") }
        selection += 1
        let gen = selection
        Self.probe(origin) { [weak self] st, rem in
            guard let self, gen == self.selection else { return }
            guard st == "ok", let u = URL(string: origin + "/") else { return self.connectResult(st) }
            // server and address for on the go change together, and only after a working connection
            let changed = origin != Store.server
            Store.server = origin
            if let rem, rem != origin { Store.remote = rem } else if changed || rem == origin { Store.remote = nil }
            self.selection += 1
            self.load(u)
        }
    }

    private func connectResult(_ st: String) {
        let s = st.replacingOccurrences(of: "'", with: "")
        web.evaluateJavaScript("window.onConnectResult && window.onConnectResult('\(s)')")
    }

    private func setRemote(_ url: String) {
        guard let server = Store.server else { return }
        Self.probe(server) { st, rem in
            // taken from the server, which has just saved and checked it, and only while it is still the chosen one
            guard st == "ok", Store.server == server else { return }
            if let rem, rem != server { Store.remote = rem } else if url.trimmingCharacters(in: .whitespaces).isEmpty { Store.remote = nil }
        }
    }
}

/// The message handler without a retain cycle (the web view's controller holds its handlers strongly).
private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ t: WKScriptMessageHandler) { target = t }
    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(ucc, didReceive: message)
    }
}
