// === 自适应掌握度队列 (Adaptive Mastery Queue) — 突击备考模式 ===

const MIN_GAP = 3;
// 突击模式：3 次正确即可毕业，门槛 0.75
const GRADUATION_THRESHOLD = 0.75;
const GRADUATION_MIN_EXPOSURES = 3;

// 距考试天数对应的毕业门槛（冲刺阶段降门槛，让覆盖优先于精通）
const STAGE_GRADUATION = {
  normal:  { threshold: 0.75, minExposures: 3 },   // >7 天
  coverage: { threshold: 0.70, minExposures: 3 },  // 3–7 天
  sprint:   { threshold: 0.65, minExposures: 2 },  // ≤3 天
  examDay:  { threshold: 0.60, minExposures: 1 },  // 当天
};

// 池上限放宽到 300 张，匹配真实期末规模
const REVIEW_POOL_MAX = 300;
const REVIEW_POOL_LOW_WATERMARK = 10;
const REVIEW_POOL_FETCH_SIZE = 15;

/**
 * 根据用户反馈更新 stability
 * mastered  → stability += 0.40 × (1 - stability)  快速渐进上升（3 次即可毕业）
 * fuzzy     → stability += 0.15 × (1 - stability)  小幅增长（给正反馈但不至于太快毕业）
 * forgot    → stability  = max(0.1, stability × 0.4) 大幅衰减
 */
function updateStability(currentStability, rating) {
  const s = Number.isFinite(currentStability) ? Math.max(0, Math.min(1, Number(currentStability))) : 0;
  switch (rating) {
    case 'mastered':
      return Math.min(1, s + 0.40 * (1 - s));
    case 'fuzzy':
      return Math.min(1, s + 0.15 * (1 - s));
    case 'forgot':
      return Math.max(0.1, s * 0.4);
    default:
      return s;
  }
}

/**
 * 根据距考试天数判断当前所处阶段
 */
function getReviewStage(daysLeft) {
  const d = Number(daysLeft);
  if (!Number.isFinite(d)) return 'normal';
  if (d <= 0) return 'examDay';
  if (d <= 3) return 'sprint';
  if (d <= 7) return 'coverage';
  return 'normal';
}

/**
 * 计算一张卡的展示优先级（数值越大越靠前）
 *
 * priority = (1-stability)×100 + lapses×5 + random(0,8) - cooldown_penalty
 *
 * cooldown_penalty: 刚复习过的卡强制压低，确保至少间隔 MIN_GAP 张其他卡
 */
function computePriority(card, sessionReviewCount) {
  const stability = Number.isFinite(card.stability) ? Number(card.stability) : 0;
  const lapses = Number.isFinite(card.lapse_count) ? Number(card.lapse_count) : 0;
  const lastReviewCount = Number.isFinite(card._last_review_count)
    ? Number(card._last_review_count)
    : -999;

  const gap = sessionReviewCount - lastReviewCount;
  const cooldownPenalty = gap < MIN_GAP ? (MIN_GAP - gap) * 20 : 0;

  const jitter = Math.random() * 8;

  return (1 - stability) * 100 + lapses * 5 + jitter - cooldownPenalty;
}

/**
 * 按优先级降序排列活跃卡片（未毕业）
 */
function sortActiveCards(cards, sessionReviewCount) {
  const list = Array.isArray(cards) ? cards.slice() : [];
  list.sort((a, b) => computePriority(b, sessionReviewCount) - computePriority(a, sessionReviewCount));
  return list;
}

/**
 * 判断卡片是否满足毕业条件
 * @param {object} card
 * @param {string} [stage] - normal / coverage / sprint / examDay
 */
function shouldGraduate(card, stage) {
  const stability = Number.isFinite(card.stability) ? Number(card.stability) : 0;
  const exposures = Number.isFinite(card.repetitions) ? Number(card.repetitions) : 0;
  const cfg = (stage && STAGE_GRADUATION[stage]) || STAGE_GRADUATION.normal;
  return stability >= cfg.threshold && exposures >= cfg.minExposures;
}

/**
 * 跨会话衰减：距上次复习 > 1 天时，轻度降低 stability
 */
function applySessionDecay(card) {
  const stability = Number.isFinite(card.stability) ? Number(card.stability) : 0;
  const lastSeen = card.last_reviewed_at || card.created_at;
  if (!lastSeen || stability <= 0) return stability;

  try {
    const last = new Date(lastSeen.replace(' ', 'T') + (lastSeen.includes('Z') ? '' : 'Z'));
    const daysGap = (Date.now() - last.getTime()) / 86400000;
    if (daysGap > 1) {
      return Math.max(0.6, stability * Math.max(0.6, 1 - daysGap * 0.1));
    }
  } catch (_e) { /* ignore */ }
  return stability;
}

/**
 * 动态计算需要取多少 chunk 喂给 LLM
 * chunkCount = max(8, min(30, ceil(targetCards × 1.6)))
 */
function computeChunkCount(targetCards) {
  return Math.max(8, Math.min(30, Math.ceil(targetCards * 1.6)));
}

/**
 * 加权随机采样：根据权重函数随机选取 count 个元素（不重复）
 */
function weightedRandomSample(items, count, getWeight) {
  const pool = Array.isArray(items) ? items.slice() : [];
  if (pool.length <= count) return pool.slice();

  const selected = [];
  const used = new Set();
  while (selected.length < count && used.size < pool.length) {
    // 计算剩余元素的总权重
    let totalWeight = 0;
    const weights = [];
    for (let i = 0; i < pool.length; i++) {
      if (used.has(i)) continue;
      const w = Math.max(0.01, Number(getWeight(pool[i], i)) || 0.01);
      weights.push({ i, w });
      totalWeight += w;
    }

    // 轮盘赌选择
    let r = Math.random() * totalWeight;
    for (const { i, w } of weights) {
      r -= w;
      if (r <= 0) {
        selected.push(pool[i]);
        used.add(i);
        break;
      }
    }
  }
  return selected;
}

/**
 * Fisher-Yates 洗牌
 */
function shuffleArray(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

module.exports = {
  MIN_GAP,
  GRADUATION_THRESHOLD,
  GRADUATION_MIN_EXPOSURES,
  STAGE_GRADUATION,
  REVIEW_POOL_MAX,
  REVIEW_POOL_LOW_WATERMARK,
  REVIEW_POOL_FETCH_SIZE,
  updateStability,
  getReviewStage,
  computePriority,
  sortActiveCards,
  shouldGraduate,
  applySessionDecay,
  computeChunkCount,
  weightedRandomSample,
  shuffleArray,
};
