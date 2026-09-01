// ========== spaced-review renderer ==========
// 鉴权 / 主题 / header / ui-kit 已由 assets/*.js 处理

var dueCards = [];
var idx = 0;
var isReviewSubmitting = false;
var swipeSession = null;
var isRefreshingTasks = false;
var sessionReviewCount = 0;

// 备考日历状态
var coursesCache = [];
var examsCache = [];
var plansCache = [];
var activePlanIndex = 0;
var selectedCourseId = null;
var calCursorYear = 0;
var calCursorMonth = 0;

// document-level handler references for cleanup
var srClickHandler1 = null;
var srClickHandler2 = null;
var srKeydownHandler = null;

function activePlan() {
  return plansCache[activePlanIndex] || null;
}

function setSpacedReviewStatus(msg) {
  // 不再使用持久状态栏
}

function updateStats() {
  // stats chips 已移除，会话统计仅保留在内存中
}

function updateProgress() {
  var area = $('card_progress_area');
  var text = $('card_progress_text');
  var fill = $('card_progress_fill');
  if (dueCards.length) {
    if (area) area.style.display = 'flex';
    if (text) text.textContent = (idx + 1) + ' / ' + dueCards.length;
    if (fill) fill.style.width = Math.round(((idx + 1) / dueCards.length) * 100) + '%';
  } else {
    if (area) area.style.display = 'none';
    if (fill) fill.style.width = '0%';
    if (text) text.textContent = '';
  }
}

// ====== 本地优先级（带 cooldown）======
var MIN_GAP = 3;
function computePriorityLocal(card) {
  var stability = Number.isFinite(card.stability) ? Number(card.stability) : 0;
  var lapses = Number.isFinite(card.lapse_count) ? Number(card.lapse_count) : 0;
  var lastReviewCount = Number.isFinite(card._last_review_count) ? Number(card._last_review_count) : -999;
  var gap = sessionReviewCount - lastReviewCount;
  var cooldownPenalty = gap < MIN_GAP ? (MIN_GAP - gap) * 20 : 0;
  var jitter = Math.random() * 8;
  return (1 - stability) * 100 + lapses * 5 + jitter - cooldownPenalty;
}
function sortDueCards() {
  dueCards.sort(function (a, b) { return computePriorityLocal(b) - computePriorityLocal(a); });
}

// ====== 拖拽（三态：左=忘记 / 下=模糊 / 右=掌握）======
function clearSwipeSession() {
  if (!swipeSession) return;
  window.removeEventListener('mousemove', swipeSession.onMouseMove);
  window.removeEventListener('mouseup',   swipeSession.onMouseUp);
  swipeSession = null;
}

function attachSwipe(cardEl) {
  clearSwipeSession();
  var startX = 0, startY = 0, currentX = 0, currentY = 0, dragging = false;

  function hideBadges() {
    var badges = cardEl.querySelectorAll('.swipe-badge');
    for (var i = 0; i < badges.length; i++) badges[i].style.opacity = '0';
  }

  var onMove = function (clientX, clientY) {
    currentX = clientX - startX;
    currentY = clientY - startY;
    var absX = Math.abs(currentX), absY = Math.abs(currentY);
    var leftBadge = cardEl.querySelector('.swipe-badge.left');
    var rightBadge = cardEl.querySelector('.swipe-badge.right');
    var downBadge = cardEl.querySelector('.swipe-badge.down');

    // 判断主轴方向
    if (absY > absX && currentY > 40) {
      // 主要向下 → 模糊
      var dRatio = Math.min(1, (currentY - 40) / 60);
      cardEl.style.transform = 'translateY(' + currentY + 'px) scale(' + Math.max(0.8, 1 - dRatio * 0.15) + ')';
      cardEl.style.opacity = String(Math.max(0.3, 1 - dRatio * 0.5));
      if (leftBadge)  leftBadge.style.opacity  = '0';
      if (rightBadge) rightBadge.style.opacity = '0';
      if (downBadge)  downBadge.style.opacity  = String(dRatio);
    } else {
      // 水平为主
      cardEl.style.transform = 'translateX(' + currentX + 'px) rotate(' + (currentX / 20) + 'deg)';
      cardEl.style.opacity = String(Math.max(0.2, 1 - absX / 260));
      var ratio = Math.min(1, absX / 140);
      if (downBadge) downBadge.style.opacity = '0';
      if (currentX < 0) {
        if (leftBadge)  leftBadge.style.opacity  = String(ratio);
        if (rightBadge) rightBadge.style.opacity = '0';
      } else {
        if (rightBadge) rightBadge.style.opacity = String(ratio);
        if (leftBadge)  leftBadge.style.opacity  = '0';
      }
    }
  };

  var onEnd = async function () {
    if (!dragging) return;
    dragging = false;
    cardEl.classList.remove('dragging');
    var rating = null;
    var absX = Math.abs(currentX), absY = Math.abs(currentY);

    if (absY > absX && currentY > 80) {
      // 下滑 → 模糊
      rating = 'fuzzy';
    } else if (absX >= 110) {
      // 水平 → 忘记/掌握
      rating = currentX > 0 ? 'mastered' : 'forgot';
    }

    if (rating) {
      await submitReviewWithRating(rating);
    } else {
      cardEl.style.transform = 'translateX(0) rotate(0deg)';
      cardEl.style.opacity = '1';
      hideBadges();
    }
  };

  cardEl.addEventListener('mousedown', function (e) {
    if (isReviewSubmitting) return;
    dragging = true; startX = e.clientX; startY = e.clientY; currentX = 0; currentY = 0;
    cardEl.classList.add('dragging');
  });
  var onMouseMove = function (e) { if (dragging) onMove(e.clientX, e.clientY); };
  var onMouseUp = function () { onEnd().catch(function (err) { console.warn('[swipe] end failed', err); }); };
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup',   onMouseUp);
  swipeSession = { onMouseMove: onMouseMove, onMouseUp: onMouseUp };

  cardEl.addEventListener('touchstart', function (e) {
    if (isReviewSubmitting) return;
    dragging = true; startX = e.touches[0].clientX; startY = e.touches[0].clientY; currentX = 0; currentY = 0;
    cardEl.classList.add('dragging');
  }, { passive: true });
  cardEl.addEventListener('touchmove', function (e) {
    if (dragging) onMove(e.touches[0].clientX, e.touches[0].clientY);
  }, { passive: true });
  cardEl.addEventListener('touchend', onEnd, { passive: true });
}

