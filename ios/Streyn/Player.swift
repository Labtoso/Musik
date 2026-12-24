import AVFoundation
import MediaPlayer
import UIKit

/// One song of the page's queue (the same fields the Android player gets).
struct Track {
    let id: Any
    let url: URL?
    let title: String
    let artist: String
    let album: String
    let artwork: URL?
    let pod: Bool
    let duration: Double

    init(_ o: [String: Any], at i: Int) {
        id = o["id"] ?? i
        url = (o["url"] as? String).flatMap { $0.isEmpty ? nil : Player.playable(URL(string: $0)) }
        title = o["title"] as? String ?? ""
        artist = o["artist"] as? String ?? ""
        album = o["album"] as? String ?? ""
        artwork = (o["artwork"] as? String).flatMap { $0.isEmpty ? nil : URL(string: $0) }
        pod = o["pod"] as? Bool ?? false
        duration = (o["duration"] as? NSNumber)?.doubleValue ?? 0
    }
}

/// The background player: plays the page's queue natively, so the music goes on with the screen off and in
/// other apps, with the lock screen and Control Center buttons. The page steers it through the same calls as
/// the Android player (setQueue, insert, play, …) and hears back through window.__musikNative.
final class Player: NSObject {
    static let shared = Player()

    /// Hands an event to the page.
    var emit: (([String: Any]) -> Void)?

    private(set) var items: [Track] = []
    private(set) var index = -1
    private var playWhenReady = false
    private var repeatMode = "off"
    private var volume: Float = Store.volume
    private var speed: Float = 1
    private var crossfade: Double = 0

    /// The song that plays.
    private var cur = AVPlayer()
    /// The next song, loaded ahead (paused) so it starts without a gap, or fading in.
    private var spare: AVPlayer?
    private var spareIndex = -1
    /// The song that fades out during a crossfade.
    private var tail: AVPlayer?
    private var fadeStart: CFTimeInterval = 0
    private var fadeLen: Double = 0
    private var fadeTimer: Timer?

    private var statusObs: NSKeyValueObservation?
    private var itemObs: NSKeyValueObservation?
    private var tickTimer: Timer?
    private var lastPlaying = false
    private var lastBuffering = false
    /// One more try for a song that failed (a dropped connection), then it is skipped.
    private var retried = false
    private var failGen = 0
    /// The item a failure was already handled for (KVO and the notification both report it).
    private weak var failedItem: AVPlayerItem?
    private var ended = false
    private var spotSaved: CFTimeInterval = 0
    /// Interruption (call, other app) while playing: carries on afterwards if the setting allows.
    private var interrupted = false
    /// Headphones or Bluetooth went away while playing (for "resume when connected").
    private var unpluggedAt: Date?
    private var artCache: (URL, MPMediaItemArtwork)?
    private var artTask: URLSessionDataTask?

    private override init() {
        super.init()
        setOptions(Store.playOptions)
        bind(cur)
        let nc = NotificationCenter.default
        // AVFoundation may post these on any thread: the player only ever changes on the main thread
        _ = nc.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: nil, queue: .main) { [weak self] n in self?.itemEnded(n) }
        _ = nc.addObserver(forName: .AVPlayerItemFailedToPlayToEndTime, object: nil, queue: .main) { [weak self] n in self?.itemFailed(n) }
        nc.addObserver(self, selector: #selector(interruption(_:)), name: AVAudioSession.interruptionNotification, object: nil)
        nc.addObserver(self, selector: #selector(routeChanged(_:)), name: AVAudioSession.routeChangeNotification, object: nil)
        remoteCommands()
        tickTimer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in self?.tick() }
    }

