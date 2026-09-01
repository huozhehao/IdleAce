const { app, BrowserWindow, ipcMain, shell, dialog, Menu, net } = require('electron');
const path = require('path');
// 从项目目录加载 .env（双击/Cursor 启动时也能读到密钥；仍可与系统环境变量叠加）
require('dotenv').config({ path: path.join(__dirname, '.env') });
const updater = require('./updater');

const fs = require('fs');
const { execSync } = require('child_process');
const crypto = require('crypto');

// 启动时确认配置是否加载（仅开发模式输出）
if (!app.isPackaged) {
  // eslint-disable-next-line no-console
  console.log(
    '[env] CLOUD_API:',
    process.env.CLOUD_API_BASE_URL ? 'yes' : 'no',
    'AI_MODEL:',
    process.env.AI_MODEL || 'deepseek-v4-flash'
  );
}
// eslint-disable-next-line no-console
const { initDb } = require('./db');
const initSqlJs = require('sql.js');
const mammoth = require('mammoth');
const PptxParser = require('node-pptx-parser').default;
const pdfParseModule = require('pdf-parse');
const {
  mapReviewRatingToQuality,
  normalizeExamQuestion,
  answersMatch,
} = require('./review-utils');
const { getLocalYmd } = require('./daily-card-plan');
const {
  REVIEW_POOL_MAX,
  REVIEW_POOL_LOW_WATERMARK,
  REVIEW_POOL_FETCH_SIZE,
  updateStability,
  sortActiveCards,
  shouldGraduate,
  getReviewStage,
  applySessionDecay,
  computeChunkCount,
  weightedRandomSample,
  shuffleArray,
} = require('./review-queue-utils');

let mainWindow;
let dbManager;
const dailyCardsJobs = new Map();

const CLOUD_API_BASE_URL = String(process.env.CLOUD_API_BASE_URL || 'http://154.8.151.225').replace(/\/+$/, '');
const CLOUD_API_CLIENT_TOKEN = String(process.env.CLOUD_API_CLIENT_TOKEN || 'IdleAce-Afei');
const { isDoubaoMediaExt, extractMaterialTextViaDoubao } = require('./material-doubao-extract');

/** 图片/视频/音频：豆包 doubao-seed-2.0-mini（经云端代理）；非媒体类型返回 null */
async function tryDoubaoMediaExtract(filePath, extLower) {
  if (!isDoubaoMediaExt(extLower)) return null;
  if (!CLOUD_API_BASE_URL) {
    return { text: null, status: 'failed' };
  }
  try {
    const text = await extractMaterialTextViaDoubao({
      filePath,
      extLower,
      cloudApiBaseUrl: CLOUD_API_BASE_URL,
      clientToken: CLOUD_API_CLIENT_TOKEN,
    });
    return {
      text: text && text.trim() ? text : null,
      status: text && text.trim() ? 'done' : 'failed',
    };
  } catch (e) {
    const msg = e && e.message ? String(e.message) : String(e);
    let hint = msg;
    try {
      const m = msg.match(/\{[\s\S]*\}/);
      if (m) {
        const j = JSON.parse(m[0]);
        if (j.detail) {
          const d = typeof j.detail === 'string' ? JSON.parse(j.detail) : j.detail;
          hint = (d.error && d.error.message) || j.message || msg;
        } else if (j.message) hint = j.message;
      }
    } catch (_parseErr) {
      // keep msg
    }
    // eslint-disable-next-line no-console
    console.error('[doubao-media-extract]', extLower, hint);
    return { text: null, status: 'failed', error: hint };
  }
}
const SUPPORTED_MODELS = new Set(['deepseek-v4-flash', 'deepseek-v4-pro']);
const MODEL_ALIASES = {
  'deepseek-v4-flash': 'deepseek-v4-flash',
  'deepseek-v4-pro': 'deepseek-v4-pro',
  'deepseek-v4': 'deepseek-v4-pro',
};
const initModelKey = String(process.env.AI_MODEL || '').trim();
const initModelResolved = MODEL_ALIASES[initModelKey.toLowerCase()] || initModelKey;
let activeModel = SUPPORTED_MODELS.has(initModelResolved)
  ? initModelResolved
  : 'deepseek-v4-flash';

function resolveModel(model) {
  const raw = String(model || '').trim();
  const m = MODEL_ALIASES[raw.toLowerCase()] || raw;
  return SUPPORTED_MODELS.has(m) ? m : activeModel;
}

function getDbPath() {
  // 尝试使用项目目录存储数据库，避免权限问题
  const projectDbDir = path.join(__dirname, 'data');
  if (!fs.existsSync(projectDbDir)) {
    try {
      fs.mkdirSync(projectDbDir, { recursive: true });
      return path.join(projectDbDir, 'study.db');
    } catch (e) {
      // 如果项目目录无法写入，回退到 userData
    }
  } else {
    try {
      // 测试写入权限
      const testFile = path.join(projectDbDir, '.write-test');
      fs.writeFileSync(testFile, '');
      fs.unlinkSync(testFile);
      return path.join(projectDbDir, 'study.db');
    } catch (e) {
      // 无写入权限，回退到 userData
    }
  }

  const userDataDir = app.getPath('userData');
  const dbDir = path.join(userDataDir, 'course-system');
  if (!fs.existsSync(dbDir)) {
    try {
      fs.mkdirSync(dbDir, { recursive: true });
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error('[db] 无法创建数据库目录:', e.message);
    }
  }
  return path.join(dbDir, 'study.db');
}

function getCoursesBaseDir() {
  // 使用“我的文档/课程系统”作为课程目录根目录，符合学生本地化习惯。
  return path.join(app.getPath('documents'), '课程系统');
}

function sanitizeDirName(name) {
  // Windows 非法文件名字符替换，避免 mkdir/rename 报错。
  return String(name).replace(/[\\/:*?"<>|]/g, '_').trim();
}

function getDb() {
  if (!dbManager || !dbManager.db) throw new Error('数据库尚未就绪，请稍后重试。');
  return dbManager.db;
}

function persistDb() {
  if (!dbManager || !dbManager.persist) return;
  dbManager.persist();
}

// ========== 主题管理 ==========
const themeConfigPath = path.join(app.getPath('userData'), 'theme.json');
let currentTheme = 'dark';

function loadTheme() {
  try {
    if (fs.existsSync(themeConfigPath)) {
      const data = JSON.parse(fs.readFileSync(themeConfigPath, 'utf8'));
      if (data.theme && (data.theme === 'dark' || data.theme === 'light')) {
        currentTheme = data.theme;
      }
    }
  } catch (_e) {
    // ignore
  }
  return currentTheme;
}

function saveTheme(theme) {
  currentTheme = theme;
  try {
    fs.writeFileSync(themeConfigPath, JSON.stringify({ theme }), 'utf8');
  } catch (_e) {
    // ignore
  }
}

function createAppMenu() {
  const template = [
    {
      label: 'View',
      submenu: [
        {
          label: 'Dark Theme',
          type: 'radio',
          checked: currentTheme === 'dark',
          accelerator: 'CmdOrCtrl+1',
          click: () => {
            saveTheme('dark');
            updateAppMenu();
            if (mainWindow) {
              mainWindow.webContents.send('theme:changed', 'dark');
            }
          },
        },
        {
          label: 'Light Theme',
          type: 'radio',
          checked: currentTheme === 'light',
          accelerator: 'CmdOrCtrl+2',
          click: () => {
            saveTheme('light');
            updateAppMenu();
            if (mainWindow) {
              mainWindow.webContents.send('theme:changed', 'light');
            }
          },
        },
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'About Us',
          click: () => {
            shell.openPath(path.join(__dirname, 'assets/about.html'));
          },
        },
        {
          label: 'Feedback',
          click: () => {
            const win = new BrowserWindow({
              width: 480,
              height: 440,
              resizable: false,
              autoHideMenuBar: true,
              icon: path.join(__dirname, 'assets/icon.ico'),
              title: '反馈建议 - 以逸待考 IdleAce',
              webPreferences: { preload: path.join(__dirname, 'preload.js') },
            });
            win.loadFile(path.join(__dirname, 'assets/feedback.html'));
            win.setMenu(null);
          },
        },
      ],
    },
  ];
  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

function updateAppMenu() {
  createAppMenu();
}

// IPC for feedback
ipcMain.handle('feedback:send', async (_event, payload) => {
  if (!CLOUD_API_BASE_URL) throw new Error('未配置云端服务地址');
  const clientToken = String(process.env.CLOUD_API_CLIENT_TOKEN || '').trim();
  const url = CLOUD_API_BASE_URL.replace(/\/+$/, '') + '/api/feedback';
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Client-Token': clientToken },
    body: JSON.stringify({ message: String(payload.message || ''), sender: String(payload.sender || '') }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error('服务器返回 ' + res.status);
  return await res.json();
});

// IPC for theme
ipcMain.handle('theme:get', () => {
  return { theme: currentTheme };
});

function execSelect(db, sql) {
  const res = db.exec(sql);
  if (!res || res.length === 0) return [];
  const { columns, values } = res[0];
  return values.map((row) => {
    const obj = {};
    for (let i = 0; i < columns.length; i += 1) obj[columns[i]] = row[i];
    return obj;
  });
}

function runPrepared(db, sql, params) {
  const stmt = db.prepare(sql);
  try {
    stmt.run(params);
  } finally {
    if (typeof stmt.free === 'function') stmt.free();
  }
}

function getAppKv(db, key) {
  const k = String(key || '').trim();
  if (!k) return '';
  const safeKey = k.replace(/'/g, "''");
  const rows = execSelect(db, `SELECT value FROM app_kv WHERE key = '${safeKey}' LIMIT 1`);
  return String(rows[0] && rows[0].value || '');
}

function setAppKv(db, key, value) {
  const k = String(key || '').trim();
  if (!k) return;
  runPrepared(
    db,
    `
      INSERT INTO app_kv(key, value, updated_at)
      VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
    `,
    [k, String(value || '')]
  );
}

function extractTextFromAnyContent(content) {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    const text = content
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item.text === 'string') return item.text;
        if (item && typeof item.content === 'string') return item.content;
        return '';
      })
      .filter(Boolean)
      .join('\n');
    return String(text || '').trim();
  }
  if (content && typeof content === 'object') {
    if (typeof content.text === 'string') return content.text.trim();
    if (typeof content.content === 'string') return content.content.trim();
  }
  return '';
}

function extractHunyuanContent(data) {
  if (!data || typeof data !== 'object') return '';
  const rawMsg = data.raw && data.raw.choices && data.raw.choices[0] && data.raw.choices[0].message;
  const msg = data.choices && data.choices[0] && data.choices[0].message;
  const candidates = [
    { name: 'raw.message.content', value: data.raw && data.raw.choices && data.raw.choices[0] && data.raw.choices[0].message && data.raw.choices[0].message.content },
    { name: 'message.content', value: data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content },
    { name: 'data.content', value: data.content },
    { name: 'data.output_text', value: data.output_text },
    { name: 'data.answer', value: data.answer },
    { name: 'data.message', value: data.message },
    { name: 'data.raw.content', value: data.raw && data.raw.content },
    { name: 'data.raw.output_text', value: data.raw && data.raw.output_text },
    { name: 'data.raw.output', value: data.raw && data.raw.output },
    { name: 'data.raw.result', value: data.raw && data.raw.result },
    { name: 'message.text', value: data.choices && data.choices[0] && data.choices[0].text },
    { name: 'data.output', value: data.output },
    { name: 'data.result', value: data.result },
    { name: 'raw.reasoning_content', value: rawMsg && rawMsg.reasoning_content },
    { name: 'msg.reasoning_content', value: msg && msg.reasoning_content },
  ];
  for (const candidate of candidates) {
    const text = extractTextFromAnyContent(candidate.value);
    if (text) {
      return text;
    }
  }
  return '';
}

async function extractTextFromPdf(filePath) {
  // 兼容 pdf-parse v1（函数）与 v2（PDFParse 类）两种 API。
  if (typeof pdfParseModule === 'function') {
    const dataBuffer = fs.readFileSync(filePath);
    const result = await pdfParseModule(dataBuffer);
    return String((result && result.text) || '');
  }

  const PdfParseClass = pdfParseModule && pdfParseModule.PDFParse;
  if (typeof PdfParseClass === 'function') {
    const parser = new PdfParseClass({ url: filePath });
    try {
      const result = await parser.getText();
      return String((result && result.text) || '');
    } finally {
      if (typeof parser.destroy === 'function') {
        await parser.destroy().catch(() => {});
      }
    }
  }

  throw new Error('pdf-parse 模块不可用：未找到可用解析接口');
}

async function tryRecoverCourseKnowledgeBase(db, courseId) {
  const rows = execSelect(
    db,
    `
      SELECT id, title, original_name, stored_path, extract_status
      FROM materials
      WHERE course_id = ${Number(courseId)}
        AND extract_status IN ('failed', 'pending', 'ocr_pending')
    `
  );
  if (!rows.length) return { recovered: 0 };

  let recovered = 0;
  for (const row of rows) {
    const materialId = Number(row.id);
    const storedPath = String(row.stored_path || '');
    if (!storedPath || !fs.existsSync(storedPath)) continue;
    const extLower = path.extname(String(row.original_name || storedPath)).toLowerCase();

    let text = '';
    let status = 'failed';
    try {
      if (extLower === '.txt') {
        text = fs.readFileSync(storedPath, 'utf8');
        status = 'done';
      } else if (extLower === '.docx') {
        const res = await mammoth.extractRawText({ path: storedPath });
        text = res && typeof res.value === 'string' ? res.value : '';
        status = 'done';
      } else if (extLower === '.pptx') {
        const parser = new PptxParser(storedPath);
        const textContent = await parser.extractText();
        const parts = (textContent || [])
          .map((slide) => {
            const t = slide && Array.isArray(slide.text) ? slide.text : [];
            return t.join('\n');
          })
          .filter(Boolean);
        text = parts.join('\n').trim();
        status = text ? 'done' : 'ocr_pending';
      } else if (extLower === '.pdf') {
        text = await extractTextFromPdf(storedPath);
        status = text.trim() ? 'done' : 'ocr_pending';
      } else {
        const doubao = await tryDoubaoMediaExtract(storedPath, extLower);
        if (doubao) {
          text = doubao.text || '';
          status = doubao.status;
        } else if (imageExts.has(extLower)) {
          text = '';
          status = 'failed';
        }
      }
    } catch (_e) {
      status = 'failed';
      text = '';
    }

    runPrepared(db, 'UPDATE materials SET extract_status = ?, extract_text = ? WHERE id = ?', [
      status,
      status === 'done' ? text : null,
      materialId,
    ]);

    if (status === 'done') {
      await rebuildKnowledgeBaseForMaterial(db, {
        id: materialId,
        course_id: Number(courseId),
        title: String(row.title || ''),
        extract_text: text,
        extract_status: status,
      });
      recovered += 1;
    }
  }

  return { recovered };
}

