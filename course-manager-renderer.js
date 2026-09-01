// 课程管理页面渲染脚本（合并课程管理和资料浏览功能）
// 鉴权 / 主题 / header / ui-kit 已由 assets/*.js 处理

// 人文气质主题色数组
var courseThemes = [
  'amber',        // 琥珀褐
  'mist',         // 雾青蓝
  'sand',         // 砂砾灰
  'autumn',       // 枯叶棕
  'dusk',         // 暮紫灰
  'moss',         // 青苔绿
  'wheat',        // 麦浪金
  'terracotta'    // 陶土红
];

// 根据课程ID自动分配主题色
function getCourseTheme(courseId) {
  const index = (courseId - 1) % courseThemes.length;
  return courseThemes[index];
}

var coursesData = [];
var materialsData = [];
var currentCourseId = null;
var addCourseSubmitting = false;
var editCourseSubmitting = false;
var pendingDeleteCourseConfirmResolve = null;

// 获取DOM元素
var courseNavEl, currentCourseNameEl, materialsCountEl, materialsListEl, statusEl;

function refreshDomRefs() {
  courseNavEl = document.getElementById('course_nav');
  currentCourseNameEl = document.getElementById('current_course_name');
  materialsCountEl = document.getElementById('materials_count');
  materialsListEl = document.getElementById('materials_list');
  statusEl = document.getElementById('status');
}

// 设置状态栏
function setCourseManagerStatus(msg) {
  if (statusEl) statusEl.textContent = msg;
}

function focusInputSafely(inputId) {
  const input = document.getElementById(inputId);
  if (!input) return;
  const attempts = [0, 80, 180, 320];
  attempts.forEach((delay) => {
    setTimeout(() => {
      input.focus();
      if (typeof input.select === 'function') input.select();
    }, delay);
  });
}

function focusAddCourseNameInput() {
  const input = document.getElementById('modal_course_name');
  if (!input) return;
  // 删除确认框后有概率窗口焦点未正确回到 WebContents，这里强制恢复焦点。
  if (!document.hasFocus()) window.focus();
  input.disabled = false;
  input.readOnly = false;
  input.style.pointerEvents = 'auto';
  input.focus();
  if (typeof input.select === 'function') input.select();
  requestAnimationFrame(() => {
    input.focus();
    if (typeof input.select === 'function') input.select();
  });
}

function confirmCourseDelete(message) {
  const modal = document.getElementById('delete_course_confirm_modal');
  const textEl = document.getElementById('delete_course_confirm_text');
  if (!modal || !textEl) {
    // 异常兜底：用 ui-kit confirm 而不是原生
    return window.ukConfirm({ title: '删除课程', body: message, danger: true, okText: '删除' });
  }

  closeAllModals();
  textEl.textContent = message;
  modal.classList.add('active');

  return new Promise((resolve) => {
    pendingDeleteCourseConfirmResolve = resolve;
  });
}

function finishDeleteCourseConfirm(result) {
  const modal = document.getElementById('delete_course_confirm_modal');
  if (modal) modal.classList.remove('active');
  if (pendingDeleteCourseConfirmResolve) {
    const resolver = pendingDeleteCourseConfirmResolve;
    pendingDeleteCourseConfirmResolve = null;
    resolver(Boolean(result));
  }
}

function cancelDeleteCourseConfirm() {
  finishDeleteCourseConfirm(false);
}

function confirmDeleteCourseConfirm() {
  finishDeleteCourseConfirm(true);
}

// initGlobalModelSelect 来自 assets/header.js

// 获取文件图标
function getFileIcon(filename) {
  const ext = filename.split('.').pop().toLowerCase();
  const iconMap = {
    pdf: '📄',
    doc: '📝',
    docx: '📝',
    ppt: '📊',
    pptx: '📊',
    txt: '📃',
    jpg: '🖼️',
    jpeg: '🖼️',
    png: '🖼️',
    gif: '🖼️',
    mp4: '🎬',
    mp3: '🎵',
    zip: '📦',
    rar: '📦',
  };
  return iconMap[ext] || '📎';
}

