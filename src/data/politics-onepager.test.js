import { describe, it, expect } from 'vitest';
import {
  ONEPAGER_POINTS,
  ONEPAGER_QUESTIONS,
  ONEPAGER_SECTIONS,
  ONEPAGER_STATS,
  questionsOfPoint,
  pointsOfSection,
} from './politics-onepager.js';
import { EXAM_CHAPTERS } from './exam-data.js';
import {
  normalizeSelection,
  formatSelection,
  isMultipleChoice,
  canSubmitSelection,
  isAnswerCorrect,
} from './quiz-grade.js';

const LABELS = ['A', 'B', 'C', 'D', 'E', 'F'];

describe('一页纸考点库', () => {
  it('收录 100 个考点，编号连续且唯一', () => {
    expect(ONEPAGER_POINTS).toHaveLength(100);
    const nos = ONEPAGER_POINTS.map((p) => p.no);
    expect(new Set(nos).size).toBe(100);
    nos.forEach((no, i) => expect(no).toBe(i + 1));
  });

  it('每个考点都有标题与至少一条原文要点', () => {
    ONEPAGER_POINTS.forEach((p) => {
      expect(p.title, `考点 ${p.no} 缺标题`).toBeTruthy();
      expect(Array.isArray(p.points), `考点 ${p.no} points 结构错误`).toBe(true);
      expect(p.points.length, `考点 ${p.no} 没有要点`).toBeGreaterThan(0);
      p.points.forEach((line) => expect(String(line).trim().length).toBeGreaterThan(0));
      expect(p.page, `考点 ${p.no} 缺页码`).toBeGreaterThan(0);
    });
  });

  it('章节名与题库的 EXAM_CHAPTERS 一致，否则章节筛选会漏题', () => {
    const chapterNames = new Set(EXAM_CHAPTERS.politics.map((c) => c.name));
    ONEPAGER_POINTS.forEach((p) => {
      expect(chapterNames.has(p.chapter), `考点 ${p.no} 章节 ${p.chapter} 不存在`).toBe(true);
    });
  });

  it('分区由考点自动去重生成', () => {
    const expected = new Set(ONEPAGER_POINTS.map((p) => `${p.chapter}::${p.section}`));
    expect(ONEPAGER_SECTIONS).toHaveLength(expected.size);
    ONEPAGER_SECTIONS.forEach((s) => {
      expect(s.label).toBe(`${s.chapter} · ${s.section}`);
      expect(pointsOfSection(s.section).length).toBeGreaterThan(0);
    });
  });
});