async function ensureKnowledgeBaseForMaterials(db, materialIds = []) {
  const ids = Array.isArray(materialIds)
    ? materialIds.map((x) => Number(x)).filter((x) => Number.isFinite(x))
    : [];
  if (!ids.length) return { rebuilt: 0 };

  let rebuilt = 0;
  for (const materialId of ids) {
    const countRows = execSelect(
      db,
      `SELECT COUNT(*) AS cnt FROM kb_chunks WHERE material_id = ${materialId}`
    );
    const chunkCount = Number(countRows[0] && countRows[0].cnt || 0);
    if (chunkCount > 0) continue;

    const rows = execSelect(
      db,
      `
        SELECT id, course_id, title, extract_text, extract_status, stored_path, original_name
        FROM materials
        WHERE id = ${materialId}
        LIMIT 1
      `
    );
    if (!rows.length) continue;

    const m = rows[0];
    let text = String(m.extract_text || '').trim();
    let status = String(m.extract_status || '');

    // 没有可用文本时尝试先补抽取，再构建知识块。
    if (!text && ['failed', 'pending', 'ocr_pending'].includes(status)) {
      const storedPath = String(m.stored_path || '');
      if (storedPath && fs.existsSync(storedPath)) {
        const extLower = path.extname(String(m.original_name || storedPath)).toLowerCase();
        try {
          if (extLower === '.txt') text = fs.readFileSync(storedPath, 'utf8');
          else if (extLower === '.docx') {
            const res = await mammoth.extractRawText({ path: storedPath });
            text = res && typeof res.value === 'string' ? res.value : '';
          } else if (extLower === '.pptx') {
            const parser = new PptxParser(storedPath);
            const textContent = await parser.extractText();
            const parts = (textContent || [])
              .map((slide) => {
                const t = slide && Array.isArray(slide.text) ? slide.text : [];
                return t.join('\n');
              })
              .filter(Boolean);
            text = parts.join('\n').trim();
          } else if (extLower === '.pdf') text = await extractTextFromPdf(storedPath);
          else {
            const doubao = await tryDoubaoMediaExtract(storedPath, extLower);
            if (doubao) text = doubao.text || '';
          }
        } catch (_e) {
          text = '';
        }
      }
      status = text.trim() ? 'done' : status;
      runPrepared(
        db,
        'UPDATE materials SET extract_status = ?, extract_text = ? WHERE id = ?',
        [status, text.trim() ? text : null, materialId]
      );
    }

    if (!text.trim()) continue;
    await rebuildKnowledgeBaseForMaterial(db, {
      id: materialId,
      course_id: Number(m.course_id),
      title: String(m.title || ''),
      extract_text: text,
      extract_status: status || 'done',
    });
    rebuilt += 1;
  }

  return { rebuilt };
}

function estimateTokenCount(text) {
  const s = String(text || '');
  if (!s) return 0;
  return Math.ceil(s.length / 2.2);
}

function normalizeChunkContent(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 去掉不成对的 UTF-16 代理项，避免 JSON.stringify 后部分上游（如 DeepSeek）解析失败 */
function stripLoneUtf16Surrogates(str) {
  let out = '';
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      if (i + 1 < str.length) {
        const d = str.charCodeAt(i + 1);
        if (d >= 0xdc00 && d <= 0xdfff) {
          out += str[i] + str[i + 1];
          i += 1;
          continue;
        }
      }
      out += '\uFFFD';
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      out += '\uFFFD';
    } else {
      out += str[i];
    }
  }
  return out;
}

/**
 * 拼进 LLM 请求 JSON 前对正文做清洗：规范化空白 + 去掉非法 Unicode + 控制字符，
 * 降低上游对 messages[].content 的「hex escape / JSON 解析」类报错。
 */
function sanitizeTextForJsonPrompt(raw) {
  let s = normalizeChunkContent(raw);
  if (!s) return '';
  s = stripLoneUtf16Surrogates(s);
  // 移除独立 CR（normalizeChunkContent 只处理了 \r\n，孤立 \r 仍在）
  s = s.replace(/\r/g, '');
  // 移除 C0 控制字符（保留 \t \n）、DEL、C1 控制字符（U+0080-U+009F）
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u0080-\u009F]/g, '');
  s = s.replace(/\uFEFF/g, '');
  return s;
}

function splitTextToChunks(rawText, chunkSize = 900, overlap = 180) {
  const text = normalizeChunkContent(rawText);
  if (!text) return [];

  const lines = text.split('\n').map((x) => x.trim()).filter(Boolean);
  if (!lines.length) return [];

  const chunks = [];
  let buffer = '';
  for (const line of lines) {
    if (!buffer) {
      buffer = line;
      continue;
    }

    const candidate = `${buffer}\n${line}`;
    if (candidate.length <= chunkSize) {
      buffer = candidate;
      continue;
    }

    chunks.push(buffer);
    const tail = buffer.slice(-overlap);
    buffer = tail ? `${tail}\n${line}` : line;
  }
  if (buffer) chunks.push(buffer);

  return chunks
    .map((c) => normalizeChunkContent(c))
    .filter((c) => !isLowQualityChunk(c));
}

function isLowQualityChunk(text) {
  const t = String(text || '').trim();
  if (t.length < 80) return true;

  const meaningful = t.replace(/[\s\d\p{P}\p{S}]/gu, '').length;
  if (meaningful < 20) return true;

  const lines = t.split('\n').filter((l) => l.trim());
  if (lines.length === 1 && t.length < 120) return true;

  if ((t.length - meaningful) / t.length > 0.5) return true;

  if (/^(第[一二三四五六七八九十\d]+[章节部]|目录|参考文献|附录)/.test(t)) return true;

  return false;
}

function computeQualityScore(text, extractStatus) {
  const t = String(text || '');
  if (!t.trim()) return 0;
  if (isLowQualityChunk(t)) return 0;

  let score = 0.5;
  if (extractStatus === 'done') score += 0.3;
  if (/[=+\-*/^]/.test(t)) score += 0.08;
  if (/[A-Za-z]{4,}/.test(t) && /[\u4e00-\u9fa5]/.test(t)) score += 0.05;
  if (t.length > 500) score += 0.07;
  if (/�/.test(t)) score -= 0.25;

  return Math.max(0, Math.min(1, Number(score.toFixed(3))));
}

