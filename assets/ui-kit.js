/**
 * UI Kit：toast / confirm / modal / loading
 * 全部以 window.ukXxx 暴露，原生 alert/confirm 应改用这些。
 */
(function () {
  window.$ = function (id) { return document.getElementById(id); };

  function ensureContainer() {
    var c = document.getElementById('uk-toast-container');
    if (!c) {
      c = document.createElement('div');
      c.id = 'uk-toast-container';
      c.className = 'uk-toast-container';
      document.body.appendChild(c);
    }
    return c;
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  window.escapeHtml = escapeHtml;

  var ICONS = { info: 'ℹ️', success: '✅', warn: '⚠️', error: '❌' };

  /**
   * 弹一条 toast。
   * @param {string} message
   * @param {'info'|'success'|'warn'|'error'} [type='info']
   * @param {number} [timeoutMs=4000]
   */
  window.ukToast = function (message, type, timeoutMs) {
    var t = type && ICONS[type] ? type : 'info';
    var ms = Number.isFinite(timeoutMs) ? timeoutMs : 4000;
    var c = ensureContainer();
    var el = document.createElement('div');
    el.className = 'uk-toast ' + t;
    el.innerHTML = '<span class="uk-toast-icon">' + ICONS[t] + '</span>'
      + '<span class="uk-toast-msg">' + escapeHtml(message) + '</span>';
    c.appendChild(el);
    setTimeout(function () {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, ms);
  };

  /**
   * 异步确认对话框，返回 Promise<boolean>
   * @param {object} opts {title, body, okText='确认', cancelText='取消', danger=false}
   */
  window.ukConfirm = function (opts) {
    var o = opts || {};
    return new Promise(function (resolve) {
      var overlay = document.createElement('div');
      overlay.className = 'uk-modal-overlay';
      overlay.innerHTML = ''
        + '<div class="uk-modal" role="dialog" aria-modal="true">'
        + '  <div class="uk-modal-title">' + escapeHtml(o.title || '请确认') + '</div>'
        + '  <div class="uk-modal-body">' + (o.body ? escapeHtml(o.body) : '此操作不可撤销。') + '</div>'
        + '  <div class="uk-modal-actions">'
        + '    <button class="btn btn-ghost" data-uk-action="cancel">' + escapeHtml(o.cancelText || '取消') + '</button>'
        + '    <button class="btn ' + (o.danger ? 'btn-danger' : '') + '" data-uk-action="ok">' + escapeHtml(o.okText || '确认') + '</button>'
        + '  </div>'
        + '</div>';
      document.body.appendChild(overlay);

      function close(ans) {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        document.removeEventListener('keydown', onKey);
        resolve(ans);
      }
      function onKey(e) {
        if (e.key === 'Escape') close(false);
        else if (e.key === 'Enter') close(true);
      }
      overlay.addEventListener('click', function (e) {
        if (e.target === overlay) close(false);
        var action = e.target.getAttribute && e.target.getAttribute('data-uk-action');
        if (action === 'ok') close(true);
        if (action === 'cancel') close(false);
      });
      document.addEventListener('keydown', onKey);

      var okBtn = overlay.querySelector('[data-uk-action="ok"]');
      if (okBtn) okBtn.focus();
    });
  };

  /**
   * 通用受控模态。
   * @param {object} opts {title, contentHtml, actionsHtml, onMount(rootEl)}
   * @returns {{close():void, root:HTMLElement}}
   */
  window.ukModal = function (opts) {
    var o = opts || {};
    var overlay = document.createElement('div');
    overlay.className = 'uk-modal-overlay';
    var modalStyle = o.width ? ' style="width:' + o.width + ';max-width:90vw"' : '';
    overlay.innerHTML = ''
      + '<div class="uk-modal"' + modalStyle + '>'
      + (o.title ? '<div class="uk-modal-title">' + escapeHtml(o.title) + '</div>' : '')
      + '<div class="uk-modal-content">' + (o.contentHtml || '') + '</div>'
      + '<div class="uk-modal-actions">' + (o.actionsHtml || '') + '</div>'
      + '</div>';
    document.body.appendChild(overlay);

    function close() {
      if (typeof o.onClose === 'function') o.onClose();
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      document.removeEventListener('keydown', onKey);
    }
    function onKey(e) { if (e.key === 'Escape') close(); }
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay && o.dismissible !== false) close();
    });
    document.addEventListener('keydown', onKey);

    var api = { close: close, root: overlay.querySelector('.uk-modal') };
    if (typeof o.onMount === 'function') o.onMount(api);
    return api;
  };

  /**
   * 简易非阻塞提示：当前用 toast 替代原生 alert，类型默认 warn。
   * 调用：ukAlert('xxx 失败') 等价于 ukToast('xxx 失败', 'error')
   */
  window.ukAlert = function (message, type) {
    window.ukToast(message, type || 'error', 5000);
  };
})();