// ==================== 课程管理功能 ====================

// 加载课程列表
async function loadCourseManagerCourses() {
  try {
    coursesData = await window.electronAPI.courses.list();
    renderCourseNav();
    setCourseManagerStatus(`已加载 ${coursesData.length} 门课程`);
  } catch (e) {
    courseNavEl.innerHTML = '<div class="loading">加载失败</div>';
    setCourseManagerStatus('加载课程失败');
    console.error('加载课程失败:', e);
  }
}

// 渲染课程导航
function renderCourseNav() {
  if (!coursesData || coursesData.length === 0) {
    courseNavEl.innerHTML = '<div class="loading">暂无课程，请点击上方"添加课程"按钮</div>';
    return;
  }

  courseNavEl.innerHTML = '';
  coursesData.forEach((course) => {
    const item = document.createElement('div');
    const theme = getCourseTheme(course.id);
    item.className = `course-nav-item theme-${theme}` + (course.pinned_at ? ' pinned' : '');
    if (course.id === currentCourseId) {
      item.classList.add('active');
    }

    const metaParts = [course.semester, course.major, course.teacher].filter(Boolean);
    const metaHtml = metaParts.map(part => `<span>${escapeHtml(part)}</span>`).join('');
    item.innerHTML = `
      <div class="name">${escapeHtml(course.name)}</div>
      ${metaHtml ? `<div class="meta">${metaHtml}</div>` : ''}
    `;

    item.addEventListener('click', () => {
      selectCourse(course.id);
    });

    // 右键菜单
    item.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      showContextMenu(e, course.id);
    });

    courseNavEl.appendChild(item);
  });
}

// 选择课程
async function selectCourse(courseId) {
  currentCourseId = courseId;
  renderCourseNav();

  const course = coursesData.find((c) => c.id === courseId);
  if (course) {
    currentCourseNameEl.textContent = course.name;
  }
  applyCourseAccent(courseId);

  // 启用上传按钮
  const uploadBtn = document.getElementById('btn_upload_material');
  if (uploadBtn) {
    uploadBtn.disabled = !courseId;
  }

  await loadMaterials(courseId);
}

// B2：把当前课程的主题色传到右侧 content 区
function applyCourseAccent(courseId) {
  const content = document.querySelector('main.content');
  if (!content) return;
  // 清除既有 theme-*
  Array.from(content.classList).forEach((cls) => {
    if (cls.startsWith('theme-')) content.classList.remove(cls);
  });
  if (!courseId) return;
  content.classList.add('theme-' + getCourseTheme(courseId));
}

// 置顶/取消置顶课程
async function togglePinCourse(courseId) {
  try {
    const course = coursesData.find((c) => c.id === courseId);
    const wasPinned = course && course.pinned_at;
    await window.electronAPI.courses.togglePin(courseId);
    await loadCourseManagerCourses();
    setCourseManagerStatus(wasPinned ? '已取消置顶' : '已置顶');
  } catch (e) {
    window.ukAlert('操作失败: ' + (e.message || e));
  }
}