function buildFtsMatchQuery(q) {
  const tokens = String(q || '')
    .trim()
    .split(/\s+/g)
    .map((t) => t.replace(/["*']/g, '').trim())
    .filter(Boolean);
  if (!tokens.length) return '';
  return tokens.map((t) => `${t}*`).join(' OR ');
}

function findJsonBoundary(raw, startIndex) {
  const openChar = raw[startIndex];
  const closeChar = openChar === '{' ? '}' : (openChar === '[' ? ']' : '');
  if (!closeChar) return -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = startIndex; i < raw.length; i += 1) {
    const ch = raw[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === openChar) depth += 1;
    if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function extractJsonCoreText(content) {
  const raw = String(content || '').trim();
  if (!raw) return '';
  const fenceMatch = raw.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenceMatch && fenceMatch[1]) {
    return String(fenceMatch[1]).trim();
  }

  const objStart = raw.indexOf('{');
  const arrStart = raw.indexOf('[');
  let start = -1;
  if (objStart >= 0 && arrStart >= 0) start = Math.min(objStart, arrStart);
  else if (objStart >= 0) start = objStart;
  else if (arrStart >= 0) start = arrStart;

  if (start >= 0) {
    const end = findJsonBoundary(raw, start);
    if (end > start) {
      return raw.slice(start, end + 1).trim();
    }
  }
  return raw;
}

function parsePossibleJson(content) {
  const raw = String(content || '').trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (_e) {
    const core = extractJsonCoreText(raw);
    if (!core) return null;
    try {
      return JSON.parse(core);
    } catch (_e2) {
      return null;
    }
  }
}

function extractExamQuestions(rawContent) {
  const parsed = parsePossibleJson(rawContent);
  if (Array.isArray(parsed)) return parsed;
  if (parsed && Array.isArray(parsed.questions)) return parsed.questions;
  return [];
}

function normalizeCardFront(raw) {
  return String(raw || '').trim();
}

/** 知识卡片 front 字数区间：仅写入发给模型的 prompt，解析与入库不对模型返回做截断 */
const KNOWLEDGE_CARD_FRONT_MIN = 50;
const KNOWLEDGE_CARD_FRONT_MAX = 200;

function assertCardFrontValid(front, scene = '卡片') {
  if (!front) throw new Error(`${scene}内容不能为空`);
}

function validateOutlinePayload(payload) {
  if (!payload || typeof payload !== 'object') return false;
  const roots = payload['一级标题'];
  if (!Array.isArray(roots) || roots.length === 0) return false;
  const hasTitle = roots.some((item) => {
    const title = item && (item['标题'] || item.title);
    return !!String(title || '').trim();
  });
  return hasTitle;
}

async function rebuildKnowledgeBaseForMaterial(db, materialRow) {
  const materialId = Number(materialRow && materialRow.id);
  const courseId = Number(materialRow && materialRow.course_id);
  if (!Number.isFinite(materialId) || !Number.isFinite(courseId)) return { chunkCount: 0 };

  const content = normalizeChunkContent(materialRow.extract_text || materialRow.title || '');
  const chunks = splitTextToChunks(content);
  const qualityScore = computeQualityScore(content, materialRow.extract_status);

  runPrepared(db, 'INSERT INTO kb_jobs(material_id, status, started_at) VALUES (?, ?, CURRENT_TIMESTAMP)', [
    materialId,
    'running',
  ]);

  runPrepared(db, 'DELETE FROM kb_chunks WHERE material_id = ?', [materialId]);

  chunks.forEach((chunk, idx) => {
    runPrepared(
      db,
      `
        INSERT INTO kb_chunks(material_id, course_id, chunk_index, content, token_estimate, quality_score, source_type, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      `,
      [
        materialId,
        courseId,
        idx,
        chunk,
        estimateTokenCount(chunk),
        qualityScore,
        'extract_text',
      ]
    );
  });

  runPrepared(
    db,
    `
      INSERT INTO kb_jobs(material_id, status, chunk_count, started_at, finished_at)
      VALUES (?, 'done', ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    `,
    [materialId, chunks.length]
  );

  return { chunkCount: chunks.length, qualityScore };
}

function materialIdListSql(ids) {
  if (!Array.isArray(ids) || !ids.length) return '';
  const nums = ids.map((x) => Number(x)).filter((x) => Number.isFinite(x));
  if (!nums.length) return '';
  return nums.join(',');
}

async function openDatabase(dbPath) {
  const SQL = await initSqlJs({
    locateFile: (file) => path.join(__dirname, 'node_modules', 'sql.js', 'dist', file),
  });

  let db;
  if (fs.existsSync(dbPath)) {
    try {
      const bytes = new Uint8Array(fs.readFileSync(dbPath));
      db = new SQL.Database(bytes);
    } catch (readErr) {
      // eslint-disable-next-line no-console
      console.warn('[db] 读取现有数据库失败，创建新数据库:', readErr.message);
      db = new SQL.Database();
    }
  } else {
    db = new SQL.Database();
  }

  initDb(db);
  // sql.js 上 PRAGMA 需要在连接建立后显式设置，避免外键级联偶发失效。
  db.exec('PRAGMA foreign_keys = ON;');

  const persist = () => {
    const exported = db.export();
    const data = Buffer.from(exported);
    try {
      // 在 Windows 上 rename(tmp->db) 容易被拦截报 EPERM，直接覆盖写入更稳定。
      fs.writeFileSync(dbPath, data);
    } catch (writeErr) {
      // eslint-disable-next-line no-console
      console.error('[db] 持久化数据库失败:', writeErr.message);
      throw writeErr;
    }
  };

  // 首次持久化，失败不阻塞
  try {
    persist();
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn('[db] 首次持久化失败，将在后续操作重试:', e.message);
  }

  return { db, persist };
}

function createWindow(startPage) {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 760,
    backgroundColor: '#0d0f1a',
    icon: path.join(__dirname, 'assets/icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
    },
    title: '以逸待考 IdleAce',
  });

  mainWindow.loadFile(path.join(__dirname, startPage || 'app.html'));
  updater.setMainWindow(mainWindow);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // Auto-check for updates (non-blocking, 3s delay)
  setTimeout(() => {
    updater.checkForUpdates().then((result) => {
      if (result.updateAvailable && mainWindow) {
        mainWindow.webContents.send('update:status', {
          state: 'available',
          currentVersion: result.currentVersion,
          latestVersion: result.latestVersion,
          releaseNotes: result.releaseNotes,
        });
      }
    }).catch(() => {});
  }, 3000);
}

// ── Auth helpers ──────────────────────────────────────────────
const OFFLINE_GRACE_MS = 3 * 24 * 3600 * 1000; // 3天离线宽限期

function getMachineId() {
  try {
    const output = execSync(
      'reg query "HKLM\\SOFTWARE\\Microsoft\\Cryptography" /v MachineGuid',
      { encoding: 'utf8', timeout: 3000 }
    );
    const match = output.match(/MachineGuid\s+REG_SZ\s+([a-f0-9\-]+)/i);
    if (match && match[1]) return match[1].trim().toLowerCase();
  } catch (_) { /* registry read failed, fall through to fallback */ }

  const machineIdFile = path.join(app.getPath('userData'), '.machine-id');
  try {
    if (fs.existsSync(machineIdFile)) {
      const existing = fs.readFileSync(machineIdFile, 'utf8').trim();
      if (existing) return existing;
    }
  } catch (_) { /* ignore */ }

  const newId = crypto.randomUUID();
  try { fs.writeFileSync(machineIdFile, newId, 'utf8'); } catch (_) { /* non-fatal */ }
  return newId;
}

function checkLocalSession() {
  try {
    if (!dbManager) return false;
    const db = dbManager.db;
    const token = getAppKv(db, 'session_token');
    if (!token) return false;
    const offlineUntil = Number(getAppKv(db, 'session_offline_until') || '0');
    return Date.now() < offlineUntil;
  } catch (_) { return false; }
}

function saveLocalSession(token, userId, username, displayName) {
  if (!dbManager) return;
  const db = dbManager.db;
  setAppKv(db, 'session_token', token);
  setAppKv(db, 'session_user_id', userId);
  setAppKv(db, 'session_username', username);
  setAppKv(db, 'session_display_name', displayName || username);
  setAppKv(db, 'session_offline_until', String(Date.now() + OFFLINE_GRACE_MS));
  persistDb();
}

function clearLocalSession() {
  if (!dbManager) return;
  const db = dbManager.db;
  setAppKv(db, 'session_token', '');
  setAppKv(db, 'session_user_id', '');
  setAppKv(db, 'session_username', '');
  setAppKv(db, 'session_display_name', '');
  setAppKv(db, 'session_offline_until', '0');
  persistDb();
}

function getCurrentUserInfo() {
  if (!dbManager) return null;
  const db = dbManager.db;
  const token = getAppKv(db, 'session_token');
  if (!token) return null;
  return {
    userId: getAppKv(db, 'session_user_id'),
    username: getAppKv(db, 'session_username'),
    displayName: getAppKv(db, 'session_display_name'),
  };
}
// ── Auth IPC handlers ──────────────────────────────────────────
ipcMain.handle('auth:getMachineId', async () => {
  return getMachineId();
});

ipcMain.handle('auth:register', async (_event, payload) => {
  const machineId = getMachineId();
  const resp = await fetch(`${CLOUD_API_BASE_URL}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, machineId }),
  });
  const data = await resp.json();
  if (data.ok && data.token) {
    saveLocalSession(data.token, data.user.id, data.user.username, data.user.displayName);
  }
  return data;
});

ipcMain.handle('auth:forgotPassword', async (_event, payload) => {
  const resp = await fetch(`${CLOUD_API_BASE_URL}/api/auth/forgot-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return resp.json();
});

ipcMain.handle('auth:resetPassword', async (_event, payload) => {
  const resp = await fetch(`${CLOUD_API_BASE_URL}/api/auth/reset-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await resp.json();
  if (data.ok && data.token) {
    saveLocalSession(data.token, data.user.id, data.user.username, data.user.displayName);
  }
  return data;
});

ipcMain.handle('auth:login', async (_event, payload) => {
  const resp = await fetch(`${CLOUD_API_BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await resp.json();
  if (data.ok && data.token) {
    saveLocalSession(data.token, data.user.id, data.user.username, data.user.displayName);
  }
  return data;
});

ipcMain.handle('auth:logout', async () => {
  clearLocalSession();
  return { ok: true };
});

ipcMain.handle('auth:checkSession', async () => {
  if (!checkLocalSession()) return { valid: false };
  try {
    const db = dbManager.db;
    const token = getAppKv(db, 'session_token');
    const resp = await fetch(`${CLOUD_API_BASE_URL}/api/auth/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    const data = await resp.json();
    if (data.ok) {
      saveLocalSession(token, data.user.id, data.user.username, data.user.displayName);
      return { valid: true, user: data.user };
    }
    return { valid: false };
  } catch (_) {
    // 网络不通但本地 session 未过期 → 允许离线使用
    return { valid: checkLocalSession(), offline: true };
  }
});

ipcMain.handle('auth:getCurrentUser', async () => {
  return getCurrentUserInfo();
});

ipcMain.handle('auth:changeUsername', async (_event, payload) => {
  const db = dbManager && dbManager.db;
  const token = db ? getAppKv(db, 'session_token') : '';
  const resp = await fetch(`${CLOUD_API_BASE_URL}/api/auth/change-username`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, newUsername: payload.newUsername }),
  });
  const data = await resp.json();
  if (data.ok) {
    const info = getCurrentUserInfo();
    saveLocalSession(token, info.userId, payload.newUsername, info.displayName);
  }
  return data;
});

ipcMain.handle('auth:changePassword', async (_event, payload) => {
  const db = dbManager && dbManager.db;
  const token = db ? getAppKv(db, 'session_token') : '';
  const resp = await fetch(`${CLOUD_API_BASE_URL}/api/auth/change-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, oldPassword: payload.oldPassword, newPassword: payload.newPassword }),
  });
  const data = await resp.json();
  if (data.ok && data.token) {
    const info = getCurrentUserInfo();
    saveLocalSession(data.token, info.userId, info.username, info.displayName);
  }
  return data;
});

ipcMain.handle('auth:changeEmail', async (_event, payload) => {
  const db = dbManager && dbManager.db;
  const token = db ? getAppKv(db, 'session_token') : '';
  const resp = await fetch(`${CLOUD_API_BASE_URL}/api/auth/change-email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, newEmail: payload.newEmail }),
  });
  return resp.json();
});

// ── Update IPC handlers ───────────────────────────────────────
ipcMain.handle('update:check', async () => {
  const result = await updater.checkForUpdates();
  if (result.updateAvailable && mainWindow) {
    mainWindow.webContents.send('update:status', {
      state: 'available',
      currentVersion: result.currentVersion,
      latestVersion: result.latestVersion,
      releaseNotes: result.releaseNotes,
    });
  }
  return result;
});

ipcMain.handle('update:download-install', async () => {
  try {
    const checkResult = await updater.checkForUpdates();
    if (!checkResult.updateAvailable) return { ok: false, message: 'no update available' };

    const filePath = await updater.downloadUpdate(checkResult, (progress) => {
      if (mainWindow) mainWindow.webContents.send('update:status', { state: 'downloading', ...progress });
    });

    updater.showUpdateDialog(checkResult, filePath);
    return { ok: true, message: 'download complete' };
  } catch (e) {
    return { ok: false, message: String(e.message || 'download failed') };
  }
});

app.whenReady().then(() => {
  loadTheme();
  createAppMenu();
  // Init sqlite early so renderer can rely on the DB existing.
  const dbPath = getDbPath();
  openDatabase(dbPath)
    .then((manager) => {
      dbManager = manager;
      const startPage = checkLocalSession() ? 'app.html' : 'login.html';
      createWindow(startPage);
    })
    .catch((err) => {
      // eslint-disable-next-line no-console
      console.error('[db] openDatabase failed', err);
      createWindow('login.html');
    });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      const startPage = checkLocalSession() ? 'app.html' : 'login.html';
      createWindow(startPage);
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// 示例 IPC：打开外部文件（后续用于打开资料）
ipcMain.handle('openExternalFile', async (_event, filePath) => {
  if (!filePath) return;
  await shell.openPath(filePath);
});

ipcMain.handle('ai:model:list', async () => {
  return Array.from(SUPPORTED_MODELS);
});

ipcMain.handle('ai:model:get', async () => {
  return { model: activeModel };
});

ipcMain.handle('ai:model:set', async (_event, payload) => {
  const raw = payload && payload.model ? String(payload.model).trim() : '';
  const requested = MODEL_ALIASES[raw.toLowerCase()] || raw;
  if (!SUPPORTED_MODELS.has(requested)) {
    throw new Error(`不支持的模型: ${requested}`);
  }
  activeModel = requested;
  return { ok: true, model: activeModel };
});

// --- Module 1: 课程管理（courses CRUD + pinned）---
ipcMain.handle('courses:list', async () => {
  const db = getDb();
  // 置顶在前：pinned_at 不为空的优先；再按 pinned_at 最新排序。
  const rows = execSelect(
    db,
    `
      SELECT id, name, semester, major, teacher, added_at, pinned_at
      FROM courses
      ORDER BY
        CASE WHEN pinned_at IS NULL THEN 1 ELSE 0 END ASC,
        pinned_at DESC,
        added_at DESC,
        id DESC
    `
  );
  return rows;
});

// --- 知识图谱生成 ---

async function callLLM(messages, options = {}) {
  if (!CLOUD_API_BASE_URL) {
    throw new Error('未配置 CLOUD_API_BASE_URL');
  }
  const safeMessages = (Array.isArray(messages) ? messages : []).map((m) => {
    if (!m || typeof m !== 'object') return m;
    if (typeof m.content === 'string') {
      return { ...m, content: sanitizeTextForJsonPrompt(m.content) };
    }
    return m;
  });
  const response = await fetch(`${CLOUD_API_BASE_URL}/api/llm/chat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(CLOUD_API_CLIENT_TOKEN ? { 'X-Client-Token': CLOUD_API_CLIENT_TOKEN } : {}),
    },
    body: JSON.stringify({
      model: resolveModel(options.model),
      messages: safeMessages,
      temperature: Number.isFinite(options.temperature) ? options.temperature : 0.2,
      ...(Number.isFinite(options.maxTokens) ? { max_tokens: options.maxTokens } : {}),
      ...(options.responseFormat && typeof options.responseFormat === 'object'
        ? { response_format: options.responseFormat }
        : {}),
    }),
    signal: AbortSignal.timeout(120000),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`云端模型代理调用失败: ${error}`);
  }

  const data = await response.json();
  const content = extractHunyuanContent(data);
  if (!content) {
    const topKeys = data && typeof data === 'object' ? Object.keys(data).slice(0, 12) : [];
    const rawKeys = data && data.raw && typeof data.raw === 'object' ? Object.keys(data.raw).slice(0, 12) : [];
    throw new Error(`模型API返回内容为空(model=${resolveModel(options.model)}, topKeys=${topKeys.join('|')}, rawKeys=${rawKeys.join('|')})`);
  }
  return String(content);
}

// 混元API调用 - 生成结构化知识大纲
async function callHunyuanAPIForOutline(text, materialTitle, courseName) {

  // 预定义的知识大纲模板（3-5级）
  const template = {
    "一级标题": [
      {
        "标题": "",
        "内容": "",
        "二级标题": [
          {
            "标题": "",
            "内容": "",
            "三级标题": [
              {
                "标题": "",
                "内容": "",
                "四级标题": [
                  {
                    "标题": "",
                    "内容": ""
                  }
                ]
              }
            ]
          }
        ]
      }
    ]
  };

  const prompt = `请根据以下课程资料内容，生成详细的知识大纲。

课程名称：${courseName || '未指定'}
资料标题：${materialTitle || '未指定'}

资料内容：
${text.substring(0, 8000)}

请严格按照以下JSON格式返回知识大纲，填充实际内容：

${JSON.stringify(template, null, 2)}

要求：
1. 一级标题：主要章节或核心主题（2-4个）
2. 二级标题：每个一级下的细分主题（2-4个）
3. 三级标题：每个二级下的具体知识点（2-4个）
4. 四级标题：每个三级下的详细内容（可选，1-3个）
5. "内容"字段：填写该知识点的核心内容摘要（30-80字）
6. 根据资料内容深度决定层级，内容多则生成到4-5级，内容少则2-3级
7. 标题要简洁明确（4-12个字），体现知识层次
8. 只返回JSON格式，不要其他说明文字
9. 确保JSON格式完整且可解析`;

  const prompts = [
    prompt,
    `${prompt}\n\n请注意：只输出纯 JSON，不要 markdown，不要解释文字。`,
  ];

  for (let i = 0; i < prompts.length; i += 1) {
    const content = await callLLM(
      [{ role: 'user', content: prompts[i] }],
      { temperature: i === 0 ? 0.3 : 0.1, responseFormat: { type: 'json_object' } }
    );
    const parsed = parsePossibleJson(content);
    if (validateOutlinePayload(parsed)) return parsed;
  }

  throw new Error('无法解析或校验混元API返回的知识大纲JSON');
}

function retrieveContext(db, payload = {}) {
  const question = String(payload.question || payload.q || '').trim();
  if (!question) return [];

  const topK = Number.isFinite(Number(payload.topK)) ? Math.min(Math.max(Number(payload.topK), 1), 12) : 6;
  const courseIdNum = Number(payload.courseId);
  const materialIdsSql = materialIdListSql(Array.isArray(payload.materialIds) ? payload.materialIds : []);
  const scopeSql = [
    Number.isFinite(courseIdNum) ? ` AND kc.course_id = ${courseIdNum} ` : '',
    materialIdsSql ? ` AND kc.material_id IN (${materialIdsSql}) ` : '',
  ].join('');

  const ftsQuery = buildFtsMatchQuery(question);
  if (ftsQuery) {
    try {
      const ftsRows = execSelect(
        db,
        `
          SELECT
            kc.id as chunk_id,
            kc.material_id,
            kc.course_id,
            kc.chunk_index,
            kc.content,
            kc.quality_score,
            m.title as material_title,
            snippet(kb_chunks_fts, 0, '[', ']', '...', 16) as snippet_text,
            bm25(kb_chunks_fts) as rank
          FROM kb_chunks_fts
          JOIN kb_chunks kc ON kc.id = kb_chunks_fts.rowid
          JOIN materials m ON m.id = kc.material_id
          WHERE kb_chunks_fts MATCH '${ftsQuery.replace(/'/g, "''")}'
          ${scopeSql}
          ORDER BY rank ASC, kc.quality_score DESC
          LIMIT ${topK}
        `
      );
      if (ftsRows.length) return ftsRows;
    } catch (_e) {
      // ignore and fallback to LIKE
    }
  }

  const safe = question.replace(/'/g, "''");
  return execSelect(
    db,
    `
      SELECT
        kc.id as chunk_id,
        kc.material_id,
        kc.course_id,
        kc.chunk_index,
        kc.content,
        kc.quality_score,
        m.title as material_title,
        substr(kc.content, 1, 180) as snippet_text,
        0 as rank
      FROM kb_chunks kc
      JOIN materials m ON m.id = kc.material_id
      WHERE kc.content LIKE '%${safe}%'
      ${scopeSql}
      ORDER BY kc.quality_score DESC, kc.id DESC
      LIMIT ${topK}
    `
  );
}

// 生成知识图谱
ipcMain.handle('knowledgeGraph:generate', async (_event, payload) => {
  const db = getDb();
  // 支持两种调用方式：直接传ID或传对象 { materialId: xxx }
  const materialId = typeof payload === 'object' ? payload.materialId : payload;
  const idNum = Number(materialId);

  if (!Number.isFinite(idNum)) {
    throw new Error('资料 ID 无效');
  }

  // 获取资料文本和关联的课程信息
  const rows = execSelect(
    db,
    `SELECT
      m.id,
      m.course_id,
      m.extract_text,
      m.title,
      m.extract_status,
      c.name as course_name,
      (
        SELECT GROUP_CONCAT(kc.content, '\n\n')
        FROM kb_chunks kc
        WHERE kc.material_id = m.id
        ORDER BY kc.chunk_index ASC
      ) AS kb_text
     FROM materials m
     LEFT JOIN courses c ON m.course_id = c.id 
     WHERE m.id = ${idNum} LIMIT 1`
  );

  if (!rows || rows.length === 0) {
    throw new Error('资料不存在');
  }

  const material = rows[0];
  let text = String(material.kb_text || material.extract_text || material.title || '');
  const materialTitle = material.title || '';
  const courseName = material.course_name || '';

  if (!text.trim()) {
    throw new Error('资料没有可分析的文本内容，请先提取文本');
  }

  // 更新状态为生成中
  runPrepared(
    db,
    `INSERT OR REPLACE INTO knowledge_graph_status (material_id, status, error_msg) VALUES (?, 'generating', NULL)`,
    [idNum]
  );

  try {
    // 使用混元API生成知识大纲
    if (!CLOUD_API_BASE_URL) {
      throw new Error('未配置云端模型代理地址，请在.env设置 CLOUD_API_BASE_URL');
    }

    if (!material.kb_text && (material.extract_text || material.title)) {
      await rebuildKnowledgeBaseForMaterial(db, {
        id: material.id,
        course_id: material.course_id,
        title: material.title,
        extract_text: material.extract_text,
        extract_status: material.extract_status,
      });
      const reloaded = execSelect(
        db,
        `
          SELECT GROUP_CONCAT(content, '\n\n') AS kb_text
          FROM kb_chunks
          WHERE material_id = ${idNum}
          ORDER BY chunk_index ASC
        `
      );
      text = String((reloaded[0] && reloaded[0].kb_text) || text);
    }

    const outlineResult = await callHunyuanAPIForOutline(text.slice(0, 30000), materialTitle, courseName);

    if (!outlineResult || !outlineResult['一级标题'] || outlineResult['一级标题'].length === 0) {
      throw new Error('混元API返回的知识大纲为空');
    }

    // 清空旧的大纲数据
    runPrepared(db, 'DELETE FROM knowledge_outline WHERE material_id = ?', [idNum]);

    // 保存知识大纲（树形结构，支持3-5级）
    const saveOutline = (items, parentId = null, level = 1) => {
      items.forEach((item, index) => {
        const title = item['标题'] || item.title || '';
        const content = item['内容'] || item.content || '';

        if (!title) return;

        // 插入当前节点
        runPrepared(
          db,
          'INSERT INTO knowledge_outline (material_id, parent_id, level, title, content, order_num) VALUES (?, ?, ?, ?, ?, ?)',
          [idNum, parentId, level, title, content, index]
        );

        // 获取刚插入的ID
        const newId = db.exec('SELECT last_insert_rowid()')[0].values[0][0];

        // 递归保存子节点（支持多级）
        let children = [];
        if (level === 1) children = item['二级标题'] || [];
        else if (level === 2) children = item['三级标题'] || [];
        else if (level === 3) children = item['四级标题'] || [];
        else if (level === 4) children = item['五级标题'] || [];

        // 兼容其他可能的字段名
        if (children.length === 0) {
          children = item.children || item.subItems || item.subtitles || [];
        }

        if (children.length > 0) {
          saveOutline(children, newId, level + 1);
        }
      });
    };

    saveOutline(outlineResult['一级标题']);

    // 更新状态为完成
    runPrepared(
      db,
      `INSERT OR REPLACE INTO knowledge_graph_status (material_id, status, generated_at) VALUES (?, 'done', CURRENT_TIMESTAMP)`,
      [idNum]
    );

    persistDb();

    // 统计数量
    const countResult = execSelect(
      db,
      `SELECT COUNT(*) as count FROM knowledge_outline WHERE material_id = ${idNum}`
    );
    const totalNodes = countResult[0]?.count || 0;

    return {
      ok: true,
      outline: outlineResult,
      totalNodes,
      usedHunyuan: true,
    };
  } catch (error) {
    // 更新状态为失败
    runPrepared(
      db,
      `INSERT OR REPLACE INTO knowledge_graph_status (material_id, status, error_msg) VALUES (?, 'failed', ?)`,
      [idNum, String(error.message)]
    );
    persistDb();
    throw error;
  }
});

// 获取知识大纲数据
ipcMain.handle('knowledgeGraph:get', async (_event, materialId) => {
  const db = getDb();
  const idNum = Number(materialId);

  if (!Number.isFinite(idNum)) {
    throw new Error('资料 ID 无效');
  }

  // 获取大纲数据（树形结构）
  const outlineRows = execSelect(
    db,
    `SELECT id, parent_id, level, title, content, order_num FROM knowledge_outline WHERE material_id = ${idNum} ORDER BY order_num`
  );

  // 构建树形结构
  const buildTree = (parentId = null) => {
    return outlineRows
      .filter((row) => row.parent_id === parentId)
      .map((row) => ({
        id: row.id,
        level: row.level,
        title: row.title,
        content: row.content,
        children: buildTree(row.id),
      }));
  };

  const outlineTree = buildTree();

  // 获取状态
  const statusRows = execSelect(
    db,
    `SELECT status, generated_at FROM knowledge_graph_status WHERE material_id = ${idNum}`
  );

  return {
    outline: outlineTree,
    status: statusRows[0]?.status || 'pending',
    generatedAt: statusRows[0]?.generated_at,
  };
});

// --- 资料重命名 ---
ipcMain.handle('materials:rename', async (_event, payload) => {
  const db = getDb();
  const { materialId, newName } = payload || {};
  const idNum = Number(materialId);
  const cleanName = String(newName || '').trim();

  if (!Number.isFinite(idNum)) throw new Error('资料 ID 无效');
  if (!cleanName) throw new Error('名称不能为空');

  runPrepared(
    db,
    'UPDATE materials SET title = ? WHERE id = ?',
    [cleanName, idNum]
  );
  let reviewPool = null;
  persistDb();

  return { ok: true, newName: cleanName };
});

ipcMain.handle('courses:create', async (_event, payload) => {
  const db = getDb();
  const { name, semester, major, teacher } = payload || {};
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('请输入课程名称');

  runPrepared(
    db,
    'INSERT INTO courses(name, semester, major, teacher) VALUES (?, ?, ?, ?)',
    [cleanName, semester || null, major || null, teacher || null]
  );
  persistDb();

  // 创建课程目录（如果已存在则忽略）。
  const courseDir = path.join(getCoursesBaseDir(), sanitizeDirName(cleanName));
  if (!fs.existsSync(courseDir)) fs.mkdirSync(courseDir, { recursive: true });

  // 取回插入记录 id。
  const last = execSelect(db, 'SELECT last_insert_rowid() AS id')[0];
  const idNum = last && last.id ? Number(last.id) : null;
  if (!idNum) return null;

  const rows = execSelect(
    db,
    `SELECT id, name, semester, major, teacher, added_at, pinned_at FROM courses WHERE id = ${idNum} LIMIT 1`
  );
  return rows[0] || null;
});

ipcMain.handle('courses:delete', async (_event, courseId) => {
  const db = getDb();
  const idNum = Number(courseId);
  if (!Number.isFinite(idNum)) throw new Error('课程 ID 无效');

  const old = execSelect(db, `SELECT name FROM courses WHERE id = ${idNum} LIMIT 1`)[0];
  const chunkRows = execSelect(db, `SELECT id FROM kb_chunks WHERE course_id = ${idNum}`);
  const chunkIds = chunkRows.map((r) => Number(r.id)).filter((id) => Number.isFinite(id));
  // 保险清理：课程级知识块与任务先删，避免历史脏数据残留。
  runPrepared(db, 'DELETE FROM cards WHERE course_id = ?', [idNum]);
  deleteChunkLinkedCards(db, chunkIds);
  runPrepared(db, 'DELETE FROM kb_chunks WHERE course_id = ?', [idNum]);
  runPrepared(db, 'DELETE FROM kb_jobs WHERE material_id IN (SELECT id FROM materials WHERE course_id = ?)', [idNum]);
  runPrepared(db, 'DELETE FROM courses WHERE id = ?', [idNum]);
  persistDb();

  if (old && old.name) {
    const courseDir = path.join(getCoursesBaseDir(), sanitizeDirName(old.name));
    if (fs.existsSync(courseDir)) fs.rmSync(courseDir, { recursive: true, force: true });
  }

  return { ok: true };
});

ipcMain.handle('courses:update', async (_event, payload) => {
  const db = getDb();
  const { id, name, semester, major, teacher } = payload || {};
  const idNum = Number(id);
  const cleanName = String(name || '').trim();
  if (!Number.isFinite(idNum)) throw new Error('课程 ID 无效');
  if (!cleanName) throw new Error('请输入课程名称');

  const before = execSelect(db, `SELECT name FROM courses WHERE id = ${idNum} LIMIT 1`)[0];

  runPrepared(
    db,
    'UPDATE courses SET name = ?, semester = ?, major = ?, teacher = ? WHERE id = ?',
    [cleanName, semester || null, major || null, teacher || null, idNum]
  );
  persistDb();

  // 若课程名变更，尝试重命名目录。
  const beforeName = before && before.name ? String(before.name) : '';
  if (beforeName && beforeName !== cleanName) {
    const oldDir = path.join(getCoursesBaseDir(), sanitizeDirName(beforeName));
    const newDir = path.join(getCoursesBaseDir(), sanitizeDirName(cleanName));
    if (fs.existsSync(oldDir)) {
      if (fs.existsSync(newDir)) fs.rmSync(newDir, { recursive: true, force: true });
      fs.renameSync(oldDir, newDir);
    } else if (!fs.existsSync(newDir)) {
      fs.mkdirSync(newDir, { recursive: true });
    }
  }

  const rows = execSelect(db, `SELECT id, name, semester, major, teacher, added_at, pinned_at FROM courses WHERE id = ${idNum} LIMIT 1`);
  return rows[0] || null;
});

ipcMain.handle('courses:togglePin', async (_event, courseId) => {
  const db = getDb();
  const idNum = Number(courseId);
  if (!Number.isFinite(idNum)) throw new Error('课程 ID 无效');

  // pinned_at 为 null 则置顶，否则取消置顶。
  runPrepared(
    db,
    `
      UPDATE courses
      SET pinned_at = CASE WHEN pinned_at IS NULL THEN CURRENT_TIMESTAMP ELSE NULL END
      WHERE id = ?
    `,
    [idNum]
  );
  persistDb();

  const rows = execSelect(db, `SELECT id, name, semester, major, teacher, added_at, pinned_at FROM courses WHERE id = ${idNum} LIMIT 1`);
  return rows[0] || null;
});

function guessMaterialCategory(originalName) {
  const n = String(originalName || '');
  if (n.includes('课件')) return '课件';
  if (n.includes('真题')) return '真题';
  if (n.includes('笔记')) return '笔记';
  if (n.includes('错题')) return '错题';
  return '其他';
}

function getUniqueFilePath(filePath) {
  if (!fs.existsSync(filePath)) return filePath;
  const dir = path.dirname(filePath);
  const ext = path.extname(filePath);
  const base = path.basename(filePath, ext);

  // 依次尝试 base(1).ext, base(2).ext ...
  let i = 1;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const candidate = path.join(dir, `${base}(${i})${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
    i += 1;
  }
}

// 资料上传：从文件对话框选择 -> 复制归档 -> 写入 materials 表
ipcMain.handle('materials:chooseFiles', async () => {
  const win = mainWindow || BrowserWindow.getFocusedWindow();
  const result = await dialog.showOpenDialog(win, {
    title: '选择课程资料文件',
    properties: ['openFile', 'multiSelections'],
  });
  if (!result || result.canceled) return [];
  return result.filePaths || [];
});

ipcMain.handle('materials:importFiles', async (_event, payload) => {
  const db = getDb();
  const { courseId, filePaths } = payload || {};
  const idNum = Number(courseId);
  if (!Number.isFinite(idNum)) throw new Error('课程 ID 无效');
  if (!Array.isArray(filePaths) || filePaths.length === 0) throw new Error('未选择任何文件');
  const importStartAt = Date.now();

  const courseRows = execSelect(db, `SELECT name FROM courses WHERE id = ${idNum} LIMIT 1`);
  const courseName = courseRows[0] && courseRows[0].name ? String(courseRows[0].name) : '';
  if (!courseName) throw new Error('找不到该课程，请先添加课程');

  const courseDir = path.join(getCoursesBaseDir(), sanitizeDirName(courseName));
  if (!fs.existsSync(courseDir)) fs.mkdirSync(courseDir, { recursive: true });

  const imported = [];
  let skipped = 0;
  let reviewPool = null;

  for (const srcPath of filePaths) {
    const src = String(srcPath || '');
    if (!src || !fs.existsSync(src)) continue;

    const fileName = path.basename(src);
    const ext = path.extname(fileName);
    const extLower = String(ext || '').toLowerCase();
    const title = ext ? fileName.slice(0, -ext.length) : fileName;
    const category = guessMaterialCategory(fileName);

    const dest0 = path.join(courseDir, fileName);
    let destPath = dest0;

    const srcStat = fs.statSync(src);
    if (fs.existsSync(dest0)) {
      const destStat = fs.statSync(dest0);
      if (destStat.size === srcStat.size) {
        // 视作“同名且大小相同”的重复导入：复用现有记录并跳过复制。
        const existsRows = execSelect(
          db,
          `SELECT id, extract_status FROM materials WHERE course_id = ${idNum} AND stored_path = '${dest0.replace(/'/g, "''")}' LIMIT 1`
        );
        if (existsRows[0] && existsRows[0].id) {
          const existingId = Number(existsRows[0].id);
          const existingStatus = String(existsRows[0].extract_status || '');

          if (['failed', 'pending', 'ocr_pending'].includes(existingStatus)) {
            let retryStatus = 'failed';
            let retryText = null;
            try {
              if (extLower === '.txt') {
                retryText = fs.readFileSync(dest0, 'utf8');
                retryStatus = 'done';
              } else if (extLower === '.docx') {
                const res = await mammoth.extractRawText({ path: dest0 });
                retryText = res && typeof res.value === 'string' ? res.value : '';
                retryStatus = 'done';
              } else if (extLower === '.pptx') {
                const parser = new PptxParser(dest0);
                const textContent = await parser.extractText();
                const parts = (textContent || [])
                  .map((slide) => {
                    const t = slide && Array.isArray(slide.text) ? slide.text : [];
                    return t.join('\n');
                  })
                  .filter(Boolean);
                retryText = parts.join('\n').trim();
                retryStatus = retryText ? 'done' : 'ocr_pending';
              } else if (extLower === '.pdf') {
                retryText = await extractTextFromPdf(dest0);
                retryStatus = retryText.trim() ? 'done' : 'ocr_pending';
              } else {
                const doubao = await tryDoubaoMediaExtract(dest0, extLower);
                if (doubao) {
                  retryText = doubao.text;
                  retryStatus = doubao.status;
                }
              }
            } catch (_retryErr) {
              retryStatus = 'failed';
              retryText = null;
            }

            runPrepared(
              db,
              'UPDATE materials SET extract_status = ?, extract_text = ?, original_name = ? WHERE id = ?',
              [retryStatus, retryText, fileName, existingId]
            );

            if (retryStatus === 'done') {
              let kbChunkCount = 0;
              let kbError = null;
              try {
                const kbResult = await rebuildKnowledgeBaseForMaterial(db, {
                  id: existingId,
                  course_id: idNum,
                  title,
                  extract_text: retryText,
                  extract_status: retryStatus,
                });
                kbChunkCount = Number(kbResult && kbResult.chunkCount || 0);
              } catch (_kbRetryErr) {
                kbError = '重复文件重试构建知识库失败';
                runPrepared(
                  db,
                  'INSERT INTO kb_jobs(material_id, status, error_msg, finished_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)',
                  [existingId, 'failed', kbError]
                );
              }
              imported.push({
                materialId: existingId,
                title,
                category,
                stored_path: dest0,
                extractStatus: retryStatus,
                textLength: retryText ? String(retryText).length : 0,
                knowledgeBase: {
                  status: kbError ? 'failed' : 'done',
                  chunkCount: kbChunkCount,
                  error: kbError,
                },
              });
              continue;
            }
            imported.push({
              materialId: existingId,
              title,
              category,
              stored_path: dest0,
              extractStatus: retryStatus,
              textLength: retryText ? String(retryText).length : 0,
              knowledgeBase: {
                status: 'not_ready',
                chunkCount: 0,
                error: retryStatus === 'failed' ? '文本提取失败' : null,
              },
            });
            continue;
          }

          skipped += 1;
          continue;
        }
      }
      destPath = getUniqueFilePath(dest0);
    }

    fs.copyFileSync(src, destPath);

    let extractStatus = 'ocr_pending';
    let extractText = null;

    try {
      if (extLower === '.txt') {
        extractText = fs.readFileSync(destPath, 'utf8');
        extractStatus = 'done';
      } else if (extLower === '.docx') {
        const res = await mammoth.extractRawText({ path: destPath });
        extractText = res && typeof res.value === 'string' ? res.value : '';
        extractStatus = 'done';
      } else if (extLower === '.pptx') {
        const parser = new PptxParser(destPath);
        const textContent = await parser.extractText();
        const parts = (textContent || [])
          .map((slide) => {
            const t = slide && Array.isArray(slide.text) ? slide.text : [];
            return t.join('\n');
          })
          .filter(Boolean);
        extractText = parts.join('\n').trim();
        extractStatus = extractText ? 'done' : 'ocr_pending';
      } else if (extLower === '.pdf') {
        // PDF：优先本地解析，扫描版PDF标记为ocr_pending后续处理
        extractText = await extractTextFromPdf(destPath);
        extractStatus = extractText.trim() ? 'done' : 'ocr_pending';
      } else {
        const doubao = await tryDoubaoMediaExtract(destPath, extLower);
        if (doubao) {
          extractText = doubao.text;
          extractStatus = doubao.status;
        }
      }
    } catch (_e) {
      extractStatus = 'failed';
      extractText = null;
    }

    runPrepared(
      db,
      `
        INSERT INTO materials(course_id, title, category, keywords_json, stored_path, original_name, extract_status, extract_text)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [idNum, title, category, '[]', destPath, fileName, extractStatus, extractText]
    );

    const insertedIdRows = execSelect(db, 'SELECT last_insert_rowid() as id');
    const materialId = Number(insertedIdRows[0] && insertedIdRows[0].id);
    let kbStatus = 'not_ready';
    let kbChunkCount = 0;
    let kbError = null;
    if (Number.isFinite(materialId) && extractStatus === 'done') {
      try {
        const kbResult = await rebuildKnowledgeBaseForMaterial(db, {
          id: materialId,
          course_id: idNum,
          title,
          extract_text: extractText,
          extract_status: extractStatus,
        });
        kbStatus = 'done';
        kbChunkCount = Number(kbResult && kbResult.chunkCount || 0);
      } catch (_kbErr) {
        kbStatus = 'failed';
        kbError = '导入时构建知识库失败';
        runPrepared(
          db,
          'INSERT INTO kb_jobs(material_id, status, error_msg, finished_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)',
          [materialId, 'failed', kbError]
        );
      }
    }
    imported.push({
      materialId: Number.isFinite(materialId) ? materialId : null,
      title,
      category,
      stored_path: destPath,
      extractStatus,
      textLength: extractText ? String(extractText).length : 0,
      knowledgeBase: {
        status: kbStatus,
        chunkCount: kbChunkCount,
        error: kbError,
      },
    });
  }

  persistDb();
  // 仅保留前端手动刷新触发补卡；导入后不再自动补充复习池。

  return { ok: true, imported, skipped, reviewPool };
});

ipcMain.handle('materials:delete', async (_event, materialId) => {
  const db = getDb();
  const idNum = Number(materialId);
  if (!Number.isFinite(idNum)) throw new Error('资料 ID 无效');

  const row = execSelect(
    db,
    `SELECT id, stored_path, title FROM materials WHERE id = ${idNum} LIMIT 1`
  )[0];
  if (!row) throw new Error('资料不存在');
  const chunkRows = execSelect(db, `SELECT id FROM kb_chunks WHERE material_id = ${idNum}`);
  const chunkIds = chunkRows.map((r) => Number(r.id)).filter((id) => Number.isFinite(id));

  // 先做显式清理，避免某些环境外键级联未生效时残留知识库数据。
  deleteChunkLinkedCards(db, chunkIds);
  runPrepared(db, 'DELETE FROM kb_chunks WHERE material_id = ?', [idNum]);
  runPrepared(db, 'DELETE FROM kb_jobs WHERE material_id = ?', [idNum]);
  runPrepared(db, 'DELETE FROM knowledge_outline WHERE material_id = ?', [idNum]);
  runPrepared(db, 'DELETE FROM knowledge_graph_status WHERE material_id = ?', [idNum]);
  runPrepared(db, 'DELETE FROM cards WHERE material_id = ?', [idNum]);

  // 再删 materials 主记录
  runPrepared(db, 'DELETE FROM materials WHERE id = ?', [idNum]);
  persistDb();

  // 再删磁盘文件（失败不回滚 DB，避免卡死）
  const filePath = String(row.stored_path || '');
  let fileDeleted = false;
  if (filePath && fs.existsSync(filePath)) {
    try {
      fs.unlinkSync(filePath);
      fileDeleted = true;
    } catch (_e) {
      fileDeleted = false;
    }
  }

  return { ok: true, materialId: idNum, title: row.title || '', fileDeleted };
});

ipcMain.handle('materials:listByCourse', async (_event, courseId) => {
  const db = getDb();
  const idNum = Number(courseId);
  if (!Number.isFinite(idNum)) throw new Error('课程 ID 无效');

  return execSelect(
    db,
    `
      SELECT
        m.id,
        m.title,
        m.category,
        m.stored_path,
        m.extract_status,
        m.created_at,
        kgs.status AS knowledge_graph_status,
        (
          SELECT COUNT(*)
          FROM kb_chunks kc
          WHERE kc.material_id = m.id
        ) AS kb_chunk_count
      FROM materials m
      LEFT JOIN knowledge_graph_status kgs ON kgs.material_id = m.id
      WHERE m.course_id = ${idNum}
      ORDER BY m.created_at DESC, m.id DESC
      LIMIT 200
    `
  );
});


function getReviewPoolCount(db, courseId) {
  const id = Number(courseId);
  const courseFilter = Number.isFinite(id) ? ` AND course_id = ${id}` : '';
  const rows = execSelect(db, `SELECT COUNT(*) AS cnt FROM cards WHERE graduated = 0${courseFilter}`);
  return Number(rows[0] && rows[0].cnt || 0);
}

function deleteChunkLinkedCards(db, chunkIds) {
  const ids = Array.isArray(chunkIds)
    ? chunkIds.map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0)
    : [];
  ids.forEach((chunkId) => {
    runPrepared(
      db,
      `
        DELETE FROM cards
        WHERE source_type = 'chunk_auto'
          AND source_ref LIKE ?
      `,
      [`%"chunkId":${chunkId}%`]
    );
  });
}

function isMeaningfulKnowledgeSentence(text, minLen) {
  const value = String(text || '').trim();
  if (value.length < minLen) return false;
  if (!/[A-Za-z\u4e00-\u9fa5]/.test(value)) return false;
  return /[。！？.!?；;]/.test(value);
}

function toCardListFromParsed(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (parsed && Array.isArray(parsed.cards)) return parsed.cards;
  return [];
}

/** 知识卡片专用：尽量完整取出 JSON（含前后杂质 / 代码块），避免截断或误解析空 cards */
function parseKnowledgeCardsResponse(raw) {
  const s = String(raw || '').trim();
  if (!s) return { parsed: null, cards: [] };
  let parsed = parsePossibleJson(s);
  let cards = toCardListFromParsed(parsed);
  if (cards.length) return { parsed, cards };
  const core = extractJsonCoreText(s);
  if (!core) return { parsed, cards };
  if (core.trim() !== s.trim()) {
    try {
      const p2 = JSON.parse(core);
      const c2 = toCardListFromParsed(p2);
      if (c2.length) return { parsed: p2, cards: c2 };
    } catch (_e) {
      const p3 = parsePossibleJson(core);
      const c3 = toCardListFromParsed(p3);
      if (c3.length) return { parsed: p3, cards: c3 };
    }
  }
  try {
    const p4 = JSON.parse(core);
    const c4 = toCardListFromParsed(p4);
    if (c4.length) return { parsed: p4, cards: c4 };
  } catch (_e2) {
    // ignore
  }
  return { parsed, cards };
}

function normalizeCardItem(rawItem, fallbackIndex, contextLen) {
  const front = normalizeCardFront(rawItem && rawItem.front);
  if (!front) return null;
  const refIndex = Number(rawItem && rawItem.chunkRefIndex);
  const safeRef = Number.isFinite(refIndex) && refIndex >= 1 && refIndex <= contextLen
    ? Math.floor(refIndex)
    : ((fallbackIndex % Math.max(contextLen, 1)) + 1);
  return { front, chunkRefIndex: safeRef };
}

async function generateKnowledgeCardsFromChunkBatch(db, chunkRows, options = {}) {
  if (!CLOUD_API_BASE_URL) {
    return { inserted: 0, reason: 'no_cloud_api', target: 0, latencyMs: 0, usedChunkIds: [] };
  }
  const rows = Array.isArray(chunkRows) ? chunkRows : [];
  if (!rows.length) {
    return { inserted: 0, reason: 'no_chunks', target: 0, latencyMs: 0, usedChunkIds: [] };
  }

  const targetCards = Number.isFinite(Number(options && options.targetCards))
    ? Math.min(Math.max(Number(options.targetCards), 1), 12)
    : 5;
  // Shuffle context rows to eliminate LLM position bias
  const contextRows = shuffleArray(rows.slice(0, 15));
  const contextText = contextRows
    .map((chunk, idx) => `[#${idx + 1}] chunk_id=${chunk.id} material_id=${chunk.material_id}\n${String(chunk.content || '')}`)
    .join('\n\n');
  const minChunksToCover = Math.min(3, contextRows.length);
  const prompt = `你是知识点提炼助手。请仅基于下面 ${contextRows.length} 个分块内容，生成 ${targetCards} 张知识点陈述卡片。

你必须严格遵守规则：
1. 仅输出标准 JSON 格式内容，禁止输出任何思考过程、解释、前言、后语、多余文字
2. 不要加 markdown 代码块标记（不要加 \`\`\`json 或 \`\`\`）
3. 从头到尾只保留纯 JSON 字符串，不能在 JSON 前后添加任何文本
4. 严格按指定字段输出，不能增删字段、不能改格式

输出要求（必须全部满足）：
1) 只输出 JSON 对象，格式示例：{"cards":[{"front":"TCP协议通过三次握手建立连接，确保双方通信能力正常。","chunkRefIndex":1}]}
2) 必须输出恰好 ${targetCards} 张卡片，不能少于或多于 ${targetCards} 张
3) 每张卡片 front 必须是陈述性知识点（陈述句），不能是疑问句、填空题、或正反面问答格式
4) 每张卡片 front 字数须满足 ${KNOWLEDGE_CARD_FRONT_MIN} <= 字数 <= ${KNOWLEDGE_CARD_FRONT_MAX}（按 front 字符串内可见正文计，不含 JSON 转义符本身）
5) ${targetCards} 张卡片每张均需分别满足上一条字数要求
6) 每条卡片只包含 front 与 chunkRefIndex 字段，不要 back，不要解释文字
7) chunkRefIndex 必须是 1-${contextRows.length} 的整数，表示卡片主要来源分块
8) 至少覆盖 ${minChunksToCover} 个不同分块，各卡片均匀分配到不同分块上

分块内容：
${contextText}`;

  const startedAt = Date.now();
  const raw = await callLLM([{ role: 'user', content: prompt }], {
    temperature: 0.2,
    responseFormat: { type: 'json_object' },
  });
  const latencyMs = Date.now() - startedAt;
  const { parsed, cards: parsedCards } = parseKnowledgeCardsResponse(raw);
  let cards = parsedCards;
  const parsedKeys = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? Object.keys(parsed).slice(0, 12)
    : [];

  // 每批仅一次模型调用：不做 repair / 张数补齐 fill / 短卡扩写 rewrite，以降低延迟与多轮覆盖风险。
  cards = cards
    .slice(0, targetCards)
    .map((item, idx) => normalizeCardItem(item, idx, contextRows.length))
    .filter(Boolean);

  const parseReason = cards.length ? 'ok' : 'empty_or_invalid_json';

  let inserted = 0;
  const usedChunkIds = new Set();
  cards.slice(0, targetCards).forEach((item, idx) => {
    const front = normalizeCardFront(item && item.front);
    if (!front) return;
    const refIndex = Number(item && item.chunkRefIndex);
    const mappedChunk = Number.isFinite(refIndex) && refIndex >= 1 && refIndex <= contextRows.length
      ? contextRows[refIndex - 1]
      : contextRows[idx % contextRows.length];
    if (!mappedChunk) return;
    const chunkId = Number(mappedChunk.id);
    const materialId = Number(mappedChunk.material_id);
    const courseId = Number(mappedChunk.course_id);

    runPrepared(
      db,
      `
        INSERT INTO cards(course_id, material_id, front, back, source_type, source_ref, stability, graduated, due_at)
        VALUES (?, ?, ?, ?, 'chunk_auto', ?, 0.0, 0, CURRENT_TIMESTAMP)
      `,
      [
        Number.isFinite(courseId) ? courseId : null,
        Number.isFinite(materialId) ? materialId : null,
        front,
        front,
        JSON.stringify({ chunkId, materialId, date: getLocalYmd(), batchMode: true }),
      ]
    );
    inserted += 1;
    if (Number.isFinite(chunkId)) usedChunkIds.add(chunkId);
  });

  if (usedChunkIds.size > 0) {
    const ids = Array.from(usedChunkIds);
    const idSql = ids.join(',');
    execSelect(
      db,
      `
        UPDATE kb_chunks
        SET cards_generated = 1, generated_at = CURRENT_TIMESTAMP
        WHERE id IN (${idSql})
      `
    );
  }

  return {
    inserted,
    reason: inserted > 0 ? 'ok' : (parseReason === 'ok' ? 'empty_front' : parseReason),
    target: targetCards,
    latencyMs,
    usedChunkIds: Array.from(usedChunkIds),
  };
}

async function fillReviewPoolFromChunks(db, options = {}) {
  const targetCards = Number.isFinite(Number(options && options.targetCards))
    ? Math.min(Math.max(Number(options.targetCards), 1), 30)
    : 5;
  const courseId = Number.isFinite(Number(options && options.courseId))
    ? Number(options.courseId)
    : null;

  let currentCount = getReviewPoolCount(db, courseId);
  const globalCount = getReviewPoolCount(db);
  if (currentCount >= 100 || globalCount >= REVIEW_POOL_MAX) {
    return { ok: true, skipped: true, reason: 'pool_full', inserted: 0, poolCount: currentCount };
  }

  // Query candidate chunks: quality filtered, only exclude active cards (graduated ok to re-generate)
  const courseFilter = Number.isFinite(courseId) ? `AND kc.course_id = ${courseId}` : '';
  const candidateChunks = execSelect(
    db,
    `
      SELECT kc.id, kc.material_id, kc.course_id, kc.content, kc.quality_score
      FROM kb_chunks kc
      WHERE length(kc.content) >= 80
        AND kc.quality_score >= 0.3
        ${courseFilter}
        AND NOT EXISTS (
          SELECT 1 FROM cards c
          WHERE c.source_type = 'chunk_auto'
            AND c.graduated = 0
            AND (c.source_ref LIKE '%"chunkId":' || kc.id || ',%'
                 OR c.source_ref LIKE '%"chunkId":' || kc.id || '}%')
        )
      ORDER BY kc.quality_score DESC, kc.id ASC
      LIMIT 200
    `
  );

  if (!candidateChunks.length) {
    return { ok: true, skipped: true, reason: 'no_pending_chunks', inserted: 0, poolCount: currentCount };
  }

  // Weighted random sampling: weight = 1 / (1 + cards_generated_count from kb_chunks)
  const chunkCount = computeChunkCount(targetCards);
  const sampledChunks = weightedRandomSample(candidateChunks, chunkCount, (chunk) => {
    const generated = Number(chunk.cards_generated || 0);
    return 1 / (1 + generated);
  });

  // Batch generation if > 10 cards
  const MAX_PER_BATCH = 10;
  const batches = [];
  let remaining = targetCards;
  let batchIdx = 0;
  while (remaining > 0 && batchIdx < sampledChunks.length) {
    const batchSize = Math.min(MAX_PER_BATCH, remaining);
    const batchChunks = sampledChunks.slice(
      batchIdx,
      Math.min(batchIdx + computeChunkCount(batchSize), sampledChunks.length)
    );
    if (!batchChunks.length) break;
    batches.push({ chunks: batchChunks, target: batchSize });
    batchIdx += batchChunks.length;
    remaining -= batchSize;
  }

  let totalInserted = 0;
  const allUsedChunkIds = [];
  let totalLatencyMs = 0;

  for (const batch of batches) {
    const result = await generateKnowledgeCardsFromChunkBatch(db, batch.chunks, { targetCards: batch.target });
    totalInserted += Number(result && result.inserted || 0);
    totalLatencyMs += Number(result && result.latencyMs || 0);
    if (result && result.usedChunkIds) {
      allUsedChunkIds.push(...result.usedChunkIds);
    }
  }

  currentCount = getReviewPoolCount(db, courseId);
  return {
    ok: true,
    skipped: totalInserted === 0,
    reason: totalInserted > 0 ? 'generated' : 'not_generated',
    inserted: totalInserted,
    poolCount: currentCount,
    batches: batches.length,
    latencyMs: totalLatencyMs,
    usedChunkIds: allUsedChunkIds,
    samplingMethod: 'weighted_random',
  };
}

// ========== 备考日历：exams CRUD ==========

function getExamRow(db, examId) {
  const id = Number(examId);
  if (!Number.isFinite(id)) return null;
  const rows = execSelect(db, `SELECT * FROM exams WHERE id = ${id} LIMIT 1`);
  return rows[0] || null;
}

function daysLeftFromExamDate(examDateStr) {
  const s = String(examDateStr || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y, m, d] = s.split('-').map(Number);
  const target = new Date(y, m - 1, d);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  target.setHours(0, 0, 0, 0);
  return Math.round((target.getTime() - today.getTime()) / 86400000);
}

function countActiveCardsForCourse(db, courseId) {
  const id = Number(courseId);
  if (!Number.isFinite(id)) return 0;
  const rows = execSelect(db, `SELECT COUNT(*) AS cnt FROM cards WHERE graduated = 0 AND course_id = ${id}`);
  return Number(rows[0] && rows[0].cnt || 0);
}

function countTodayReviewsForCourse(db, courseId) {
  const id = Number(courseId);
  if (!Number.isFinite(id)) return 0;
  const today = getLocalYmd();
  // card_reviews.reviewed_at 是 CURRENT_TIMESTAMP（UTC），用 date() 转本地日期不可靠；
  // 退而求其次：用 substr 取前 10 位与今日对比（在 UTC 与本地同日的大多数情况下足够）。
  const rows = execSelect(
    db,
    `
      SELECT COUNT(*) AS cnt
      FROM card_reviews cr
      JOIN cards c ON c.id = cr.card_id
      WHERE c.course_id = ${id}
        AND substr(cr.reviewed_at, 1, 10) = '${today}'
    `
  );
  return Number(rows[0] && rows[0].cnt || 0);
}

function estimatePendingChunksForCourse(db, courseId) {
  const id = Number(courseId);
  if (!Number.isFinite(id)) return 0;
  const rows = execSelect(
    db,
    `
      SELECT COUNT(*) AS cnt
      FROM kb_chunks kc
      WHERE kc.course_id = ${id}
        AND length(kc.content) >= 80
        AND kc.quality_score >= 0.3
        AND NOT EXISTS (
          SELECT 1 FROM cards c
          WHERE c.source_type = 'chunk_auto'
            AND c.graduated = 0
            AND (c.source_ref LIKE '%"chunkId":' || kc.id || ',%'
                 OR c.source_ref LIKE '%"chunkId":' || kc.id || '}%')
        )
    `
  );
  return Number(rows[0] && rows[0].cnt || 0);
}

function computeExamPlan(db, exam) {
  if (!exam) return null;
  const courseId = Number(exam.course_id);
  const daysLeft = daysLeftFromExamDate(exam.exam_date);
  const stage = getReviewStage(daysLeft);
  const activeCards = countActiveCardsForCourse(db, courseId);
  const pendingChunks = estimatePendingChunksForCourse(db, courseId);
  const todayProgress = countTodayReviewsForCourse(db, courseId);

  const totalPool = activeCards + pendingChunks;
  const safeDays = Math.max(1, Number.isFinite(daysLeft) ? daysLeft : 1);
  const autoTarget = Math.max(5, Math.ceil(totalPool / safeDays));
  const dailyTarget = Number.isFinite(Number(exam.daily_target)) && Number(exam.daily_target) > 0
    ? Number(exam.daily_target)
    : Math.min(autoTarget, 40);

  return {
    examId: Number(exam.id),
    courseId,
    examName: String(exam.name || ''),
    examDate: String(exam.exam_date || ''),
    daysLeft,
    stage,
    activeCards,
    pendingChunks,
    todayProgress,
    dailyTarget,
    isAutoTarget: !(Number.isFinite(Number(exam.daily_target)) && Number(exam.daily_target) > 0),
  };
}

ipcMain.handle('exams:list', async (_event, payload) => {
  const db = getDb();
  const includeArchived = Boolean(payload && payload.includeArchived);
  const archivedFilter = includeArchived ? '' : 'WHERE e.archived = 0';
  const rows = execSelect(
    db,
    `
      SELECT e.id, e.course_id, e.name, e.exam_date, e.daily_target, e.archived, e.created_at,
             c.name AS course_name
      FROM exams e
      LEFT JOIN courses c ON e.course_id = c.id
      ${archivedFilter}
      ORDER BY e.exam_date ASC, e.id ASC
    `
  );
  return rows.map((r) => ({
    id: Number(r.id),
    courseId: Number(r.course_id),
    courseName: String(r.course_name || ''),
    name: String(r.name || ''),
    examDate: String(r.exam_date || ''),
    dailyTarget: r.daily_target != null ? Number(r.daily_target) : null,
    archived: Number(r.archived || 0) === 1,
    daysLeft: daysLeftFromExamDate(r.exam_date),
    createdAt: r.created_at,
  }));
});

ipcMain.handle('exams:create', async (_event, payload) => {
  const db = getDb();
  const courseId = Number(payload && payload.courseId);
  if (!Number.isFinite(courseId)) throw new Error('课程 ID 无效');
  const name = String(payload && payload.name || '期末').trim() || '期末';
  const examDate = String(payload && payload.examDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(examDate)) throw new Error('考试日期格式应为 YYYY-MM-DD');
  const dailyTarget = Number(payload && payload.dailyTarget);
  runPrepared(
    db,
    `INSERT INTO exams(course_id, name, exam_date, daily_target) VALUES (?, ?, ?, ?)`,
    [courseId, name, examDate, Number.isFinite(dailyTarget) && dailyTarget > 0 ? dailyTarget : null]
  );
  const ins = execSelect(db, 'SELECT last_insert_rowid() AS id');
  const examId = Number(ins[0] && ins[0].id);
  persistDb();
  return { ok: true, examId };
});

ipcMain.handle('exams:update', async (_event, payload) => {
  const db = getDb();
  const examId = Number(payload && payload.examId);
  if (!Number.isFinite(examId)) throw new Error('考试 ID 无效');
  const row = getExamRow(db, examId);
  if (!row) throw new Error('考试不存在');

  const name = payload && payload.name != null
    ? String(payload.name).trim() || row.name
    : row.name;
  const examDate = payload && payload.examDate != null
    ? String(payload.examDate).trim()
    : row.exam_date;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(examDate)) throw new Error('考试日期格式应为 YYYY-MM-DD');
  const dailyTargetRaw = payload && Object.prototype.hasOwnProperty.call(payload, 'dailyTarget')
    ? payload.dailyTarget
    : row.daily_target;
  const dailyTarget = dailyTargetRaw == null
    ? null
    : (Number.isFinite(Number(dailyTargetRaw)) && Number(dailyTargetRaw) > 0 ? Number(dailyTargetRaw) : null);

  runPrepared(
    db,
    `UPDATE exams SET name = ?, exam_date = ?, daily_target = ? WHERE id = ?`,
    [name, examDate, dailyTarget, examId]
  );
  persistDb();
  return { ok: true };
});