// ====== 渲染卡堆 ======
function renderCard() {
  clearSwipeSession();
  var stack = $('card_stack');
  if (!stack) return;
  stack.innerHTML = '';

  if (!dueCards.length) {
    var empty = document.createElement('div');
    empty.className = 'review-empty-card';
    empty.innerHTML = ''
      + '<div class="review-empty-icon">🎉</div>'
      + '<div class="review-empty-title">复习池是空的</div>'
      + '<div class="review-empty-sub">所有卡片已掌握或还没生成。点击 ⚡补卡 开始今日复习。</div>';
    stack.appendChild(empty);
    updateProgress();
    return;
  }

  var visible = dueCards.slice(idx, Math.min(idx + 2, dueCards.length));
  for (var i = visible.length - 1; i >= 0; i -= 1) {
    var c = visible[i];
    var card = document.createElement('div');
    card.className = 'swipe-card';
    card.style.top = (i * 8) + 'px';
    card.style.transform = 'scale(' + (1 - i * 0.03) + ')';
    card.style.zIndex = String(100 - i);
    if (i === 0) {
      card.textContent = c.front || '(空内容)';
    } else {
      card.classList.add('queue-card');
      card.textContent = '待复习 · ' + (dueCards.length - idx - 1) + ' 张剩余';
    }
    if (i === 0) {
      var left = document.createElement('div');
      left.className = 'swipe-badge left';
      left.textContent = '不记得了';
      var right = document.createElement('div');
      right.className = 'swipe-badge right';
      right.textContent = '已掌握';
      var down = document.createElement('div');
      down.className = 'swipe-badge down';
      down.textContent = '模糊';
      card.appendChild(left);
      card.appendChild(right);
      card.appendChild(down);
      attachSwipe(card);
    }
    stack.appendChild(card);
  }
  updateProgress();
}

// ====== 数据加载 ======
async function loadCoursesForPicker() {
  try {
    var courses = await window.electronAPI.courses.list();
    coursesCache = Array.isArray(courses) ? courses : [];
    if (selectedCourseId == null && coursesCache.length) {
      selectedCourseId = Number(coursesCache[0].id);
    }
    updateCourseButtonLabel();
  } catch (e) {
    console.warn('[courses] load failed', e);
  }
}

function updateCourseButtonLabel() {
  var label = $('course_picker_label');
  if (!label) return;
  var c = coursesCache.find(function (x) { return Number(x.id) === Number(selectedCourseId); });
  label.textContent = c ? c.name : (coursesCache.length ? coursesCache[0].name : '选择课程');
  if (!c && coursesCache.length) selectedCourseId = Number(coursesCache[0].id);
}

function toggleCoursePicker() {
  var dropdown = $('course_dropdown');
  var btn = $('course_picker_btn');
  if (!dropdown || !btn) return;

  if (dropdown.style.display === 'block') {
    closeCoursePicker();
    return;
  }

  var colors = ['#60a5fa','#f59e0b','#22c55e','#ef4444','#a78bfa','#f472b6','#34d399','#f87171'];
  dropdown.innerHTML = coursesCache.length
    ? coursesCache.map(function (c, i) {
        var active = Number(c.id) === Number(selectedCourseId);
        var dotColor = colors[i % colors.length];
        var cls = 'course-drop-item' + (active ? ' active' : '');
        return '<div class="' + cls + '" data-course-id="' + c.id + '">'
          + '<span class="course-dot" style="background:' + dotColor + '"></span>'
          + escapeHtml(c.name)
          + '</div>';
      }).join('')
    : '<div style="color:#94a3b8;font-size:12px;text-align:center;padding:16px">暂无课程，请先创建课程</div>';

  dropdown.style.display = 'block';
  btn.classList.add('open');

  dropdown.addEventListener('click', function (e) {
    var item = e.target.closest && e.target.closest('[data-course-id]');
    if (!item) return;
    var courseId = Number(item.getAttribute('data-course-id'));
    if (!Number.isFinite(courseId)) return;
    selectedCourseId = courseId;
    updateCourseButtonLabel();
    if (activePlan() && selectedCourseId !== Number(activePlan().courseId)) {
      activePlanIndex = -1;
      renderPlansRow();
    }
    loadDue().catch(function () {});
    refreshPlans().catch(function () {});
    updateExamStatusBar();
    closeCoursePicker();
  });
}

function closeCoursePicker() {
  var dropdown = $('course_dropdown');
  var btn = $('course_picker_btn');
  if (dropdown) dropdown.style.display = 'none';
  if (btn) btn.classList.remove('open');
}

window.openCoursePicker = toggleCoursePicker;
window.toggleCoursePicker = toggleCoursePicker;

async function loadDue() {
  var oldCards = dueCards || [];
  var oldMap = {};
  oldCards.forEach(function (c) {
    if (c && Number.isFinite(c.id) && Number.isFinite(c._last_review_count)) {
      oldMap[c.id] = c._last_review_count;
    }
  });
  try {
    var p = activePlan();
    var arg = { limit: 50 };
    if (p && p.courseId) {
      arg.courseId = p.courseId;
    } else if (selectedCourseId) {
      arg.courseId = selectedCourseId;
    }
    dueCards = await window.electronAPI.cards.listDue(arg);
  } catch (e) {
    dueCards = [];
  }
  dueCards.forEach(function (c) {
    if (c && oldMap[c.id] !== undefined) c._last_review_count = oldMap[c.id];
  });
  idx = 0;
  sortDueCards();
  renderCard();
  return dueCards.length;
}

// ====== 根据考试计划计算需要生成的卡片数 ======
function calcGenTarget() {
  var p = activePlan();
  if (!p) return 10;
  var deficit = Math.max(0, (p.dailyTarget || 10) - (p.activeCards || 0));
  var maxGen = Math.min(20, Math.max(5, p.pendingChunks || 0));
  return Math.max(5, Math.min(deficit, maxGen));
}

