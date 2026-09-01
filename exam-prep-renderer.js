// 鉴权 / 主题 / header / ui-kit 已由 assets/*.js 处理

var paperId = null;
var questions = [];
var lastGenParams = null;
var materialsCache = [];
var totalElapsedSec = 0;

// 新增状态
var viewMode = 'single';
var currentIndex = 0;
var timerStart = null;
var timerInterval = null;
var perQuestionTimes = [];
var activeQuestionStart = null;
var answersMap = {};
var paperSubmitted = false;

// 键盘事件处理器引用，用于 mount/unmount 清理
var examPrepKeydownHandler = null;

function setExamPrepStatus(msg) {
  var el = $('status');
  if (el) el.textContent = String(msg || '');
}

// ========== 计时器 ==========

function startTimer() {
  stopTimer();
  timerStart = Date.now();
  totalElapsedSec = 0;
  perQuestionTimes = new Array(questions.length).fill(0);
  activeQuestionStart = questions.length ? Date.now() : null;
  updateTimerDisplay();
  timerInterval = setInterval(updateTimerDisplay, 1000);
  var bar = $('timer_bar');
  if (bar) bar.style.display = 'flex';
}

function stopTimer() {
  if (timerInterval) { clearInterval(timerInterval); timerInterval = null; }
  if (timerStart) {
    totalElapsedSec = Math.floor((Date.now() - timerStart) / 1000);
  }
  timerStart = null;
  activeQuestionStart = null;
}

function updateTimerDisplay() {
  if (!timerStart) return;
  var elapsed = Math.floor((Date.now() - timerStart) / 1000);
  totalElapsedSec = elapsed;
  var mins = Math.floor(elapsed / 60);
  var secs = elapsed % 60;
  var el = $('timer_elapsed');
  if (el) el.textContent = String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
  var qtEl = $('timer_question_time');
  if (qtEl) {
    if (viewMode === 'single' && activeQuestionStart) {
      var qElapsed = Math.floor((Date.now() - activeQuestionStart) / 1000);
      var qMins = Math.floor(qElapsed / 60);
      var qSecs = qElapsed % 60;
      qtEl.textContent = '本题 ' + String(qMins).padStart(2, '0') + ':' + String(qSecs).padStart(2, '0');
      qtEl.style.display = '';
    } else {
      qtEl.style.display = 'none';
    }
  }
}

function recordQuestionTime() {
  if (activeQuestionStart && currentIndex < perQuestionTimes.length) {
    perQuestionTimes[currentIndex] += Math.floor((Date.now() - activeQuestionStart) / 1000);
  }
  activeQuestionStart = Date.now();
}

function formatTime(totalSec) {
  if (totalSec == null || totalSec < 0) return '--:--';
  var m = Math.floor(totalSec / 60);
  var s = Math.floor(totalSec % 60);
  return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
}

function formatDate(isoStr) {
  if (!isoStr) return '';
  var d = new Date(isoStr);
  if (isNaN(d.getTime())) return '';
  var M = String(d.getMonth() + 1).padStart(2, '0');
  var D = String(d.getDate()).padStart(2, '0');
  var h = String(d.getHours()).padStart(2, '0');
  var m = String(d.getMinutes()).padStart(2, '0');
  return M + '/' + D + ' ' + h + ':' + m;
}

// ========== 骨架屏 ==========

function showSkeleton() {
  var list = $('question_list');
  if (!list) return;
  var items = [];
  for (var i = 0; i < 4; i++) {
    items.push(
      '<div class="q-skeleton-item">' +
        '<div class="uk-skeleton" style="width:60%;height:15px;margin-bottom:10px"></div>' +
        '<div class="uk-skeleton" style="width:92%;height:34px;margin-bottom:6px"></div>' +
        '<div class="uk-skeleton" style="width:88%;height:34px;margin-bottom:6px"></div>' +
        '<div class="uk-skeleton" style="width:84%;height:34px;margin-bottom:6px"></div>' +
      '</div>'
    );
  }
  list.innerHTML = '<div class="q-skeleton-list">' + items.join('') + '</div>';
  list.style.display = 'flex';
  var single = $('question_single');
  if (single) single.style.display = 'none';
  $('exam_toolbar').style.display = 'none';
  $('timer_bar').style.display = 'none';
  $('submit_wrap').style.display = 'none';
  $('question_area').className = 'exam-questions mode-list';
}

function hideSkeleton() {
  var list = $('question_list');
  if (list) list.innerHTML = '';
}

// ========== 课程和资料 ==========

async function loadExamPrepCourses() {
  var rows = await window.electronAPI.courses.list();
  var sel = $('course_select');
  if (!sel) return;
  sel.innerHTML = '<option value="">请选择课程</option>';
  rows.forEach(function (c) {
    var o = document.createElement('option');
    o.value = c.id;
    o.textContent = c.name;
    sel.appendChild(o);
  });
  if (sel.value) onCourseChange();
}

async function onCourseChange() {
  var courseId = Number($('course_select').value);
  loadHistory().catch(function () {});
  var dropdown = $('mat_dropdown');
  var list = $('mat_check_list');
  if (!dropdown) return;

  // Always show the dropdown
  dropdown.style.display = 'block';

  if (!Number.isFinite(courseId)) {
    if (list) list.innerHTML = '<span style="font-size:12px;color:#94a3b8;padding:4px 6px;">请先选择课程</span>';
    materialsCache = [];
    updateMatTriggerText();
    return;
  }
  try {
    materialsCache = await window.electronAPI.materials.listByCourse(courseId);
  } catch (e) {
    materialsCache = [];
  }
  if (!materialsCache.length) {
    if (list) list.innerHTML = '<span style="font-size:12px;color:#94a3b8;padding:4px 6px;">该课程暂无资料</span>';
    updateMatTriggerText();
    return;
  }
  if (list) {
    list.innerHTML = materialsCache.map(function (m) {
      return '<label class="mat-check-item">' +
        '<input type="checkbox" value="' + m.id + '" />' +
        escapeHtml(m.title || ('资料#' + m.id)) +
        '</label>';
    }).join('');
    list.querySelectorAll('.mat-check-item').forEach(function (item) {
      item.addEventListener('click', function (e) {
        e.stopPropagation();
        var cb = item.querySelector('input');
        if (!cb) return;
        cb.checked = !cb.checked;
        if (cb.checked) item.classList.add('checked');
        else item.classList.remove('checked');
        updateMatTriggerText();
      });
    });
  }
  updateMatTriggerText();
}