ipcMain.handle('exams:delete', async (_event, payload) => {
  const db = getDb();
  const examId = Number(payload && payload.examId);
  if (!Number.isFinite(examId)) throw new Error('考试 ID 无效');
  runPrepared(db, `DELETE FROM exams WHERE id = ?`, [examId]);
  persistDb();
  return { ok: true };
});

ipcMain.handle('exams:archive', async (_event, payload) => {
  const db = getDb();
  const examId = Number(payload && payload.examId);
  const archived = payload && payload.archived === false ? 0 : 1;
  if (!Number.isFinite(examId)) throw new Error('考试 ID 无效');
  runPrepared(db, `UPDATE exams SET archived = ? WHERE id = ?`, [archived, examId]);
  persistDb();
  return { ok: true };
});

ipcMain.handle('exams:getAllPlans', async (_event, _payload) => {
  const db = getDb();
  const todayYmd = getLocalYmd();
  // 取所有未归档考试（含过去 7 天内的，给"刚考完"留个尾巴）
  const rows = execSelect(
    db,
    `
      SELECT * FROM exams
      WHERE archived = 0
        AND date(exam_date) >= date('${todayYmd}', '-7 days')
      ORDER BY exam_date ASC, id ASC
    `
  );
  const plans = rows.map((row) => computeExamPlan(db, row)).filter(Boolean);
  return { ok: true, plans };
});