// ====== 更新考试状态栏 ======
function updateExamStatusBar() {
  var bar = $('exam_status_bar');
  if (!bar) { updateCompactPlanBar(); return; }
  var p = activePlan();
  if (!p) { bar.style.display = 'none'; updateCompactPlanBar(); return; }
  bar.style.display = 'flex';
  var daysText = p.daysLeft == null ? '—'
    : (p.daysLeft > 0 ? 'D-' + p.daysLeft : (p.daysLeft === 0 ? 'D-day' : 'D+' + (-p.daysLeft)));
  var courseName = courseNameFromCache(p.courseId);
  $('exam_status_name').textContent = courseName + ' · ' + (p.examName || '考试');
  $('exam_status_countdown').textContent = daysText + ' · ' + stageLabel(p.stage);
  $('exam_status_target').textContent = '今日 ' + p.todayProgress + '/' + p.dailyTarget
    + ' · 活跃' + p.activeCards + ' · 待生成' + (p.pendingChunks || 0);
  updateCompactPlanBar();
}

async function refreshTasks() {
  if (isRefreshingTasks) {
    setSpacedReviewStatus('生成进行中，请稍候...');
    return;
  }
  isRefreshingTasks = true;
  var refreshBtn = $('generate_cards_btn');
  if (refreshBtn) {
    refreshBtn.disabled = true;
    refreshBtn.textContent = '生成中...';
  }
  setSpacedReviewStatus('正在生成卡片...');

  var courseId = selectedCourseId;
  var targetCards = calcGenTarget();
  var p = activePlan();
  var examId = (p && Number.isFinite(p.examId)
    && (!Number.isFinite(courseId) || courseId === p.courseId))
    ? p.examId
    : null;

  var genText = '';
  try {
    var res = await window.electronAPI.cards.ensureDailyGenerated({
      courseId: Number.isFinite(courseId) ? courseId : null,
      targetCards: targetCards,
      examId: examId,
    });
    if (res && res.skipped) {
      genText = res.reason === 'pool_full'
        ? '复习池已满，请先复习现有卡片'
        : res.reason === 'no_pending_chunks'
          ? '所选课程暂无可生成卡片的素材，请先导入资料'
          : res.reason === 'job_running'
            ? '已有生成任务在执行，请稍后再试'
            : '本次未生成（' + (res.reason || 'skipped') + '）';
    } else {
      genText = '本次生成 ' + (res && res.inserted ? res.inserted : 0) + ' 张卡片';
      if (res && res.batches > 1) genText += '（分' + res.batches + '批）';
    }
  } catch (e) {
    genText = '生成失败：' + (e && e.message ? e.message : e);
    window.ukAlert(genText);
  }

  try {
    var count = await loadDue();
    setSpacedReviewStatus(genText + '；当前活跃卡片 ' + count + ' 张');
    await refreshPlans();
    updateExamStatusBar();
  } catch (e) {
    setSpacedReviewStatus(genText + '；加载失败：' + (e && e.message ? e.message : e));
    window.ukAlert(e && e.message ? e.message : '加载失败');
  } finally {
    if (refreshBtn) {
      refreshBtn.disabled = false;
      refreshBtn.textContent = '一键补卡';
    }
    isRefreshingTasks = false;
  }
}

async function submitReviewWithRating(rating) {
  if (!dueCards.length || isReviewSubmitting) return;
  isReviewSubmitting = true;
  var card = dueCards[idx];
  var p = activePlan();
  var stage = (p && p.stage) ? p.stage : 'normal';
  try {
    var res = await window.electronAPI.cards.review({ cardId: card.id, rating: rating, stage: stage });
    sessionReviewCount += 1;

    if (res && res.graduated) {
      dueCards.splice(idx, 1);
    } else {
      card.stability = Number.isFinite(res.stability) ? res.stability : card.stability;
      card.lapse_count = Number.isFinite(res.lapseCount) ? res.lapseCount : card.lapse_count;
      card.repetitions = Number.isFinite(res.exposures) ? res.exposures : card.repetitions;
      card._last_review_count = sessionReviewCount;
    }
    sortDueCards();
    idx = 0;
    renderCard();
    refreshPlans().catch(function () {});
    updateExamStatusBar();
  } catch (e) {
    setSpacedReviewStatus('提交失败：' + (e && e.message ? e.message : e));
    window.ukAlert(e && e.message ? e.message : '提交失败');
    throw e;
  } finally {
    isReviewSubmitting = false;
  }
}

window.refreshTasks = refreshTasks;
window.submitReviewWithRating = submitReviewWithRating;

// ========== 事件绑定 ==========
function bindSpacedReviewEvents() {
  // ====== 三态按钮 click ======
  var m = $('btn_mastered'), f = $('btn_fuzzy'), fg = $('btn_forgot');
  if (m)  m.addEventListener('click',  function () { submitReviewWithRating('mastered'); });
  if (f)  f.addEventListener('click',  function () { submitReviewWithRating('fuzzy'); });
  if (fg) fg.addEventListener('click', function () { submitReviewWithRating('forgot'); });

  // ====== 键盘快捷键 ======
  srKeydownHandler = function (e) {
    var tag = (e.target && e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (!dueCards.length || isReviewSubmitting) return;
    if (e.key === '1' || e.key === 'ArrowLeft')  { e.preventDefault(); submitReviewWithRating('forgot'); }
    else if (e.key === '2' || e.key === 'ArrowDown') { e.preventDefault(); submitReviewWithRating('fuzzy'); }
    else if (e.key === '3' || e.key === 'ArrowRight'){ e.preventDefault(); submitReviewWithRating('mastered'); }
  };
  document.addEventListener('keydown', srKeydownHandler);

  // ====== 课程下拉外部点击关闭 ======
  srClickHandler1 = function (e) {
    var dropdown = $('course_dropdown');
    var btn = $('course_picker_btn');
    if (!dropdown || !btn) return;
    if (dropdown.style.display !== 'block') return;
    if (!btn.contains(e.target) && !dropdown.contains(e.target)) {
      closeCoursePicker();
    }
  };
  document.addEventListener('click', srClickHandler1);

  // ====== 计划面板外部点击自动收起 ======
  srClickHandler2 = function (e) {
    if (isPlansCollapsed()) return;
    var row = $('plans_row');
    var compact = $('compact_plan_bar');
    if (!row || !compact) return;
    if (!row.contains(e.target) && !compact.contains(e.target)) {
      try { localStorage.setItem('review-plans-collapsed', 'true'); } catch (_) {}
      applyPlansCollapse();
    }
  };
  document.addEventListener('click', srClickHandler2);
}

// ========== 日期工具 ==========
function pad2(n) { return n < 10 ? '0' + n : String(n); }
function ymd(y, m, d) { return y + '-' + pad2(m) + '-' + pad2(d); }
function todayYmd() {
  var d = new Date();
  return ymd(d.getFullYear(), d.getMonth() + 1, d.getDate());
}
function parseYmd(s) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return null;
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}
function daysBetweenYmd(a, b) {
  var pa = parseYmd(a), pb = parseYmd(b);
  if (!pa || !pb) return null;
  var da = new Date(pa.y, pa.m - 1, pa.d);
  var db = new Date(pb.y, pb.m - 1, pb.d);
  return Math.round((db.getTime() - da.getTime()) / 86400000);
}
function stageLabel(stage) {
  if (stage === 'examDay')  return '🔥 考试当天';
  if (stage === 'sprint')   return '⚡ 冲刺';
  if (stage === 'coverage') return '📚 覆盖';
  return '🌱 常规';
}
function courseNameFromCache(id) {
  var c = coursesCache.find(function (x) { return Number(x.id) === Number(id); });
  return c ? c.name : ('课程#' + id);
}

