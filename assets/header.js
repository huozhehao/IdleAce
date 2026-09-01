/**
 * 公共 Header 注入。
 * 用法：在 <body> 第一行写 <div data-app-header="spaced-review"></div>
 *      或调用 renderAppHeader('spaced-review') 显式注入。
 */
(function () {
  var NAV = [
    { key: 'course-manager',  label: '📚 课程管理' },
    { key: 'knowledge-graph', label: '🧠 知识图谱' },
    { key: 'ai-copilot',      label: '🤖 AI伴读' },
    { key: 'spaced-review',   label: '🧠 今日复习' },
    { key: 'exam-prep',       label: '📝 模考练兵场' },
  ];

  function buildHeaderHtml(activeKey) {
    var navHtml = NAV.map(function (n) {
      var cls = n.key === activeKey ? ' class="active"' : '';
      return '<button' + cls + ' data-key="' + n.key + '" onclick="window.navigateTo(\'' + n.key + '\')">' + n.label + '</button>';
    }).join('');
    return [
      '<header>',
      '  <div class="brand-area">',
      '    <span class="brand-logo">以逸待考</span>',
      '    <div class="model-switch">',
      '      <select id="global_model_select" title="全局模型切换"></select>',
      '    </div>',
      '  </div>',
      '  <div class="nav-buttons">' + navHtml + '</div>',
      '  <div class="user-area">',
      '    <button id="header-username" title="个人设置" onclick="window.openUserSettings()"></button>',
      '    <button id="btn-logout">退出</button>',
      '  </div>',
      '</header>',
    ].join('\n');
  }

  function renderAppHeader(activeKey) {
    var slot = document.querySelector('[data-app-header]');
    var key = activeKey || (slot ? slot.getAttribute('data-app-header') : '') || '';
    var html = buildHeaderHtml(key);
    if (slot) {
      slot.outerHTML = html;
    } else {
      // 兜底：插到 body 顶部
      var wrap = document.createElement('div');
      wrap.innerHTML = html;
      document.body.insertBefore(wrap.firstElementChild, document.body.firstChild);
    }
  }

  // DOM 就绪时自动注入
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { renderAppHeader(); });
  } else {
    renderAppHeader();
  }

  window.renderAppHeader = renderAppHeader;

  // 由 router 调用，更新导航栏的高亮状态
  window.setActiveNav = function (activeKey) {
    var buttons = document.querySelectorAll('header .nav-buttons button');
    for (var i = 0; i < buttons.length; i++) {
      var btn = buttons[i];
      var dk = btn.getAttribute('data-key');
      if (dk === activeKey) {
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }
    }
  };
})();

/**
 * 初始化全局模型切换器。所有页面调用一次即可。
 */
window.initGlobalModelSelect = async function () {
  var select = document.getElementById('global_model_select');
  if (!select) {
    console.warn('[模型切换] #global_model_select 未找到，500ms 后重试');
    await new Promise(function (r) { return setTimeout(r, 500); });
    select = document.getElementById('global_model_select');
    if (!select) {
      console.error('[模型切换] #global_model_select 仍不存在，放弃初始化');
      return;
    }
  }
  if (!window.electronAPI || !window.electronAPI.ai) {
    console.error('[模型切换] window.electronAPI.ai 不可用');
    return;
  }
  try {
    var models = await window.electronAPI.ai.listModels();
    var current = await window.electronAPI.ai.getModel();
    select.innerHTML = '';
    (models || []).forEach(function (m) {
      var opt = document.createElement('option');
      opt.value = m;
      opt.textContent = m;
      if (current && current.model === m) opt.selected = true;
      select.appendChild(opt);
    });
    if (!select._modelChangeBound) {
      select._modelChangeBound = true;
      select.addEventListener('change', async function () {
        try {
          var model = String(select.value || '');
          await window.electronAPI.ai.setModel({ model: model });
          if (window.ukToast) window.ukToast('已切换模型：' + model, 'success');
        } catch (err) {
          console.error('[模型切换] 切换失败:', err);
          if (window.ukToast) window.ukToast('模型切换失败: ' + (err.message || '未知错误'), 'error');
        }
      });
    }
    console.log('[模型切换] 初始化完成，可用模型:', models, '当前:', current && current.model);
  } catch (e) {
    console.error('[模型切换] 初始化失败:', e);
    if (window.ukToast) window.ukToast('模型列表加载失败', 'error');
  }
};
