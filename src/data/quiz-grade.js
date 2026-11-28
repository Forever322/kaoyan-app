/**
 * 选择题判分工具
 *
 * 多选题在界面上要用多个选项组合来作答，答案字符串形如 "ABC"；
 * 单选只有一个字母。这里统一做归一化，避免 app.js 里各处重复比较逻辑。
 */

const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

/** 把用户选择或标准答案归一化成排序去重的字母数组 */
export function normalizeSelection(value) {
  if (value == null) return [];
  const raw = Array.isArray(value) ? value.join('') : String(value);
  const letters = raw
    .toUpperCase()
    .split('')
    .filter((ch) => LETTERS.includes(ch));
  return [...new Set(letters)].sort();
}

/** 归一化后的答案字符串，例如 ['C','A'] -> "AC" */
export function formatSelection(value) {
  return normalizeSelection(value).join('');
}

/** 是否为多选题（需要多选后提交） */
export function isMultipleChoice(question) {
  return question?.type === '多选';
}

/** 多选题至少要选几个选项才能提交 */
export function canSubmitSelection(question, selection) {
  const picked = normalizeSelection(selection);
  if (!isMultipleChoice(question)) return picked.length === 1;
  return picked.length >= 2;
}

/** 判分：多选必须与标准答案完全一致（不多选、不漏选） */
export function isAnswerCorrect(question, selection) {
  if (!question) return false;
  const picked = normalizeSelection(selection);
  if (!picked.length) return false;
  return formatSelection(picked) === formatSelection(question.answer);
}
