import { EXAM_SUBJECTS, EXAM_CHAPTERS } from '../data/exam-data.js';
import { QUESTION_BANK, BANK_TOTAL } from '../data/exam-papers.js';
import {
  ONEPAGER_POINTS,
  ONEPAGER_SECTIONS,
  ONEPAGER_STATS,
  questionsOfPoint,
} from '../data/politics-onepager.js';
import { renderQuizPanel } from './quiz-panel.js';

/** 考点卡搜索文本：标题、要点、助记、编号都能搜到 */
function pointSearchText(point) {
  return [point.no, point.title, point.section, point.memo || '', ...point.points]
    .join(' ')
    .toLowerCase();
}

function renderPointCard(point) {
  const count = questionsOfPoint(point.no).length;
  return `
    <article class="exam-onepager-card" data-point-no="${point.no}" data-search="${pointSearchText(point)}">
      <header class="exam-onepager-card-head">
        <span class="exam-onepager-no">${String(point.no).padStart(3, '0')}</span>
        <strong>${point.title}</strong>
        <button type="button" class="exam-onepager-drill" data-action="drill-point" data-point-no="${point.no}">
          刷 ${count} 题
        </button>
      </header>
      <ul class="exam-onepager-points">
        ${point.points.map((line) => `<li>${line}</li>`).join('')}
      </ul>
      ${point.memo ? `<p class="exam-onepager-memo">助记：${point.memo}</p>` : ''}
      <small class="exam-onepager-page">知识点手册 P${point.page}</small>
    </article>
  `;
}

function renderOnepagerPanel() {
  const groups = ONEPAGER_SECTIONS.map((section, index) => {
    const points = ONEPAGER_POINTS.filter(
      (p) => p.chapter === section.chapter && p.section === section.section,
    );
    const count = points.reduce((sum, p) => sum + questionsOfPoint(p.no).length, 0);
    return `
      <details class="exam-onepager-group" data-section-key="${section.key}" ${index === 0 ? 'open' : ''}>
        <summary class="exam-onepager-group-summary">
          <span>${section.label}</span>
          <em>${points.length} 个考点 · ${count} 题</em>
        </summary>
        <div class="exam-onepager-cards">
          ${points.map(renderPointCard).join('')}
        </div>
      </details>
    `;
  }).join('');

  return `
    <section class="exam-onepager" id="politicsOnepager" aria-label="一页纸考点速览">
      <button type="button" class="exam-onepager-toggle" id="onepagerToggle" data-action="toggle-onepager" aria-expanded="false">
        <b>🎴</b>
        <span>
          <strong>一页纸 · 考点速览</strong>
          <small>《27考研政治一页纸·知识点手册》${ONEPAGER_STATS.points} 个考点 · ${ONEPAGER_STATS.questions} 道配套题</small>
        </span>
        <em class="exam-onepager-arrow">展开</em>
      </button>
      <div class="exam-onepager-body hidden" id="onepagerBody">
        <div class="exam-onepager-toolbar">
          <div class="exam-onepager-filters" id="onepagerFilters">
            <button type="button" class="exam-onepager-chip is-active" data-onepager-section="all">全部</button>
            ${ONEPAGER_SECTIONS.map((s) => `<button type="button" class="exam-onepager-chip" data-onepager-section="${s.key}">${s.section}</button>`).join('')}
          </div>
          <input type="search" id="onepagerSearch" class="exam-onepager-search" placeholder="搜考点关键词，如 遵义、货币、资本积累" aria-label="搜索政治考点" />
        </div>
        <div class="exam-onepager-list" id="onepagerList">
          ${groups}
        </div>
        <p class="exam-onepager-empty hidden" id="onepagerEmpty">没有匹配的考点，换个关键词试试</p>
      </div>
    </section>
  `;
}

function renderSubjectTabs(activeSubject) {
  return EXAM_SUBJECTS.map(s => `
    <button type="button" class="exam-subject-tab ${s.id === activeSubject ? 'is-active' : ''}" data-subject="${s.id}">
      <b>${s.icon}</b>
      <span>
        <strong>${s.name}</strong>
        <small>${s.desc}</small>
      </span>
    </button>
  `).join('');
}

function renderChapterNav(chapters) {
  if (!chapters || !chapters.length) return '';
  const allChip = `<button type="button" class="exam-chapter-chip is-active" data-chapter-name="全部" data-chapter-all="true">全部</button>`;
  const chapterChips = chapters.map(ch => `
    <button type="button" class="exam-chapter-chip" data-chapter-name="${ch.name}">
      ${ch.name}${ch.weight ? ` (${ch.weight})` : ''}
    </button>
  `).join('');
  return allChip + chapterChips;
}

