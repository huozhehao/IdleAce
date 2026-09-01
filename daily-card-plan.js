/**
 * 每日知识卡片：按课程数将 5 张卡平均分配。
 * - 课程数 >= 5：随机选 5 门课，各 1 张。
 * - 课程数 < 5：在随机打乱后的课程上分配，使总数恰为 5（部分课 2～3 张）。
 */

function getLocalYmd() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

module.exports = { getLocalYmd };