ipcMain.handle('exams:getActivePlan', async (_event, payload) => {
  const db = getDb();
  const examIdRaw = Number(payload && payload.examId);
  let exam = null;
  if (Number.isFinite(examIdRaw)) {
    exam = getExamRow(db, examIdRaw);
  } else {
    // 取最近未归档、未过考试日的考试；都过了就取最近过去那一场
    const todayYmd = getLocalYmd();
    const upcoming = execSelect(
      db,
      `
        SELECT * FROM exams
        WHERE archived = 0 AND exam_date >= '${todayYmd}'
        ORDER BY exam_date ASC, id ASC
        LIMIT 1
      `
    );
    if (upcoming.length) {
      exam = upcoming[0];
    } else {
      const recent = execSelect(
        db,
        `
          SELECT * FROM exams
          WHERE archived = 0
          ORDER BY exam_date DESC, id DESC
          LIMIT 1
        `
      );
      exam = recent[0] || null;
    }
  }
  if (!exam) return { ok: true, plan: null };
  return { ok: true, plan: computeExamPlan(db, exam) };
});

ipcMain.handle('cards:ensureDailyGenerated', async (_event, payload) => {
  const db = getDb();
  const examIdRaw = Number(payload && payload.examId);
  let courseId = Number.isFinite(Number(payload && payload.courseId))
    ? Number(payload.courseId)
    : null;
  let stage = String(payload && payload.stage || 'normal');

  if (Number.isFinite(examIdRaw)) {
    const exam = getExamRow(db, examIdRaw);
    if (exam) {
      courseId = Number(exam.course_id);
      stage = getReviewStage(daysLeftFromExamDate(exam.exam_date));
    }
  }

  const targetCards = Number.isFinite(Number(payload && payload.targetCards))
    ? Math.min(Math.max(Number(payload.targetCards), 1), 30)
    : 5;

  const jobKey = Number.isFinite(courseId) ? 'course_' + courseId : '_global_';
  if (dailyCardsJobs.has(jobKey)) {
    const poolCount = getReviewPoolCount(db, courseId);
    return { ok: true, skipped: true, reason: 'job_running', poolCount };
  }
  const jobPromise = fillReviewPoolFromChunks(db, { targetCards, courseId, stage });
  dailyCardsJobs.set(jobKey, jobPromise);
  try {
    return await jobPromise;
  } finally {
    dailyCardsJobs.delete(jobKey);
  }
});

