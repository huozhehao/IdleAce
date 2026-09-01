// 鉴权守卫：所有受保护页面在第一个 script 之前 include 一次
(function () {
  if (window._auth_guard_done) return;
  window._auth_guard_done = true;
  if (!window.electronAPI || !window.electronAPI.auth) return;
  window.electronAPI.auth.checkSession().then(function (r) {
    if (!r || !r.valid) {
      location.href = './login.html';
      return;
    }
    var u = r.user || {};
    var el = document.getElementById('header-username');
    if (el) el.textContent = u.displayName || u.username || '';
    var btn = document.getElementById('btn-logout');
    if (btn) {
      btn.onclick = function () {
        window.electronAPI.auth.logout().then(function () {
          location.href = './login.html';
        });
      };
    }
  }).catch(function () {
    location.href = './login.html';
  });
})();