// 删除课程
async function deleteCourse(courseId) {
  const course = coursesData.find((c) => c.id === courseId);
  if (!course) return;

  const ok = await confirmCourseDelete(`确定删除课程「${course.name}」及其目录下的所有资料吗？`);
  if (!ok) return;

  try {
    await window.electronAPI.courses.delete(courseId);
    if (currentCourseId === courseId) {
      currentCourseId = null;
      currentCourseNameEl.textContent = '请选择课程';
      materialsListEl.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">📚</div>
          <div>请选择左侧课程查看资料</div>
        </div>
      `;
      materialsCountEl.textContent = '';
    }
    await loadCourseManagerCourses();
    setCourseManagerStatus('删除成功');
  } catch (e) {
    window.ukAlert('删除失败: ' + (e.message || e));
  }
}

// ==================== 添加课程弹窗 ====================

function openAddCourseModal() {
  closeAllModals();
  closeContextMenu();
  addCourseSubmitting = false;
  const modal = document.getElementById('add_course_modal');
  modal.classList.add('active');
  focusAddCourseNameInput();
  focusInputSafely('modal_course_name');
  setTimeout(focusAddCourseNameInput, 120);
  setTimeout(focusAddCourseNameInput, 280);
}

function closeAddCourseModal() {
  document.getElementById('add_course_modal').classList.remove('active');
  addCourseSubmitting = false;
  // 清空表单
  document.getElementById('modal_course_name').value = '';
  document.getElementById('modal_course_semester').value = '';
  document.getElementById('modal_course_major').value = '';
  document.getElementById('modal_course_teacher').value = '';
}

async function submitAddCourse() {
  if (addCourseSubmitting) return;
  const name = document.getElementById('modal_course_name').value.trim();
  const semester = document.getElementById('modal_course_semester').value.trim();
  const major = document.getElementById('modal_course_major').value.trim();
  const teacher = document.getElementById('modal_course_teacher').value.trim();

  if (!name) {
    window.ukAlert('请输入课程名称');
    return;
  }

  try {
    addCourseSubmitting = true;
    setCourseManagerStatus('正在添加课程...');
    await window.electronAPI.courses.create({ name, semester, major, teacher });
    closeAddCourseModal();
    await loadCourseManagerCourses();
    setCourseManagerStatus('添加成功');
    window.ukToast('已添加课程：' + name, 'success');
  } catch (e) {
    window.ukAlert('添加失败: ' + (e.message || e));
    setCourseManagerStatus('添加失败');
  } finally {
    addCourseSubmitting = false;
  }
}

// ==================== 编辑课程弹窗 ====================

function openEditCourseModal(courseId) {
  closeAllModals();
  closeContextMenu();
  const course = coursesData.find((c) => c.id === courseId);
  if (!course) return;

  document.getElementById('edit_course_id').value = courseId;
  document.getElementById('edit_course_name').value = course.name || '';
  document.getElementById('edit_course_semester').value = course.semester || '';
  document.getElementById('edit_course_major').value = course.major || '';
  document.getElementById('edit_course_teacher').value = course.teacher || '';

  const modal = document.getElementById('edit_course_modal');
  modal.classList.add('active');
  focusInputSafely('edit_course_name');
}

function closeEditCourseModal() {
  document.getElementById('edit_course_modal').classList.remove('active');
  editCourseSubmitting = false;
}

async function submitEditCourse() {
  if (editCourseSubmitting) return;
  const id = parseInt(document.getElementById('edit_course_id').value);
  const name = document.getElementById('edit_course_name').value.trim();
  const semester = document.getElementById('edit_course_semester').value.trim();
  const major = document.getElementById('edit_course_major').value.trim();
  const teacher = document.getElementById('edit_course_teacher').value.trim();

  if (!name) {
    window.ukAlert('请输入课程名称');
    return;
  }

  try {
    editCourseSubmitting = true;
    setCourseManagerStatus('正在保存...');
    await window.electronAPI.courses.update({ id, name, semester, major, teacher });
    closeEditCourseModal();
    await loadCourseManagerCourses();
    if (currentCourseId === id) {
      currentCourseNameEl.textContent = name;
    }
    setCourseManagerStatus('保存成功');
    window.ukToast('已保存', 'success');
  } catch (e) {
    window.ukAlert('保存失败: ' + (e.message || e));
    setCourseManagerStatus('保存失败');
  } finally {
    editCourseSubmitting = false;
  }
}

// ==================== 资料浏览功能 ====================

// 加载课程资料
async function loadMaterials(courseId) {
  materialsListEl.innerHTML = '<div class="loading">加载中...</div>';

  try {
    materialsData = await window.electronAPI.materials.listByCourse(courseId);
    renderMaterials();
  } catch (e) {
    materialsListEl.innerHTML = '<div class="loading">加载失败</div>';
    console.error('加载资料失败:', e);
  }
}

// 渲染资料列表
function renderMaterials() {
  materialsCountEl.textContent = materialsData.length > 0 ? `共 ${materialsData.length} 个资料` : '';

  if (!materialsData || materialsData.length === 0) {
    materialsListEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">📂</div>
        <div>该课程暂无资料</div>
        <div style="margin-top: 12px; font-size: 13px;">
          <button onclick="openUploadModal()" style="padding: 8px 16px; border-radius: 6px; border: none; background: #2563eb; color: #fff; cursor: pointer;">
            去上传资料
          </button>
        </div>
      </div>
    `;
    return;
  }

  materialsListEl.innerHTML = '';
  materialsData.forEach((material) => {
    const item = document.createElement('div');
    item.className = 'material-item';
    item.dataset.id = material.id;

    const icon = getFileIcon(material.original_name || material.title);
    const displayName = material.title || material.original_name || '未命名';

    item.innerHTML = `
      <div class="material-icon">${icon}</div>
      <div class="material-info">
        <div class="material-name">
          <span class="name-text">${escapeHtml(displayName)}</span>
        </div>
        <span class="material-category">${escapeHtml(material.category || '其他')}</span>
      </div>
      <div class="material-actions">
        <button class="btn-rename" data-id="${material.id}">重命名</button>
        <button class="btn-preview primary" data-path="${escapeHtml(material.stored_path)}">预览</button>
        <button class="btn-delete" data-id="${material.id}">删除</button>
      </div>
    `;

    // 重命名按钮事件
    const btnRename = item.querySelector('.btn-rename');
    btnRename.addEventListener('click', () => {
      startRenameMaterial(material.id, displayName);
    });

    // 预览按钮事件
    const btnPreview = item.querySelector('.btn-preview');
    btnPreview.addEventListener('click', () => {
      previewMaterial(material.stored_path);
    });

    const btnDelete = item.querySelector('.btn-delete');
    btnDelete.addEventListener('click', () => {
      deleteMaterial(material.id, displayName);
    });

    materialsListEl.appendChild(item);
  });
}

// 开始重命名
function startRenameMaterial(materialId, currentName) {
  const item = materialsListEl.querySelector(`[data-id="${materialId}"]`);
  if (!item) return;

  const nameContainer = item.querySelector('.material-name');
  const nameText = item.querySelector('.name-text');

  // 创建输入框
  const input = document.createElement('input');
  input.type = 'text';
  input.value = currentName;

  // 替换为输入框
  nameText.style.display = 'none';
  nameContainer.appendChild(input);
  input.focus();
  input.select();

  // 保存重命名
  async function saveRename() {
    const newName = input.value.trim();
    if (newName && newName !== currentName) {
      try {
        await window.electronAPI.materials.rename({ materialId, newName });
        await loadMaterials(currentCourseId);
      } catch (e) {
        window.ukAlert('重命名失败: ' + (e.message || e));
        cancelRename();
      }
    } else {
      cancelRename();
    }
  }

  // 取消重命名
  function cancelRename() {
    nameText.style.display = '';
    if (input.parentNode) {
      input.parentNode.removeChild(input);
    }
  }

  // 事件监听
  input.addEventListener('blur', saveRename);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      input.blur();
    } else if (e.key === 'Escape') {
      cancelRename();
    }
  });
}

