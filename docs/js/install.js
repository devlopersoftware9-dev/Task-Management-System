// "Install app" button: Android/desktop Chrome & Edge use the browser prompt; iPhone shows the Share -> Add to Home Screen steps.
(function () {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let deferred = null;
  const buttons = () => document.querySelectorAll('.install-btn');
  const show = on => buttons().forEach(b => b.classList.toggle('d-none', !on));
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; show(true); });
  window.addEventListener('appinstalled', () => { deferred = null; show(false); });
  document.addEventListener('DOMContentLoaded', () => {
    if (!standalone && ios) show(true);
    buttons().forEach(b => b.addEventListener('click', async () => {
      if (deferred) { deferred.prompt(); await deferred.userChoice; deferred = null; show(false); return; }
      document.getElementById('installHelp').classList.remove('d-none');
    }));
    const close = document.getElementById('installHelpClose');
    if (close) close.onclick = () => document.getElementById('installHelp').classList.add('d-none');
  });
})();