const CHAT_HISTORY_MAX_TURNS = 8;
const CHAT_MSG_MAX_CHARS = 1500;

function parseJsonIdList(raw) {
  try {
    const v = JSON.parse(String(raw || '[]'));
    return Array.isArray(v) ? v.map((x) => Number(x)).filter(Number.isFinite) : [];
  } catch (_e) {
    return [];
  }
}

function getChatSessionRow(db, sessionId) {
  const id = Number(sessionId);
  if (!Number.isFinite(id)) return null;
  const rows = execSelect(db, `SELECT * FROM chat_sessions WHERE id = ${id} LIMIT 1`);
  return rows[0] || null;
}

function loadChatHistoryMessages(db, sessionId, maxTurns = CHAT_HISTORY_MAX_TURNS) {
  const id = Number(sessionId);
  if (!Number.isFinite(id)) return [];
  const limit = Math.max(2, maxTurns * 2);
  const rows = execSelect(
    db,
    `
      SELECT role, content
      FROM chat_messages
      WHERE session_id = ${id}
      ORDER BY id DESC
      LIMIT ${limit}
    `
  );
  return rows.reverse().map((r) => ({
    role: String(r.role || 'user'),
    content: String(r.content || '').slice(0, CHAT_MSG_MAX_CHARS),
  }));
}

function buildCopilotScopeHint(courseId, materialIds) {
  const ids = Array.isArray(materialIds) ? materialIds.filter(Number.isFinite) : [];
  if (ids.length) return `当前会话绑定了 ${ids.length} 份指定资料。`;
  if (Number.isFinite(Number(courseId))) return '当前会话绑定了一门课程的全部可用资料检索范围。';
  return '当前未绑定课程，请结合对话与检索结果回答。';
}

async function prepareCopilotRag(db, payload) {
  const question = String(payload && payload.question || '').trim();
  const materialIds = Array.isArray(payload && payload.materialIds) ? payload.materialIds : [];
  const courseId = payload && payload.courseId;

  if (materialIds.length) {
    await ensureKnowledgeBaseForMaterials(db, materialIds);
  } else if (Number.isFinite(Number(courseId))) {
    await tryRecoverCourseKnowledgeBase(db, Number(courseId));
  }

  const contexts = retrieveContext(db, {
    question,
    courseId,
    materialIds,
    topK: payload && payload.topK,
  });

  const scopeHint = buildCopilotScopeHint(courseId, materialIds);

  if (!contexts.length) {
    const selectedIdsSql = materialIdListSql(materialIds);
    const courseIdNum = Number(courseId);
    const fallbackRows = selectedIdsSql
      ? execSelect(
        db,
        `
          SELECT id, title, extract_text
          FROM materials
          WHERE id IN (${selectedIdsSql})
          ORDER BY id ASC
        `
      )
      : (Number.isFinite(courseIdNum)
          ? execSelect(
            db,
            `
              SELECT id, title, extract_text
              FROM materials
              WHERE course_id = ${courseIdNum}
              ORDER BY created_at DESC, id DESC
              LIMIT 10
            `
          )
          : []);
    const usableRows = fallbackRows
      .map((r) => ({
        id: Number(r.id),
        title: String(r.title || `资料#${r.id}`),
        text: String(r.extract_text || '').trim(),
      }))
      .filter((r) => r.text);

    if (usableRows.length) {
      const contextBlock = usableRows
        .map((r, idx) => `[#${idx + 1}] 资料:${r.title}\n${r.text.slice(0, 12000)}`)
        .join('\n\n');
      return {
        scopeHint,
        contextBlock,
        citations: usableRows.map((r, idx) => ({
          index: idx + 1,
          chunkId: null,
          materialId: r.id,
          materialTitle: r.title,
          snippet: r.text.slice(0, 180),
        })),
        fallbackUsed: true,
        emptyAnswer: null,
      };
    }

    return {
      scopeHint,
      contextBlock: '',
      citations: [],
      fallbackUsed: false,
      emptyAnswer: '当前知识库中没有命中相关内容，请先导入资料并完成文本提取。',
    };
  }

  const contextBlock = contexts
    .map((c, idx) => `[#${idx + 1}] 资料:${c.material_title || c.material_id}\n${String(c.content || '').slice(0, 900)}`)
    .join('\n\n');

  return {
    scopeHint,
    contextBlock,
    citations: contexts.map((c, idx) => ({
      index: idx + 1,
      chunkId: c.chunk_id,
      materialId: c.material_id,
      materialTitle: c.material_title,
      snippet: c.snippet_text || String(c.content || '').slice(0, 180),
    })),
    fallbackUsed: false,
    emptyAnswer: null,
  };
}