// 预览资料
async function previewMaterial(filePath) {
  try {
    await window.electronAPI.openExternalFile(filePath);
  } catch (e) {
    window.ukAlert('打开文件失败: ' + (e.message || e));
  }
}

async function deleteMaterial(materialId, displayName) {
  const ok = await window.ukConfirm({
    title: '删除资料？',
    body: `「${displayName}」将被删除，知识库里的对应内容也会一并清理。`,
    danger: true,
    okText: '删除',
  });
  if (!ok) return;
  try {
    const res = await window.electronAPI.materials.delete(materialId);
    await loadMaterials(currentCourseId);
    setCourseManagerStatus(`资料已删除：${displayName}${res?.fileDeleted ? '' : '（磁盘文件未删除）'}`);
    window.ukToast('已删除资料', 'success');
  } catch (e) {
    window.ukAlert('删除资料失败: ' + (e.message || e));
  }
}

// ==================== 资料上传功能 ====================

var selectedFilePaths = [];

function openUploadModal() {
  if (!currentCourseId) {
    window.ukAlert('请先选择课程');
    return;
  }
  closeAllModals();
  const course = coursesData.find((c) => c.id === currentCourseId);
  document.getElementById('upload_course_name').textContent = course ? course.name : '';
  document.getElementById('upload_material_modal').classList.add('active');
  selectedFilePaths = [];
  renderSelectedFiles();
  document.getElementById('upload_progress').textContent = '就绪';
}