// ========== 计划行（多科目） ==========
async function refreshPlans() {
  try {
    var res = await window.electronAPI.exams.getAllPlans();
    plansCache = (res && Array.isArray(res.plans)) ? res.plans : [];
  } catch (e) {
    plansCache = [];
    console.warn('[plans] load failed', e);
  }
  if (activePlanIndex < 0 || activePlanIndex >= plansCache.length) {
    var matchIdx = -1;
    for (var i = 0; i < plansCache.length; i++) {
      if (Number(plansCache[i].courseId) === Number(selectedCourseId)) { matchIdx = i; break; }
    }
    activePlanIndex = matchIdx >= 0 ? matchIdx : -1;
  }
  renderPlansRow();
  updateExamStatusBar();
}

function renderPlansRow() {
  var row = $('plans_row');
  if (!row) return;

  if (!plansCache.length) {
    row.innerHTML = ''
      + '<div class="plan-empty">'
      + '  <div class="plan-empty-icon">📅</div>'
      + '  <div>还没有备考计划。<strong>点击 📅</strong> 添加一场考试，复习计划会自动生成。</div>'
      + '</div>';
    applyPlansCollapse();
    return;
  }

  row.innerHTML = '';
  plansCache.forEach(function (p, i) {
    var stageCls = 'stage-' + p.stage;
    var isActive = (i === activePlanIndex) ? ' active' : '';
    var pct = p.dailyTarget > 0 ? Math.min(100, Math.round((p.todayProgress / p.dailyTarget) * 100)) : 0;
    var daysText = p.daysLeft == null
      ? '—'
      : (p.daysLeft > 0 ? 'D-' + p.daysLeft : (p.daysLeft === 0 ? 'D-day' : 'D+' + (-p.daysLeft)));
    var deficit = Math.max(0, (p.dailyTarget || 0) - (p.activeCards || 0));
    var suggestGen = Math.min(20, Math.max(5, deficit));
    var showGenBtn = deficit > 0 && (p.pendingChunks || 0) > 0;

    var card = document.createElement('div');
    card.className = 'plan-card ' + stageCls + isActive;
    card.dataset.planIndex = String(i);
    card.innerHTML = ''
      + '<div class="plan-card-top">'
      + '  <div>'
      + '    <div class="plan-card-course">' + escapeHtml(courseNameFromCache(p.courseId)) + '</div>'
      + '    <div class="plan-card-exam-name">' + escapeHtml(p.examName || '考试') + '</div>'
      + '  </div>'
      + '  <div class="plan-card-countdown">' + escapeHtml(daysText) + '<small>剩余</small></div>'
      + '</div>'
      + '<div class="plan-card-progress">'
      + '  <div class="plan-card-progress-label">'
      + '    <span>今日 ' + p.todayProgress + ' / ' + p.dailyTarget + '</span>'
      + '    <span>' + pct + '%</span>'
      + '  </div>'
      + '  <div class="plan-card-progress-bar"><div class="plan-card-progress-fill" style="width:' + pct + '%"></div></div>'
      + '</div>'
      + '<div class="plan-card-bottom">'
      + '  <span class="plan-card-stage">' + stageLabel(p.stage) + '</span>'
      + (showGenBtn ? '  <button class="btn plan-card-gen-btn" data-gen="' + suggestGen + '">🚀 +' + suggestGen + '</button>' : '')
      + '</div>';

    card.addEventListener('click', function (e) {
      var btn = e.target.closest && e.target.closest('[data-gen]');
      if (btn) return;
      activatePlan(i);
    });
    var genBtn = card.querySelector('[data-gen]');
    if (genBtn) {
      genBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        activatePlan(i);
        refreshTasks();
      });
    }
    row.appendChild(card);
  });
  applyPlansCollapse();
}

function activatePlan(i) {
  activePlanIndex = i;
  var p = activePlan();
  if (p && p.courseId) {
    selectedCourseId = Number(p.courseId);
    updateCourseButtonLabel();
  }
  renderPlansRow();
  loadDue().catch(function () {});
  updateExamStatusBar();
  updateCompactPlanBar();
}

// ========== 日历（弹窗内渲染） ==========
async function loadExams() {
  try {
    var rows = await window.electronAPI.exams.list({});
    examsCache = Array.isArray(rows) ? rows : [];
  } catch (e) {
    examsCache = [];
  }
}