function toggleMatDropdown(e) {
  e.stopPropagation();
  var dd = $('mat_dropdown');
  if (!dd) return;
  dd.classList.toggle('open');
}

function updateMatTriggerText() {
  var el = $('mat_trigger_text');
  if (!el) return;
  var courseId = Number($('course_select').value);
  if (!Number.isFinite(courseId)) {
    el.textContent = '请先选择课程';
    return;
  }
  if (!materialsCache.length) {
    el.textContent = '无可用资料';
    return;
  }
  var selected = getSelectedMaterialIds();
  el.textContent = selected.length ? '已选 ' + selected.length + ' 项' : '全部资料';
}

function getSelectedMaterialIds() {
  var list = $('mat_check_list');
  if (!list) return [];
  var ids = [];
  list.querySelectorAll('input[type="checkbox"]:checked').forEach(function (cb) {
    var id = Number(cb.value);
    if (Number.isFinite(id)) ids.push(id);
  });
  return ids;
}

function getSelectedQuestionTypes() {
  var types = [];
  if ($('type_single') && $('type_single').checked) types.push('single_choice');
  if ($('type_tf') && $('type_tf').checked) types.push('true_false');
  return types.length ? types : ['single_choice', 'true_false'];
}

// 题型按钮切换（同步隐藏 checkbox）
window.toggleType = function (btn) {
  btn.classList.toggle('active');
  var type = btn.dataset.type;
  var cbId = type === 'single_choice' ? 'type_single' : 'type_tf';
  var cb = $(cbId);
  if (cb) cb.checked = btn.classList.contains('active');
};

function hideScoreCard() {
  var card = $('score_card');
  if (card) card.className = 'score-card';
}

function validateGenParams() {
  var courseId = Number($('course_select').value);
  var countRaw = String($('count_input').value || '').trim();
  var count = Number(countRaw);
  if (!Number.isFinite(courseId)) {
    window.ukAlert('请先选择课程');
    return null;
  }
  if (!Number.isFinite(count) || count < 5 || count > 30) {
    window.ukAlert('题量需在 5 - 30 之间');
    return null;
  }
  var types = getSelectedQuestionTypes();
  if (!types.length) {
    window.ukAlert('请至少选一种题型');
    return null;
  }
  return { courseId: courseId, count: count, materialIds: getSelectedMaterialIds(), questionTypes: types };
}

// ========== 答案追踪 ==========

function recordAnswer(questionId, value) {
  if (questionId != null && value != null) {
    answersMap[questionId] = value;
  }
}

function getAnswersArray() {
  return Object.keys(answersMap).map(function (qid) {
    return { questionId: Number(qid), answer: answersMap[qid] };
  }).filter(function (x) { return x.answer != null && x.answer !== ''; });
}

function isQuestionAnswered(questionId) {
  return answersMap[questionId] != null && answersMap[questionId] !== '';
}

function resetAnswers() {
  answersMap = {};
  paperSubmitted = false;
}

// ========== 选项构建（共享） ==========

function buildOptionsHTML(q, idx) {
  var isTf = q.questionType === 'true_false';
  var options = q.options || [];
  return options.map(function (opt, i) {
    var raw = String(opt || '');
    var value = isTf ? raw.toLowerCase() : String.fromCharCode(65 + i);
    var label = isTf
      ? (raw.toLowerCase() === 'true' ? '正确' : '错误')
      : raw;
    var key = isTf ? (raw.toLowerCase() === 'true' ? 'A' : 'B') : String.fromCharCode(65 + i);
    return { value: value, label: label, key: key, index: i };
  });
}

// ========== 列表模式渲染 ==========

function renderQuestionList() {
  var box = $('question_list');
  var submitWrap = $('submit_wrap');
  if (!box) return;
  box.innerHTML = '';
  if (!questions.length) {
    if (submitWrap) submitWrap.style.display = 'none';
    return;
  }
  questions.forEach(function (q, idx) {
    var optsData = buildOptionsHTML(q, idx);
    var optsHtml = optsData.map(function (opt) {
      var checked = answersMap[q.id] === opt.value ? ' checked' : '';
      return '<label class="opt" data-qid="' + q.id + '" data-value="' + escapeHtml(opt.value) + '">' +
        '<input type="radio" name="q_' + q.id + '" value="' + escapeHtml(opt.value) + '" data-qid="' + q.id + '"' + checked + ' />' +
        '<span class="opt-key">' + opt.key + '.</span>' +
        '<span class="opt-text">' + escapeHtml(opt.label) + '</span>' +
      '</label>';
    }).join('');
    var item = document.createElement('div');
    item.className = 'q-item';
    item.dataset.qid = String(q.id);
    item.innerHTML = '<div class="q-title">' + (idx + 1) + '. ' + escapeHtml(q.question) + '</div>' +
      '<div class="opt-list">' + optsHtml + '</div>' +
      '<div class="q-result" data-result-for="' + q.id + '"></div>' +
      '<span class="q-explanation-toggle" data-explanation-toggle="' + q.id + '" onclick="toggleExplanation(event,\'' + q.id + '\')">查看解析</span>' +
      '<div class="q-explanation" data-explanation-for="' + q.id + '"></div>';
    box.appendChild(item);
  });
  // 绑定选项点击事件
  box.querySelectorAll('.opt').forEach(function (optEl) {
    optEl.addEventListener('click', function () {
      var radio = optEl.querySelector('input[type="radio"]');
      if (radio) {
        radio.checked = true;
        var qid = Number(radio.dataset.qid);
        recordAnswer(qid, radio.value);
        updateNavigator();
      }
    });
  });
  if (submitWrap) submitWrap.style.display = 'flex';
}

