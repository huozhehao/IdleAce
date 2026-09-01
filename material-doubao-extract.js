/**
 * 图片 / 视频 / 音频 → 火山方舟豆包 doubao-seed-2.0-mini（经云端 ingest 代理）
 * 与 txt/docx/pptx/pdf 本地提取并行，不替换原逻辑。
 */
const fs = require('fs');
const path = require('path');

const DOUBAO_IMAGE_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.bmp', '.gif', '.webp', '.tif', '.tiff',
]);
const DOUBAO_VIDEO_EXTS = new Set([
  '.mp4', '.mov', '.avi', '.mkv', '.webm', '.m4v', '.mpeg', '.mpg',
]);
const DOUBAO_AUDIO_EXTS = new Set([
  '.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.wma', '.amr',
]);

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.m4v': 'video/mp4',
  '.mpeg': 'video/mpeg',
  '.mpg': 'video/mpeg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.wma': 'audio/x-ms-wma',
  '.amr': 'audio/amr',
};

const AUDIO_FORMAT_BY_EXT = {
  '.mp3': 'mp3',
  '.wav': 'wav',
  '.m4a': 'mp3',
  '.aac': 'aac',
  '.ogg': 'ogg',
  '.flac': 'flac',
  '.wma': 'wma',
  '.amr': 'amr',
};

/** 单文件体积上限（略低于方舟 Base64 限制） */
const MAX_BYTES = {
  image: 10 * 1024 * 1024,
  video: 48 * 1024 * 1024,
  audio: 48 * 1024 * 1024,
};

const EXTRACT_PROMPT =
  '你是学习资料整理助手。请完整、忠实地提取该文件中的可复习文字内容（含画面中的文字、语音转写、讲解要点）。'
  + '按自然段落输出纯文本，不要编造，不要输出 Markdown 代码块。若无有效内容只回复：无可用文本。';

function isDoubaoMediaExt(extLower) {
  const e = String(extLower || '').toLowerCase();
  return DOUBAO_IMAGE_EXTS.has(e) || DOUBAO_VIDEO_EXTS.has(e) || DOUBAO_AUDIO_EXTS.has(e);
}

function getDoubaoMediaKind(extLower) {
  const e = String(extLower || '').toLowerCase();
  if (DOUBAO_IMAGE_EXTS.has(e)) return 'image';
  if (DOUBAO_VIDEO_EXTS.has(e)) return 'video';
  if (DOUBAO_AUDIO_EXTS.has(e)) return 'audio';
  return null;
}

function mimeFromExt(extLower) {
  return MIME_BY_EXT[String(extLower || '').toLowerCase()] || 'application/octet-stream';
}

function buildDoubaoUserContent(mediaType, dataUri, extLower) {
  const textPart = { type: 'text', text: EXTRACT_PROMPT };
  if (mediaType === 'image') {
    return [
      { type: 'image_url', image_url: { url: dataUri } },
      textPart,
    ];
  }
  if (mediaType === 'video') {
    return [
      { type: 'video_url', video_url: { url: dataUri, fps: 1 } },
      textPart,
    ];
  }
  if (mediaType === 'audio') {
    const b64 = dataUri.includes(',') ? dataUri.split(',')[1] : dataUri;
    const format = AUDIO_FORMAT_BY_EXT[String(extLower || '').toLowerCase()] || 'mp3';
    return [
      { type: 'input_audio', input_audio: { data: b64, format } },
      textPart,
    ];
  }
  return [textPart];
}

/**
 * @param {{ filePath: string, extLower: string, cloudApiBaseUrl: string, clientToken?: string }} opts
 * @returns {Promise<string>}
 */
async function extractMaterialTextViaDoubao(opts) {
  const filePath = String(opts.filePath || '');
  const extLower = String(opts.extLower || '').toLowerCase();
  const baseUrl = String(opts.cloudApiBaseUrl || '').replace(/\/+$/, '');
  const clientToken = String(opts.clientToken || '');

  if (!baseUrl) throw new Error('未配置 CLOUD_API_BASE_URL');
  const mediaType = getDoubaoMediaKind(extLower);
  if (!mediaType) throw new Error(`非豆包媒体类型: ${extLower}`);

  const stat = fs.statSync(filePath);
  const maxBytes = MAX_BYTES[mediaType];
  if (stat.size > maxBytes) {
    throw new Error(
      `文件过大(${(stat.size / 1024 / 1024).toFixed(1)}MB)，${mediaType} 上限 ${(maxBytes / 1024 / 1024).toFixed(0)}MB`
    );
  }

  const buf = fs.readFileSync(filePath);
  const mimeType = mimeFromExt(extLower);
  const dataUri = `data:${mimeType};base64,${buf.toString('base64')}`;
  const messages = [
    {
      role: 'user',
      content: buildDoubaoUserContent(mediaType, dataUri, extLower),
    },
  ];

  const response = await fetch(`${baseUrl}/api/llm/media-extract`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(clientToken ? { 'X-Client-Token': clientToken } : {}),
    },
    body: JSON.stringify({
      // model 由服务端 DOUBAO_MODEL_MEDIA / 接入点 ep-xxx 决定
      mediaType,
      mimeType,
      fileName: path.basename(filePath),
      messages,
      max_tokens: 8192,
      temperature: 0.1,
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`豆包媒体提取失败: ${errText}`);
  }

  const data = await response.json();
  let content = '';
  if (data && data.content != null) {
    const c = data.content;
    if (typeof c === 'string') content = c;
    else if (Array.isArray(c)) {
      content = c
        .map((p) => (p && typeof p.text === 'string' ? p.text : ''))
        .filter(Boolean)
        .join('\n');
    } else content = String(c);
  }
  const trimmed = content.trim();
  if (!trimmed || trimmed === '无可用文本') return '';
  return trimmed;
}

module.exports = {
  DOUBAO_IMAGE_EXTS,
  DOUBAO_VIDEO_EXTS,
  DOUBAO_AUDIO_EXTS,
  isDoubaoMediaExt,
  getDoubaoMediaKind,
  extractMaterialTextViaDoubao,
};