function buildCopilotLlmMessages({ history, question, contextBlock, scopeHint }) {
  const messages = [
    {
      role: 'system',
      content: sanitizeTextForJsonPrompt(
        `你是课程伴读助手。${scopeHint}请优先依据【本轮检索上下文】作答，并结合对话历史理解追问与指代。`
          + '若资料未覆盖请明确说明。回答简洁；有引用时在末尾标注引用编号如 [1][2]。'
      ),
    },
  ];
  (Array.isArray(history) ? history : []).forEach((h) => {
    const role = String(h.role || '');
    if (role !== 'user' && role !== 'assistant') return;
    messages.push({
      role,
      content: sanitizeTextForJsonPrompt(String(h.content || '').slice(0, CHAT_MSG_MAX_CHARS)),
    });
  });
  const userBody = contextBlock
    ? `【本轮检索上下文】\n${contextBlock}\n\n【问题】\n${question}`
    : `【问题】\n${question}`;
  messages.push({
    role: 'user',
    content: sanitizeTextForJsonPrompt(userBody),
  });
  return messages;
}

function insertChatMessage(db, sessionId, role, content, citations = []) {
  runPrepared(
    db,
    `
      INSERT INTO chat_messages(session_id, role, content, citations_json)
      VALUES (?, ?, ?, ?)
    `,
    [Number(sessionId), String(role), String(content || ''), JSON.stringify(citations || [])]
  );
  const rows = execSelect(db, 'SELECT last_insert_rowid() AS id');
  return Number(rows[0] && rows[0].id);
}

ipcMain.handle('chat:sessions:list', async (_event, payload) => {
  const db = getDb();
  const courseId = Number(payload && payload.courseId);
  const where = Number.isFinite(courseId) ? `WHERE cs.course_id = ${courseId}` : '';
  return execSelect(
    db,
    `
      SELECT cs.id, cs.course_id, cs.title, cs.material_ids_json, cs.model, cs.created_at, cs.updated_at,
             c.name AS course_name
      FROM chat_sessions cs
      LEFT JOIN courses c ON cs.course_id = c.id
      ${where}
      ORDER BY cs.updated_at DESC, cs.id DESC
      LIMIT 80
    `
  );
});

ipcMain.handle('chat:sessions:create', async (_event, payload) => {
  const db = getDb();
  const courseId = Number(payload && payload.courseId);
  const materialIds = Array.isArray(payload && payload.materialIds)
    ? payload.materialIds.map((x) => Number(x)).filter(Number.isFinite)
    : [];
  const title = String(payload && payload.title || '').trim() || '新对话';
  runPrepared(
    db,
    `
      INSERT INTO chat_sessions(course_id, title, material_ids_json, model)
      VALUES (?, ?, ?, ?)
    `,
    [
      Number.isFinite(courseId) ? courseId : null,
      title,
      JSON.stringify(materialIds),
      activeModel,
    ]
  );
  const rows = execSelect(db, 'SELECT last_insert_rowid() AS id');
  const sessionId = Number(rows[0] && rows[0].id);
  return { ok: true, sessionId, title, courseId: Number.isFinite(courseId) ? courseId : null, materialIds };
});

ipcMain.handle('chat:sessions:delete', async (_event, payload) => {
  const db = getDb();
  const sessionId = Number(payload && payload.sessionId);
  if (!Number.isFinite(sessionId)) throw new Error('sessionId 无效');
  runPrepared(db, 'DELETE FROM chat_sessions WHERE id = ?', [sessionId]);
  return { ok: true, sessionId };
});