function closeUploadModal() {
  document.getElementById('upload_material_modal').classList.remove('active');
  selectedFilePaths = [];
}

function closeAllModals() {
  document.querySelectorAll('.modal-overlay.active').forEach((el) => {
    el.classList.remove('active');
  });
}

function renderSelectedFiles() {
  const container = document.getElementById('selected_files');
  if (!container) return;
  if (selectedFilePaths.length === 0) {
    container.textContent = '暂无文件已选择';
    return;
  }
  const names = selectedFilePaths.map((p) => p.split(/[/\\]/).pop());
  const preview = names.slice(0, 5).join('、');
  const extra = names.length > 5 ? ` 等 ${names.length - 5} 个` : '';
  container.textContent = `已选择：${preview}${extra}`;
}

async function chooseFiles() {
  try {
    const paths = await window.electronAPI.materials.chooseFiles();
    if (paths && paths.length > 0) {
      selectedFilePaths = paths;
      renderSelectedFiles();
      document.getElementById('upload_progress').textContent = `已选择 ${paths.length} 个文件`;
    }
  } catch (e) {
    window.ukAlert('选择文件失败: ' + (e.message || e));
  }
}

async function submitUpload() {
  if (!currentCourseId) {
    window.ukAlert('请先选择课程');
    return;
  }
  if (selectedFilePaths.length === 0) {
    window.ukAlert('请先选择文件');
    return;
  }

  const progressEl = document.getElementById('upload_progress');
  progressEl.textContent = '正在上传并归档...';

  try {
    const res = await window.electronAPI.materials.importFiles({
      courseId: Number(currentCourseId),
      filePaths: selectedFilePaths,
    });

    selectedFilePaths = [];
    renderSelectedFiles();

    const imported = res?.imported?.length || 0;
    const skipped = res?.skipped || 0;
    const kbDone = (res?.imported || []).filter((x) => x?.knowledgeBase?.status === 'done').length;
    const kbFailed = (res?.imported || []).filter((x) => x?.knowledgeBase?.status === 'failed').length;
    const extractFailed = (res?.imported || []).filter((x) => x?.extractStatus === 'failed').length;
    progressEl.textContent = `上传完成：新增 ${imported}，跳过 ${skipped}，知识库成功 ${kbDone}，知识库失败 ${kbFailed}，提取失败 ${extractFailed}`;

    // 刷新资料列表
    await loadMaterials(currentCourseId);
    setCourseManagerStatus(`上传完成：新增 ${imported} 个资料`);

    // 延迟关闭弹窗
    setTimeout(() => {
      closeUploadModal();
    }, 1000);
  } catch (e) {
    window.ukAlert('上传失败: ' + (e.message || e));
    progressEl.textContent = '上传失败';
  }
}

// ==================== 初始化 ====================

var courseManagerFocusHandler = null;

function bindCourseManagerEvents() {
  // 弹窗外部点击关闭
  document.getElementById('add_course_modal').addEventListener('click', function (e) {
    if (e.target === e.currentTarget) closeAddCourseModal();
  });
  document.getElementById('edit_course_modal').addEventListener('click', function (e) {
    if (e.target === e.currentTarget) closeEditCourseModal();
  });
  document.getElementById('upload_material_modal').addEventListener('click', function (e) {
    if (e.target === e.currentTarget) closeUploadModal();
  });
  document.getElementById('delete_course_confirm_modal').addEventListener('click', function (e) {
    if (e.target === e.currentTarget) cancelDeleteCourseConfirm();
  });
  // 回车提交
  document.getElementById('modal_course_name').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') submitAddCourse();
  });
  document.getElementById('edit_course_name').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') submitEditCourse();
  });
  // 窗口焦点恢复
  courseManagerFocusHandler = function () {
    var modal = document.getElementById('add_course_modal');
    if (modal && modal.classList.contains('active')) {
      focusAddCourseNameInput();
    }
  };
  window.addEventListener('focus', courseManagerFocusHandler);
}

