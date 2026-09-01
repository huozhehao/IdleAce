// 知识图谱页面渲染脚本（鉴权/主题/header/ui-kit 已由 assets/*.js 处理）

var coursesData = [];
var materialsData = [];
var currentCourseId = null;
var currentMaterialId = null;
var currentZoom = 1;

// initGlobalModelSelect 来自 assets/header.js

// 设置知识图谱状态
function setKgStatus(msg, type = '') {
  const el = $('kg_status');
  if (!el) return;
  el.textContent = msg;
  el.style.display = msg ? 'block' : 'none';
  el.className = 'status ' + type;
}

function updateZoomLabel() {
  const el = $('kg_zoom_label');
  if (el) el.textContent = `${Math.round(currentZoom * 100)}%`;
}

function applyCanvasZoom() {
  const canvas = $('kg_canvas');
  if (!canvas) {
    updateZoomLabel();
    return;
  }
  canvas.style.transformOrigin = 'top left';
  canvas.style.transform = `scale(${currentZoom})`;
  updateZoomLabel();
}

function zoomInKnowledgeGraph() {
  currentZoom = Math.min(2.2, Number((currentZoom + 0.1).toFixed(2)));
  applyCanvasZoom();
}

function zoomOutKnowledgeGraph() {
  currentZoom = Math.max(0.5, Number((currentZoom - 0.1).toFixed(2)));
  applyCanvasZoom();
}

function resetKnowledgeGraphZoom() {
  currentZoom = 1;
  applyCanvasZoom();
}

// 加载课程列表
async function loadKnowledgeGraphCourses() {
  try {
    coursesData = await window.electronAPI.courses.list();
    const select = $('kg_course_select');
    if (!select) return;

    // 保留第一个选项
    const firstOption = select.options[0];
    select.innerHTML = '';
    select.appendChild(firstOption);

    coursesData.forEach((course) => {
      const option = document.createElement('option');
      option.value = course.id;
      option.textContent = course.name;
      select.appendChild(option);
    });


  } catch (e) {
    console.error('加载课程失败:', e);

  }
}

function bindKnowledgeGraphEvents() {
  // 课程选择变化
  $('kg_course_select')?.addEventListener('change', async (e) => {
    const courseId = e.target.value;
    currentCourseId = courseId ? Number(courseId) : null;
    currentMaterialId = null;

    const materialSelect = $('kg_material_select');
    const btnGenerate = $('btn_generate_kg');
    const btnRegenerate = $('btn_regenerate_kg');

    if (!courseId) {
      materialSelect.innerHTML = '<option value="">请先选择课程</option>';
      materialSelect.disabled = true;
      btnGenerate.disabled = true;
      btnRegenerate.disabled = true;
      clearKnowledgeGraph();
      return;
    }

    // 加载该课程的资料
    try {
      materialsData = await window.electronAPI.materials.listByCourse(currentCourseId);
      materialSelect.innerHTML = '<option value="">请选择资料</option>';

      if (materialsData.length === 0) {
        materialSelect.innerHTML = '<option value="">该课程暂无资料</option>';
        materialSelect.disabled = true;
        btnGenerate.disabled = true;
        btnRegenerate.disabled = true;
      } else {
        materialsData.forEach((material) => {
          const option = document.createElement('option');
          option.value = material.id;
          option.textContent = material.title || material.original_name || `资料 #${material.id}`;
          materialSelect.appendChild(option);
        });
        materialSelect.disabled = false;
      }

      clearKnowledgeGraph();
    } catch (err) {
      console.error('加载资料失败:', err);
      materialSelect.innerHTML = '<option value="">加载失败</option>';
      materialSelect.disabled = true;
    }
  });

  // 资料选择变化
  $('kg_material_select')?.addEventListener('change', (e) => {
    const materialId = e.target.value;
    currentMaterialId = materialId ? Number(materialId) : null;

    const btnGenerate = $('btn_generate_kg');
    const btnRegenerate = $('btn_regenerate_kg');

    if (!materialId) {
      btnGenerate.disabled = true;
      btnRegenerate.disabled = true;
      clearKnowledgeGraph();
      return;
    }

    btnGenerate.disabled = false;
    btnRegenerate.disabled = false;

    // 检查是否已有知识图谱
    const material = materialsData.find((m) => m.id === currentMaterialId);
    if (material?.knowledge_graph_status === 'done') {
      loadExistingKnowledgeGraph();
    } else {
      clearKnowledgeGraph();
    }
  });
}

// 获取当前选中资料的标题
function getCurrentMaterialTitle() {
  const material = materialsData.find((m) => m.id === currentMaterialId);
  return material?.title || material?.original_name || '知识图谱';
}

