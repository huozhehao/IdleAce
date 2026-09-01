// 鉴权 / 主题 / header / ui-kit 已由 assets/*.js 处理

var courses = [];
var allMaterials = {}; // courseId -> materials[]
var selectedMaterialIds = [];
var selectedCourseId = null;
var currentSessionId = null;
var currentSessionCourseId = null;
var isAsking = false;
var pickerChecked = {}; // materialId -> true in picker
var renamingSessionId = null;

function setAiCopilotStatus(msg) { $('status').textContent = msg; }

function formatRelativeTime(dateStr) {
  if (!dateStr) return '';
  var d = new Date(dateStr.replace(' ', 'T') + (dateStr.includes('Z') ? '' : 'Z'));
  if (isNaN(d.getTime())) return '';
  var now = Date.now();
  var diff = now - d.getTime();
  var mins = Math.floor(diff / 60000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return mins + '分钟前';
  var hours = Math.floor(mins / 60);
  if (hours < 24) return hours + '小时前';
  var days = Math.floor(hours / 24);
  if (days < 7) return days + '天前';
  var months = Math.floor(days / 30);
  if (months < 12) return months + '个月前';
  return Math.floor(months / 12) + '年前';
}

// ---- Chat log rendering ----
function clearChatLog() {
  var log = $('answer_output');
  if (!log) return;
  log.innerHTML = ''
    + '<div class="chat-empty">'
    + '  <div class="chat-empty-icon"><svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="#60a5fa" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l1.5 5.5L19 9l-5.5 1.5L12 16l-1.5-5.5L5 9l5.5-1.5z"/><path d="M12 22v-6"/><path d="M8 20h8"/></svg></div>'
    + '  <div class="chat-empty-title">还没有对话</div>'
    + '  <div class="chat-empty-sub">点左上角「+ 新对话」开始，选择资料后即可针对资料提问。问题会基于知识库检索并附引用。</div>'
    + '</div>';
}

function ensureChatLogReady() {
  var log = $('answer_output');
  var empty = log.querySelector('.chat-empty');
  if (empty) empty.remove();
}

function appendMessage(role, text, citations) {
  citations = citations || [];
  ensureChatLogReady();
  var log = $('answer_output');
  var row = document.createElement('div');
  row.className = 'msg-row ' + role;

  var avatar = document.createElement('div');
  avatar.className = 'avatar ' + role;
  avatar.innerHTML = role === 'ai'
    ? '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l1.5 5.5L19 9l-5.5 1.5L12 16l-1.5-5.5L5 9l5.5-1.5z"/><path d="M12 22v-6"/><path d="M8 20h8"/></svg>'
    : '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 22c0-4 3.6-8 8-8s8 4 8 8"/></svg>';

  var wrap = document.createElement('div');
  wrap.className = 'bubble-wrap';

  var bubble = document.createElement('div');
  bubble.className = 'bubble ' + role;
  bubble.textContent = text || '';
  wrap.appendChild(bubble);

  if (role === 'ai' && citations.length) {
    var cite = document.createElement('div');
    cite.className = 'citation-mini';
    var citeLines = citations
      .map(function(c) { return '[#' + c.index + '] ' + escapeHtml(c.materialTitle || c.materialId || ''); })
      .join('<br/>');
    cite.innerHTML =
      '<details>' +
        '<summary><span class="citation-dot"></span><span>引用 ' + citations.length + '</span></summary>' +
        '<div class="citation-list">' + citeLines + '</div>' +
      '</details>';
    wrap.appendChild(cite);
  }

  if (role === 'user') {
    row.appendChild(wrap);
    row.appendChild(avatar);
  } else {
    row.appendChild(avatar);
    row.appendChild(wrap);
  }
  log.appendChild(row);
  log.scrollTop = log.scrollHeight;
}

function appendTypingIndicator() {
  ensureChatLogReady();
  var log = $('answer_output');
  var row = document.createElement('div');
  row.className = 'msg-row ai typing-row';
  row.id = 'typing_row';
  row.innerHTML =
    '<div class="avatar ai"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l1.5 5.5L19 9l-5.5 1.5L12 16l-1.5-5.5L5 9l5.5-1.5z"/><path d="M12 22v-6"/><path d="M8 20h8"/></svg></div>' +
    '<div class="bubble-wrap">' +
      '<div class="bubble ai">' +
        '<div class="ai-thinking-skel">' +
          '<span class="typing-indicator">' +
            '<span class="typing-dots" aria-hidden="true">' +
              '<span class="typing-dot"></span>' +
              '<span class="typing-dot"></span>' +
              '<span class="typing-dot"></span>' +
            '</span>' +
            '<span>检索知识库 · 推理中</span>' +
          '</span>' +
          '<div class="uk-skeleton"></div>' +
          '<div class="uk-skeleton"></div>' +
        '</div>' +
      '</div>' +
    '</div>';
  log.appendChild(row);
  log.scrollTop = log.scrollHeight;
}

function removeTypingIndicator() {
  var row = $('typing_row');
  if (row && row.parentNode) row.parentNode.removeChild(row);
}

function renderMessages(messages) {
  var log = $('answer_output');
  log.innerHTML = '';
  if (!messages || !messages.length) {
    log.innerHTML = '<div class="chat-empty">暂无消息记录</div>';
    return;
  }
  messages.forEach(function(m) {
    var role = m.role === 'user' ? 'user' : 'ai';
    appendMessage(role, m.content, role === 'ai' ? (m.citations || []) : []);
  });
}

// ---- Material tags ----
function renderMaterialTags() {
  var bar = $('material_tags_bar');
  var hint = $('no_materials_hint');
  // Remove existing tags
  var tags = bar.querySelectorAll('.material-tag');
  tags.forEach(function(t) { t.remove(); });

  if (!selectedMaterialIds.length) {
    if (hint) hint.style.display = '';
    return;
  }
  if (hint) hint.style.display = 'none';

  // Build material title lookup
  var titleMap = {};
  Object.keys(allMaterials).forEach(function(cid) {
    (allMaterials[cid] || []).forEach(function(m) {
      titleMap[m.id] = m.title || m.original_name || ('资料 #' + m.id);
    });
  });

  var pickBtn = bar.querySelector('.btn-pick-materials');
  selectedMaterialIds.forEach(function(mid) {
    var tag = document.createElement('span');
    tag.className = 'material-tag';
    tag.innerHTML =
      '<span>' + escapeHtml(titleMap[mid] || ('资料 #' + mid)) + '</span>' +
      '<span class="material-tag-remove" data-mid="' + mid + '">×</span>';
    bar.insertBefore(tag, pickBtn);
  });
}

function removeMaterialTag(mid) {
  var idx = selectedMaterialIds.indexOf(mid);
  if (idx >= 0) selectedMaterialIds.splice(idx, 1);
  renderMaterialTags();
  if (!selectedMaterialIds.length) {
    selectedCourseId = null;
    setAiCopilotStatus('未选择任何资料');
  }
}

// ---- Material picker ----
function openMaterialPicker() {
  // Check if we need to warn about switching
  if (currentSessionId && selectedCourseId && selectedMaterialIds.length) {
    // They already have materials; confirm if picking from different course
  }
  // Reset picker state
  pickerChecked = {};
  selectedMaterialIds.forEach(function(mid) { pickerChecked[mid] = true; });
  renderPickerMaterials();
  $('material_picker_overlay').classList.add('show');
}

function closeMaterialPicker() {
  $('material_picker_overlay').classList.remove('show');
}

async function confirmMaterialPicker() {
  var newSelected = [];
  Object.keys(pickerChecked).forEach(function(k) {
    if (pickerChecked[k]) newSelected.push(Number(k));
  });

  // Determine course of newly selected materials
  var newCourseId = null;
  if (newSelected.length) {
    var mid = newSelected[0];
    Object.keys(allMaterials).forEach(function(cid) {
      var found = (allMaterials[cid] || []).some(function(m) { return m.id === mid; });
      if (found) newCourseId = Number(cid);
    });
  }

  // If there's an active session and course/material changed, warn
  if (currentSessionId && selectedMaterialIds.length && newCourseId !== null && newCourseId !== selectedCourseId) {
    closeMaterialPicker();
    var ok = await window.ukConfirm({
      title: '切换课程/资料？',
      body: '将创建一个新对话，当前对话会被自动保存。',
      okText: '切换',
    });
    if (!ok) return;
    currentSessionId = null;
    currentSessionCourseId = null;
    clearChatLog();
  }

  selectedMaterialIds = newSelected;
  selectedCourseId = newCourseId;
  closeMaterialPicker();
  renderMaterialTags();
  if (selectedMaterialIds.length === 1) {
    var titleMap = {};
    Object.keys(allMaterials).forEach(function(cid) {
      (allMaterials[cid] || []).forEach(function(m) {
        titleMap[m.id] = m.title || m.original_name || ('资料 #' + m.id);
      });
    });
    setAiCopilotStatus('已选择：' + (titleMap[selectedMaterialIds[0]] || ''));
  } else if (selectedMaterialIds.length > 1) {
    setAiCopilotStatus('已选择 ' + selectedMaterialIds.length + ' 份资料');
  } else {
    setAiCopilotStatus('未选择任何资料');
  }
}

async function loadPickerMaterials(courseId) {
  if (!courseId) {
    $('picker_materials_list').innerHTML =
      '<div style="padding:12px;text-align:center;color:#94a3b8;font-size:13px;">请先选择课程</div>';
    return;
  }
  $('picker_materials_list').innerHTML =
    '<div style="padding:12px;text-align:center;color:#94a3b8;font-size:13px;">加载中...</div>';
  try {
    var mats = await window.electronAPI.materials.listByCourse(Number(courseId));
    allMaterials[courseId] = mats;
  } catch(e) {
    allMaterials[courseId] = [];
  }
  renderPickerMaterials();
}

function renderPickerMaterials() {
  var list = $('picker_materials_list');
  var cid = Number($('picker_course_select').value);
  if (!cid) {
    list.innerHTML = '<div style="padding:12px;text-align:center;color:#94a3b8;font-size:13px;">请先选择课程</div>';
    return;
  }
  var mats = allMaterials[cid] || [];
  if (!mats.length) {
    list.innerHTML = '<div style="padding:12px;text-align:center;color:#94a3b8;font-size:13px;">该课程暂无资料</div>';
    return;
  }
  list.innerHTML = '';
  mats.forEach(function(m) {
    var item = document.createElement('div');
    item.className = 'material-picker-item';
    if (pickerChecked[m.id]) item.classList.add('selected');
    var cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !!pickerChecked[m.id];
    cb.addEventListener('change', function() {
      pickerChecked[m.id] = cb.checked;
      if (cb.checked) item.classList.add('selected');
      else item.classList.remove('selected');
    });
    var label = document.createElement('span');
    label.textContent = m.title || m.original_name || ('资料 #' + m.id);
    item.appendChild(cb);
    item.appendChild(label);
    item.addEventListener('click', function(e) {
      if (e.target.tagName !== 'INPUT') {
        cb.checked = !cb.checked;
        pickerChecked[m.id] = cb.checked;
        if (cb.checked) item.classList.add('selected');
        else item.classList.remove('selected');
      }
    });
    list.appendChild(item);
  });
}

// ---- Session list ----
async function loadSessions() {
  var list = $('sessions_list');
  if (!list) return;
  try {
    var sessions = await window.electronAPI.chat.listSessions({});
    if (!sessions || !sessions.length) {
      list.innerHTML = '<div style="padding:16px;text-align:center;color:#94a3b8;font-size:13px;">暂无对话记录</div>';
      return;
    }
    list.innerHTML = '';
    sessions.forEach(function(s) {
      renderSessionItem(s, list);
    });
  } catch(e) {
    list.innerHTML = '<div style="padding:16px;text-align:center;color:#f87171;font-size:13px;">加载失败</div>';
  }
}

function renderSessionItem(s, list) {
  var item = document.createElement('div');
  item.className = 'session-item';
  item.dataset.sessionId = s.id;
  if (Number(s.id) === Number(currentSessionId)) item.classList.add('active');

  var top = document.createElement('div');
  top.className = 'session-item-top';

  var titleEl = document.createElement('span');
  titleEl.className = 'session-item-title';
  titleEl.textContent = s.title || ('对话 #' + s.id);
  titleEl.title = '双击重命名';

  var del = document.createElement('button');
  del.className = 'session-del';
  del.type = 'button';
  del.textContent = '×';
  del.title = '删除对话';
  del.addEventListener('click', function(e) {
    e.stopPropagation();
    deleteSession(Number(s.id));
  });

  top.appendChild(titleEl);
  top.appendChild(del);

  var meta = document.createElement('div');
  meta.className = 'session-item-meta';
  if (s.course_name) {
    var badge = document.createElement('span');
    badge.className = 'course-badge';
    badge.textContent = s.course_name;
    badge.title = s.course_name;
    meta.appendChild(badge);
  }
  var time = document.createElement('span');
  time.className = 'session-time';
  time.textContent = formatRelativeTime(s.updated_at || s.created_at);
  meta.appendChild(time);

  item.appendChild(top);
  item.appendChild(meta);

  // Click to load session
  item.addEventListener('click', function(e) {
    if (renamingSessionId === Number(s.id)) return;
    openSession(Number(s.id));
  });

  // Double-click to rename
  item.addEventListener('dblclick', function(e) {
    startRenameSession(Number(s.id), titleEl);
  });

  list.appendChild(item);
}

function refreshSessionItem(sessionId) {
  // Reload the whole list for simplicity
  loadSessions();
}

async function openSession(sessionId) {
  currentSessionId = Number(sessionId);
  try {
    var messages = await window.electronAPI.chat.listMessages({ sessionId: currentSessionId });
    renderMessages(messages);

    // Restore material selection from session data
    var sessions = await window.electronAPI.chat.listSessions({});
    var session = (sessions || []).find(function(s) { return Number(s.id) === currentSessionId; });
    if (session) {
      currentSessionCourseId = session.course_id ? Number(session.course_id) : null;
      try {
        var mids = typeof session.material_ids_json === 'string'
          ? JSON.parse(session.material_ids_json)
          : (session.material_ids_json || []);
        selectedMaterialIds = (Array.isArray(mids) ? mids : []).map(Number).filter(function(n) { return Number.isFinite(n); });
        selectedCourseId = currentSessionCourseId;
        // Ensure materials are loaded
        if (selectedCourseId && !allMaterials[selectedCourseId]) {
          try {
            allMaterials[selectedCourseId] = await window.electronAPI.materials.listByCourse(selectedCourseId);
          } catch(e) {
            allMaterials[selectedCourseId] = [];
          }
        }
      } catch(e) {
        selectedMaterialIds = [];
        selectedCourseId = null;
      }
    }
    renderMaterialTags();
    setAiCopilotStatus('已加载：' + (session && session.title ? session.title : ('对话 #' + sessionId)));
    await loadSessions();
  } catch(e) {
    setAiCopilotStatus('加载对话失败');
  }
}

async function deleteSession(sessionId) {
  var ok = await window.ukConfirm({
    title: '删除这个对话？',
    body: '对话记录会被永久删除。',
    danger: true,
    okText: '删除',
  });
  if (!ok) return;
  try {
    await window.electronAPI.chat.deleteSession({ sessionId: Number(sessionId) });
    if (Number(currentSessionId) === Number(sessionId)) {
      currentSessionId = null;
      currentSessionCourseId = null;
      selectedMaterialIds = [];
      selectedCourseId = null;
      clearChatLog();
      renderMaterialTags();
      setAiCopilotStatus('对话已删除');
    }
    await loadSessions();
    window.ukToast('已删除对话', 'success');
  } catch(e) {
    window.ukAlert(e.message || e);
  }
}

// ---- Inline rename ----
function startRenameSession(sessionId, titleEl) {
  if (renamingSessionId === sessionId) return;
  renamingSessionId = sessionId;
  var input = document.createElement('input');
  input.type = 'text';
  input.className = 'session-item-rename-input';
  input.value = titleEl.textContent || '';
  input.style.width = titleEl.offsetWidth + 'px';
  titleEl.parentNode.replaceChild(input, titleEl);
  input.focus();
  input.select();

  function finishRename(save) {
    var newTitle = input.value.trim();
    var restoredTitle = document.createElement('span');
    restoredTitle.className = 'session-item-title';
    restoredTitle.textContent = save && newTitle ? newTitle : (titleEl.textContent || ('对话 #' + sessionId));
    restoredTitle.title = '双击重命名';
    input.parentNode.replaceChild(restoredTitle, input);
    renamingSessionId = null;

    if (save && newTitle && newTitle !== titleEl.textContent) {
      window.electronAPI.chat.rename({ sessionId: sessionId, title: newTitle }).then(function() {
        refreshSessionItem(sessionId);
      }).catch(function(e) {
        window.ukAlert('重命名失败: ' + (e.message || e));
      });
    }
  }

  input.addEventListener('blur', function() { finishRename(true); });
  input.addEventListener('keydown', function(e) {
    if (e.key === 'Enter') { e.preventDefault(); finishRename(true); }
    if (e.key === 'Escape') { e.preventDefault(); finishRename(false); }
  });
}

// ---- New chat ----
async function startNewChat() {
  if (currentSessionId) {
    var ok = await window.ukConfirm({
      title: '创建新对话？',
      body: '当前对话会自动保存到左侧历史中。',
      okText: '新建',
    });
    if (!ok) return;
  }
  currentSessionId = null;
  currentSessionCourseId = null;
  clearChatLog();
  setAiCopilotStatus('已创建新对话 — 请选择资料后提问');
}

// initGlobalModelSelect 来自 assets/header.js

// ---- Ask question ----
async function askQuestion() {
  if (isAsking) return;
  var question = $('question_input').value.trim();
  if (!question) { window.ukAlert('请输入问题'); return; }
  if (!selectedMaterialIds.length) { window.ukAlert('请选择资料后再提问'); return; }

  isAsking = true;
  setAiCopilotStatus('AI 思考中...');
  appendMessage('user', question);
  $('question_input').value = '';
  autoGrowTextarea();
  appendTypingIndicator();

  try {
    var res = await window.electronAPI.chat.ask({
      question: question,
      sessionId: currentSessionId,
      courseId: selectedCourseId,
      materialIds: selectedMaterialIds.slice(),
      topK: 6,
    });
    removeTypingIndicator();
    if (res && res.sessionId) {
      if (!currentSessionId) {
        currentSessionId = Number(res.sessionId);
        currentSessionCourseId = selectedCourseId;
      }
    }
    appendMessage('ai', res && res.answer ? res.answer : '无回复', (res && res.citations) || []);
    setAiCopilotStatus('发送成功');
    await loadSessions();
  } catch(e) {
    removeTypingIndicator();
    appendMessage('ai', 'AI回答失败，请稍后重试');
    setAiCopilotStatus('发生错误');
    window.ukAlert(e.message || e);
  } finally {
    isAsking = false;
  }
}

// ---- textarea 自适应高度 ----
function autoGrowTextarea() {
  var ta = $('question_input');
  if (!ta) return;
  ta.style.height = 'auto';
  ta.style.height = Math.min(200, ta.scrollHeight) + 'px';
}

// ---- Event bindings ----
function bindAiCopilotEvents() {
  $('picker_course_select').addEventListener('change', function(e) {
    var courseId = Number(e.target.value);
    loadPickerMaterials(courseId);
  });

  // Material tag remove via delegation
  $('material_tags_bar').addEventListener('click', function(e) {
    if (e.target.classList.contains('material-tag-remove')) {
      var mid = Number(e.target.dataset.mid);
      if (Number.isFinite(mid)) removeMaterialTag(mid);
    }
  });

  $('question_input').addEventListener('keydown', function(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      askQuestion();
    }
  });
  $('question_input').addEventListener('input', autoGrowTextarea);

  // Click outside picker to close
  $('material_picker_overlay').addEventListener('click', function(e) {
    if (e.target === $('material_picker_overlay')) closeMaterialPicker();
  });
}