window.cancelDeleteCourseConfirm = cancelDeleteCourseConfirm;
window.confirmDeleteCourseConfirm = confirmDeleteCourseConfirm;

// 初始化
async function initCourseManager() {
  if (window.initGlobalModelSelect) await window.initGlobalModelSelect();
  await loadCourseManagerCourses();
}

// 右键菜单功能
var contextMenuCourseId = null;

function showContextMenu(e, courseId) {
  const menu = document.getElementById('context_menu');
  if (!menu) return;

  contextMenuCourseId = courseId;

  // 设置菜单位置
  menu.style.left = e.clientX + 'px';
  menu.style.top = e.clientY + 'px';
  menu.style.display = 'block';

  // 绑定菜单项点击事件
  bindContextMenuEvents();

  // 点击其他地方关闭菜单
  setTimeout(() => {
    document.addEventListener('click', closeContextMenu);
    document.addEventListener('contextmenu', closeContextMenu);
  }, 10);
}

function closeContextMenu() {
  const menu = document.getElementById('context_menu');
  if (menu) {
    menu.style.display = 'none';
  }
  contextMenuCourseId = null;

  // 移除事件监听器
  document.removeEventListener('click', closeContextMenu);
  document.removeEventListener('contextmenu', closeContextMenu);
}

function bindContextMenuEvents() {
  const menu = document.getElementById('context_menu');
  if (!menu) return;

  // 移除旧的事件监听器
  const items = menu.querySelectorAll('.context-menu-item');
  items.forEach(item => {
    item.replaceWith(item.cloneNode(true));
  });

  // 添加新的事件监听器
  const newItems = menu.querySelectorAll('.context-menu-item');
  newItems.forEach(item => {
    item.addEventListener('click', (e) => {
      e.stopPropagation();
      const action = item.dataset.action;
      if (action && contextMenuCourseId) {
        handleContextMenuAction(action, contextMenuCourseId);
      }
      closeContextMenu();
    });
  });
}

function handleContextMenuAction(action, courseId) {
  switch (action) {
    case 'edit':
      openEditCourseModal(courseId);
      break;
    case 'togglePin':
      togglePinCourse(courseId);
      break;
    case 'delete':
      deleteCourse(courseId);
      break;
  }
}