// 生成知识图谱
async function generateKnowledgeGraph() {
  if (!currentMaterialId) {
    window.ukAlert('请先选择资料');
    return;
  }

  const btnGenerate = $('btn_generate_kg');
  const btnRegenerate = $('btn_regenerate_kg');

  btnGenerate.disabled = true;
  btnRegenerate.disabled = true;
  setKgStatus('正在生成知识图谱，请稍候...', 'loading');


  try {
    const result = await window.electronAPI.knowledgeGraph.generate({
      materialId: currentMaterialId,
    });

    if (result?.ok) {
      setKgStatus('知识图谱生成成功！', 'success');


      // 加载并显示知识图谱
      await loadExistingKnowledgeGraph();
    } else {
      throw new Error(result?.error || '生成失败');
    }
  } catch (e) {
    console.error('生成知识图谱失败:', e);
    setKgStatus('生成失败: ' + (e.message || e), 'error');

  } finally {
    btnGenerate.disabled = false;
    btnRegenerate.disabled = false;
  }
}

// 重新生成知识图谱
async function regenerateKnowledgeGraph() {
  if (!currentMaterialId) {
    window.ukAlert('请先选择资料');
    return;
  }

  const ok = await window.ukConfirm({
    title: '重新生成知识图谱？',
    body: '当前的知识图谱和大纲会被覆盖，无法恢复。',
    danger: true,
    okText: '重新生成',
  });
  if (!ok) return;

  await generateKnowledgeGraph();
}

// 加载现有的知识图谱
async function loadExistingKnowledgeGraph() {
  if (!currentMaterialId) return;

  try {
    const result = await window.electronAPI.knowledgeGraph.getOutline(currentMaterialId);
    // 后端返回 { outline: [...], status, generatedAt }
    const outline = result?.outline || result;
    if (outline && outline.length > 0) {
      renderKnowledgeGraph(outline);
      renderOutlinePanel(outline);
    } else {
      clearKnowledgeGraph();
      clearOutlinePanel();
    }
  } catch (e) {
    console.error('加载知识图谱失败:', e);
    clearKnowledgeGraph();
    clearOutlinePanel();
  }
}

// 清空知识图谱显示 - 紧凑模式
function clearKnowledgeGraph() {
  const container = $('kg_canvas_container');
  if (!container) return;

  // 空内容时使用紧凑高度
  container.style.height = '160px';
  container.innerHTML = `
    <div class="kg-empty">
      <div class="kg-empty-icon">🧠</div>
      <div>请选择课程和资料，生成知识图谱</div>
    </div>
  `;
  updateZoomLabel();
}