// ---- Init ----
async function initCourses() {
  try {
    courses = await window.electronAPI.courses.list();
    var pickerSelect = $('picker_course_select');
    pickerSelect.innerHTML = '<option value="">请选择课程</option>';
    courses.forEach(function(c) {
      var opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = c.name;
      pickerSelect.appendChild(opt);
    });
  } catch(e) {
    console.error('加载课程失败:', e);
  }
}

window.askQuestion = askQuestion;
window.startNewChat = startNewChat;
window.openMaterialPicker = openMaterialPicker;
window.closeMaterialPicker = closeMaterialPicker;
window.confirmMaterialPicker = confirmMaterialPicker;

// ---- Mount / Unmount (SPA) ----
window.mountAiCopilot = async function () {
  document.getElementById('app-content-container').innerHTML = `
    <div class="ai-copilot-container">
      <div class="container">
        <section class="layout">
          <aside class="left-pane">
            <div class="left-pane-header">
              <span class="left-pane-title">对话记录</span>
              <button class="btn-new-chat" onclick="startNewChat()">+ 新对话</button>
            </div>
            <div id="sessions_list" class="sessions-list">
              <div style="padding:16px;text-align:center;color:#94a3b8;font-size:13px;">暂无对话记录</div>
            </div>
          </aside>

          <section class="right-pane">
            <div class="material-tags-bar" id="material_tags_bar">
              <span class="no-materials-hint" id="no_materials_hint">未选择资料</span>
              <button class="btn-pick-materials" onclick="openMaterialPicker()">+ 选择资料</button>
            </div>

            <div class="chat-top">
              <div id="answer_output" class="chat-log">
                <div class="chat-empty">
                  <div class="chat-empty-icon"><svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="#60a5fa" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l1.5 5.5L19 9l-5.5 1.5L12 16l-1.5-5.5L5 9l5.5-1.5z"/><path d="M12 22v-6"/><path d="M8 20h8"/></svg></div>
                  <div class="chat-empty-title">还没有对话</div>
                  <div class="chat-empty-sub">点左上角「+ 新对话」开始，选择资料后即可针对资料提问。问题会基于知识库检索并附引用。</div>
                </div>
              </div>
            </div>

            <div class="chat-bottom">
              <textarea id="question_input" placeholder="请输入你要问 AI 的问题（Enter 发送，Shift+Enter 换行）"></textarea>
              <div class="chat-actions">
                <button class="btn" onclick="askQuestion()">✉️ 发送</button>
                <span id="status" class="status-bar">就绪</span>
              </div>
            </div>
          </section>
        </section>
      </div>

      <div class="material-picker-overlay" id="material_picker_overlay">
        <div class="material-picker">
          <h3>选择参考资料</h3>
          <div>
            <label style="font-size:12px;color:#94a3b8;display:block;margin-bottom:4px;">课程</label>
            <select id="picker_course_select" class="uk-select" style="width:100%;">
              <option value="">请选择课程</option>
            </select>
          </div>
          <div id="picker_materials_list" class="material-picker-list">
            <div style="padding:12px;text-align:center;color:#94a3b8;font-size:13px;">请先选择课程</div>
          </div>
          <div class="material-picker-actions">
            <button class="btn btn-ghost" onclick="closeMaterialPicker()">取消</button>
            <button class="btn" onclick="confirmMaterialPicker()">确认选择</button>
          </div>
        </div>
      </div>
    </div>`;
  bindAiCopilotEvents();
  await initCourses();
  if (window.initGlobalModelSelect) await window.initGlobalModelSelect();
  await loadSessions();
};

window.unmountAiCopilot = function () {
  document.getElementById('app-content-container').innerHTML = '';
};