// ========== 单题模式渲染 ==========

function renderSingleQuestion() {
  var q = questions[currentIndex];
  if (!q) return;
  $('single_q_num').textContent = (currentIndex + 1) + ' / ' + questions.length;
  $('single_q_text').textContent = q.question;
  var typeBadge = $('single_q_type');
  if (typeBadge) {
    typeBadge.textContent = q.questionType === 'true_false' ? '判断题' : '单选题';
  }
  var optsData = buildOptionsHTML(q, currentIndex);
  var selectedValue = answersMap[q.id];
  var optsHtml = optsData.map(function (opt) {
    var cls = 'q-single-opt';
    if (selectedValue === opt.value) cls += ' selected';
    return '<div class="' + cls + '" data-value="' + escapeHtml(opt.value) + '" data-qid="' + q.id + '">' +
      '<span class="opt-letter">' + opt.key + '</span>' +
      '<span class="opt-body">' + escapeHtml(opt.label) + '</span>' +
    '</div>';
  }).join('');
  $('single_q_options').innerHTML = optsHtml;
  // 绑定点击
  $('single_q_options').querySelectorAll('.q-single-opt').forEach(function (el) {
    el.addEventListener('click', function () {
      var val = el.dataset.value;
      var qid = Number(el.dataset.qid);
      recordAnswer(qid, val);
      // 更新选中态
      el.parentElement.querySelectorAll('.q-single-opt').forEach(function (s) { s.classList.remove('selected'); });
      el.classList.add('selected');
      updateNavigator();
    });
  });
  // 结果
  var resultEl = $('single_q_result');
  if (paperSubmitted && resultEl) {
    var wrong = submittedWrongById && submittedWrongById.get(q.id);
    var card = $('single_card');
    if (card) {
      card.classList.remove('correct', 'wrong');
      if (wrong) {
        card.classList.add('wrong');
        var right = String(wrong.rightAnswer || '').toUpperCase();
        resultEl.textContent = '✗ 错误（正确答案：' + (right || '无') + '）';
      } else {
        card.classList.add('correct');
        resultEl.textContent = '✓ 正确';
      }
    }
  } else if (resultEl) {
    resultEl.textContent = '';
    var card = $('single_card');
    if (card) card.classList.remove('correct', 'wrong');
  }
  // 解析
  var explToggle = $('single_q_explanation_toggle');
  var explBox = $('single_q_explanation');
  if (paperSubmitted && explToggle && explBox) {
    var expl = q.explanation;
    if (expl) {
      explToggle.style.display = 'inline-block';
      explBox.textContent = expl;
    } else {
      explToggle.style.display = 'none';
      explBox.textContent = '';
    }
  } else if (explToggle && explBox) {
    explToggle.style.display = 'none';
    explBox.textContent = '';
  }
  // 按钮状态
  $('btn_prev_q').disabled = (currentIndex === 0);
  $('btn_next_q').disabled = (currentIndex === questions.length - 1);
  updateNavigator();
}

function navigateSingle(delta) {
  var newIdx = currentIndex + delta;
  if (newIdx < 0 || newIdx >= questions.length) return;
  recordQuestionTime();
  currentIndex = newIdx;
  renderSingleQuestion();
}

// ========== 模式切换 ==========