    /// YouTube's best quality can be a format iOS does not play (Opus/WebM): those ask for the m4a instead.
    static func playable(_ u: URL?) -> URL? {
        guard let u, var c = URLComponents(url: u, resolvingAgainstBaseURL: false),
              c.path.contains("/api/ytaudio/") || c.path.hasSuffix("/api/ytsong") else { return u }
        c.queryItems = c.queryItems?.map { q in
            q.name == "q" && (q.value == "high" || q.value == "veryhigh") ? URLQueryItem(name: "q", value: "auto") : q
        }
        return c.url ?? u
    }

    // MARK: - commands from the page

    func setQueue(_ json: String, _ i: Int, _ posMs: Double, _ autoplay: Bool) {
        guard let list = parse(json) else { return }
        items = list
        if list.isEmpty {
            stopAll()
            index = -1
            playWhenReady = false
            nowPlaying()
            return
        }
        load(min(max(0, i), max(0, list.count - 1)), at: posMs / 1000, play: autoplay)
        sendIndex("user")
    }

    func insert(_ at: Int, _ json: String) {
        guard let list = parse(json), !list.isEmpty else { return }
        let a = min(max(0, at), items.count)
        items.insert(contentsOf: list, at: a)
        if a <= index { index += list.count }
        // songs added further down (autoplay) keep the song loaded ahead
        if a <= index + 1 { dropSpare() } else if spareIndex >= a { spareIndex += list.count }
    }

    func remove(_ i: Int) {
        guard items.indices.contains(i) else { return }
        items.remove(at: i)
        dropSpare()
        if i < index {
            index -= 1
        } else if i == index {
            if index < items.count {
                load(index, at: 0, play: playWhenReady)
                sendIndex("user")
            } else {
                // the last song went away: the player stops at the end of the list
                index = items.count - 1
                stopAll()
                ended = true
                playWhenReady = false
                sendIndex("end")
                lastPlaying = false
                emit?(["type": "playing", "playing": false])
            }
        }
    }

    func move(_ from: Int, _ to: Int) {
        guard from != to, items.indices.contains(from), items.indices.contains(to) else { return }
        let t = items.remove(at: from)
        items.insert(t, at: to)
        if index == from { index = to }
        else if from < index && to >= index { index -= 1 }
        else if from > index && to <= index { index += 1 }
        dropSpare()
    }

    func jump(_ i: Int) {
        guard items.indices.contains(i) else { return }
        load(i, at: 0, play: true)
        sendIndex("user")
    }

    func play() {
        guard !items.isEmpty else { return }
        if ended || cur.currentItem == nil || cur.currentItem?.status == .failed {
            // at the end of the list: from the start again, like the Android player
            load(ended ? 0 : max(0, index), at: 0, play: true)
            sendIndex("user")
            return
        }
        playWhenReady = true
        activate()
        cur.play()
        tail?.play()
        nowPlaying()
    }

    func pause() {
        playWhenReady = false
        // a crossfade in progress ends here: the new song stays, at full volume once it plays again
        endFade()
        cur.pause()
        saveSpot(force: true)
        nowPlaying()
    }

    func seek(_ ms: Double) {
        endFade()
        let t = CMTime(seconds: max(0, ms / 1000), preferredTimescale: 1000)
        cur.seek(to: t, toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in
            DispatchQueue.main.async {
                self?.sendTime()
                self?.nowPlaying()
            }
        }
    }

    func next() {
        if index + 1 < items.count { go(index + 1) }
        else if repeatMode == "all" && !items.isEmpty { go(0) }
    }

    func prev() {
        if index > 0 { go(index - 1) } else { seek(0) }
    }

    func setVolume(_ v: Double) {
        volume = Float(min(1, max(0, v)))
        Store.volume = volume
        if fadeTimer == nil { cur.volume = volume }
    }

    func setSpeed(_ v: Double) {
        speed = Float(min(3, max(0.5, v)))
        cur.defaultRate = speed
        if cur.rate > 0 { cur.rate = speed }
    }

    func setRepeat(_ mode: String) {
        repeatMode = ["one", "all"].contains(mode) ? mode : "off"
        if repeatMode == "one" { dropSpare() }
    }