describe('一页纸题库', () => {
  const byId = new Map(ONEPAGER_QUESTIONS.map((q) => [q.id, q]));

  it('题目 id 唯一，且与真题 id 不冲突', () => {
    expect(byId.size).toBe(ONEPAGER_QUESTIONS.length);
    ONEPAGER_QUESTIONS.forEach((q) => expect(q.id.startsWith('op')).toBe(true));
  });

  it('只包含单选与多选两种客观题型', () => {
    ONEPAGER_QUESTIONS.forEach((q) => {
      expect(['单选', '多选']).toContain(q.type);
      expect(q.options).toHaveLength(4);
    });
  });

  it('选项标签为 A/B/C/D 且答案落在选项范围内', () => {
    ONEPAGER_QUESTIONS.forEach((q) => {
      q.options.forEach((opt, i) => {
        expect(opt.trim()[0], `${q.id} 第${i + 1}个选项标签错误`).toBe(LABELS[i]);
      });
      const answer = formatSelection(q.answer);
      expect(answer.length, `${q.id} 答案为空`).toBeGreaterThan(0);
      answer.split('').forEach((letter) => {
        expect(LABELS.indexOf(letter), `${q.id} 答案 ${letter} 非法`).toBeGreaterThanOrEqual(0);
        expect(LABELS.indexOf(letter), `${q.id} 答案 ${letter} 超出选项数`).toBeLessThan(q.options.length);
      });
    });
  });

  it('单选只有一个正确项，多选至少两个', () => {
    ONEPAGER_QUESTIONS.forEach((q) => {
      const answer = formatSelection(q.answer);
      if (q.type === '单选') expect(answer, `${q.id} 单选答案应只有一个字母`).toHaveLength(1);
      else expect(answer.length, `${q.id} 多选答案少于两个字母`).toBeGreaterThanOrEqual(2);
    });
  });

  it('每题都有解析与考点出处，且考点编号真实存在', () => {
    ONEPAGER_QUESTIONS.forEach((q) => {
      expect(String(q.solution || '').trim().length, `${q.id} 缺解析`).toBeGreaterThan(0);
      expect(q.year).toBe('2026');
      expect(['P0', 'P1']).toContain(q.difficulty);
      const point = ONEPAGER_POINTS.find((p) => p.no === q.pointNo);
      expect(point, `${q.id} 指向不存在的考点 ${q.pointNo}`).toBeTruthy();
      expect(q.chapter, `${q.id} 章节与考点不一致`).toBe(point.chapter);
      expect(q.topic, `${q.id} 分区与考点不一致`).toBe(point.section);
    });
  });

  it('每个考点都至少有一道练习题', () => {
    ONEPAGER_POINTS.forEach((p) => {
      expect(questionsOfPoint(p.no).length, `考点 ${p.no} ${p.title} 没有题目`).toBeGreaterThan(0);
    });
  });

  it('统计信息与实际数据一致', () => {
    expect(ONEPAGER_STATS.points).toBe(ONEPAGER_POINTS.length);
    expect(ONEPAGER_STATS.questions).toBe(ONEPAGER_QUESTIONS.length);
    expect(ONEPAGER_STATS.single + ONEPAGER_STATS.multiple).toBe(ONEPAGER_QUESTIONS.length);
  });
});

describe('选择题判分', () => {
  const single = { type: '单选', answer: 'C' };
  const multi = { type: '多选', answer: 'ABC' };

  it('归一化忽略大小写、分隔与重复', () => {
    expect(normalizeSelection('abc')).toEqual(['A', 'B', 'C']);
    expect(normalizeSelection(['C', 'A', 'A'])).toEqual(['A', 'C']);
    expect(normalizeSelection(' A, B ')).toEqual(['A', 'B']);
    expect(normalizeSelection(null)).toEqual([]);
    expect(normalizeSelection('')).toEqual([]);
  });

  it('formatSelection 输出排序后的字母串', () => {
    expect(formatSelection(['C', 'B', 'A'])).toBe('ABC');
    expect(formatSelection('b a')).toBe('AB');
  });

  it('单选题选对得分、选错不得分', () => {
    expect(isAnswerCorrect(single, 'C')).toBe(true);
    expect(isAnswerCorrect(single, 'c')).toBe(true);
    expect(isAnswerCorrect(single, 'A')).toBe(false);
    expect(isAnswerCorrect(single, '')).toBe(false);
  });

  it('多选题必须完全一致：漏选、多选都算错', () => {
    expect(isAnswerCorrect(multi, 'ABC')).toBe(true);
    expect(isAnswerCorrect(multi, 'CBA')).toBe(true);
    expect(isAnswerCorrect(multi, 'AB')).toBe(false);
    expect(isAnswerCorrect(multi, 'ABCD')).toBe(false);
  });

  it('多选题至少选两项才能提交，单选题选一项即可', () => {
    expect(isMultipleChoice(multi)).toBe(true);
    expect(isMultipleChoice(single)).toBe(false);
    expect(canSubmitSelection(multi, 'A')).toBe(false);
    expect(canSubmitSelection(multi, 'AB')).toBe(true);
    expect(canSubmitSelection(single, 'A')).toBe(true);
    expect(canSubmitSelection(single, '')).toBe(false);
  });
});
