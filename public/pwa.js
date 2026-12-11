/* MD AI: registers the service worker and powers an optional Install button.
   Add <button id="install-md-ai" hidden>Install MD AI</button> anywhere (e.g. Settings). */
(function () {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js', { scope: '/' })
        .catch(function (e) { console.warn('MD AI: service worker not registered', e); });
    });
  }
  var deferred = null;
  function button() { return document.getElementById('install-md-ai'); }
  function show() { var b = button(); if (b && deferred) b.hidden = false; }
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); deferred = e; show(); });
  document.addEventListener('DOMContentLoaded', show);
  document.addEventListener('click', function (ev) {
    var b = ev.target.closest && ev.target.closest('#install-md-ai');
    if (!b || !deferred) return;
    deferred.prompt();
    deferred.userChoice.then(function () { deferred = null; b.hidden = true; });
  });
  window.addEventListener('appinstalled', function () { deferred = null; var b = button(); if (b) b.hidden = true; });
})();