function renderCalendarTo(containerId) {
  var grid = document.getElementById(containerId);
  if (!grid) return;
  var year = calCursorYear, month = calCursorMonth;
  var first = new Date(year, month - 1, 1);
  var leadBlank = first.getDay();
  var daysInMonth = new Date(year, month, 0).getDate();
  var prevMonthDays = new Date(year, month - 1, 0).getDate();

  var examsByDate = {};
  examsCache.forEach(function (e) {
    if (!e || !e.examDate) return;
    if (!examsByDate[e.examDate]) examsByDate[e.examDate] = [];
    examsByDate[e.examDate].push(e);
  });

  var today = todayYmd();
  grid.innerHTML = '';
  for (var i = leadBlank - 1; i >= 0; i -= 1) {
    var dNum = prevMonthDays - i;
    var pY = month === 1 ? year - 1 : year;
    var pM = month === 1 ? 12 : month - 1;
    grid.appendChild(makeDayCellForModal(pY, pM, dNum, true, examsByDate, today));
  }
  for (var d = 1; d <= daysInMonth; d += 1) {
    grid.appendChild(makeDayCellForModal(year, month, d, false, examsByDate, today));
  }
  var totalCells = leadBlank + daysInMonth;
  var trail = (7 - (totalCells % 7)) % 7;
  for (var t = 1; t <= trail; t += 1) {
    var nY = month === 12 ? year + 1 : year;
    var nM = month === 12 ? 1 : month + 1;
    grid.appendChild(makeDayCellForModal(nY, nM, t, true, examsByDate, today));
  }
}

function makeDayCellForModal(y, m, d, isOther, examsByDate, today) {
  var cell = document.createElement('div');
  cell.className = 'cal-day' + (isOther ? ' cal-day-other' : '');
  cell.textContent = String(d);
  var key = ymd(y, m, d);
  cell.dataset.date = key;
  if (key === today) cell.classList.add('cal-day-today');
  var exams = examsByDate[key];
  if (exams && exams.length) {
    cell.classList.add('cal-day-exam');
    var dot = document.createElement('span');
    dot.className = 'cal-day-dot';
    cell.appendChild(dot);
    var diff = daysBetweenYmd(today, key);
    if (Number.isFinite(diff) && diff >= 0 && diff <= 30) {
      var cd = document.createElement('span');
      cd.className = 'cal-day-countdown';
      cd.textContent = diff === 0 ? 'D' : ('-' + diff);
      cell.appendChild(cd);
    }
    var tip = document.createElement('span');
    tip.className = 'cal-day-tooltip';
    tip.textContent = exams.map(function (e) {
      return (e.courseName || '课程') + '·' + e.name;
    }).join('，');
    cell.appendChild(tip);
  }
  cell.addEventListener('click', function () {
    var grid = document.getElementById('cal_grid_modal');
    if (grid) {
      var prev = grid.querySelector('.cal-day-selected');
      if (prev) prev.classList.remove('cal-day-selected');
    }
    cell.classList.add('cal-day-selected');
    if (window._calDayDetailRefresh) window._calDayDetailRefresh(key);
  });
  return cell;
}

function renderExamListTo(containerId) {
  var box = document.getElementById(containerId);
  if (!box) return;
  var today = todayYmd();
  var upcoming = examsCache
    .filter(function (e) { return !e.archived && e.examDate >= today; })
    .sort(function (a, b) { return a.examDate.localeCompare(b.examDate); })
    .slice(0, 5);
  if (!upcoming.length) {
    box.innerHTML = '<div class="exam-list-empty">暂无即将考试，点日历日期加一个</div>';
    return;
  }
  box.innerHTML = '';
  upcoming.forEach(function (e) {
    var diff = daysBetweenYmd(today, e.examDate);
    var urgent = Number.isFinite(diff) && diff <= 3;
    var item = document.createElement('div');
    item.className = 'exam-item';
    item.innerHTML = ''
      + '<div class="exam-item-main">'
      + '  <span class="exam-item-name">' + escapeHtml(e.courseName || ('课程#' + e.courseId)) + ' · ' + escapeHtml(e.name) + '</span>'
      + '  <span class="exam-item-meta">' + escapeHtml(e.examDate) + '</span>'
      + '</div>'
      + '<span class="exam-item-countdown' + (urgent ? ' urgent' : '') + '">' + (diff === 0 ? 'D-day' : ('D-' + diff)) + '</span>';
    item.addEventListener('click', function () { openExamModal(e.examDate, e.id); });
    box.appendChild(item);
  });
}

// ====== 考试编辑：用 ukModal ======
function openExamModal(dateStr, examId) {
  var existing = examId ? examsCache.find(function (x) { return x.id === examId; }) : null;
  if (!existing) {
    var sameDay = examsCache.filter(function (x) { return x.examDate === dateStr && !x.archived; });
    if (sameDay.length === 1) {
      return openExamModal(dateStr, sameDay[0].id);
    }
  }

  var isEdit = !!existing;
  var courseOpts = coursesCache.map(function (c) {
    var sel = existing && Number(existing.courseId) === Number(c.id) ? ' selected' : '';
    return '<option value="' + c.id + '"' + sel + '>' + escapeHtml(c.name) + '</option>';
  }).join('');

  var contentHtml = ''
    + '<div class="uk-modal-row">'
    + '  <label>课程</label>'
    + '  <select id="uk_exam_course" class="uk-select">' + courseOpts + '</select>'
    + '</div>'
    + '<div class="uk-modal-row">'
    + '  <label>名称</label>'
    + '  <input id="uk_exam_name" class="uk-input" type="text" placeholder="如：期末 / 期中 / 补考" value="' + escapeHtml(existing ? existing.name : '期末') + '" />'
    + '</div>'
    + '<div class="uk-modal-row">'
    + '  <label>日期</label>'
    + '  <input id="uk_exam_date" class="uk-input" type="date" value="' + escapeHtml(existing ? existing.examDate : (dateStr || todayYmd())) + '" />'
    + '</div>'
    + '<div class="uk-modal-row">'
    + '  <label>每日目标</label>'
    + '  <input id="uk_exam_target" class="uk-input" type="number" min="1" max="200" placeholder="留空按公式自动算"'
    +     ' value="' + (existing && existing.dailyTarget != null ? existing.dailyTarget : '') + '" />'
    + '</div>';

  var actionsHtml = ''
    + (isEdit ? '<button class="btn btn-danger" data-action="delete">删除</button>' : '')
    + '<span class="spacer"></span>'
    + '<button class="btn btn-ghost" data-action="cancel">取消</button>'
    + '<button class="btn" data-action="save">保存</button>';

  var modal = window.ukModal({
    title: isEdit ? '✏️ 编辑考试' : '➕ 添加考试',
    contentHtml: contentHtml,
    actionsHtml: actionsHtml,
    onMount: function (api) {
      api.root.addEventListener('click', async function (e) {
        var action = e.target.getAttribute && e.target.getAttribute('data-action');
        if (!action) return;
        if (action === 'cancel') { api.close(); return; }
        if (action === 'delete') {
          var ok = await window.ukConfirm({
            title: '删除这场考试？',
            body: '复习计划也会一并清空。课程已生成的卡片不受影响。',
            danger: true, okText: '删除',
          });
          if (!ok) return;
          try {
            await window.electronAPI.exams.delete({ examId: existing.id });
            api.close();
            await reloadExamsAndPlans();
            window.ukToast('已删除', 'success');
          } catch (err) {
            window.ukAlert(err && err.message ? err.message : '删除失败');
          }
          return;
        }
        if (action === 'save') {
          var courseId = Number(document.getElementById('uk_exam_course').value);
          var name = String(document.getElementById('uk_exam_name').value || '').trim() || '期末';
          var examDate = String(document.getElementById('uk_exam_date').value || '').trim();
          var rawT = String(document.getElementById('uk_exam_target').value || '').trim();
          var dailyTarget = rawT === '' ? null : Number(rawT);
          if (!Number.isFinite(courseId)) { window.ukAlert('请选择课程'); return; }
          if (!/^\d{4}-\d{2}-\d{2}$/.test(examDate)) { window.ukAlert('请填写有效日期'); return; }
          try {
            if (isEdit) {
              await window.electronAPI.exams.update({ examId: existing.id, name: name, examDate: examDate, dailyTarget: dailyTarget });
            } else {
              await window.electronAPI.exams.create({ courseId: courseId, name: name, examDate: examDate, dailyTarget: dailyTarget });
            }
            api.close();
            await reloadExamsAndPlans();
            window.ukToast(isEdit ? '已保存' : '已成功', 'success');
          } catch (err) {
            window.ukAlert(err && err.message ? err.message : '保存失败');
          }
        }
      });
    },
  });
}

