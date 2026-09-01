function mapReviewRatingToQuality(rating) {
  const r = String(rating || '').toLowerCase();
  if (r === 'mastered') return 5;
  if (r === 'fuzzy') return 3;
  if (r === 'forgot') return 1;
  return 3;
}

function normalizeTfValue(raw) {
  const value = String(raw || '').trim().toLowerCase();
  if (!value) return '';
  if (['a', 't', 'true', '1', 'yes', 'y', '对', '正确', '是'].includes(value)) return 'true';
  if (['b', 'f', 'false', '0', 'no', 'n', '错', '错误', '否'].includes(value)) return 'false';
  if (value.includes('true') || value.includes('正确')) return 'true';
  if (value.includes('false') || value.includes('错误')) return 'false';
  return '';
}

function normalizeSingleChoiceValue(raw, options) {
  const text = String(raw || '').trim();
  if (!text) return '';
  const upper = text.toUpperCase();
  if (/^[A-D]$/.test(upper)) return upper;
  if (/^[A-D][\.\):、\s]/.test(upper)) return upper[0];

  const optionList = Array.isArray(options) ? options.map((opt) => String(opt || '').trim()) : [];
  const idx = optionList.findIndex((opt) => opt === text);
  if (idx >= 0 && idx < 4) return String.fromCharCode(65 + idx);

  const match = upper.match(/\b([A-D])\b/);
  if (match) return match[1];
  return '';
}

function normalizeExamAnswer(raw, questionType, options) {
  const type = String(questionType || '').toLowerCase() === 'true_false' ? 'true_false' : 'single_choice';
  if (type === 'true_false') return normalizeTfValue(raw);
  return normalizeSingleChoiceValue(raw, options);
}

function normalizeExamQuestion(question) {
  const qType = String(question && question.questionType || '').trim().toLowerCase() === 'true_false'
    ? 'true_false'
    : 'single_choice';
  const options = Array.isArray(question && question.options) ? question.options.map((x) => String(x)) : [];
  const finalOptions = qType === 'true_false' ? ['true', 'false'] : options.slice(0, 4);
  const normalizedAnswer = normalizeExamAnswer(question && question.answer, qType, finalOptions);
  return {
    questionType: qType,
    options: finalOptions,
    answer: normalizedAnswer || String(question && question.answer || '').trim(),
  };
}

function answersMatch(userAnswer, rightAnswer, questionType, options) {
  const user = normalizeExamAnswer(userAnswer, questionType, options);
  const right = normalizeExamAnswer(rightAnswer, questionType, options);
  return Boolean(user && right && user === right);
}

module.exports = {
  mapReviewRatingToQuality,
  normalizeExamAnswer,
  normalizeExamQuestion,
  answersMatch,
};
