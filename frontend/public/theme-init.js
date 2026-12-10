(function () {
  var root = document.documentElement, mode;
  try { mode = localStorage.getItem('noosphere-theme'); } catch (_) {}
  var dark = mode === 'dark' || (mode !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  root.classList.toggle('dark', dark);
  root.classList.toggle('light', !dark);
  try {
    var prefs = JSON.parse(localStorage.getItem('noosphere-experience-v1') || '{}');
    root.dataset.glass = ['rich','subtle','solid'].includes(prefs.glass) ? prefs.glass : 'rich';
    root.dataset.motion = ['full','simple','off'].includes(prefs.motion) ? prefs.motion : 'full';
  } catch (_) {}
})();