// ====== 日历弹窗 ======
function openCalendarModal() {
  var today = todayYmd();
  calCursorYear = parseYmd(today).y;
  calCursorMonth = parseYmd(today).m;

  // 构建日历 HTML（去掉底部考试列表，改为点击日期显示当天信息）
  var calHtml = ''
    + '<div class="mini-calendar">'
    + '  <div class="cal-header">'
    + '    <button class="cal-nav" id="cal_prev_modal" title="上个月">‹</button>'
    + '    <span class="cal-title" id="cal_title_modal">—</span>'
    + '    <button class="cal-nav" id="cal_next_modal" title="下个月">›</button>'
    + '  </div>'
    + '  <div class="cal-weekdays">'
    + '    <span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span>'
    + '  </div>'
    + '  <div class="cal-grid" id="cal_grid_modal"></div>'
    + '  <div class="cal-footer">'
    + '    <span class="cal-legend"><span class="cal-dot cal-dot-exam"></span>有考试</span>'
    + '    <span class="cal-legend"><span class="cal-dot cal-dot-today"></span>今天</span>'
    + '  </div>'
    + '</div>'
    + '<div class="cal-day-detail" id="cal_day_detail" style="display:none"></div>';

  function refreshDayDetail(dateKey) {
    var detail = document.getElementById('cal_day_detail');
    if (!detail) return;
    var exams = examsCache.filter(function (e) {
      return e.examDate === dateKey && !e.archived;
    }).sort(function (a, b) { return (b.id || 0) - (a.id || 0); });

    detail.style.display = 'block';
    var dateLabel = dateKey;
    var ymdParts = parseYmd(dateKey);
    if (ymdParts) dateLabel = ymdParts.y + '年' + ymdParts.m + '月' + ymdParts.d + '日';

    var html = '<div style="font-size:13px;font-weight:700;margin-bottom:8px;color:#e2e8f0">' + escapeHtml(dateLabel) + '</div>';
    if (exams.length) {
      html += exams.map(function (e) {
        var diff = daysBetweenYmd(todayYmd(), e.examDate);
        var urgent = Number.isFinite(diff) && diff <= 3;
        return ''
          + '<div class="cal-day-exam-item" data-exam-id="' + e.id + '" style="'
          + 'display:flex;align-items:center;justify-content:space-between;'
          + 'padding:6px 10px;border-radius:6px;margin-bottom:4px;'
          + 'background:rgba(148,163,184,0.08);font-size:12px;cursor:pointer;'
          + 'transition:background var(--uk-trans-fast);'
          + '" onmouseenter="this.style.background=\'rgba(59,130,246,0.2)\'"'
          + ' onmouseleave="this.style.background=\'rgba(148,163,184,0.08)\'">'
          + '<span>' + escapeHtml(e.courseName || '课程') + ' · ' + escapeHtml(e.name) + '</span>'
          + '<span style="font-weight:700;font-size:11px;'
          + (urgent ? 'color:#fca5a5' : 'color:#94a3b8') + '">'
          + (diff === 0 ? 'D-day' : ('D-' + diff)) + '</span>'
          + '</div>';
      }).join('');
    } else {
      html += '<div style="font-size:12px;color:#94a3b8;padding:4px 0">当天暂无考试</div>';
    }
    html += '<button class="btn btn-sm" style="margin-top:6px;width:100%" data-add-exam="' + dateKey + '">+ 添加考试</button>';
    detail.innerHTML = html;

    // 绑定考试项点击 → 编辑
    var items = detail.querySelectorAll('.cal-day-exam-item');
    items.forEach(function (it) {
      it.addEventListener('click', function () {
        var eid = Number(it.getAttribute('data-exam-id'));
        if (Number.isFinite(eid)) openExamModal(dateKey, eid);
      });
    });
    // 绑定添加按钮
    var addBtn = detail.querySelector('[data-add-exam]');
    if (addBtn) {
      addBtn.addEventListener('click', function () {
        openExamModal(dateKey);
      });
    }
  }

  var modal = window.ukModal({
    title: '📅 备考日历',
    contentHtml: calHtml,
    width: '380px',
    onMount: function (api) {
      renderCalendarTo('cal_grid_modal');
      document.getElementById('cal_title_modal').textContent = calCursorYear + ' 年 ' + calCursorMonth + ' 月';

      var prev = document.getElementById('cal_prev_modal');
      var next = document.getElementById('cal_next_modal');
      if (prev) prev.addEventListener('click', function () {
        if (calCursorMonth === 1) { calCursorYear -= 1; calCursorMonth = 12; }
        else calCursorMonth -= 1;
        renderCalendarTo('cal_grid_modal');
        document.getElementById('cal_title_modal').textContent = calCursorYear + ' 年 ' + calCursorMonth + ' 月';
        document.getElementById('cal_day_detail').style.display = 'none';
      });
      if (next) next.addEventListener('click', function () {
        if (calCursorMonth === 12) { calCursorYear += 1; calCursorMonth = 1; }
        else calCursorMonth += 1;
        renderCalendarTo('cal_grid_modal');
        document.getElementById('cal_title_modal').textContent = calCursorYear + ' 年 ' + calCursorMonth + ' 月';
        document.getElementById('cal_day_detail').style.display = 'none';
      });
    },
    onClose: function () {
      reloadExamsAndPlans();
    },
  });

  // 暴露给 makeDayCellForModal 的 click handler 调用
  window._calDayDetailRefresh = refreshDayDetail;
}