// 渲染知识图谱
function renderKnowledgeGraph(outline) {
  const container = $('kg_canvas_container');
  if (!container) return;

  // 清空容器
  container.innerHTML = '';

  // 创建 canvas
  const canvas = document.createElement('canvas');
  canvas.id = 'kg_canvas';
  container.appendChild(canvas);

  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;

  // 获取节点样式 - 扩大尺寸
  function getNodeStyle(level) {
    const styles = [
      { fontSize: 20, boxWidth: 280, boxHeight: 70, color: '#1e40af', bgColor: '#dbeafe' }, // 根节点 - 更大
      { fontSize: 17, boxWidth: 240, boxHeight: 60, color: '#2563eb', bgColor: '#eff6ff' }, // 一级
      { fontSize: 15, boxWidth: 200, boxHeight: 55, color: '#16a34a', bgColor: '#f0fdf4' }, // 二级
      { fontSize: 14, boxWidth: 170, boxHeight: 50, color: '#9333ea', bgColor: '#faf5ff' }, // 三级
      { fontSize: 13, boxWidth: 150, boxHeight: 45, color: '#ea580c', bgColor: '#fff7ed' }, // 四级
      { fontSize: 12, boxWidth: 130, boxHeight: 40, color: '#0891b2', bgColor: '#ecfeff' }, // 五级
    ];
    return styles[level] || styles[styles.length - 1];
  }

  // 创建统一根节点 - 使用资料标题作为根目录名称
  const rootTitle = getCurrentMaterialTitle();
  const unifiedRoot = {
    title: rootTitle,
    content: '',
    children: outline || []
  };

  // 递归收集所有节点和连接
  const nodes = [];
  const links = [];

  function collectNodes(node, parent = null, level = 0) {
    const nodeData = {
      id: nodes.length,
      title: node.title,
      content: node.content,
      level,
      parent: parent ? parent.id : null,
      children: [],
    };
    nodes.push(nodeData);

    if (parent) {
      parent.children.push(nodeData);
      links.push({ source: parent.id, target: nodeData.id });
    }

    if (node.children && node.children.length > 0) {
      node.children.forEach((child) => collectNodes(child, nodeData, level + 1));
    }

    return nodeData;
  }

  // 从统一根节点开始收集
  collectNodes(unifiedRoot, null, 0);

  if (nodes.length <= 1) {
    container.innerHTML = `
      <div class="kg-empty">
        <div class="kg-empty-icon">🧠</div>
        <div>知识图谱数据为空</div>
      </div>
    `;
    return;
  }

  // 计算节点位置 - 横向排版
  const levelWidth = 280;  // 层级间距（横向）- 减小以节省空间
  const siblingGap = 25;   // 同级间距（纵向）
  const paddingX = 40;     // 水平边距
  const paddingY = 30;     // 垂直边距

  // 计算每个节点的子树高度（纵向）
  function calculateSubtreeHeight(node) {
    const style = getNodeStyle(node.level);
    if (node.children.length === 0) {
      node.subtreeHeight = style.boxHeight + siblingGap;
      return node.subtreeHeight;
    }

    let childrenHeight = 0;
    node.children.forEach((child) => {
      childrenHeight += calculateSubtreeHeight(child);
    });

    node.subtreeHeight = Math.max(style.boxHeight + siblingGap, childrenHeight);
    return node.subtreeHeight;
  }

  // 计算位置 - 横向布局
  function calculatePositions(node, startX, startY) {
    const style = getNodeStyle(node.level);
    node.x = startX;
    node.y = startY + node.subtreeHeight / 2 - style.boxHeight / 2;

    let childY = startY;
    node.children.forEach((child) => {
      calculatePositions(child, startX + levelWidth, childY);
      childY += child.subtreeHeight;
    });
  }

  // 从统一根节点开始计算
  const rootNode = nodes[0];
  calculateSubtreeHeight(rootNode);
  calculatePositions(rootNode, paddingX, paddingY);

  // 计算画布所需尺寸
  const maxX = Math.max(...nodes.map((n) => n.x + getNodeStyle(n.level).boxWidth));
  const maxY = Math.max(...nodes.map((n) => n.y + getNodeStyle(n.level).boxHeight));

  const canvasWidth = maxX + paddingX;
  const canvasHeight = maxY + paddingY;

  // 设置容器和 canvas 尺寸 - 自动调整
  container.style.width = '100%';
  container.style.height = `${canvasHeight + 16}px`;
  canvas.width = canvasWidth * dpr;
  canvas.height = canvasHeight * dpr;
  canvas.style.width = `${canvasWidth}px`;
  canvas.style.height = `${canvasHeight}px`;
  ctx.scale(dpr, dpr);

  // 绘制连接线 - 横向贝塞尔曲线
  ctx.strokeStyle = '#9ca3af';
  ctx.lineWidth = 2;
  links.forEach((link) => {
    const source = nodes[link.source];
    const target = nodes[link.target];
    const sourceStyle = getNodeStyle(source.level);
    const targetStyle = getNodeStyle(target.level);

    const startX = source.x + sourceStyle.boxWidth;
    const startY = source.y + sourceStyle.boxHeight / 2;
    const endX = target.x;
    const endY = target.y + targetStyle.boxHeight / 2;

    // 绘制横向贝塞尔曲线
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    const controlX = (startX + endX) / 2;
    ctx.bezierCurveTo(controlX, startY, controlX, endY, endX, endY);
    ctx.stroke();
  });

  // 绘制节点
  nodes.forEach((node) => {
    const style = getNodeStyle(node.level);

    // 绘制节点背景 - 添加阴影效果
    ctx.shadowColor = 'rgba(0, 0, 0, 0.1)';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetX = 2;
    ctx.shadowOffsetY = 2;

    ctx.fillStyle = style.bgColor;
    ctx.strokeStyle = style.color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(node.x, node.y, style.boxWidth, style.boxHeight, 10);
    ctx.fill();
    ctx.stroke();

    // 重置阴影
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;

    // 绘制标题
    ctx.fillStyle = '#111827';
    ctx.font = `bold ${style.fontSize}px "Microsoft YaHei", "PingFang SC", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const maxTextWidth = style.boxWidth - 24;
    let displayTitle = node.title;
    if (ctx.measureText(displayTitle).width > maxTextWidth) {
      while (ctx.measureText(displayTitle + '...').width > maxTextWidth && displayTitle.length > 0) {
        displayTitle = displayTitle.slice(0, -1);
      }
      displayTitle += '...';
    }

    ctx.fillText(displayTitle, node.x + style.boxWidth / 2, node.y + style.boxHeight / 2);
  });

  applyCanvasZoom();
}

// ==================== 知识大纲面板功能 ====================

// 渲染知识大纲面板
function renderOutlinePanel(outline) {
  const panel = $('outline_panel');
  if (!panel) return;

  // 清空面板
  panel.innerHTML = '';

  // 创建大纲列表容器
  const listContainer = document.createElement('div');
  listContainer.className = 'outline-list';

  // 递归渲染大纲项
  function renderOutlineItem(item, level = 1) {
    const itemEl = document.createElement('div');
    itemEl.className = `outline-item level-${Math.min(level, 5)}`;

    // 创建头部（可点击展开/折叠）
    const headerEl = document.createElement('div');
    headerEl.className = 'outline-header';

    // 是否有子节点
    const hasChildren = item.children && item.children.length > 0;

    // 展开/折叠按钮
    const toggleEl = document.createElement('span');
    toggleEl.className = 'outline-toggle' + (hasChildren ? '' : ' leaf');
    toggleEl.innerHTML = '▼';
    headerEl.appendChild(toggleEl);

    // 标题
    const titleEl = document.createElement('span');
    titleEl.className = 'outline-title';
    titleEl.textContent = item.title || '未命名';
    headerEl.appendChild(titleEl);

    itemEl.appendChild(headerEl);

    // 内容描述（如果有）
    if (item.content) {
      const contentEl = document.createElement('div');
      contentEl.className = 'outline-content';
      contentEl.textContent = item.content;
      itemEl.appendChild(contentEl);
    }

    // 子节点容器
    if (hasChildren) {
      const childrenEl = document.createElement('div');
      childrenEl.className = 'outline-children';

      item.children.forEach((child) => {
        const childEl = renderOutlineItem(child, level + 1);
        childrenEl.appendChild(childEl);
      });

      itemEl.appendChild(childrenEl);

      // 点击展开/折叠
      headerEl.addEventListener('click', () => {
        const isCollapsed = childrenEl.classList.toggle('collapsed');
        toggleEl.classList.toggle('collapsed', isCollapsed);
      });
    }

    return itemEl;
  }

  // 渲染所有根节点
  outline.forEach((root) => {
    const rootEl = renderOutlineItem(root, 1);
    listContainer.appendChild(rootEl);
  });

  panel.appendChild(listContainer);
}

// 清空知识大纲面板
function clearOutlinePanel() {
  const panel = $('outline_panel');
  if (!panel) return;

  panel.innerHTML = `
    <div class="outline-empty">
      <div class="outline-empty-icon">📋</div>
      <div>生成知识图谱后将显示知识大纲</div>
    </div>
  `;
}

// 初始化
async function initKnowledgeGraph() {
  if (window.initGlobalModelSelect) await window.initGlobalModelSelect();
  await loadKnowledgeGraphCourses();
}

window.mountKnowledgeGraph = async function () {
  document.getElementById('app-content-container').innerHTML = `
    <div class="knowledge-graph-container kg-container">
      <section class="card">
        <h3>🧠 知识图谱生成</h3>
        <div class="kg-form-row">
          <div class="form-group">
            <label>选择课程</label>
            <select id="kg_course_select" class="uk-select">
              <option value="">请选择课程</option>
            </select>
          </div>
          <div class="form-group">
            <label>选择资料</label>
            <select id="kg_material_select" class="uk-select" disabled>
              <option value="">请先选择课程</option>
            </select>
          </div>
        </div>
        <div class="kg-actions">
          <button id="btn_generate_kg" class="btn" disabled onclick="generateKnowledgeGraph()">🚀 生成知识图谱</button>
          <button id="btn_regenerate_kg" class="btn btn-ghost" disabled onclick="regenerateKnowledgeGraph()">🔁 重新生成</button>
        </div>
        <div id="kg_status" class="status" style="display: none;"></div>
        <div class="kg-canvas-wrap">
          <div id="kg_canvas_container" class="kg-canvas-container">
            <div class="kg-empty">
              <div class="kg-empty-icon">🧠</div>
              <div>请选择课程和资料，生成知识图谱</div>
            </div>
          </div>
          <div class="zoom-floating">
            <button class="btn" onclick="zoomOutKnowledgeGraph()" title="缩小">-</button>
            <span id="kg_zoom_label" class="zoom-label">100%</span>
            <button class="btn" onclick="zoomInKnowledgeGraph()" title="放大">+</button>
            <button class="btn" onclick="resetKnowledgeGraphZoom()" title="重置">⟲</button>
          </div>
        </div>
      </section>
      <section class="card">
        <h3>📋 知识大纲</h3>
        <div id="outline_panel" class="outline-panel">
          <div class="outline-empty">
            <div class="outline-empty-icon">📋</div>
            <div>生成知识图谱后将显示知识大纲</div>
          </div>
        </div>
      </section>
    </div>`;
  bindKnowledgeGraphEvents();
  await initKnowledgeGraph();
};

window.unmountKnowledgeGraph = function () {
  document.getElementById('app-content-container').innerHTML = '';
};

window.zoomInKnowledgeGraph = zoomInKnowledgeGraph;
window.zoomOutKnowledgeGraph = zoomOutKnowledgeGraph;
window.resetKnowledgeGraphZoom = resetKnowledgeGraphZoom;
