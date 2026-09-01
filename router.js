(function () {
  'use strict';

  var ROUTES = {
    'course-manager':  { title: '课程管理',   renderer: 'course-manager-renderer.js',  mount: 'mountCourseManager',  unmount: 'unmountCourseManager' },
    'knowledge-graph': { title: '知识图谱',   renderer: 'knowledge-graph-renderer.js', mount: 'mountKnowledgeGraph', unmount: 'unmountKnowledgeGraph' },
    'ai-copilot':      { title: 'AI伴读',     renderer: 'ai-copilot-renderer.js',      mount: 'mountAiCopilot',      unmount: 'unmountAiCopilot' },
    'spaced-review':   { title: '今日复习',   renderer: 'spaced-review-renderer.js',   mount: 'mountSpacedReview',   unmount: 'unmountSpacedReview' },
    'exam-prep':       { title: '模考练兵场', renderer: 'exam-prep-renderer.js',        mount: 'mountExamPrep',       unmount: 'unmountExamPrep' },
  };

  var DEFAULT_ROUTE = 'course-manager';
  var currentModule = null;
  var loadedRenderers = {};

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = src;
      script.onload = function () { resolve(); };
      script.onerror = function () { reject(new Error('Failed to load: ' + src)); };
      document.head.appendChild(script);
    });
  }

  function getRouteFromHash() {
    var hash = window.location.hash;
    if (hash) {
      var key = hash.replace(/^#\/?/, '');
      if (ROUTES[key]) return key;
    }
    return null;
  }

  window.navigateTo = async function (moduleKey) {
    if (!ROUTES[moduleKey]) return;
    if (currentModule === moduleKey) return;

    var route = ROUTES[moduleKey];
    var container = document.getElementById('app-content-container');
    if (!container) return;

    // 1. Unmount current module
    if (currentModule) {
      var prevRoute = ROUTES[currentModule];
      if (prevRoute && window[prevRoute.unmount]) {
        try { window[prevRoute.unmount](); } catch (e) { console.error('[router] unmount error:', e); }
      }
    }

    // 2. Clear content
    container.innerHTML = '';

    // 3. Load renderer JS if needed
    if (!loadedRenderers[moduleKey]) {
      try {
        await loadScript(route.renderer);
        loadedRenderers[moduleKey] = true;
      } catch (e) {
        console.error('[router] load error:', e);
        container.innerHTML = '<div style="padding:40px;text-align:center;color:#f87171;">模块加载失败</div>';
        return;
      }
    }

    // 4. Mount new module
    var mountFn = window[route.mount];
    if (mountFn) {
      try {
        await mountFn();
      } catch (e) {
        console.error('[router] mount error:', e);
      }
    }

    // 5. Update UI state
    document.title = route.title + ' - 以逸待考';
    if (window.setActiveNav) window.setActiveNav(moduleKey);
    currentModule = moduleKey;

    // Update hash
    var expectedHash = '#/' + moduleKey;
    if (window.location.hash !== expectedHash) {
      history.replaceState(null, '', expectedHash);
    }
  };

  // Handle browser back/forward
  window.addEventListener('hashchange', function () {
    var key = getRouteFromHash();
    if (key) window.navigateTo(key);
  });

  // Boot
  function boot() {
    var key = getRouteFromHash() || DEFAULT_ROUTE;
    if (!window.location.hash) {
      history.replaceState(null, '', '#/' + key);
    }
    window.navigateTo(key);
  }

  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', function () { setTimeout(boot, 0); });
  } else {
    setTimeout(boot, 0);
  }
})();