function switchMode(mode) {
  if (mode === viewMode || !questions.length) return;
  viewMode = mode;

  document.querySelectorAll('.mode-btn').forEach(function (btn) {
    btn.classList.toggle('active', btn.dataset.mode === mode);
  });

  var area = $('question_area');
  area.className = 'exam-questions mode-' + mode;

  if (mode === 'list') {
    $('question_list').style.display = '';
    $('question_single').style.display = 'none';
    renderQuestionList();
    // 恢复滚动位置
    if (questions.length > currentIndex) {
      var target = document.querySelector('#question_list .q-item[data-qid="' + questions[currentIndex].id + '"]');
      if (target) {
        setTimeout(function () { target.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, 50);
      }
    }
  } else {
    recordQuestionTime();
    $('question_list').style.display = 'none';
    $('question_single').style.display = '';
    activeQuestionStart = Date.now();
    renderSingleQuestion();
  }
  updateNavigator();
}

// ========== 题号导航器 ==========

function renderNavigator() {
  var nav = $('q_navigator');
  var counter = $('q_counter');
  if (!nav || !questions.length) return;
  var answeredCount = 0;
  var html = '';
  questions.forEach(function (q, i) {
    var cls = 'q-nav-dot';
    if (i === currentIndex) cls += ' active';
    if (paperSubmitted) {
      if (submittedWrongById && submittedWrongById.has(q.id)) cls += ' wrong';
      else if (isQuestionAnswered(q.id)) cls += ' correct';
      else cls += ' unanswered';
    } else if (isQuestionAnswered(q.id)) {
      cls += ' answered';
      answeredCount++;
    }
    var label = i + 1;
    html += '<span class="' + cls + '" data-index="' + i + '" title="第' + label + '题">' + label + '</span>';
  });
  nav.innerHTML = html;
  if (counter) {
    if (!paperSubmitted) {
      counter.textContent = '已答 ' + answeredCount + ' / ' + questions.length;
    } else {
      counter.textContent = '';
    }
  }
  // 绑定点击
  nav.querySelectorAll('.q-nav-dot').forEach(function (dot) {
    dot.addEventListener('click', function () {
      var idx = Number(dot.dataset.index);
      if (!Number.isFinite(idx)) return;
      if (viewMode === 'single') {
        recordQuestionTime();
        currentIndex = idx;
        renderSingleQuestion();
      } else {
        currentIndex = idx;
        updateNavigator();
        var target = document.querySelector('#question_list .q-item[data-qid="' + questions[idx].id + '"]');
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  });
}

function updateNavigator() {
  var nav = $('q_navigator');
  var counter = $('q_counter');
  if (!nav || !questions.length) return;
  var answeredCount = 0;
  var dots = nav.querySelectorAll('.q-nav-dot');
  dots.forEach(function (dot, i) {
    var q = questions[i];
    dot.classList.remove('active', 'answered', 'correct', 'wrong', 'unanswered');
    if (i === currentIndex) dot.classList.add('active');
    if (paperSubmitted) {
      if (submittedWrongById && submittedWrongById.has(q.id)) dot.classList.add('wrong');
      else if (isQuestionAnswered(q.id)) dot.classList.add('correct');
      else dot.classList.add('unanswered');
    } else if (isQuestionAnswered(q.id)) {
      dot.classList.add('answered');
      answeredCount++;
    }
  });
  if (counter && !paperSubmitted) {
    counter.textContent = '已答 ' + answeredCount + ' / ' + questions.length;
  }
}

function selectOptionByKeyboard(qIndex, optIndex) {
  var q = questions[qIndex];
  if (!q) return;
  var optsData = buildOptionsHTML(q, qIndex);
  if (optIndex >= optsData.length) return;
  var selected = optsData[optIndex];
  recordAnswer(q.id, selected.value);

  if (viewMode === 'single') {
    var container = $('single_q_options');
    if (container) {
      container.querySelectorAll('.q-single-opt').forEach(function (el) {
        el.classList.toggle('selected', el.dataset.value === selected.value);
      });
    }
  } else {
    // 更新列表中的 radio
    var radio = document.querySelector('#question_list input[type="radio"][data-qid="' + q.id + '"][value="' + escapeHtml(selected.value) + '"]');
    if (radio) radio.checked = true;
  }
  updateNavigator();
}

// ========== 生成和提交 ==========

async function generateExam() {
  var params = validateGenParams();
  if (!params) return;
  hideScoreCard();
  showSkeleton();
  setExamPrepStatus('生成题目中...');
  try {
    var res = await window.electronAPI.exam.generate(params);
    paperId = res?.paperId || null;
    questions = res?.questions || [];
    lastGenParams = { courseId: params.courseId, count: params.count };
    lastGenParams._materialIds = params.materialIds;
    lastGenParams._questionTypes = params.questionTypes;
    resetAnswers();
    currentIndex = 0;
    viewMode = 'single';
    document.querySelectorAll('.mode-btn').forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.mode === 'single');
    });

    hideSkeleton();
    var configCard = $('config_card');
    if (configCard) configCard.style.display = 'none';
    var main = document.querySelector('.exam-main');
    if (main) main.classList.add('exam-mode');
    $('question_area').className = 'exam-questions mode-single';
    $('question_single').style.display = '';
    $('question_list').style.display = 'none';
    renderSingleQuestion();
    renderNavigator();
    startTimer();
    $('exam_toolbar').style.display = 'flex';
    if ($('submit_wrap')) $('submit_wrap').style.display = 'flex';
    setExamPrepStatus('已生成 ' + questions.length + ' 题，作答后点「提交批改」');
  } catch (e) {
    hideSkeleton();
    setExamPrepStatus('生成失败');
    window.ukAlert(e.message || e);
  }
}

function backToConfig() {
  stopTimer();
  paperId = null;
  questions = [];
  paperSubmitted = false;
  submittedWrongById = null;
  resetAnswers();

  var main = document.querySelector('.exam-main');
  if (main) main.classList.remove('exam-mode');
  var configCard = $('config_card');
  if (configCard) configCard.style.display = '';
  $('timer_bar').style.display = 'none';
  $('exam_toolbar').style.display = 'none';
  hideScoreCard();
  $('question_area').className = 'exam-questions mode-list';
  $('question_single').style.display = 'none';
  $('question_list').style.display = '';
  $('question_list').innerHTML = '';
  $('q_navigator').innerHTML = '';
  if ($('q_counter')) $('q_counter').textContent = '';
  if ($('submit_wrap')) $('submit_wrap').style.display = 'none';

  setExamPrepStatus('已返回出卷界面，可重新配置');
  loadHistory().catch(function () {});
}

function regenerateExam() {
  if (lastGenParams) {
    $('course_select').value = String(lastGenParams.courseId);
    $('count_input').value = String(lastGenParams.count);
    var slider = $('count_slider');
    if (slider) slider.value = lastGenParams.count;
    if (lastGenParams._materialIds && lastGenParams._materialIds.length) {
      onCourseChange().then(function () {
        var list = $('mat_check_list');
        if (!list) return;
        list.querySelectorAll('input[type="checkbox"]').forEach(function (cb) {
          cb.checked = lastGenParams._materialIds.indexOf(Number(cb.value)) >= 0;
          var item = cb.closest('.mat-check-item');
          if (item) { if (cb.checked) item.classList.add('checked'); else item.classList.remove('checked'); }
        });
        updateMatTriggerText();
      });
    }
    if (lastGenParams._questionTypes) {
      if ($('type_single')) $('type_single').checked = lastGenParams._questionTypes.indexOf('single_choice') >= 0;
      if ($('type_tf')) $('type_tf').checked = lastGenParams._questionTypes.indexOf('true_false') >= 0;
      // 同步 toggle 按钮
      document.querySelectorAll('.type-toggle').forEach(function (tgl) {
        var wantActive = lastGenParams._questionTypes.indexOf(tgl.dataset.type) >= 0;
        tgl.classList.toggle('active', wantActive);
      });
    }
  }
  generateExam();
}

var submittedWrongById = null;

async function submitExam() {
  if (!paperId || !questions.length) { window.ukAlert('请先生成题目'); return; }
  var answers = getAnswersArray();
  if (!answers.length) { window.ukAlert('请至少作答一题'); return; }
  if (answers.length < questions.length) {
    var ok = await window.ukConfirm({
      title: '还有题没答',
      body: '已作答 ' + answers.length + ' / ' + questions.length + ' 题，未作答的将记为错误。是否继续提交？',
      okText: '提交',
      cancelText: '继续作答',
    });
    if (!ok) return;
  }
  setExamPrepStatus('批改中...');
  stopTimer();
  try {
    var skipCheckbox = $('skip_cards_checkbox');
    var skipCards = skipCheckbox ? !skipCheckbox.checked : false;
    var res = await window.electronAPI.exam.submit({ paperId: paperId, answers: answers, skipCards: skipCards });
    paperSubmitted = true;
    submittedWrongById = new Map((res?.wrongItems || []).map(function (w) { return [Number(w.questionId), w]; }));
    renderScoreCard(res);

    // 列表模式：标注对错 + 解析
    Array.from(document.querySelectorAll('#question_list .q-item')).forEach(function (item) {
      var qid = Number(item.dataset.qid);
      var resultEl = item.querySelector('.q-result[data-result-for="' + qid + '"]');
      var explToggle = item.querySelector('.q-explanation-toggle');
      var explBox = item.querySelector('.q-explanation');
      var wrong = submittedWrongById.get(qid);
      var q = questions.find(function (x) { return x.id === qid; });
      item.classList.remove('correct', 'wrong');
      if (!resultEl) return;
      if (wrong) {
        item.classList.add('wrong');
        resultEl.textContent = '✗ 错误（正确答案：' + (String(wrong.rightAnswer || '').toUpperCase() || '无') + '）';
      } else {
        item.classList.add('correct');
        resultEl.textContent = '✓ 正确';
      }
      if (explToggle && explBox && q && q.explanation) {
        explBox.textContent = q.explanation;
        explToggle.classList.add('visible');
      }
    });

    // 单题模式：刷新当前卡片
    if (viewMode === 'single') {
      var card = $('single_card');
      var resultEl = $('single_q_result');
      var explToggle = $('single_q_explanation_toggle');
      var explBox = $('single_q_explanation');
      if (card && resultEl) {
        var q = questions[currentIndex];
        var wrong = q ? submittedWrongById.get(q.id) : null;
        card.classList.remove('correct', 'wrong');
        if (wrong) {
          card.classList.add('wrong');
          resultEl.textContent = '✗ 错误（正确答案：' + (String(wrong.rightAnswer || '').toUpperCase() || '无') + '）';
        } else {
          card.classList.add('correct');
          resultEl.textContent = '✓ 正确';
        }
        if (explToggle && explBox && q && q.explanation) {
          explBox.textContent = q.explanation;
          explToggle.style.display = 'inline-block';
        }
      }
    }

    var submit = $('submit_wrap'); if (submit) submit.style.display = 'none';
    updateNavigator();
    setExamPrepStatus('批改完成 - 错题已收入今日复习池（新增 ' + (res?.createdCards || 0) + ' 张）');

    // 存储用时到 localStorage
    if (paperId) {
      try {
        var stored = JSON.parse(localStorage.getItem('exam_timers') || '{}');
        stored['p_' + paperId] = { elapsed: totalElapsedSec, perQ: perQuestionTimes, date: new Date().toISOString() };
        localStorage.setItem('exam_timers', JSON.stringify(stored));
      } catch (ex) {}
    }

    loadHistory().catch(function () {});
  } catch (e) {
    setExamPrepStatus('批改失败');
    window.ukAlert(e.message || e);
  }
}

function renderScoreCard(res) {
  var card = $('score_card');
  if (!card) return;
  var score = Number(res?.score || 0);
  var correct = Number(res?.correct || 0);
  var total = Number(res?.total || 0);
  var wrong = Math.max(0, total - correct);
  var passed = score >= 60;
  card.className = 'score-card shown ' + (passed ? 'pass' : 'fail');
  $('score_big').innerHTML = score + '<small>分</small>';

  var iconHtml = passed
    ? '<svg class="score-icon pass"><use href="#icon-check"/></svg>'
    : '<svg class="score-icon fail"><use href="#icon-spark"/></svg>';
  $('score_title').innerHTML = iconHtml + ' ' + (passed ? '过关' : '加把劲')
    + ' - ' + correct + '/' + total + ' 题';
  $('score_sub').textContent = '错题 ' + wrong + ' 道，已新增到今日复习池'
    + (res?.updatedCards ? '（含 ' + res.updatedCards + ' 张已存在的卡更新）' : '');
}

function scrollToWrong() {
  if (viewMode === 'single') {
    // 找到第一个错题
    for (var i = 0; i < questions.length; i++) {
      if (submittedWrongById && submittedWrongById.has(questions[i].id)) {
        recordQuestionTime();
        currentIndex = i;
        renderSingleQuestion();
        return;
      }
    }
    window.ukToast('本次没有错题', 'success');
    return;
  }
  var first = document.querySelector('#question_list .q-item.wrong');
  if (first) first.scrollIntoView({ behavior: 'smooth', block: 'center' });
  else window.ukToast('本次没有错题', 'success');
}

// ========== 抽屉历史 ==========

function openDrawer() {
  $('history_drawer').classList.add('open');
  $('drawer_backdrop').classList.add('open');
}

function closeDrawer() {
  $('history_drawer').classList.remove('open');
  $('drawer_backdrop').classList.remove('open');
}

async function loadHistory() {
  var courses = [];
  try {
    courses = await window.electronAPI.exam.listAttempts({ limit: 100 });
  } catch (e) {
    return;
  }
  renderHistory(courses);
}

function renderHistory(courses) {
  var body = $('drawer_body');
  if (!body) return;

  if (!courses || !courses.length) {
    body.innerHTML = '<div class="drawer-empty">暂无模考记录<br><span style="font-size:11px;color:#94a3b8">完成第一次模考后记录将出现在这里</span></div>';
    if ($('drawer_total')) $('drawer_total').textContent = '0 次';
    if ($('drawer_badge')) $('drawer_badge').textContent = '0';
    if ($('history_trigger')) $('history_trigger').style.display = 'none';
    return;
  }

  var totalAttempts = 0;
  var timerStore = {};
  try {
    timerStore = JSON.parse(localStorage.getItem('exam_timers') || '{}');
  } catch (ex) {}

  var html = '';
  courses.forEach(function (course) {
    var courseAttempts = 0;
    var papersHtml = '';
    course.papers.forEach(function (p) {
      var matLabel = (p.materialNames && p.materialNames.length)
        ? escapeHtml(p.materialNames.join('、'))
        : '全部资料';

      var attempts = p.attempts || [];
      attempts.forEach(function (a) {
        totalAttempts++;
        courseAttempts++;
        var scoreCls = a.score >= 60 ? 'pass' : 'fail';
        papersHtml += '<div class="dr-attempt" data-paper-id="' + p.paperId + '" data-course-id="' + course.courseId + '">' +
          '<span class="dr-attempt-date">' + formatDate(a.submittedAt) + '</span>' +
          '<span class="dr-attempt-score ' + scoreCls + '">' + a.score + '</span>' +
          '<span class="dr-attempt-detail">' + a.correct + '/' + (a.total || p.total) + ' · ' + escapeHtml(matLabel) + '</span>' +
          '<span class="dr-attempt-acts">' +
            '<button class="dr-btn" onclick="retakeExam(' + p.paperId + ',' + course.courseId + ')" title="重做">' +
              '<svg><use href="#icon-retake"/></svg>' +
            '</button>' +
            '<button class="dr-btn del" onclick="deletePaper(' + p.paperId + ')" title="删除">' +
              '<svg><use href="#icon-trash"/></svg>' +
            '</button>' +
          '</span>' +
        '</div>';
      });
    });

    if (papersHtml) {
      html += '<div class="dr-course">' +
        '<div class="dr-course-header" onclick="toggleDrawerCourse(this)">' +
          '<svg class="dr-chevron"><use href="#icon-chevron-right"/></svg>' +
          '<span class="dr-course-name" title="' + escapeHtml(course.courseName || '未命名课程') + '">' + escapeHtml(course.courseName || '未命名课程') + '</span>' +
          '<span class="dr-course-count">' + courseAttempts + ' 次</span>' +
        '</div>' +
        '<div class="dr-course-body">' + papersHtml + '</div>' +
      '</div>';
    }
  });

  body.innerHTML = html || '<div class="drawer-empty">暂无记录</div>';
  if ($('drawer_total')) $('drawer_total').textContent = totalAttempts + ' 次';
  if ($('drawer_badge')) $('drawer_badge').textContent = totalAttempts;
  if ($('history_trigger')) $('history_trigger').style.display = totalAttempts ? '' : 'none';
}

async function deletePaper(paperIdArg) {
  try {
    await window.electronAPI.exam.deletePaper({ paperId: paperIdArg });
    loadHistory();
  } catch (e) {
    window.ukToast('删除失败', 'error');
  }
}

async function retakeExam(retakePaperId, courseId) {
  setExamPrepStatus('加载试卷中...');
  closeDrawer();
  hideScoreCard();
  stopTimer();
  resetAnswers();
  paperSubmitted = false;
  submittedWrongById = null;
  currentIndex = 0;
  viewMode = 'single';

  // 先清空 paperId 和 questions，防止异步加载失败时残留旧数据
  paperId = null;
  questions = [];

  document.querySelectorAll('.mode-btn').forEach(function (btn) {
    btn.classList.toggle('active', btn.dataset.mode === 'single');
  });
  try {
    var res = await window.electronAPI.exam.getPaper({ paperId: retakePaperId });
    if (!res || !res.questions || !res.questions.length) {
      window.ukAlert('该试卷无题目');
      backToConfig();
      return;
    }
    paperId = retakePaperId;
    questions = res.questions;
    if (Number.isFinite(courseId)) {
      var cs = $('course_select');
      if (cs) cs.value = String(courseId);
    }
    lastGenParams = { courseId: courseId, count: questions.length };
    if (res.paper && res.paper.scopeJson) {
      try {
        var scope = JSON.parse(res.paper.scopeJson);
        if (Array.isArray(scope.materialIds)) lastGenParams._materialIds = scope.materialIds;
      } catch (_e) {}
    }
    var types = [];
    questions.forEach(function (q) {
      if (q.questionType === 'single_choice' && types.indexOf('single_choice') < 0) types.push('single_choice');
      if (q.questionType === 'true_false' && types.indexOf('true_false') < 0) types.push('true_false');
    });
    lastGenParams._questionTypes = types.length ? types : ['single_choice', 'true_false'];

    var configCard = $('config_card');
    if (configCard) configCard.style.display = 'none';
    var main = document.querySelector('.exam-main');
    if (main) main.classList.add('exam-mode');
    var qa = $('question_area');
    if (qa) qa.className = 'exam-questions mode-single';
    var qs = $('question_single');
    if (qs) qs.style.display = '';
    var ql = $('question_list');
    if (ql) ql.style.display = 'none';
    renderSingleQuestion();
    renderNavigator();
    startTimer();
    var tb = $('exam_toolbar');
    if (tb) tb.style.display = 'flex';
    if ($('submit_wrap')) $('submit_wrap').style.display = 'flex';
    setExamPrepStatus('已加载试卷（' + questions.length + ' 题），作答后点「提交批改」');
  } catch (e) {
    setExamPrepStatus('加载失败');
    window.ukAlert(e.message || e);
    backToConfig();
  }
}

// ========== 全局挂载 ==========

function toggleDrawerCourse(headerEl) {
  var section = headerEl.parentElement;
  section.classList.toggle('open');
}

window.generateExam = generateExam;
window.submitExam = submitExam;
window.backToConfig = backToConfig;
window.regenerateExam = regenerateExam;
window.scrollToWrong = scrollToWrong;
window.onCourseChange = onCourseChange;
window.retakeExam = retakeExam;
window.deletePaper = deletePaper;
window.switchMode = switchMode;
window.navigateSingle = navigateSingle;
window.toggleMatDropdown = toggleMatDropdown;
window.toggleDrawerCourse = toggleDrawerCourse;
window.openDrawer = openDrawer;
window.closeDrawer = closeDrawer;

window.toggleExplanation = function (event, qid) {
  event.stopPropagation();
  var el = document.querySelector('.q-explanation[data-explanation-for="' + qid + '"]');
  if (el) el.classList.toggle('shown');
};

window.toggleSingleExplanation = function (event) {
  event.stopPropagation();
  var el = document.getElementById('single_q_explanation');
  if (el) el.classList.toggle('shown');
};

// ========== SPA 事件绑定（DOM 依赖，在 HTML 注入后调用）==========

function bindExamPrepEvents() {
  // ---- 题量滑块与数字输入双向同步 ----
  var slider = $('count_slider');
  var input = $('count_input');
  if (slider && input) {
    slider.addEventListener('input', function () {
      input.value = slider.value;
    });
    input.addEventListener('input', function () {
      var val = Number(input.value);
      if (Number.isFinite(val) && val >= 5 && val <= 30) {
        slider.value = val;
      }
    });
    input.addEventListener('change', function () {
      var val = Number(input.value);
      if (!Number.isFinite(val) || val < 5) input.value = 5;
      if (val > 30) input.value = 30;
      slider.value = input.value;
    });
  }

  // ---- 点击其他区域关闭资料下拉 ----
  document.addEventListener('click', function (e) {
    var dd = $('mat_dropdown');
    if (!dd) return;
    if (!dd.contains(e.target)) {
      dd.classList.remove('open');
    }
  });

  // ---- 键盘操作 ----
  examPrepKeydownHandler = function (e) {
    var tag = (e.target && e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (!questions.length) return;

    var key = e.key.toUpperCase();
    // 选项快捷键 A-D 或 1-4
    var optMap = { 'A': 0, 'B': 1, 'C': 2, 'D': 3, '1': 0, '2': 1, '3': 2, '4': 3 };
    if (key in optMap && !paperSubmitted) {
      e.preventDefault();
      selectOptionByKeyboard(currentIndex, optMap[key]);
      return;
    }
    // 单题模式导航
    if (viewMode === 'single') {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        navigateSingle(-1);
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        navigateSingle(1);
      } else if (e.key === 'Enter' && currentIndex === questions.length - 1 && !paperSubmitted) {
        e.preventDefault();
        submitExam();
      }
    }
  };
  document.addEventListener('keydown', examPrepKeydownHandler);
}

// ========== SPA 挂载 / 卸载 ==========

window.mountExamPrep = async function () {
  document.getElementById('app-content-container').innerHTML = '<div class="exam-prep-container"><div class="container"><div class="exam-main"><button class="history-trigger" id="history_trigger" onclick="openDrawer()"><svg><use href="#icon-list"/></svg><span>模考记录</span><span class="badge" id="drawer_badge">0</span></button><div class="config-card" id="config_card"><div class="config-header"><h2><svg style="width:20px;height:20px;vertical-align:-3px"><use href="#icon-spark"/></svg>模考出卷</h2><p class="subtitle">选择课程、资料和题型，生成专属模考卷</p></div><div class="config-body"><div class="config-section"><label><svg><use href="#icon-book"/></svg>选择课程</label><select id="course_select" class="uk-select" onchange="onCourseChange()"><option value="">请选择课程</option></select></div><div class="config-section"><label><svg><use href="#icon-tag"/></svg>限定资料</label><div class="mat-dropdown" id="mat_dropdown"><button class="mat-dropdown-trigger" id="mat_trigger" onclick="toggleMatDropdown(event)"><span id="mat_trigger_text">全部资料</span><svg class="mat-dd-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg></button><div class="mat-dropdown-panel" id="mat_panel"><div class="mat-panel-list" id="mat_check_list"></div></div></div></div><div class="config-section"><label><svg><use href="#icon-layers"/></svg>题量</label><div class="count-slider-wrap"><input type="range" id="count_slider" min="5" max="30" value="10" /><input id="count_input" class="uk-input" type="number" min="5" max="30" value="10" /></div></div><div class="config-section"><label><svg><use href="#icon-grid"/></svg>题型</label><div class="type-toggle-group"><button class="type-toggle active" data-type="single_choice" onclick="toggleType(this)">单选</button><button class="type-toggle active" data-type="true_false" onclick="toggleType(this)">判断</button></div><input type="checkbox" id="type_single" checked style="display:none" /><input type="checkbox" id="type_tf" checked style="display:none" /></div><div class="config-footer"><button class="btn" onclick="generateExam()"><svg style="width:16px;height:16px"><use href="#icon-spark"/></svg>生成题目</button><span id="status" class="status-line">就绪</span></div></div></div><div id="timer_bar"><svg class="timer-icon"><use href="#icon-clock"/></svg><span id="timer_elapsed">00:00</span><span class="timer-sep">&middot;</span><span id="timer_question_time" style="display:none"></span></div><div id="exam_toolbar"><button class="btn-back" onclick="backToConfig()" title="返回出卷"><svg><use href="#icon-chevron-left"/></svg><span>重新出卷</span></button><div class="mode-toggles"><button class="mode-btn active" data-mode="list" onclick="switchMode(\'list\')"><svg><use href="#icon-list"/></svg><span>列表</span></button><button class="mode-btn" data-mode="single" onclick="switchMode(\'single\')"><svg><use href="#icon-card"/></svg><span>单题</span></button></div><div id="q_navigator" class="q-navigator"></div><span id="q_counter" class="q-counter"></span></div><div id="score_card" class="score-card"><div class="score-big" id="score_big">0<small>分</small></div><div class="score-meta"><div class="score-meta-title" id="score_title">—</div><div class="score-meta-sub" id="score_sub">—</div></div><div class="score-actions"><button class="btn btn-ghost" onclick="scrollToWrong()">查看错题</button><button class="btn" onclick="regenerateExam()">再来一套</button></div></div><div id="question_area" class="exam-questions mode-list"><div id="question_list" class="q-list"></div><div id="question_single" class="q-single" style="display:none"><div id="single_card" class="q-single-card"><div class="q-single-header"><span id="single_q_num" class="q-single-num"></span><span id="single_q_type" class="uk-chip"></span></div><div id="single_q_text" class="q-single-text"></div><div id="single_q_options" class="q-single-options"></div><div id="single_q_result" class="q-single-result"></div><span class="q-single-explanation-toggle" id="single_q_explanation_toggle" onclick="toggleSingleExplanation(event)" style="display:none">查看解析</span><div class="q-single-explanation" id="single_q_explanation"></div></div><div class="q-single-nav"><button id="btn_prev_q" class="btn btn-ghost" onclick="navigateSingle(-1)"><svg><use href="#icon-chevron-left"/></svg><span>上一题</span></button><span id="single_q_hint" class="q-single-hint">按 A/B/C/D 或 1/2/3/4 选择 &middot; &larr; &rarr; 切换题目</span><button id="btn_next_q" class="btn btn-ghost" onclick="navigateSingle(1)"><span>下一题</span><svg><use href="#icon-chevron-right"/></svg></button></div></div></div><div id="submit_wrap" style="display:none; justify-content: flex-end; align-items: center; gap: 14px; width: 100%;"><label class="skip-cards-row"><input type="checkbox" id="skip_cards_checkbox" checked />错题回流到复习卡片</label><button class="btn" onclick="submitExam()">提交批改</button></div></div><div class="drawer-backdrop" id="drawer_backdrop" onclick="closeDrawer()"></div><div class="history-drawer" id="history_drawer"><div class="drawer-header"><h3><svg style="width:16px;height:16px;opacity:0.7"><use href="#icon-list"/></svg>模考记录<span class="drawer-total" id="drawer_total">0 次</span></h3><button class="drawer-close" onclick="closeDrawer()">&#x2715;</button></div><div class="drawer-body" id="drawer_body"><div class="drawer-empty">暂无记录</div></div></div></div><svg style="display:none" aria-hidden="true"><symbol id="icon-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></symbol><symbol id="icon-spark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.5 5.5L19 10l-5.5 1.5L12 17l-1.5-5.5L5 10l5.5-1.5z"/></symbol><symbol id="icon-clock" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></symbol><symbol id="icon-chevron-left" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></symbol><symbol id="icon-chevron-right" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></symbol><symbol id="icon-list" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="4" cy="6" r="1" fill="currentColor" stroke="none"/><circle cx="4" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="4" cy="18" r="1" fill="currentColor" stroke="none"/></symbol><symbol id="icon-card" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><line x1="3" y1="10" x2="21" y2="10"/></symbol><symbol id="icon-retake" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></symbol><symbol id="icon-trash" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></symbol><symbol id="icon-book" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/><line x1="12" y1="6" x2="12" y2="10"/></symbol><symbol id="icon-tag" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><circle cx="7" cy="7" r="1.5" fill="currentColor" stroke="none"/></symbol><symbol id="icon-layers" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 22 8.5 12 15 2 8.5 12 2"/><polyline points="2 15.5 12 22 22 15.5"/></symbol><symbol id="icon-grid" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></symbol></svg></div>';

  // 绑定 DOM 依赖的事件
  bindExamPrepEvents();

  // 初始化序列
  try {
    await Promise.all([
      (window.initGlobalModelSelect ? window.initGlobalModelSelect() : Promise.resolve()),
      loadExamPrepCourses(),
    ]);
    setExamPrepStatus('已加载课程，选择课程和题量后点「生成题目」');
    loadHistory().catch(function () {});
  } catch (e) {
    setExamPrepStatus('初始化失败');
    window.ukAlert(e.message || e);
  }
};

window.unmountExamPrep = function () {
  if (timerInterval) { clearInterval(timerInterval); timerInterval = null; }
  if (examPrepKeydownHandler) {
    document.removeEventListener('keydown', examPrepKeydownHandler);
    examPrepKeydownHandler = null;
  }
  document.getElementById('app-content-container').innerHTML = '';
};
