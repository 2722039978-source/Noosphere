(function () {
  var root = document.documentElement;
  root.classList.add('dark');
  root.classList.remove('light');
  root.dataset.theme = 'dark';
  try {
    var prefs = JSON.parse(localStorage.getItem('noosphere-experience-v1') || '{}');
    root.dataset.glass = ['rich', 'subtle', 'solid'].includes(prefs.glass) ? prefs.glass : 'rich';
    root.dataset.motion = ['full', 'simple', 'off'].includes(prefs.motion) ? prefs.motion : 'full';
  } catch (_) {}
})();