function renderTopicSelectPanel(chapters, subject) {
  if (!chapters || !chapters.length) return '';
  return `
    <div class="exam-topic-select-panel hidden" id="topicSelectPanel_${subject}">
      <div class="exam-topic-select-header">
        <strong>📖 选择知识点（可多选）</strong>
        <small>勾选后只刷这些考点 · <button type="button" class="exam-topic-exit-btn" data-action="exit-topic-mode">返回全部题目</button></small>
      </div>
      <div class="exam-topic-select-chapters">
        ${chapters.map(ch => `
          <details class="exam-topic-chapter-group">
            <summary class="exam-topic-chapter-summary">
              <span>${ch.name}</span>
              <em>${ch.topics?.length || 0}个知识点</em>
            </summary>
            <div class="exam-topic-checkboxes">
              ${(ch.topics || []).map(t => {
                const topicName = t.name || t;
                const p0Tags = Array.isArray(t.p0) ? t.p0 : [];
                return `<label class="exam-topic-checkbox">
                  <input type="checkbox" data-topic="${topicName}" data-subject="${subject}" data-chapter="${ch.name}">
                  <span>
                    <strong>${topicName}</strong>
                    ${p0Tags.length ? `<small>${p0Tags.slice(0, 3).join(' · ')}</small>` : ''}
                  </span>
                </label>`;
              }).join('')}
            </div>
          </details>
        `).join('')}
      </div>
      <div class="exam-topic-select-actions">
        <span class="exam-topic-select-count">已选 <b id="topicSelectCount_${subject}">0</b> 个知识点</span>
        <button type="button" class="exam-start-btn" data-action="start-topic-quiz">开始专项刷题</button>
      </div>
    </div>
  `;
}

/** 收集该科目全部 P0/P1 考点标签，用于考点云 */
function collectHotTopics(chapters) {
  const tags = [];
  chapters.forEach(ch => {
    (ch.topics || []).forEach(t => {
      if (Array.isArray(t.p0)) t.p0.forEach(item => tags.push({ name: item, level: 'P0' }));
      else if (typeof t === 'string') tags.push({ name: t, level: 'P0' });
      else if (t.name) tags.push({ name: t.name, level: 'P0' });
    });
    (ch.p1 || []).forEach(item => tags.push({ name: item, level: 'P1' }));
  });
  return tags;
}

function renderSubjectPanel(subjectId, hidden) {
  const chapters = EXAM_CHAPTERS[subjectId] || [];
  const hotTopics = collectHotTopics(chapters);
  const total = (QUESTION_BANK[subjectId] || []).length;
  return `
    <div id="drillPanel${subjectId[0].toUpperCase()}${subjectId.slice(1)}" class="exam-panel${hidden ? ' hidden' : ''}">
      <div class="exam-chapter-scroll">
        ${renderChapterNav(chapters)}
      </div>
      ${renderTopicSelectPanel(chapters, subjectId)}
      <div class="exam-topic-cloud">
        <p class="exam-topic-label">高频考点 (P0)</p>
        <div class="exam-topic-tags">
          ${hotTopics.slice(0, 24).map(t =>
            `<span class="exam-topic-tag ${t.level === 'P0' ? 'is-p0' : ''}">${t.name}</span>`
          ).join('')}
        </div>
      </div>
      ${subjectId === 'politics' ? renderOnepagerPanel() : ''}
      ${renderQuizPanel(subjectId, {
        startTitle: `共 ${total} 道题`,
        startHint: '按章节或知识点筛选后作答',
        startIcon: subjectId === 'politics' ? '政' : '📐',
      })}
    </div>
  `;
}

export function drillView() {
  return `
    <section id="drillScreen" class="app-screen exam-screen drill-screen" aria-label="专项练习">
      <header class="study-topbar">
        <button id="drillBackBtn" class="study-icon-btn" type="button" aria-label="返回题库">←</button>
        <div>
          <h1>专项练习</h1>
          <p>全部 ${BANK_TOTAL} 题 · 按章节与知识点组卷</p>
        </div>
        <button id="drillTopicBtn" class="study-icon-btn" type="button" aria-label="按知识点组卷">☰</button>
      </header>
      <main class="study-main">
        <div class="exam-subject-tabs" role="tablist">
          ${renderSubjectTabs('math')}
        </div>
        <div id="drillSubjectContent" class="exam-subject-content">
          ${renderSubjectPanel('math', false)}
          ${renderSubjectPanel('politics', true)}
          ${renderSubjectPanel('english', true)}
        </div>
      </main>
    </section>
  `;
}