    func setOptions(_ json: String) {
        Store.playOptions = json
        let o = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] ?? [:]
        crossfade = (o["crossfade"] as? NSNumber)?.doubleValue ?? 0
        if crossfade <= 0 { endFade() }
    }

    /// Back in the foreground: where the song stands now (time events wait while the app is in the background).
    func refresh() {
        guard items.indices.contains(index) else { return }
        emit?(["type": "playing", "playing": cur.timeControlStatus == .playing])
        sendTime()
    }

    /// The page (re)loaded: what the player holds, then "ready".
    func announce() {
        if !items.isEmpty {
            emit?(["type": "index", "index": index, "reason": "restore", "count": items.count])
            emit?(["type": "playing", "playing": cur.timeControlStatus == .playing])
            sendTime()
        }
        emit?(["type": "ready", "count": items.count])
    }

    // MARK: - playing

    private func parse(_ json: String) -> [Track]? {
        guard let arr = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [Any] else {
            emit?(["type": "error", "message": "BAD_QUEUE"])
            return nil
        }
        // every entry is kept, so the indices stay those of the page's queue
        return arr.enumerated().map { Track($0.element as? [String: Any] ?? [:], at: $0.offset) }
    }

    private func makeItem(_ t: Track) -> AVPlayerItem? {
        guard let u = t.url else { return nil }
        let item = AVPlayerItem(asset: AVURLAsset(url: u))
        item.audioTimePitchAlgorithm = .timeDomain
        // a few seconds ahead is enough for music; saves data on the go
        item.preferredForwardBufferDuration = 30
        return item
    }

    private func load(_ i: Int, at: Double, play: Bool) {
        endFade()
        ended = false
        retried = false
        failGen += 1
        index = i
        playWhenReady = play
        let t = items[i]
        // the song loaded ahead is the one wanted: it starts at once
        if let s = spare, spareIndex == i, at == 0, s.currentItem != nil {
            swapToSpare(s)
        } else {
            dropSpare()
            cur.replaceCurrentItem(with: makeItem(t))
            if at > 0 { cur.seek(to: CMTime(seconds: at, preferredTimescale: 1000), toleranceBefore: .zero, toleranceAfter: .zero) }
        }
        cur.volume = volume
        cur.defaultRate = speed
        bindItem()
        if t.url == nil { fail() }
        if play {
            activate()
            cur.play()
        } else {
            cur.pause()
        }
        nowPlaying()
        saveSpot(force: true)
    }

    private func go(_ i: Int) {
        load(i, at: 0, play: playWhenReady)
        sendIndex("user")
    }

    private func swapToSpare(_ s: AVPlayer) {
        let old = cur
        cur = s
        spare = nil
        spareIndex = -1
        old.pause()
        old.replaceCurrentItem(with: nil)
        bind(cur)
    }

    private func stopAll() {
        endFade()
        dropSpare()
        cur.pause()
        cur.replaceCurrentItem(with: nil)
    }

    private func dropSpare() {
        spare?.pause()
        spare?.replaceCurrentItem(with: nil)
        spare = nil
        spareIndex = -1
    }

    private func activate() {
        try? AVAudioSession.sharedInstance().setActive(true)
    }

    private func nextIndex() -> Int? {
        if repeatMode == "one" { return nil }
        if index + 1 < items.count { return index + 1 }
        return repeatMode == "all" && !items.isEmpty ? 0 : nil
    }

    /// Loads the next song ahead, paused and silent, so it can start without a gap (or fade in).
    private func prepareSpare(_ n: Int) {
        guard spareIndex != n, let item = makeItem(items[n]) else { return }
        dropSpare()
        let p = AVPlayer(playerItem: item)
        p.volume = 0
        p.defaultRate = speed
        p.pause()
        spare = p
        spareIndex = n
    }

    private func itemEnded(_ n: Notification) {
        guard let item = n.object as? AVPlayerItem else { return }
        if let t = tail, item === t.currentItem {
            // the old song ended before the fade did: the new one keeps rising to full volume
            t.pause()
            t.replaceCurrentItem(with: nil)
            tail = nil
            return
        }
        guard item === cur.currentItem else { return }
        if repeatMode == "one" {
            cur.seek(to: .zero) { [weak self] _ in
                DispatchQueue.main.async {
                    guard let self else { return }
                    self.cur.play()
                    self.sendIndex("repeat")
                }
            }
            return
        }
        if let n = nextIndex() {
            prepareSpare(n)
            load(n, at: 0, play: true)
            sendIndex("ended")
        } else {
            ended = true
            playWhenReady = false
            sendIndex("end")
            lastPlaying = false
            emit?(["type": "playing", "playing": false])
            nowPlaying()
        }
    }

    private func itemFailed(_ n: Notification) {
        guard let item = n.object as? AVPlayerItem, item === cur.currentItem else { return }
        fail()
    }

    /// The song can't be played: one more try (a dropped connection), then the next song.
    private func fail() {
        if let item = cur.currentItem {
            if item === failedItem { return }
            failedItem = item
        }
        let gen = failGen
        let t = items.indices.contains(index) ? items[index] : nil
        if !retried, let t, t.url != nil {
            retried = true
            let pos = cur.currentTime().seconds
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in
                guard let self, gen == self.failGen else { return }
                // the new try counts on its own: a skip planned for the old item no longer applies
                self.failGen += 1
                self.cur.replaceCurrentItem(with: self.makeItem(t))
                if pos.isFinite && pos > 1 { self.cur.seek(to: CMTime(seconds: pos, preferredTimescale: 1000)) }
                self.bindItem()
                if self.playWhenReady { self.cur.play() }
            }
            return
        }
        emit?(["type": "error", "message": "ERROR_CODE_IO_UNSPECIFIED"])
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in
            guard let self, gen == self.failGen else { return }
            let n = self.nextIndex() ?? (self.index + 1 < self.items.count ? self.index + 1 : nil)
            if let n, n != self.index {
                self.load(n, at: 0, play: self.playWhenReady)
                self.sendIndex("user")
            }
        }
    }

    // MARK: - crossfade

    private func startFade(into n: Int, over secs: Double) {
        prepareSpare(n)
        guard let s = spare else { return }
        let old = cur
        tail = old
        cur = s
        spare = nil
        spareIndex = -1
        index = n
        retried = false
        failGen += 1
        cur.volume = 0
        cur.defaultRate = speed
        bind(cur)
        bindItem()
        cur.play()
        fadeStart = CACurrentMediaTime()
        fadeLen = max(0.5, secs)
        fadeTimer?.invalidate()
        fadeTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { [weak self] _ in self?.fadeStep() }
        // the song ran into the next one: for the page it ended
        sendIndex("ended")
        nowPlaying()
    }

    private func fadeStep() {
        let k = Float(min(1, (CACurrentMediaTime() - fadeStart) / fadeLen))
        // equal power: no dip in the middle
        cur.volume = volume * sin(k * .pi / 2)
        tail?.volume = volume * cos(k * .pi / 2)
        if k >= 1 { endFade() }
    }

    private func endFade() {
        fadeTimer?.invalidate()
        fadeTimer = nil
        if let t = tail {
            t.pause()
            t.replaceCurrentItem(with: nil)
            tail = nil
        }
        cur.volume = volume
    }

    // MARK: - state to the page

    private func bind(_ p: AVPlayer) {
        statusObs = p.observe(\.timeControlStatus, options: [.new]) { [weak self] _, _ in
            DispatchQueue.main.async { self?.stateChanged() }
        }
        stateChanged()
    }

    private func bindItem() {
        itemObs = cur.currentItem?.observe(\.status, options: [.initial, .new]) { [weak self] item, _ in
            DispatchQueue.main.async {
                guard let self, item === self.cur.currentItem else { return }
                if item.status == .failed { self.fail() }
                if item.status == .readyToPlay { self.sendTime(); self.nowPlaying() }
            }
        }
    }

    private func stateChanged() {
        let st = cur.timeControlStatus
        let playing = st == .playing
        let buffering = st == .waitingToPlayAtSpecifiedRate
        if playing != lastPlaying {
            lastPlaying = playing
            emit?(["type": "playing", "playing": playing])
            nowPlaying()
        }
        if buffering != lastBuffering {
            lastBuffering = buffering
            emit?(["type": "buffering", "buffering": buffering])
        }
    }

    private func sendIndex(_ reason: String) {
        emit?(["type": "index", "index": index, "reason": reason])
        sendTime()
    }

    private func duration() -> Double {
        if let d = cur.currentItem?.duration.seconds, d.isFinite, d > 0 { return d }
        return items.indices.contains(index) ? items[index].duration : 0
    }

    private func sendTime() {
        let p = cur.currentTime().seconds
        emit?(["type": "time", "position": p.isFinite ? max(0, p) : 0, "duration": duration()])
    }

    private func tick() {
        guard cur.currentItem != nil, items.indices.contains(index) else { return }
        if cur.timeControlStatus == .playing { sendTime() }
        saveSpot(force: false)
        guard playWhenReady, fadeTimer == nil, let n = nextIndex() else { return }
        let d = duration()
        let p = cur.currentTime().seconds
        guard d > 0, p.isFinite else { return }
        let left = d - p
        // the next song is loaded a little ahead, for a start without a gap
        if left < max(20, crossfade + 12) { prepareSpare(n) }
        let fades = crossfade > 0 && !items[index].pod && !items[n].pod && n != index
        if fades, left <= crossfade, left > 0.6, let s = spare, spareIndex == n, s.currentItem?.status == .readyToPlay {
            startFade(into: n, over: left)
        }
    }

    private func saveSpot(force: Bool) {
        let now = CACurrentMediaTime()
        guard force || now - spotSaved > 3, items.indices.contains(index) else { return }
        spotSaved = now
        let p = cur.currentTime().seconds
        let o: [String: Any] = ["id": items[index].id, "i": index, "pos": Int((p.isFinite ? max(0, p) : 0) * 1000), "at": Int(Date().timeIntervalSince1970 * 1000)]
        if let d = try? JSONSerialization.data(withJSONObject: o), let s = String(data: d, encoding: .utf8) { Store.lastSpot = s }
    }

    // MARK: - lock screen, Control Center, headphones

    private func remoteCommands() {
        let c = MPRemoteCommandCenter.shared()
        _ = c.playCommand.addTarget { [weak self] _ in self?.play(); return .success }
        _ = c.pauseCommand.addTarget { [weak self] _ in self?.pause(); return .success }
        _ = c.togglePlayPauseCommand.addTarget { [weak self] _ in
            guard let self else { return .commandFailed }
            self.cur.timeControlStatus == .paused ? self.play() : self.pause()
            return .success
        }
        _ = c.nextTrackCommand.addTarget { [weak self] _ in self?.next(); return .success }
        _ = c.previousTrackCommand.addTarget { [weak self] _ in
            guard let self else { return .commandFailed }
            // like other players: back to the start first, the song before only in its first seconds
            if self.cur.currentTime().seconds > 3 { self.seek(0) } else { self.prev() }
            return .success
        }
        _ = c.changePlaybackPositionCommand.addTarget { [weak self] e in
            guard let self, let e = e as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            self.seek(e.positionTime * 1000)
            return .success
        }
    }

    private func nowPlaying() {
        let center = MPNowPlayingInfoCenter.default()
        guard items.indices.contains(index) else {
            center.nowPlayingInfo = nil
            return
        }
        let t = items[index]
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: t.title,
            MPMediaItemPropertyArtist: t.artist,
            MPMediaItemPropertyAlbumTitle: t.album,
            MPMediaItemPropertyPlaybackDuration: duration(),
            MPNowPlayingInfoPropertyElapsedPlaybackTime: max(0, cur.currentTime().seconds.isFinite ? cur.currentTime().seconds : 0),
            MPNowPlayingInfoPropertyPlaybackRate: cur.timeControlStatus == .playing ? Double(speed) : 0.0,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: Double(speed),
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
        ]
        if let a = t.artwork {
            if let c = artCache, c.0 == a {
                info[MPMediaItemPropertyArtwork] = c.1
            } else {
                loadArt(a)
            }
        }
        center.nowPlayingInfo = info
    }

    private func loadArt(_ u: URL) {
        if artTask?.originalRequest?.url == u { return }
        artTask?.cancel()
        artTask = URLSession.shared.dataTask(with: u) { [weak self] data, _, _ in
            guard let data, let img = UIImage(data: data) else { return }
            let art = MPMediaItemArtwork(boundsSize: img.size) { _ in img }
            DispatchQueue.main.async {
                guard let self else { return }
                self.artCache = (u, art)
                self.nowPlaying()
            }
        }
        artTask?.resume()
    }

    @objc private func interruption(_ n: Notification) {
        guard let raw = n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt, let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
        DispatchQueue.main.async {
            if type == .began {
                self.interrupted = self.playWhenReady
                return
            }
            let opts = (n.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt).map { AVAudioSession.InterruptionOptions(rawValue: $0) } ?? []
            if self.interrupted && opts.contains(.shouldResume) && Store.playPref("keepWithApps") {
                self.play()
            } else if self.interrupted {
                self.playWhenReady = false
            }
            self.interrupted = false
        }
    }

    @objc private func routeChanged(_ n: Notification) {
        guard let raw = n.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt, let reason = AVAudioSession.RouteChangeReason(rawValue: raw) else { return }
        DispatchQueue.main.async {
            switch reason {
            case .oldDeviceUnavailable:
                // iOS pauses by itself when headphones go away
                guard self.playWhenReady else { break }
                if Store.playPref("pauseOnDisconnect") {
                    self.playWhenReady = false
                    self.unpluggedAt = Date()
                    self.cur.pause()
                    self.tail?.pause()
                    self.nowPlaying()
                } else {
                    self.cur.play()
                    self.tail?.play()
                }
            case .newDeviceAvailable:
                if let at = self.unpluggedAt, Date().timeIntervalSince(at) < 600, !self.playWhenReady, Store.playPref("resumeOnConnect") {
                    self.play()
                }
                self.unpluggedAt = nil
            default:
                break
            }
            NotificationCenter.default.post(name: Player.devicesChanged, object: nil)
        }
    }

    static let devicesChanged = Notification.Name("StreynDevicesChanged")

    /// Where the sound goes right now, in the form the page knows from Android.
    static func devices() -> [[String: Any]] {
        AVAudioSession.sharedInstance().currentRoute.outputs.enumerated().map { (i, o) -> [String: Any] in
            let kind: String
            switch o.portType {
            case .builtInSpeaker, .builtInReceiver: kind = "phone"
            case .bluetoothA2DP, .bluetoothLE, .bluetoothHFP: kind = "bluetooth"
            case .headphones: kind = "wired"
            case .usbAudio: kind = "usb"
            case .HDMI: kind = "hdmi"
            default: kind = "out"
            }
            return ["id": i, "kind": kind, "name": kind == "phone" ? "" : o.portName, "active": true]
        }
    }

    /// Rough time from the player to the ear (Bluetooth lags), so the visualizer can wait for it.
    static func latency() -> Int {
        let outs = AVAudioSession.sharedInstance().currentRoute.outputs
        let bt = outs.contains { $0.portType == AVAudioSession.Port.bluetoothA2DP || $0.portType == AVAudioSession.Port.bluetoothLE }
        return bt ? 220 : 0
    }
}