window.openCalendarModal = openCalendarModal;

async function reloadExamsAndPlans() {
  await loadExams();
  await refreshPlans();
  updateExamStatusBar();
}

// ====== 计划行折叠 ======
function isPlansCollapsed() {
  try { return localStorage.getItem('review-plans-collapsed') !== 'false'; } catch (e) { return true; }
}

function togglePlansCollapse() {
  var next = !isPlansCollapsed();
  try { localStorage.setItem('review-plans-collapsed', String(next)); } catch (e) {}
  applyPlansCollapse();
}

function applyPlansCollapse() {
  var collapsed = isPlansCollapsed();
  var row = $('plans_row');
  var compact = $('compact_plan_bar');
  var icon = $('plans_expand_icon');
  if (row) row.style.display = collapsed ? 'none' : '';
  if (compact) {
    if (collapsed) compact.classList.remove('expanded');
    else compact.classList.add('expanded');
  }
  if (icon) icon.textContent = collapsed ? '▸' : '▾';
  updateCompactPlanBar();
}

function updateCompactPlanBar() {
  var p = activePlan();
  var courseEl = $('compact_course');
  var countdownEl = $('compact_countdown');
  var progressEl = $('compact_progress');
  if (!courseEl || !countdownEl || !progressEl) return;
  if (!p) {
    courseEl.textContent = '选择课程开始复习';
    countdownEl.textContent = '';
    progressEl.textContent = '';
    return;
  }
  var daysText = p.daysLeft == null ? '—'
    : (p.daysLeft > 0 ? 'D-' + p.daysLeft : (p.daysLeft === 0 ? 'D-day' : 'D+' + (-p.daysLeft)));
  courseEl.textContent = courseNameFromCache(p.courseId);
  countdownEl.textContent = daysText + ' · ' + stageLabel(p.stage);
  progressEl.textContent = '今日 ' + p.todayProgress + '/' + p.dailyTarget + ' · 活跃' + p.activeCards;
}

window.togglePlansCollapse = togglePlansCollapse;

// ====== 卡片管理弹窗 ======
function openCardManager() {
  var filterCourseId = null;
  var allCards = [];

  function buildFilterRow() {
    var opts = coursesCache.map(function (c) {
      var sel = Number(c.id) === Number(filterCourseId) ? ' selected' : '';
      return '<option value="' + c.id + '"' + sel + '>' + escapeHtml(c.name) + '</option>';
    }).join('');
    return ''
      + '<div class="card-mgr-filter-row">'
      + '  <select id="card_mgr_course_filter" class="uk-select" style="width:160px">'
      + '    <option value="">全部课程</option>'
      +      opts
      + '  </select>'
      + '  <span style="font-size:12px;color:#94a3b8" id="card_mgr_count">0 张活跃卡片</span>'
      + '  <button id="card_mgr_clear_all" class="uk-btn uk-btn-sm uk-btn-danger" style="margin-left:auto;font-size:12px;padding:2px 10px">一键清空</button>'
      + '</div>';
  }

  function buildCardItem(c) {
    var stability = Number.isFinite(c.stability) ? Number(c.stability) : 0;
    var pct = Math.round(stability * 100);
    var fillCls = stability >= 0.7 ? ' high' : (stability < 0.4 ? ' low' : '');
    var text = String(c.front || '').replace(/\s+/g, ' ').trim();
    if (text.length > 60) text = text.slice(0, 60) + '…';
    return ''
      + '<div class="card-mgr-item" data-card-id="' + c.id + '">'
      + '  <span class="card-mgr-course-tag" style="background:' + courseColor(c.course_id) + '" title="' + escapeHtml(c.course_name || '') + '"></span>'
      + '  <span class="card-mgr-text" title="' + escapeHtml(String(c.front || '').slice(0, 200)) + '">' + escapeHtml(text) + '</span>'
      + '  <div class="card-mgr-stability" title="稳定性 ' + pct + '%">'
      + '    <div class="card-mgr-stability-fill' + fillCls + '" style="width:' + pct + '%"></div>'
      + '  </div>'
      + '  <button class="card-mgr-del" data-del="' + c.id + '" title="删除">🗑</button>'
      + '</div>';
  }

  function courseColor(id) {
    var colors = ['#60a5fa','#f59e0b','#22c55e','#ef4444','#a78bfa','#f472b6','#34d399','#f87171'];
    var idx = Math.abs(Number(id) || 0) % colors.length;
    return colors[idx];
  }

  async function refreshList() {
    var list = document.getElementById('card_mgr_list');
    var count = document.getElementById('card_mgr_count');
    if (!list) return;
    try {
      var payload = {};
      if (filterCourseId) payload.courseId = filterCourseId;
      allCards = await window.electronAPI.cards.listAll(payload);
    } catch (e) {
      allCards = [];
    }
    if (count) count.textContent = allCards.length + ' 张活跃卡片';
    list.innerHTML = allCards.length
      ? allCards.map(buildCardItem).join('')
      : '<div style="color:#94a3b8;font-size:12px;text-align:center;padding:20px">暂无活跃卡片 🎉</div>';
  }

  var contentHtml = buildFilterRow() + '<div class="card-mgr-list" id="card_mgr_list"></div>';

  var modal = window.ukModal({
    title: '📋 卡片管理',
    contentHtml: contentHtml,
    width: '540px',
    onMount: function (api) {
      refreshList();

      var filter = document.getElementById('card_mgr_course_filter');
      if (filter) {
        filter.addEventListener('change', function () {
          filterCourseId = filter.value ? Number(filter.value) : null;
          refreshList();
        });
      }

      var clearBtn = document.getElementById('card_mgr_clear_all');
      if (clearBtn) {
        clearBtn.addEventListener('click', async function () {
          var scope = filterCourseId ? '当前课程' : '全部课程';
          var ok = await window.ukConfirm({ title: '清空卡片', body: '确认清空' + scope + '的所有活跃卡片？此操作不可恢复。', danger: true, okText: '清空' });
          if (!ok) return;
          try {
            var p = {};
            if (filterCourseId) p.courseId = filterCourseId;
            var result = await window.electronAPI.cards.clearAll(p);
            window.ukToast('已清空 ' + (result && result.deleted ? result.deleted : '') + ' 张卡片', 'success');
            await refreshList();
            await loadDue();
            await refreshPlans();
            updateExamStatusBar();
          } catch (err) {
            window.ukAlert(err && err.message ? err.message : '清空失败');
          }
        });
      }

      api.root.addEventListener('click', async function (e) {
        var delBtn = e.target.closest && e.target.closest('[data-del]');
        if (!delBtn) return;
        var cardId = Number(delBtn.getAttribute('data-del'));
        if (!Number.isFinite(cardId)) return;
        try {
          await window.electronAPI.cards.delete({ cardId: cardId });
          window.ukToast('已删除', 'success');
          await refreshList();
          await loadDue();
          await refreshPlans();
          updateExamStatusBar();
        } catch (err) {
          window.ukAlert(err && err.message ? err.message : '删除失败');
        }
      });
    },
    onClose: function () {
      loadDue().catch(function () {});
      refreshPlans().catch(function () {});
      updateExamStatusBar();
    },
  });
}