ipcMain.handle('chat:sessions:rename', async (_event, payload) => {
  const db = getDb();
  const sessionId = Number(payload && payload.sessionId);
  const title = String(payload && payload.title || '').trim();
  if (!Number.isFinite(sessionId)) throw new Error('sessionId 无效');
  if (!title) throw new Error('标题不能为空');
  runPrepared(db, 'UPDATE chat_sessions SET title = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [title, sessionId]);
  return { ok: true, sessionId, title };
});

ipcMain.handle('chat:messages:list', async (_event, payload) => {
  const db = getDb();
  const sessionId = Number(payload && payload.sessionId);
  if (!Number.isFinite(sessionId)) throw new Error('sessionId 无效');
  const rows = execSelect(
    db,
    `
      SELECT id, session_id, role, content, citations_json, created_at
      FROM chat_messages
      WHERE session_id = ${sessionId}
      ORDER BY id ASC
    `
  );
  return rows.map((r) => {
    let citations = [];
    try {
      const parsed = JSON.parse(String(r.citations_json || '[]'));
      citations = Array.isArray(parsed) ? parsed : [];
    } catch (_e) {
      citations = [];
    }
    return {
      id: Number(r.id),
      sessionId: Number(r.session_id),
      role: String(r.role || ''),
      content: String(r.content || ''),
      citations,
      createdAt: r.created_at,
    };
  });
});

ipcMain.handle('chat:ask', async (_event, payload) => {
  const db = getDb();
  const question = String(payload && payload.question || '').trim();
  if (!question) throw new Error('问题不能为空');

  const courseId = Number(payload && payload.courseId);
  const materialIds = Array.isArray(payload && payload.materialIds)
    ? payload.materialIds.map((x) => Number(x)).filter(Number.isFinite)
    : [];

  let sessionId = Number(payload && payload.sessionId);
  let sessionRow = Number.isFinite(sessionId) ? getChatSessionRow(db, sessionId) : null;

  if (!sessionRow) {
    runPrepared(
      db,
      `
        INSERT INTO chat_sessions(course_id, title, material_ids_json, model)
        VALUES (?, ?, ?, ?)
      `,
      [
        Number.isFinite(courseId) ? courseId : null,
        question.slice(0, 40) || '新对话',
        JSON.stringify(materialIds),
        activeModel,
      ]
    );
    const ins = execSelect(db, 'SELECT last_insert_rowid() AS id');
    sessionId = Number(ins[0] && ins[0].id);
    sessionRow = getChatSessionRow(db, sessionId);
  } else {
    runPrepared(
      db,
      `
        UPDATE chat_sessions
        SET material_ids_json = ?, model = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `,
      [JSON.stringify(materialIds), activeModel, sessionId]
    );
    const msgCountRows = execSelect(
      db,
      `SELECT COUNT(*) AS cnt FROM chat_messages WHERE session_id = ${sessionId}`
    );
    const cnt = Number(msgCountRows[0] && msgCountRows[0].cnt || 0);
    if (cnt === 0 && String(sessionRow.title || '') === '新对话') {
      runPrepared(db, 'UPDATE chat_sessions SET title = ? WHERE id = ?', [question.slice(0, 40), sessionId]);
    }
  }

  const history = loadChatHistoryMessages(db, sessionId, CHAT_HISTORY_MAX_TURNS);
  const rag = await prepareCopilotRag(db, {
    question,
    courseId: Number.isFinite(courseId) ? courseId : sessionRow && sessionRow.course_id,
    materialIds,
    topK: payload && payload.topK,
  });

  let answer = rag.emptyAnswer || '';
  if (!answer) {
    const messages = buildCopilotLlmMessages({
      history,
      question,
      contextBlock: rag.contextBlock,
      scopeHint: rag.scopeHint,
    });
    answer = await callLLM(messages, { temperature: 0.2 });
  }

  insertChatMessage(db, sessionId, 'user', question, []);
  insertChatMessage(db, sessionId, 'assistant', answer, rag.citations);
  runPrepared(db, 'UPDATE chat_sessions SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [sessionId]);

  return {
    ok: true,
    sessionId,
    answer,
    citations: rag.citations,
    fallbackUsed: rag.fallbackUsed,
  };
});

// Session-level review counter (in-memory, resets on app restart)
let sessionReviewCount = 0;

ipcMain.handle('cards:listDue', async (_event, payload) => {
  const db = getDb();
  const limit = Number.isFinite(Number(payload && payload.limit))
    ? Math.min(Math.max(Number(payload.limit), 1), 200)
    : REVIEW_POOL_FETCH_SIZE;
  const courseId = Number(payload && payload.courseId);
  const courseFilter = Number.isFinite(courseId) ? ` AND course_id = ${courseId}` : '';

  let cards = execSelect(
    db,
    `
      SELECT id, course_id, material_id, front, back, source_type, source_ref,
             stability, repetitions, lapse_count, last_reviewed_at, created_at,
             mastered_count, ease_factor, interval_days, due_at, queue_pos, graduated
      FROM cards
      WHERE graduated = 0${courseFilter}
      ORDER BY stability ASC, lapse_count DESC
      LIMIT ${limit * 3}
    `
  );
  cards = cards.map((c) => ({ ...c, stability: applySessionDecay(c) }));
  cards = sortActiveCards(cards, sessionReviewCount);
  return cards.slice(0, limit);
});

ipcMain.handle('cards:review', async (_event, payload) => {
  const db = getDb();
  const cardId = Number(payload && payload.cardId);
  if (!Number.isFinite(cardId)) throw new Error('卡片 ID 无效');
  const rating = String(payload && payload.rating || 'fuzzy');
  const normalizedRating = ['mastered', 'forgot', 'fuzzy'].includes(rating) ? rating : 'fuzzy';
  const stage = String(payload && payload.stage || 'normal');

  const rows = execSelect(db, `SELECT * FROM cards WHERE id = ${cardId} LIMIT 1`);
  if (!rows.length) throw new Error('卡片不存在');
  const card = rows[0];

  const oldStability = Number.isFinite(card.stability) ? Number(card.stability) : 0;
  const newStability = updateStability(oldStability, normalizedRating);
  const exposures = (Number(card.repetitions || 0)) + 1;
  // fuzzy 也算一次 lapse，让它保持高优先级继续被刷
  const lapseDelta = normalizedRating === 'forgot' ? 1 : (normalizedRating === 'fuzzy' ? 1 : 0);
  const lapseCount = Number(card.lapse_count || 0) + lapseDelta;
  const graduated = shouldGraduate({ stability: newStability, repetitions: exposures }, stage) ? 1 : 0;

  sessionReviewCount += 1;

  const qualityMap = { mastered: 5, fuzzy: 3, forgot: 1 };
  const quality = qualityMap[normalizedRating] || 3;

  runPrepared(
    db,
    `
      UPDATE cards
      SET stability = ?, repetitions = ?, lapse_count = ?, graduated = ?,
          last_reviewed_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `,
    [newStability, exposures, lapseCount, graduated, cardId]
  );

  runPrepared(
    db,
    `
      INSERT INTO card_reviews(card_id, rating, quality, interval_days, ease_factor)
      VALUES (?, ?, ?, ?, ?)
    `,
    [cardId, normalizedRating, quality, 0, newStability]
  );

  persistDb();
  return {
    ok: true,
    removed: graduated === 1,
    graduated: graduated === 1,
    stability: newStability,
    exposures,
    lapseCount,
    sessionReviewCount,
    stage,
    nextDueAt: graduated === 1 ? null : 'active',
  };
});

ipcMain.handle('cards:listAll', async (_event, payload) => {
  const db = getDb();
  const courseId = Number.isFinite(Number(payload && payload.courseId)) ? Number(payload.courseId) : null;
  const whereClause = courseId ? `WHERE c.graduated = 0 AND c.course_id = ${courseId}` : 'WHERE c.graduated = 0';
  const rows = execSelect(
    db,
    `
      SELECT c.id, c.front, c.course_id, c.stability, c.lapse_count, c.repetitions,
             c.source_type, c.created_at, co.name AS course_name
      FROM cards c
      LEFT JOIN courses co ON c.course_id = co.id
      ${whereClause}
      ORDER BY co.name ASC, c.stability ASC, c.lapse_count DESC
      LIMIT 200
    `
  );
  return rows.map((r) => ({
    id: Number(r.id),
    front: String(r.front || ''),
    courseId: r.course_id != null ? Number(r.course_id) : null,
    courseName: String(r.course_name || ''),
    stability: Number.isFinite(r.stability) ? Number(r.stability) : 0,
    lapseCount: Number(r.lapse_count || 0),
    repetitions: Number(r.repetitions || 0),
    sourceType: String(r.source_type || ''),
    createdAt: r.created_at,
  }));
});

ipcMain.handle('cards:delete', async (_event, payload) => {
  const db = getDb();
  const cardId = Number(payload && payload.cardId);
  if (!Number.isFinite(cardId)) throw new Error('卡片 ID 无效');

  // 读取 card 的 source_ref，获取 chunkId 用于重置
  const rows = execSelect(db, `SELECT source_ref FROM cards WHERE id = ${cardId} LIMIT 1`);
  if (rows.length) {
    try {
      const ref = JSON.parse(String(rows[0].source_ref || '{}'));
      const chunkId = Number(ref.chunkId);
      if (Number.isFinite(chunkId)) {
        runPrepared(db, `UPDATE kb_chunks SET cards_generated = 0, generated_at = NULL WHERE id = ?`, [chunkId]);
      }
    } catch (_e) { /* source_ref 解析失败，跳过 */ }
  }

  runPrepared(db, `DELETE FROM cards WHERE id = ?`, [cardId]);
  persistDb();
  return { ok: true };
});

ipcMain.handle('cards:clearAll', async (_event, payload) => {
  const db = getDb();
  const courseId = Number(payload && payload.courseId);
  const courseFilter = Number.isFinite(courseId) ? ` AND course_id = ${courseId}` : '';

  // 重置所有受影响卡片的 chunk 标记
  const cards = execSelect(
    db,
    `SELECT id, source_ref FROM cards WHERE graduated = 0${courseFilter}`
  );
  for (let i = 0; i < cards.length; i++) {
    try {
      const ref = JSON.parse(String(cards[i].source_ref || '{}'));
      const chunkId = Number(ref.chunkId);
      if (Number.isFinite(chunkId)) {
        runPrepared(db, `UPDATE kb_chunks SET cards_generated = 0, generated_at = NULL WHERE id = ?`, [chunkId]);
      }
    } catch (_e) { /* skip */ }
  }

  runPrepared(db, `DELETE FROM cards WHERE graduated = 0${courseFilter}`, []);
  persistDb();
  return { ok: true, deleted: cards.length };
});

ipcMain.handle('exam:generate', async (_event, payload) => {
  const db = getDb();
  const courseId = Number(payload && payload.courseId);
  if (!Number.isFinite(courseId)) throw new Error('课程 ID 无效');
  const count = Number.isFinite(Number(payload && payload.count)) ? Math.min(Math.max(Number(payload.count), 5), 30) : 10;
  const materialIds = Array.isArray(payload && payload.materialIds) ? payload.materialIds : [];
  const materialIdsSql = materialIdListSql(materialIds);
  const questionTypes = Array.isArray(payload && payload.questionTypes) && payload.questionTypes.length
    ? payload.questionTypes.filter(function (t) { return t === 'single_choice' || t === 'true_false'; })
    : ['single_choice', 'true_false'];
  const typeDesc = questionTypes.length === 2
    ? '只允许single_choice或true_false'
    : (questionTypes[0] === 'single_choice' ? '只允许single_choice（单选题）' : '只允许true_false（判断题）');

  // 动态块数：每道题约需 1.5 个 chunk，范围 [10, 40]
  const chunkLimit = Math.max(10, Math.min(40, Math.ceil(count * 1.5)));

  // 综合评分：质量 / (1 + 已用于出题次数)，优先选质量高 + 没用过的
  const contextRows = execSelect(
    db,
    `
      SELECT kc.id as chunk_id, kc.content, m.id as material_id, m.title,
             (CAST(kc.quality_score AS REAL) / (1.0 + CAST(COALESCE(kc.exam_gen_count, 0) AS REAL))) AS pick_score
      FROM kb_chunks kc
      JOIN materials m ON m.id = kc.material_id
      WHERE kc.course_id = ${courseId}
        AND length(kc.content) >= 80
        ${materialIdsSql ? ` AND kc.material_id IN (${materialIdsSql}) ` : ''}
      ORDER BY pick_score DESC, kc.id ASC
      LIMIT ${chunkLimit}
    `
  );
  let effectiveContextRows = contextRows;
  if (!effectiveContextRows.length) {
    const recoverResult = await tryRecoverCourseKnowledgeBase(db, courseId);
    if (recoverResult.recovered > 0) {
      effectiveContextRows = execSelect(
        db,
        `
          SELECT kc.id as chunk_id, kc.content, m.id as material_id, m.title,
                 (CAST(kc.quality_score AS REAL) / (1.0 + CAST(COALESCE(kc.exam_gen_count, 0) AS REAL))) AS pick_score
          FROM kb_chunks kc
          JOIN materials m ON m.id = kc.material_id
          WHERE kc.course_id = ${courseId}
            AND length(kc.content) >= 80
            ${materialIdsSql ? ` AND kc.material_id IN (${materialIdsSql}) ` : ''}
          ORDER BY pick_score DESC, kc.id ASC
          LIMIT ${chunkLimit}
        `
      );
    }
  }
  if (!effectiveContextRows.length) throw new Error('该范围内暂无知识库内容，无法生成模考');

  // 记录本次选中的 chunk，递增 exam_gen_count
  effectiveContextRows.forEach(function (r) {
    if (r.chunk_id != null) {
      runPrepared(db, 'UPDATE kb_chunks SET exam_gen_count = COALESCE(exam_gen_count, 0) + 1 WHERE id = ?', [Number(r.chunk_id)]);
    }
  });

  const contextText = effectiveContextRows.map(function (r, i) {
    return '[#' + (i + 1) + '] ' + (r.title || '') + '\n' + String(r.content || '').slice(0, 600);
  }).join('\n\n');
  const prompt = '基于以下资料生成 ' + count + ' 道客观题，' + typeDesc + '。\n请返回JSON对象：{"questions":[{"questionType":"single_choice","question":"...","options":["A...","B...","C...","D..."],"answer":"A","explanation":"...","materialRefIndex":1}]}\n\n资料：\n' + contextText;
  const raw = await callLLM([{ role: 'user', content: prompt }], { temperature: 0.25, responseFormat: { type: 'json_object' } });
  let questions = extractExamQuestions(raw);
  if (!questions.length) {
    const retryPrompt = `${prompt}\n\n注意：只输出一个合法 JSON 对象，不要 markdown 代码块，不要额外解释文本。`;
    const retryRaw = await callLLM([{ role: 'user', content: retryPrompt }], { temperature: 0.1, responseFormat: { type: 'json_object' } });
    questions = extractExamQuestions(retryRaw);
  }
  if (!questions.length) throw new Error('题目生成失败，请重试');

  runPrepared(
    db,
    'INSERT INTO exam_papers(course_id, scope_json) VALUES (?, ?)',
    [courseId, JSON.stringify({ materialIds: materialIdsSql ? materialIdsSql.split(',').map(Number) : [] })]
  );
  const paperId = Number(execSelect(db, 'SELECT last_insert_rowid() as id')[0]?.id);

  const savedQuestions = [];
  questions.slice(0, count).forEach((q) => {
    const questionText = String(q.question || '').trim();
    const normalized = normalizeExamQuestion(q);
    if (!questionText || !normalized.answer) return;
    const materialRefIndex = Number(q.materialRefIndex);
    const contextRow = Number.isFinite(materialRefIndex) ? effectiveContextRows[materialRefIndex - 1] : null;

    runPrepared(
      db,
      `
        INSERT INTO exam_questions(paper_id, material_id, question_type, question_text, options_json, answer, explanation)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `,
      [
        paperId,
        contextRow ? Number(contextRow.material_id) : null,
        normalized.questionType,
        questionText,
        JSON.stringify(normalized.options),
        normalized.answer,
        String(q.explanation || ''),
      ]
    );
    const row = execSelect(db, 'SELECT last_insert_rowid() as id');
    savedQuestions.push({
      id: row[0] && row[0].id,
      questionType: normalized.questionType,
      question: questionText,
      options: normalized.options,
      answer: normalized.answer,
      explanation: String(q.explanation || ''),
    });
  });

  persistDb();
  return { ok: true, paperId, questions: savedQuestions };
});

ipcMain.handle('exam:submit', async (_event, payload) => {
  const db = getDb();
  const paperId = Number(payload && payload.paperId);
  const answers = Array.isArray(payload && payload.answers) ? payload.answers : [];
  const skipCards = Boolean(payload && payload.skipCards);
  if (!Number.isFinite(paperId)) throw new Error('试卷 ID 无效');

  const qs = execSelect(
    db,
    `
      SELECT q.id, p.course_id, q.material_id, q.question_type, q.question_text, q.options_json, q.answer, q.explanation
      FROM exam_questions q
      JOIN exam_papers p ON p.id = q.paper_id
      WHERE q.paper_id = ${paperId}
    `
  );
  if (!qs.length) throw new Error('试卷不存在或无题目');

  const answerMap = new Map();
  answers.forEach((a) => {
    const qid = Number(a && a.questionId);
    if (Number.isFinite(qid)) answerMap.set(qid, String(a.answer || '').trim());
  });

  const wrongItems = [];
  let correct = 0;
  qs.forEach((q) => {
    const userAnswer = answerMap.get(Number(q.id)) || '';
    const right = String(q.answer || '').trim();
    const options = parsePossibleJson(q.options_json);
    const optionList = Array.isArray(options) ? options.map((opt) => String(opt || '')) : [];
    if (answersMatch(userAnswer, right, q.question_type, Array.isArray(options) ? options : [])) {
      correct += 1;
      return;
    }
    const norm = String(right || '').trim();
    let answerLabel = norm;
    if (String(q.question_type || '') === 'true_false') {
      answerLabel = norm.toLowerCase() === 'true' ? '正确 (True)' : (norm.toLowerCase() === 'false' ? '错误 (False)' : norm);
    } else if (/^[A-D]$/i.test(norm)) {
      const idx = norm.toUpperCase().charCodeAt(0) - 65;
      const optText = optionList[idx] || '';
      answerLabel = optText ? `${norm.toUpperCase()} - ${optText}` : norm.toUpperCase();
    }
    wrongItems.push({
      questionId: q.id,
      materialId: q.material_id,
      courseId: q.course_id,
      questionType: q.question_type,
      questionText: q.question_text,
      options: optionList,
      rightAnswer: right,
      rightAnswerLabel: answerLabel,
      explanation: q.explanation,
      userAnswer,
    });
  });

  const score = Number(((correct / qs.length) * 100).toFixed(1));

  // Per-question answer snapshot for history review
  const answersSnapshot = qs.map(function (q) {
    var userAns = answerMap.get(Number(q.id)) || '';
    return {
      questionId: Number(q.id),
      questionType: q.question_type,
      questionText: q.question_text,
      options: Array.isArray(parsePossibleJson(q.options_json))
        ? parsePossibleJson(q.options_json).map(function (o) { return String(o || ''); })
        : [],
      correctAnswer: String(q.answer || '').trim(),
      userAnswer: userAns,
      explanation: String(q.explanation || ''),
    };
  });

  runPrepared(
    db,
    `
      INSERT INTO exam_attempts(paper_id, course_id, total, correct, wrong, score, answers_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `,
    [paperId, qs[0].course_id, qs.length, correct, wrongItems.length, score, JSON.stringify(answersSnapshot)]
  );

  let createdCards = 0;
  let updatedCards = 0;
  if (!skipCards) {
  wrongItems.forEach((w) => {
    const optionsText = Array.isArray(w.options) && w.options.length
      ? `\n选项：\n${w.options.map((opt, idx) => `${String.fromCharCode(65 + idx)}. ${opt}`).join('\n')}`
      : '';
    const front = `错题复习：${w.questionText}${optionsText}\n\n正确答案：${w.rightAnswerLabel || w.rightAnswer}\n你的答案：${w.userAnswer || '未作答'}\n解析：${w.explanation || '请回顾相关知识点。'}`;
    const back = front;
    const sourceRef = JSON.stringify({ paperId, questionId: w.questionId });
    const safeSourceRef = sourceRef.replace(/'/g, "''");
    const existing = execSelect(
      db,
      `
        SELECT id
        FROM cards
        WHERE source_type = 'wrong_question'
          AND source_ref = '${safeSourceRef}'
        ORDER BY id DESC
        LIMIT 1
      `
    );
    if (existing.length) {
      runPrepared(
        db,
        `
          UPDATE cards
          SET course_id = ?, material_id = ?, front = ?, back = ?, stability = 0.25, due_at = datetime('now', '+1 day')
          WHERE id = ?
        `,
        [w.courseId || null, w.materialId || null, front, back, Number(existing[0].id)]
      );
      updatedCards += 1;
    } else {
      runPrepared(
        db,
        `
          INSERT INTO cards(course_id, material_id, front, back, source_type, source_ref, stability, graduated, due_at)
          VALUES (?, ?, ?, ?, 'wrong_question', ?, 0.25, 0, datetime('now', '+1 day'))
        `,
        [w.courseId || null, w.materialId || null, front, back, sourceRef]
      );
      createdCards += 1;
    }
  });
  } // end if (!skipCards)

  persistDb();
  return {
    ok: true,
    total: qs.length,
    correct,
    wrong: wrongItems.length,
    score,
    wrongItems,
    createdCards,
    updatedCards,
  };
});

ipcMain.handle('exam:getPaper', async (_event, payload) => {
  const db = getDb();
  const paperId = Number(payload && payload.paperId);
  if (!Number.isFinite(paperId)) throw new Error('试卷 ID 无效');

  const paperRows = execSelect(
    db,
    `
      SELECT p.id, p.course_id, p.scope_json, p.created_at,
             c.name AS course_name
      FROM exam_papers p
      LEFT JOIN courses c ON p.course_id = c.id
      WHERE p.id = ${paperId}
      LIMIT 1
    `
  );
  if (!paperRows.length) throw new Error('试卷不存在');

  var qs = execSelect(
    db,
    `
      SELECT id, paper_id, material_id, question_type, question_text,
             options_json, answer, explanation, created_at
      FROM exam_questions
      WHERE paper_id = ${paperId}
      ORDER BY id ASC
    `
  );

  var paper = paperRows[0];
  return {
    ok: true,
    paper: {
      id: Number(paper.id),
      courseId: Number(paper.course_id),
      courseName: String(paper.course_name || ''),
      scopeJson: paper.scope_json,
      createdAt: paper.created_at,
    },
    questions: qs.map(function (q) {
      return {
        id: Number(q.id),
        questionType: q.question_type,
        question: q.question_text,
        options: parsePossibleJson(q.options_json),
        answer: q.answer,
        explanation: q.explanation || '',
      };
    }),
  };
});

ipcMain.handle('exam:listAttempts', async (_event, payload) => {
  var db = getDb();
  var limit = Math.min(Math.max(Number(payload && payload.limit) || 100, 1), 200);

  var rows = execSelect(
    db,
    `
      SELECT a.paper_id, a.course_id, a.total, a.correct, a.wrong, a.score, a.submitted_at,
             c.name AS course_name,
             p.scope_json
      FROM exam_attempts a
      LEFT JOIN courses c ON a.course_id = c.id
      LEFT JOIN exam_papers p ON a.paper_id = p.id
      ORDER BY a.submitted_at DESC, a.id DESC
      LIMIT ${limit}
    `
  );

  // Collect material IDs and group attempts by paper
  var allMaterialIds = new Set();
  var paperMeta = new Map();
  var paperAttempts = new Map();

  rows.forEach(function (r) {
    var paperId = Number(r.paper_id);
    var scope = parsePossibleJson(r.scope_json || '{}');
    var materialIds = Array.isArray(scope.materialIds) ? scope.materialIds.map(Number) : [];
    materialIds.forEach(function (id) { allMaterialIds.add(id); });

    if (!paperMeta.has(paperId)) {
      paperMeta.set(paperId, {
        courseId: Number(r.course_id),
        courseName: String(r.course_name || ''),
        total: Number(r.total),
        materialIds: materialIds,
      });
    }

    if (!paperAttempts.has(paperId)) {
      paperAttempts.set(paperId, []);
    }
    paperAttempts.get(paperId).push({
      score: Number(r.score),
      correct: Number(r.correct),
      wrong: Number(r.wrong),
      submittedAt: r.submitted_at,
    });
  });

  // Batch query material names
  var materialNameMap = new Map();
  if (allMaterialIds.size > 0) {
    var idList = Array.from(allMaterialIds).join(',');
    var matRows = execSelect(db, 'SELECT id, title FROM materials WHERE id IN (' + idList + ')');
    matRows.forEach(function (m) {
      materialNameMap.set(Number(m.id), String(m.title || ''));
    });
  }

  // Group papers by course
  var courseMap = new Map();

  paperMeta.forEach(function (meta, paperId) {
    var courseId = meta.courseId;
    if (!courseMap.has(courseId)) {
      courseMap.set(courseId, {
        courseId: courseId,
        courseName: meta.courseName,
        papers: [],
      });
    }

    var materialNames = meta.materialIds
      .map(function (id) { return materialNameMap.get(id) || ('资料#' + id); })
      .filter(Boolean);

    courseMap.get(courseId).papers.push({
      paperId: paperId,
      total: meta.total,
      materialNames: materialNames,
      attempts: paperAttempts.get(paperId) || [],
    });
  });

  // Sort courses by most recent attempt
  var result = Array.from(courseMap.values());
  result.sort(function (a, b) {
    var aLatest = a.papers[0] && a.papers[0].attempts[0] ? a.papers[0].attempts[0].submittedAt || '' : '';
    var bLatest = b.papers[0] && b.papers[0].attempts[0] ? b.papers[0].attempts[0].submittedAt || '' : '';
    return bLatest.localeCompare(aLatest);
  });

  return result;
});

ipcMain.handle('exam:deletePaper', async (_event, payload) => {
  var db = getDb();
  var paperId = Number(payload && payload.paperId);
  if (!Number.isFinite(paperId)) throw new Error('试卷 ID 无效');
  runPrepared(db, 'DELETE FROM exam_attempts WHERE paper_id = ?', [paperId]);
  runPrepared(db, 'DELETE FROM exam_questions WHERE paper_id = ?', [paperId]);
  runPrepared(db, 'DELETE FROM exam_papers WHERE id = ?', [paperId]);
  persistDb();
  return { ok: true };
});
