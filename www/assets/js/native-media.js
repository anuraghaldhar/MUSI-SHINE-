/* Android app only: gives the WebView a real media notification (MusiShine icon, album art, play/pause/next/prev).
   In a normal browser this file does nothing. */
(function () {
  var C = window.Capacitor;
  if (!C || !C.isNativePlatform || !C.isNativePlatform()) return;
  var MS = (C.Plugins && C.Plugins.MediaSession) || (C.registerPlugin && C.registerPlugin('MediaSession'));
  if (!MS) return;
  var ok = function () {}, meta = null, state = 'none', lastPos = 0;
  if (!window.MediaMetadata) window.MediaMetadata = function (d) { for (var k in d) this[k] = d[k]; };
  var ses = {
    get metadata() { return meta; },
    set metadata(m) {
      meta = m;
      if (m) MS.setMetadata({ title: m.title || '', artist: m.artist || '', album: m.album || '', artwork: m.artwork || [] }).catch(ok);
    },
    get playbackState() { return state; },
    set playbackState(s) { state = s; MS.setPlaybackState({ playbackState: s }).catch(ok); },
    setActionHandler: function (a, fn) { MS.setActionHandler({ action: a }, fn).catch(ok); },
    setPositionState: function (p) { if (p) MS.setPositionState(p).catch(ok); }
  };
  try { Object.defineProperty(navigator, 'mediaSession', { value: ses, configurable: true }); } catch (e) { return; }

  // keep notification in sync with the <audio> element
  document.addEventListener('play', function () { ses.playbackState = 'playing'; }, true);
  document.addEventListener('pause', function () { ses.playbackState = 'paused'; }, true);
  document.addEventListener('timeupdate', function (e) {
    var a = e.target, now = Date.now();
    if (!a || !isFinite(a.duration) || now - lastPos < 1000) return;
    lastPos = now;
    ses.setPositionState({ duration: a.duration, position: a.currentTime, playbackRate: a.playbackRate || 1 });
  }, true);

  // Android 13+: ask once so the notification can show
  try {
    var LN = C.Plugins && C.Plugins.LocalNotifications;
    if (LN && LN.requestPermissions) LN.requestPermissions().catch(ok);
  } catch (e) {}
})();
