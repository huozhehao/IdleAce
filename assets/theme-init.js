// 主题初始化 + 跨页面同步
(function () {
  var INITIAL = true;
  var TRANSITION_MS = 400;

  function applyTheme(theme, animate) {
    var html = document.documentElement;
    if (animate) {
      html.classList.remove('theme-transitioning');
      void html.offsetWidth;
      html.classList.add('theme-transitioning');
    }
    html.setAttribute('data-theme', theme);
    try { localStorage.setItem('app-theme', theme); } catch (_) {}
    if (animate) {
      setTimeout(function () {
        html.classList.remove('theme-transitioning');
      }, TRANSITION_MS);
    }
  }

  if (window.electronAPI && window.electronAPI.theme) {
    window.electronAPI.theme.get().then(function (res) {
      applyTheme(res && res.theme ? res.theme : 'dark', false);
    }).catch(function () { applyTheme('dark', false); });
    window.electronAPI.theme.onChanged(function (theme) {
      // 首次 IPC 推送可能与 get() 重复值，不触发动画；后续手动切换才动画
      applyTheme(theme, !INITIAL);
      INITIAL = false;
    });
  }
})();