window.openCardManager = openCardManager;

// ====== mount / unmount (SPA) ======
window.mountSpacedReview = async function () {
  document.getElementById('app-content-container').innerHTML =
    '<div class="spaced-review-container">' +
    '<div class="container">' +
    '  <section class="card review-shell-card">' +
    '    <!-- 顶部控制栏：课程选择 + 计划概览 + 操作按钮 -->' +
    '    <div class="review-topbar">' +
    '      <button id="course_picker_btn" class="cal-trigger-btn" onclick="toggleCoursePicker()" title="选择课程">' +
    '        <span id="course_picker_label">选择课程</span> <span class="cal-trigger-arrow">▼</span>' +
    '      </button>' +
    '      <div id="course_dropdown" class="course-dropdown" style="display:none"></div>' +
    '      <div id="compact_plan_bar" class="compact-plan-inline" onclick="togglePlansCollapse()">' +
    '        <span class="compact-plan-course" id="compact_course">—</span>' +
    '        <span class="compact-plan-sep">·</span>' +
    '        <span class="compact-plan-countdown" id="compact_countdown">—</span>' +
    '        <span class="compact-plan-sep">·</span>' +
    '        <span class="compact-plan-progress" id="compact_progress">—</span>' +
    '        <span id="plans_expand_icon" class="compact-plan-arrow">▸</span>' +
    '      </div>' +
    '      <div class="topbar-actions">' +
    '        <button id="generate_cards_btn" class="btn btn-sm" onclick="refreshTasks()">⚡补卡</button>' +
    '        <button class="topbar-icon-btn" onclick="openCardManager()" title="卡片管理">📋</button>' +
    '        <button class="topbar-icon-btn" onclick="openCalendarModal()" title="考试日历">📅</button>' +
    '      </div>' +
    '    </div>' +
    '    <!-- 展开的计划卡片行 -->' +
    '    <div id="plans_row" class="plans-row" style="display:none"></div>' +
    '    <!-- 卡片主区域 -->' +
    '    <div id="card_stack" class="stack"></div>' +
    '    <div id="card_progress_area" class="card-progress-area" style="display:none">' +
    '      <span id="card_progress_text" class="card-progress-text"></span>' +
    '      <div class="card-progress-bar"><div id="card_progress_fill" class="card-progress-fill"></div></div>' +
    '    </div>' +
    '    <!-- 三态按钮 -->' +
    '    <div class="btn-row">' +
    '      <button id="btn_forgot"   class="btn btn-forgot">不记得了<span class="btn-key">1</span></button>' +
    '      <button id="btn_fuzzy"    class="btn btn-fuzzy">模糊<span class="btn-key">2</span></button>' +
    '      <button id="btn_mastered" class="btn btn-mastered">已掌握<span class="btn-key">3</span></button>' +
    '    </div>' +
    '  </section>' +
    '</div>' +
    '</div>';

  bindSpacedReviewEvents();

  if (window.initGlobalModelSelect) await window.initGlobalModelSelect();
  await loadCoursesForPicker();
  await loadExams();
  await refreshPlans();

  var p = activePlan();
  if (p && p.courseId) {
    selectedCourseId = Number(p.courseId);
    updateCourseButtonLabel();
  }

  var count = await loadDue();

  // 自动补卡 — fire-and-forget，不阻塞 mount 完成
  if (p && p.pendingChunks > 0 && p.activeCards < p.dailyTarget) {
    var deficit = Math.min(20, Math.max(5, p.dailyTarget - p.activeCards));
    (async function () {
      try {
        var res = await window.electronAPI.cards.ensureDailyGenerated({
          courseId: p.courseId,
          targetCards: deficit,
          examId: p.examId,
        });
        if (res && !res.skipped) {
          await loadDue();
        }
        await refreshPlans();
      } catch (e) {
        console.warn('[auto-gen] failed', e);
      }
    })();
  }
};

window.unmountSpacedReview = function () {
  if (srClickHandler1) { document.removeEventListener('click', srClickHandler1); srClickHandler1 = null; }
  if (srClickHandler2) { document.removeEventListener('click', srClickHandler2); srClickHandler2 = null; }
  if (srKeydownHandler) { document.removeEventListener('keydown', srKeydownHandler); srKeydownHandler = null; }
  document.getElementById('app-content-container').innerHTML = '';
};