window.mountCourseManager = async function () {
  document.getElementById('app-content-container').innerHTML = `
    <div class="course-manager-container">
      <aside class="sidebar">
        <div class="sidebar-header">
          <h3>课程列表</h3>
          <button class="btn-add-course" onclick="openAddCourseModal()">
            <span>+</span>
            <span>添加课程</span>
          </button>
        </div>
        <div id="course_nav" class="course-nav">
          <div class="loading">加载中...</div>
        </div>
      </aside>
      <main class="content">
        <div class="content-header">
          <div class="content-header-left">
            <h2 id="current_course_name">请选择课程</h2>
            <span id="materials_count" class="count"></span>
          </div>
          <button id="btn_upload_material" class="btn-upload-material" disabled onclick="openUploadModal()">
            <span>📤</span>
            <span>上传资料</span>
          </button>
        </div>
        <div id="materials_list" class="materials-list">
          <div class="empty-state">
            <div class="empty-state-icon">📚</div>
            <div>请选择左侧课程查看资料</div>
          </div>
        </div>
      </main>
    </div>
    <div id="status" class="status-bar">就绪</div>
    <div id="context_menu" class="context-menu" style="display: none;">
      <div class="context-menu-item" data-action="edit">编辑</div>
      <div class="context-menu-item" data-action="togglePin">置顶/取消置顶</div>
      <div class="context-menu-divider"></div>
      <div class="context-menu-item danger" data-action="delete">删除</div>
    </div>
    <div id="add_course_modal" class="modal-overlay">
      <div class="modal">
        <div class="modal-header">添加新课程</div>
        <div class="modal-body">
          <div class="form-group">
            <label>课程名称 <span class="required">*</span></label>
            <input id="modal_course_name" type="text" placeholder="例如：数据结构" />
          </div>
          <div class="form-group">
            <label>学期</label>
            <input id="modal_course_semester" type="text" placeholder="例如：2025-2026-2" />
          </div>
          <div class="form-group">
            <label>专业</label>
            <input id="modal_course_major" type="text" placeholder="例如：计算机科学" />
          </div>
          <div class="form-group">
            <label>授课老师</label>
            <input id="modal_course_teacher" type="text" placeholder="例如：张老师" />
          </div>
        </div>
        <div class="modal-footer">
          <button onclick="closeAddCourseModal()">取消</button>
          <button class="primary" onclick="submitAddCourse()">确定</button>
        </div>
      </div>
    </div>
    <div id="edit_course_modal" class="modal-overlay">
      <div class="modal">
        <div class="modal-header">编辑课程</div>
        <div class="modal-body">
          <input type="hidden" id="edit_course_id" />
          <div class="form-group">
            <label>课程名称 <span class="required">*</span></label>
            <input id="edit_course_name" type="text" placeholder="例如：数据结构" />
          </div>
          <div class="form-group">
            <label>学期</label>
            <input id="edit_course_semester" type="text" placeholder="例如：2025-2026-2" />
          </div>
          <div class="form-group">
            <label>专业</label>
            <input id="edit_course_major" type="text" placeholder="例如：计算机科学" />
          </div>
          <div class="form-group">
            <label>授课老师</label>
            <input id="edit_course_teacher" type="text" placeholder="例如：张老师" />
          </div>
        </div>
        <div class="modal-footer">
          <button onclick="closeEditCourseModal()">取消</button>
          <button class="primary" onclick="submitEditCourse()">保存</button>
        </div>
      </div>
    </div>
    <div id="delete_course_confirm_modal" class="modal-overlay">
      <div class="modal" style="width: 440px;">
        <div class="modal-header">删除课程确认</div>
        <div class="modal-body">
          <div id="delete_course_confirm_text" style="font-size: 14px; color: #cbd5e1; line-height: 1.7;">
            确定删除该课程吗？
          </div>
        </div>
        <div class="modal-footer">
          <button onclick="cancelDeleteCourseConfirm()">取消</button>
          <button class="primary" onclick="confirmDeleteCourseConfirm()">确定删除</button>
        </div>
      </div>
    </div>
    <div id="upload_material_modal" class="modal-overlay">
      <div class="modal" style="width: 560px;">
        <div class="modal-header">上传资料到 <span id="upload_course_name"></span></div>
        <div class="modal-body">
          <div class="form-group">
            <label>选择文件</label>
            <button onclick="chooseFiles()" style="padding: 10px 16px; border-radius: 8px; border: 1px dashed #2563eb; background: #eff6ff; color: #2563eb; cursor: pointer; font-size: 14px; width: 100%;">
              📁 点击选择文件（支持多选）
            </button>
            <div id="selected_files" style="margin-top: 12px; font-size: 13px; color: #374151; min-height: 24px;">
              暂无文件已选择
            </div>
          </div>
          <div class="form-group">
            <label>上传状态</label>
            <div id="upload_progress" style="font-size: 13px; color: #6b7280;">就绪</div>
          </div>
        </div>
        <div class="modal-footer">
          <button onclick="closeUploadModal()">取消</button>
          <button class="primary" onclick="submitUpload()">开始上传</button>
        </div>
      </div>
    </div>`;
  refreshDomRefs();
  bindCourseManagerEvents();
  await initCourseManager();
};

window.unmountCourseManager = function () {
  document.removeEventListener('click', closeContextMenu);
  document.removeEventListener('contextmenu', closeContextMenu);
  if (courseManagerFocusHandler) {
    window.removeEventListener('focus', courseManagerFocusHandler);
    courseManagerFocusHandler = null;
  }
  document.getElementById('app-content-container').innerHTML = '';
};
