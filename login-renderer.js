(function () {
  'use strict';

  var el = function (id) { return document.getElementById(id); };
  var loginForm = el('login-form');
  var registerForm = el('register-form');
  var forgotPwForm = el('forgot-pw-form');
  var fpStep2 = el('fp-step2');
  var fpSubmit = el('fp-submit');
  var fpBack = el('fp-back');
  var forgotPwLink = el('forgot-pw-link');
  var errorMsg = el('error-msg');
  var offlineNote = el('offline-note');
  var tabLogin = el('tab-login');
  var tabRegister = el('tab-register');
  var loginSubmit = el('login-submit');
  var regSubmit = el('reg-submit');
  var fpState = 'email'; // 'email' | 'code'

  function showError(msg) {
    errorMsg.textContent = msg;
    errorMsg.classList.add('visible');
  }

  function hideError() {
    errorMsg.textContent = '';
    errorMsg.classList.remove('visible');
  }

  function setLoading(btn, loading) {
    btn.disabled = loading;
    btn.textContent = loading ? '请稍候...' : (btn === loginSubmit ? '登 录' : '注 册');
  }

  // Tab switching
  tabLogin.addEventListener('click', function () {
    tabLogin.classList.add('active');
    tabRegister.classList.remove('active');
    loginForm.classList.remove('hidden');
    registerForm.classList.add('hidden');
    hideError();
  });

  tabRegister.addEventListener('click', function () {
    tabRegister.classList.add('active');
    tabLogin.classList.remove('active');
    registerForm.classList.remove('hidden');
    loginForm.classList.add('hidden');
    hideError();
  });

  function redirectToApp() {
    window.location.href = './app.html';
  }

  // Login
  loginForm.addEventListener('submit', function (e) {
    e.preventDefault();
    hideError();
    var username = el('login-username').value.trim();
    var password = el('login-password').value;
    if (!username) { showError('请输入用户名'); return; }
    if (!password) { showError('请输入密码'); return; }

    setLoading(loginSubmit, true);
    window.electronAPI.auth.login({ username: username, password: password })
      .then(function (result) {
        if (result.ok) { redirectToApp(); }
        else { showError(result.message || '登录失败'); }
      })
      .catch(function (err) {
        showError('无法连接服务器，请检查网络后重试');
        offlineNote.classList.add('visible');
      })
      .finally(function () { setLoading(loginSubmit, false); });
  });

  // Register
  registerForm.addEventListener('submit', function (e) {
    e.preventDefault();
    hideError();
    var username = el('reg-username').value.trim();
    var password = el('reg-password').value;
    var password2 = el('reg-password2').value;
    var email = el('reg-email').value.trim().toLowerCase();

    if (!username || username.length < 2) { showError('用户名至少2个字符'); return; }
    if (!password || password.length < 6) { showError('密码至少6位'); return; }
    if (password !== password2) { showError('两次密码输入不一致'); return; }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { showError('邮箱格式不正确'); return; }

    setLoading(regSubmit, true);
    window.electronAPI.auth.register({ username: username, password: password, email: email || undefined })
      .then(function (result) {
        if (result.ok) { redirectToApp(); }
        else { showError(result.message || '注册失败'); }
      })
      .catch(function (err) {
        showError('无法连接服务器，请检查网络后重试');
        offlineNote.classList.add('visible');
      })
      .finally(function () { setLoading(regSubmit, false); });
  });

  // ── Forgot Password ────────────────────────────────────────
  forgotPwLink.addEventListener('click', function (e) {
    e.preventDefault();
    loginForm.classList.add('hidden');
    registerForm.classList.add('hidden');
    forgotPwForm.classList.remove('hidden');
    tabLogin.classList.add('hidden');
    tabRegister.classList.add('hidden');
    hideError();
  });

  fpBack.addEventListener('click', function (e) {
    e.preventDefault();
    forgotPwForm.classList.add('hidden');
    fpStep2.classList.add('hidden');
    tabLogin.classList.remove('hidden');
    tabRegister.classList.remove('hidden');
    loginForm.classList.remove('hidden');
    fpState = 'email';
    el('fp-email').value = '';
    el('fp-code').value = '';
    el('fp-password').value = '';
    fpSubmit.textContent = '发送验证码';
    hideError();
  });

  forgotPwForm.addEventListener('submit', function (e) {
    e.preventDefault();
    hideError();
    var email = el('fp-email').value.trim();

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showError('请输入有效的邮箱地址'); return;
    }

    if (fpState === 'email') {
      setLoading(fpSubmit, true);
      window.electronAPI.auth.forgotPassword({ email: email })
        .then(function (result) {
          if (result.ok) {
            fpStep2.classList.remove('hidden');
            fpState = 'code';
            fpSubmit.textContent = '重置密码';
            showError('验证码已发送，请查收邮件');
          } else {
            showError(result.message || '发送失败');
          }
        })
        .catch(function () {
          showError('无法连接服务器，请检查网络后重试');
        })
        .finally(function () { setLoading(fpSubmit, false); });
    } else {
      var code = el('fp-code').value.trim();
      var newPassword = el('fp-password').value;
      if (!code || code.length !== 6) { showError('请输入6位验证码'); return; }
      if (!newPassword || newPassword.length < 6) { showError('新密码至少6位'); return; }

      setLoading(fpSubmit, true);
      window.electronAPI.auth.resetPassword({ email: email, code: code, newPassword: newPassword })
        .then(function (result) {
          if (result.ok) {
            showError('密码重置成功，正在跳转...');
            fpBack.click();
            redirectToApp();
          } else {
            showError(result.message || '重置失败');
          }
        })
        .catch(function () {
          showError('无法连接服务器，请检查网络后重试');
        })
        .finally(function () { setLoading(fpSubmit, false); });
    }
  });

  // Check if already logged in (from session restore)
  window.electronAPI.auth.checkSession()
    .then(function (result) {
      if (result && result.valid) { redirectToApp(); }
    })
    .catch(function () { /* not logged in, stay on login page */ });
})();
