import Foundation

/// The page talks to the app through window.MusikAndroid, the same calls the Android app offers, so the web app
/// needs nothing of its own for the iPhone. Calls without an answer go to the app as messages; the few that
/// answer at once (language, version, last position, …) read a copy the app hands over with every page load
/// and keeps up to date (window.__streynState).
enum Bridge {
    static func script(state: [String: Any]) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: state)) ?? Data("{}".utf8)
        let json = String(data: data, encoding: .utf8) ?? "{}"
        return "(function () { var S = \(json);\n" + body + "\n})();"
    }

    private static let body = #"""
    if (window.MusikAndroid) return;
    function post(c, a) {
      try { window.webkit.messageHandlers.streyn.postMessage({ c: c, a: a || [] }); } catch (e) {}
    }
    var A = {
      isIOS: true,
      model: function () { return S.model || 'iPhone'; },
      // the player
      setQueue: function (json, index, posMs, autoplay) { post('setQueue', [String(json), index | 0, Number(posMs) || 0, !!autoplay]); },
      insert: function (at, json) { post('insert', [at | 0, String(json)]); },
      remove: function (i) { post('remove', [i | 0]); },
      move: function (from, to) { post('move', [from | 0, to | 0]); },
      jump: function (i) { post('jump', [i | 0]); },
      play: function () { post('play'); },
      pause: function () { post('pause'); },
      seek: function (ms) { post('seek', [Number(ms) || 0]); },
      next: function () { post('next'); },
      prev: function () { post('prev'); },
      setVolume: function (v) { post('setVolume', [Number(v)]); },
      setSpeed: function (v) { post('setSpeed', [Number(v) || 1]); },
      setRepeat: function (m) { post('setRepeat', [String(m)]); },
      resync: function () { post('resync'); },
      setPlayOptions: function (json) { post('setPlayOptions', [String(json)]); },
      lastSpot: function () { return S.lastSpot || ''; },
      outLatency: function () { return S.latency | 0; },
      // sound output: where it plays now, and the system's AirPlay / Bluetooth picker
      audioDevices: function () { return JSON.stringify(S.devices || []); },
      openOutput: function () { post('openOutput'); },
      getPlayPref: function (k) {
        var p = S.prefs || {};
        return k in p ? !!p[k] : k === 'pauseOnDisconnect' || k === 'keepWithApps';
      },
      setPlayPref: function (k, on) { (S.prefs = S.prefs || {})[k] = !!on; post('setPlayPref', [String(k), !!on]); },
      // the app around the page
      getLang: function () { return S.lang || ''; },
      setLang: function (l) { if (l === 'de' || l === 'en') { S.lang = l; post('setLang', [l]); } },
      appVersion: function () { return S.version || ''; },
      updateApp: function () { post('updateApp'); },
      share: function (title, url) { post('share', [String(title || ''), String(url || '')]); },
      shareImage: function (b64, title) { post('shareImage', [String(b64 || ''), String(title || '')]); },
      copy: function (t) { post('copy', [String(t)]); },
      openExternal: function (u) { post('openExternal', [String(u)]); },
      keepAwake: function (on) { post('keepAwake', [!!on]); },
      setBars: function (c) { post('setBars', [String(c)]); },
      setNavBar: function (c) { post('setNavBar', [String(c)]); },
      // the server
      canOffline: function () { return false; },
      getServer: function () { return S.server || ''; },
      changeServer: function () { post('changeServer'); },
      connect: function (input) { post('connect', [String(input || '')]); },
      setRemote: function (u) { post('setRemote', [String(u || '')]); },
      goOnline: function () { post('goOnline'); }
    };
    window.MusikAndroid = A;
    window.__streynState = function (k, v) { S[k] = v; };
    """#
}
