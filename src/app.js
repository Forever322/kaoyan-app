// 考研择校助手 - 主应用逻辑

import { matchUniversities, sortResults, evaluateMatch } from './matcher.js';
import { initStorage, saveLastSearch, getLastSearch, exportAllData, getFavorites, toggleFavorite, getBrowseHistory, clearBrowseHistory, getTargetScore, saveTargetScore } from './storage.js';
import { UNIVERSITIES, findUniversity } from './data/universities.js';
import { getAdmissionScores } from './data/admission-scores.js';
import { getCategories, hasSubMajors, getMajorsForCategory } from './data/national-lines.js';
import { escapeHtml, debounce } from './utils.js';
import { renderResults, renderMoreResults, renderNationalLine } from './render.js';
import {
  openEditModal as showModal,
  closeEditModal as hideModal,
  switchModalTab,
  renderUniEditList,
  handleAddUniversity,
  handleImport,
  handleDeleteUniversity,
} from './modal.js';
import { openDetailPage as showDetail, closeDetailPage as hideDetail } from './detail.js';
import { checkAndSeed } from './seed.js';
import {
  AgentApiError,
  applyAgentProposal,
  createAgentConversation,
  createAgentProposal,
  getAgentContext,
  getAgentConversation,
  listAgentConversations,
  listAgentProposals,
  sendAgentConversationMessage,
} from './agent-api.js';
import {
  getAuthenticatedUser,
  login,
  logout,
  register,
  restoreAuthSession,
} from './auth-api.js';
import {
  StudyApiError,
  createStudySession,
  getStudySummary,
  getUserPlans,
  updateUserPlan,
} from './study-api.js';
import {
  FavoriteApiError,
  addFavoriteByName,
  listFavoriteUniversities,
  removeFavoriteById,
} from './favorites-api.js';
import { QUESTION_BANK, RECENT_EXAM_YEARS, PAPER_SUBJECTS, getPaper, getPaperMeta, isObjective } from './data/exam-papers.js';
import {
  canSubmitSelection,
  formatSelection,
  isAnswerCorrect,
  isMultipleChoice,
  normalizeSelection,
} from './data/quiz-grade.js';
import { ONEPAGER_POINTS } from './data/politics-onepager.js';

function bootstrapApp() {
  initStudyTheme();
  // 匹配与详情直接读取静态数据；先完成可交互页面，IndexedDB 在后台做本地离线备份。
  initStorage();
  initUI();
  capturePrepTaskTemplate();
  updatePrepTaskMetrics();
  bindEvents();
  restoreLastSearch();
  normalizeSearchState();
  initHistoryNav();
  updateHomeDashboard();
  renderMyPage();
  renderPrepStudyData();
  renderPrepPlanMeta();
  renderAgentStudyOverview();

  initializeLocalDatabase();
  restoreAuthenticatedExperience();

  // 后台检查更新（不阻塞启动）
  checkForUpdate();
}

const STUDY_THEME_KEY = 'study_theme';
function getMyAuthProfile() {
  return getAuthenticatedUser();
}

function resetCloudFavoritesState() {
  cloudFavoritesState = { userId: null, records: [], loaded: false, loading: false, error: null };
  favoriteMutations.clear();
}

function cloudFavoritesForCurrentUser() {
  const user = getMyAuthProfile();
  if (!user || cloudFavoritesState.userId !== user.id) return null;
  return cloudFavoritesState;
}

function favoriteRecordsForView() {
  const user = getMyAuthProfile();
  const cloud = cloudFavoritesForCurrentUser();
  if (user) return cloud?.records || [];
  return getFavorites().map((universityName) => {
    const university = findUniversity(universityName);
    return {
      universityName,
      universityId: null,
      province: university?.province || '',
      city: university?.city || '',
      zone: university?.zone || '',
      level: university?.level || '',
      type: university?.type || '',
    };
  });
}

function favoriteNamesForCurrentView() {
  return favoriteRecordsForView().map((item) => item.universityName);
}

function updateDetailFavoriteButton(universityName, isFavorite) {
  const detailName = document.getElementById('detailName')?.textContent?.trim();
  if (detailName !== universityName) return;
  const button = document.getElementById('detailFavBtn');
  if (!button) return;
  button.textContent = isFavorite ? '★' : '☆';
  button.classList.toggle('is-faved', isFavorite);
}

async function refreshCloudFavorites({ render = true } = {}) {
  const user = getMyAuthProfile();
  if (!user) {
    resetCloudFavoritesState();
    if (render) renderMyPage();
    return [];
  }
  const userId = user.id;
  cloudFavoritesState = {
    userId,
    records: cloudFavoritesState.userId === userId ? cloudFavoritesState.records : [],
    loaded: false,
    loading: true,
    error: null,
  };
  if (render) renderMyPage();
  try {
    const records = await listFavoriteUniversities();
    if (getMyAuthProfile()?.id !== userId) return [];
    cloudFavoritesState = { userId, records, loaded: true, loading: false, error: null };
    if (render) renderMyPage();
    return records;
  } catch (error) {
    if (getMyAuthProfile()?.id !== userId) return [];
    cloudFavoritesState = { userId, records: [], loaded: false, loading: false, error };
    if (render) renderMyPage();
    return [];
  }
}

async function toggleUniversityFavorite(universityName) {
  const name = String(universityName || '').trim();
  if (!name || favoriteMutations.has(name)) return false;
  const user = getMyAuthProfile();

  // 未登录时维持原有离线收藏体验；登录后只以当前账号的云端数据为准。
  if (!user) {
    const isFavorite = toggleFavorite(name);
    updateDetailFavoriteButton(name, isFavorite);
    renderMyPage();
    return isFavorite;
  }

  if (cloudFavoritesState.userId !== user.id || !cloudFavoritesState.loaded) {
    await refreshCloudFavorites({ render: false });
    if (cloudFavoritesState.userId !== user.id || !cloudFavoritesState.loaded) {
      alert('收藏数据暂时无法同步，请检查网络后重试。');
      return false;
    }
  }

  favoriteMutations.add(name);
  try {
    const current = cloudFavoritesState.records.find((item) => item.universityName === name);
    let isFavorite;
    if (current) {
      await removeFavoriteById(current.universityId);
      cloudFavoritesState = {
        ...cloudFavoritesState,
        records: cloudFavoritesState.records.filter((item) => item.universityName !== name),
      };
      isFavorite = false;
    } else {
      const favorite = await addFavoriteByName(name);
      cloudFavoritesState = {
        ...cloudFavoritesState,
        records: [...cloudFavoritesState.records, favorite],
      };
      isFavorite = true;
    }
    updateDetailFavoriteButton(name, isFavorite);
    renderMyPage();
    return isFavorite;
  } catch (error) {
    const message = error instanceof FavoriteApiError
      ? error.message
      : '收藏同步失败，请稍后重试。';
    alert(message);
    return false;
  } finally {
    favoriteMutations.delete(name);
  }
}

function initStudyTheme() {
  const theme = localStorage.getItem(STUDY_THEME_KEY) || 'day';
  document.body.dataset.studyTheme = theme;
  const button = document.getElementById('themeToggleBtn');
  if (button) button.textContent = theme === 'day' ? '☾ 夜间' : '☀ 白天';
}

function toggleStudyTheme() {
  const next = document.body.dataset.studyTheme === 'day' ? 'night' : 'day';
  document.body.dataset.studyTheme = next;
  localStorage.setItem(STUDY_THEME_KEY, next);
  const button = document.getElementById('themeToggleBtn');
  if (button) button.textContent = next === 'day' ? '☾ 夜间' : '☀ 白天';
}

function planText(plan, keys) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return '';
  for (const key of keys) {
    const value = plan[key];
    if (value !== undefined && value !== null && String(value).trim()) return String(value).trim();
  }
  return '';
}

function renderPrepPlanMeta() {
  const user = getMyAuthProfile();
  const plan = studyPlanState.plan;
  const configuredYear = Number(planText(admissionPlanState.plan, ['examYear', 'targetYear', '考试年份', '目标考试年份']));
  const now = new Date();
  let examYear = Number.isInteger(configuredYear) && configuredYear >= now.getFullYear() ? configuredYear : now.getFullYear() + 1;
  let examDate = new Date(examYear - 1, 11, 25);
  if (examDate.getTime() < now.getTime() && !configuredYear) {
    examYear += 1;
    examDate = new Date(examYear - 1, 11, 25);
  }
  const days = Math.max(0, Math.ceil((examDate.getTime() - now.getTime()) / 86_400_000));
  setText('prepExamYear', String(examYear));
  setText('prepDaysLeft', String(days));
  setText('prepStage', planText(plan, ['stage', 'phase', 'currentPhase', '阶段']) || (user ? '待确认计划' : '本机示例'));
  setText('prepNextMilestone', planText(plan, ['nextMilestone', 'milestone', 'nextNode', '近期节点']) || (user ? '创建或应用计划后同步节点' : '登录后根据计划同步节点'));
}

async function initializeLocalDatabase() {
  try {
    const stats = await checkAndSeed();
    console.log('[App] DB ready:', stats);
  } catch (e) {
    console.warn('[App] DB init failed, using in-memory data:', e);
  }
}

// ==================== 全局状态 ====================
let currentDegree = 'xueshuo';
let currentZone = 'A';
let currentProvince = 'all';
let currentStudyMode = 'all';
let currentResults = [];
let _activeScreen = 'home';
let _detailReturnScreen = 'home';
let _filterCloseTimer;
let _footerOverlayIndex = null;
let activeAgentProposal = null;
let activeAgentConversationId = null;
let activeAgentConversationUserId = null;
let activeAgentProposalType = 'study';
let activeAgentQuestions = { study: '', admission: '' };
// The backend keeps this as a small allow-list.  Keeping the type explicit in
// the UI means a newly opened chat always receives the reviewed coach policy,
// while earlier study-assistant conversations remain intact in the database.
const KAOYAN_COACH_AGENT_TYPE = 'kaoyan-coach';
let studyPlanState = { plan: {}, revision: 0, updatedAt: null };
let admissionPlanState = { plan: {}, revision: 0, updatedAt: null };
let studyTimerStartedAt = null;
let studySummaryState = { today: null, week: null };
let agentChatLoading = false;

// AI 悬浮窗状态
let _aiFloatOpen = false;
let _aiFloatDock = localStorage.getItem('ai_dock_side') || 'right';
let _aiFloatView = 'chat';
let _aiFloatCloseTimer = null;
let studyPlanSaving = false;
let admissionPlanSaving = false;
let authenticatedDataLoadVersion = 0;
let authenticatedUserId = null;
let _lastProfileNavigationAt = 0;
let offlinePrepTaskMarkup = '';
let cloudFavoritesState = { userId: null, records: [], loaded: false, loading: false, error: null };
const favoriteMutations = new Set();

const fallbackStudyProposal = {
  id: null,
  proposalType: 'study',
  status: 'empty',
  summary: '还没有待确认的云端计划。',
  rationale: '先和 AI 顾问聊聊，再主动生成一份可确认、可同步的计划。',
  changes: [{ operation: 'replace_study_plan', data: { items: [] } }],
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrapApp, { once: true });
} else {
  bootstrapApp();
}

// ==================== 导航封装 ====================
function setFooterPillPosition(position) {
  document.querySelector('.app-footer')?.style.setProperty('--nav-index', position);
}

function setFooterActiveIndex(index) {
  const buttons = [...document.querySelectorAll('.footer-nav-btn')];
  const safeIndex = Math.max(0, Math.min(buttons.length - 1, index));
  const previousIndex = buttons.findIndex((button) => button.classList.contains('active'));
  buttons.forEach((button, buttonIndex) => button.classList.toggle('active', buttonIndex === safeIndex));
  setFooterPillPosition(safeIndex);
  if (previousIndex !== safeIndex) {
    const footer = document.querySelector('.app-footer');
    footer?.classList.remove('is-sliding');
    void footer?.offsetWidth;
    footer?.classList.add('is-sliding');
    window.setTimeout(() => footer?.classList.remove('is-sliding'), 430);
  }
}

function formatDuration(seconds) {
  const totalSeconds = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  if (hours && minutes) return `${hours}h ${minutes}m`;
  if (hours) return `${hours}h`;
  return `${minutes}m`;
}

function setText(id, value) {
  const element = document.getElementById(id);
  if (element) element.textContent = value;
}

function normalizedStudyItems(plan) {
  const items = Array.isArray(plan?.items) ? plan.items : [];
  return items.map((item, index) => ({
    id: String(item?.id || item?.taskId || index),
    subject: String(item?.subject || '学习'),
    title: String(item?.title || item?.task || item?.name || '专项复习'),
    duration: String(item?.duration || item?.hours || item?.note || '按计划完成'),
    note: String(item?.note || item?.description || ''),
    completed: item?.completed === true || item?.status === 'completed',
  }));
}

function normalizedAdmissionPlan(plan) {
  const source = plan && typeof plan === 'object' && !Array.isArray(plan) ? plan : {};
  const read = (...keys) => {
    for (const key of keys) {
      const value = source[key];
      if (value !== undefined && value !== null && String(value).trim()) return String(value).trim();
    }
    return '';
  };
  const scoreRaw = read('targetScore', 'target_score', 'score', 'expectedScore', '目标分数', '分数');
  const numericScore = Number(scoreRaw);
  return {
    university: read('university', 'school', 'targetUniversity', 'targetSchool', 'universityName', '院校', '学校', '目标院校', '院校名称'),
    major: read('major', 'targetMajor', 'majorName', '专业', '目标专业', '专业名称'),
    majorCode: read('majorCode', 'major_code', 'code', '专业代码'),
    degree: read('degree', 'degreeType', 'targetDegree', '学位类型', '学硕专硕'),
    category: read('category', 'discipline', 'subjectCategory', 'targetCategory', '学科门类'),
    score: Number.isFinite(numericScore) && numericScore > 0 ? String(Math.round(numericScore)) : scoreRaw,
  };
}

function visibleStudyPlan() {
  const list = document.getElementById('prepTaskList');
  if (!list) return { items: [] };
  return {
    ...(studyPlanState?.plan && typeof studyPlanState.plan === 'object' ? studyPlanState.plan : {}),
    items: [...list.querySelectorAll('.prep-task')].map((task, index) => ({
      id: task.dataset.planItemId || task.dataset.taskId || String(index),
      subject: task.querySelector('small')?.textContent?.trim() || '学习',
      title: task.querySelector('strong')?.textContent?.trim() || '专项复习',
      duration: task.querySelector('em')?.textContent?.trim() || '',
      completed: task.classList.contains('is-complete'),
    })),
  };
}

function updatePrepTaskMetrics() {
  const tasks = [...document.querySelectorAll('#prepTaskList .prep-task')];
  if (!tasks.length) return;
  const completed = tasks.filter((task) => task.classList.contains('is-complete')).length;
  const total = tasks.length;
  const rate = Math.round((completed / total) * 100);
  setText('prepTaskProgress', `${completed} / ${total} 项`);
  setText('prepCompletionRate', `${rate}%`);
  setText('prepWeekProgress', `${completed} / ${total}`);
  tasks.forEach((task) => {
    const check = task.querySelector('.prep-task-check');
    if (check) check.textContent = task.classList.contains('is-complete') ? '✓' : '';
  });
}

function capturePrepTaskTemplate() {
  const list = document.getElementById('prepTaskList');
  if (list && !offlinePrepTaskMarkup) offlinePrepTaskMarkup = list.innerHTML;
}

function renderOfflinePrepTasks() {
  const list = document.getElementById('prepTaskList');
  if (list && offlinePrepTaskMarkup) list.innerHTML = offlinePrepTaskMarkup;
  updatePrepTaskMetrics();
}

function renderStudyPlan(plan) {
  const items = normalizedStudyItems(plan);
  const list = document.getElementById('prepTaskList');
  if (!items.length) {
    if (getMyAuthProfile() && list) {
      list.innerHTML = '<div class="prep-plan-empty"><strong>还没有云端学习计划</strong><small>可以先和 AI 学习顾问聊聊，再确认并应用一份计划。</small><button type="button" data-open-agent-chat>生成学习计划</button></div>';
      setText('prepTaskProgress', '0 / 0 项');
      setText('prepCompletionRate', '—');
      setText('prepWeekProgress', '0 / 0');
      return;
    }
    updatePrepTaskMetrics();
    return;
  }
  if (!list) return;
  list.innerHTML = items.map((item) => `
    <button class="prep-task${item.completed ? ' is-complete' : ''}" type="button" data-plan-item-id="${escapeHtml(item.id)}">
      <span class="prep-task-check">${item.completed ? '✓' : ''}</span>
      <span><small>${escapeHtml(item.subject)}</small><strong>${escapeHtml(item.title)}</strong></span>
      <em>${escapeHtml(item.duration)}</em>
    </button>
  `).join('');
  updatePrepTaskMetrics();
}

function renderMyStudyData() {
  const user = getMyAuthProfile();
  const week = studySummaryState.week;
  const today = studySummaryState.today;
  const subjectList = document.getElementById('mySubjectList');
  if (!user) {
    setText('myWeekStudyTime', '—');
    setText('myWeekDailyAverage', '登录后同步');
    setText('myWeekSessionCount', '—');
    setText('myPlanSyncStatus', '未同步');
    setText('myTodayStudyTime', '—');
    setText('myDataSourceTitle', '云端数据待连接');
    setText('myDataSourceText', '登录后，学习记录、计划与 AI 建议会同步到你的账号。');
    if (subjectList) subjectList.innerHTML = '<p><span>登录后</span><i><b style="width:0%"></b></i><em>—</em></p>';
    return;
  }

  const weekSeconds = Number(week?.durationS || 0);
  const todaySeconds = Number(today?.durationS || 0);
  const dayAverage = weekSeconds ? formatDuration(Math.round(weekSeconds / 7)) : '0m';
  setText('myWeekStudyTime', formatDuration(weekSeconds));
  setText('myWeekDailyAverage', `日均 ${dayAverage}`);
  setText('myWeekSessionCount', `${Number(week?.sessionCount || 0)} 条`);
  setText('myPlanSyncStatus', studyPlanState?.updatedAt ? '已同步' : '待设置');
  setText('myTodayStudyTime', formatDuration(todaySeconds));
  setText('myDataSourceTitle', '云端同步已开启');
  setText('myDataSourceText', '学习记录、计划与 AI 建议均会保存到当前账号。');

  if (!subjectList) return;
  const subjects = Array.isArray(week?.bySubject) ? week.bySubject : [];
  const max = Math.max(1, ...subjects.map((item) => Number(item.durationS || 0)));
  subjectList.innerHTML = subjects.length
    ? subjects.slice(0, 4).map((item) => {
      const width = Math.max(6, Math.round((Number(item.durationS || 0) / max) * 100));
      return `<p><span>${escapeHtml(item.subject)}</span><i><b style="width:${width}%"></b></i><em>${formatDuration(item.durationS)}</em></p>`;
    }).join('')
    : '<p><span>尚无记录</span><i><b style="width:0%"></b></i><em>0m</em></p>';
}

function renderPrepStudyData() {
  const user = getMyAuthProfile();
  const todaySeconds = Number(studySummaryState.today?.durationS || 0);
  if (!user) {
    setText('prepStudyTime', '登录后同步 / 8h');
    return;
  }
  setText('prepStudyTime', `${formatDuration(todaySeconds)} / 8h`);
}

function renderAgentStudyOverview() {
  const user = getMyAuthProfile();
  const week = studySummaryState.week;
  const weekSeconds = Number(week?.durationS || 0);
  const sessions = Number(week?.sessionCount || 0);
  const topSubject = week?.bySubject?.[0]?.subject || '暂无';
  const hasStudyData = weekSeconds > 0 || sessions > 0;
  setText('agentStatus', user ? (hasStudyData ? '✦ 已同步' : '✦ 待记录') : '✦ 待登录');

  setText('agentWeekHeadline', user
    ? (hasStudyData ? '已根据你的真实学习记录生成概览' : '先记录一次学习，再生成个性化建议')
    : '登录后生成个性化建议');
  setText('agentWeekRange', user ? '最近 7 天' : '等待登录');
  setText('agentWeekStudyTime', user ? formatDuration(weekSeconds) : '—');
  setText('agentWeekStudyMeta', user ? '近 7 天累计' : '登录后同步');
  setText('agentWeekSessionCount', user ? String(sessions) : '—');
  setText('agentWeekSessionMeta', user ? '条学习记录' : '等待同步');
  setText('agentWeekPriority', user ? topSubject : '—');
  setText('agentWeekPriorityMeta', user ? (hasStudyData ? '投入时长最高' : '暂无学习数据') : '暂无数据');
}

async function refreshAuthenticatedData() {
  const loadVersion = ++authenticatedDataLoadVersion;
  const user = getMyAuthProfile();
  if (!user) {
    resetAuthenticatedUiState();
    renderOfflinePrepTasks();
    renderMyStudyData();
    renderPrepStudyData();
    renderPrepPlanMeta();
    renderAgentStudyOverview();
    renderMyPage();
    return;
  }
  const requestUserId = user.id;
  const [todayResult, weekResult, planResult] = await Promise.allSettled([
    getStudySummary(1),
    getStudySummary(7),
    getUserPlans(),
  ]);
  // 登录切换或退出期间返回的旧请求不能覆盖新账号的界面。
  if (loadVersion !== authenticatedDataLoadVersion || getMyAuthProfile()?.id !== requestUserId) return;
  if (todayResult.status === 'fulfilled') studySummaryState.today = todayResult.value;
  if (weekResult.status === 'fulfilled') studySummaryState.week = weekResult.value;
  if (planResult.status === 'fulfilled') {
    const plans = planResult.value?.plans || {};
    const studyState = plans.study;
    const admissionState = plans.admission;
    if (studyState) {
      studyPlanState = studyState;
      renderStudyPlan(studyState.plan);
    }
    if (admissionState) admissionPlanState = admissionState;
  }
  await refreshCloudFavorites({ render: false });
  if (loadVersion !== authenticatedDataLoadVersion || getMyAuthProfile()?.id !== requestUserId) return;
  renderMyStudyData();
  renderPrepStudyData();
  renderPrepPlanMeta();
  renderAgentStudyOverview();
  renderMyPage();
}

function resetAuthenticatedUiState() {
  studySummaryState = { today: null, week: null };
  studyPlanState = { plan: {}, revision: 0, updatedAt: null };
  admissionPlanState = { plan: {}, revision: 0, updatedAt: null };
  activeAgentConversationId = null;
  activeAgentConversationUserId = null;
  activeAgentProposal = null;
  activeAgentQuestions = { study: '', admission: '' };
  studyTimerStartedAt = null;
  agentChatLoading = false;
  resetCloudFavoritesState();
}

async function restoreAuthenticatedExperience() {
  try {
    const session = await restoreAuthSession();
    if (session) {
      localStorage.removeItem('my_auth_profile');
      await refreshAuthenticatedData();
    }
  } catch (error) {
    // 网络短暂不可用时保留本地登录态；界面会在下次请求时重新验证。
    console.warn('[Auth] 恢复登录态失败：', error);
  }
  renderMyPage();
}

async function persistVisibleStudyPlan() {
  if (!getMyAuthProfile() || studyPlanSaving) return;
  studyPlanSaving = true;
  const nextPlan = visibleStudyPlan();
  try {
    const response = await updateUserPlan('study', nextPlan, studyPlanState.revision);
    studyPlanState = {
      plan: response?.plan || nextPlan,
      revision: Number(response?.revision ?? studyPlanState.revision),
      updatedAt: response?.updatedAt || studyPlanState.updatedAt,
    };
    renderMyStudyData();
  } catch (error) {
    if (error instanceof StudyApiError && error.status === 409) {
      await refreshAuthenticatedData();
      alert('你的计划已在其他设备更新，页面已刷新为最新版本。');
    } else {
      alert(error instanceof Error ? `计划同步失败：${error.message}` : '计划同步失败，请稍后重试。');
    }
  } finally {
    studyPlanSaving = false;
  }
}

async function handlePrepTaskClick(event) {
  if (event.target.closest('[data-open-agent-chat]')) {
    openAgentChat();
    return;
  }
  const task = event.target.closest('.prep-task');
  if (!task || studyPlanSaving) return;
  task.classList.toggle('is-complete');
  updatePrepTaskMetrics();
  if (getMyAuthProfile()) await persistVisibleStudyPlan();
}

function showAuthError(message) {
  const element = document.getElementById('myAuthError');
  if (!element) return;
  const text = String(message || '').trim();
  element.hidden = !text;
  element.textContent = text;
}

function setAuthFormMode(mode) {
  const form = document.getElementById('myAuthForm');
  if (!form) return;
  const isLogin = mode === 'login';
  form.dataset.mode = isLogin ? 'login' : 'register';
  const emailRow = document.getElementById('myAuthEmailRow');
  const password = document.getElementById('myAuthPasswordInput');
  const submit = document.getElementById('myAuthSubmitBtn');
  const switchButton = document.getElementById('myAuthSwitchBtn');
  const status = document.getElementById('myAuthStatus');
  if (emailRow) emailRow.hidden = isLogin;
  if (password) password.autocomplete = isLogin ? 'current-password' : 'new-password';
  if (submit) submit.textContent = isLogin ? '登录' : '注册并登录';
  if (switchButton) switchButton.textContent = isLogin ? '没有账号，去注册' : '已有账号，去登录';
  if (status) status.textContent = isLogin
    ? '输入已注册的昵称和密码，即可继续同步。'
    : '注册后将创建一个可跨设备同步的备考账号。';
  showAuthError('');
}

async function toggleStudyTimer() {
  if (!getMyAuthProfile()) {
    alert('登录后即可把学习时长同步到云端。');
    openMyScreen();
    return;
  }
  const buttons = ['startStudyBtn', 'openTimerBtn'].map((id) => document.getElementById(id)).filter(Boolean);
  if (!studyTimerStartedAt) {
    studyTimerStartedAt = Date.now();
    setText('prepStudyTime', '正在计时');
    buttons.forEach((button) => {
      button.classList.add('is-running');
      button.textContent = 'Ⅱ 正在专注';
    });
    return;
  }

  const startedAt = studyTimerStartedAt;
  const endedAt = Date.now();
  const durationS = Math.max(0, Math.floor((endedAt - startedAt) / 1000));
  studyTimerStartedAt = null;
  const activeTask = document.querySelector('#prepTaskList .prep-task:not(.is-complete)') || document.querySelector('#prepTaskList .prep-task');
  const subject = activeTask?.querySelector('small')?.textContent?.trim() || '自习';
  const content = activeTask?.querySelector('strong')?.textContent?.trim() || '专注学习';
  buttons.forEach((button) => {
    button.disabled = true;
    button.textContent = '正在同步…';
  });
  try {
    await createStudySession({
      subject,
      content,
      startedAt: new Date(startedAt).toISOString(),
      endedAt: new Date(endedAt).toISOString(),
      durationS,
    });
    await refreshAuthenticatedData();
    buttons.forEach((button) => { button.textContent = `✓ 已记录 ${formatDuration(durationS)}`; });
  } catch (error) {
    buttons.forEach((button) => { button.textContent = '▷ 开始学习'; });
    renderPrepStudyData();
    alert(error instanceof Error ? `学习记录同步失败：${error.message}` : '学习记录同步失败，请稍后重试。');
  } finally {
    buttons.forEach((button) => {
      button.disabled = false;
      button.classList.remove('is-running');
    });
  }
}

function updateFooterNav(screen) {
  let activeNav = 'openFilterNavBtn';
  if (screen === 'home') activeNav = 'homeNavBtn';
  if (screen === 'prep' || _aiFloatOpen) activeNav = 'prepNavBtn';
  if (screen === 'practice' || screen === 'word' || screen === 'exam' || screen === 'drill') activeNav = 'practiceNavBtn';
  if (screen === 'my') activeNav = 'profileNavBtn';
  const buttons = [...document.querySelectorAll('.footer-nav-btn')];
  const activeIndex = Math.max(0, buttons.findIndex((button) => button.id === activeNav));
  setFooterActiveIndex(activeIndex);
}

function restoreFooterNavAfterOverlay() {
  if (_footerOverlayIndex === null) return;
  _footerOverlayIndex = null;
  updateFooterNav(_activeScreen);
}

function initializeFooterSlider() {
  const footer = document.querySelector('.app-footer');
  const buttons = [...document.querySelectorAll('.footer-nav-btn')];
  if (!footer || buttons.length === 0) return;
  let drag = null;
  let suppressNextNativeClick = false;

  const getPosition = (clientX) => {
    const rect = footer.getBoundingClientRect();
    const inset = 6;
    const slotWidth = (rect.width - inset * 2) / buttons.length;
    return Math.max(0, Math.min(buttons.length - 1, (clientX - rect.left - inset - slotWidth / 2) / slotWidth));
  };

  // 普通点按继续走各按钮原生 click；只有明确横向拖动才手动切换。
  footer.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    drag = { pointerId: event.pointerId, startX: event.clientX, moved: false };
  });

  footer.addEventListener('pointermove', (event) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (!drag.moved && Math.abs(event.clientX - drag.startX) < 10) return;
    drag.moved = true;
    footer.classList.add('is-dragging');
    setFooterPillPosition(getPosition(event.clientX));
    if (event.cancelable) event.preventDefault();
  }, { passive: false });

  footer.addEventListener('pointerup', (event) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const completed = drag;
    drag = null;
    footer.classList.remove('is-dragging');
    if (!completed.moved) return;
    // 阻止 Android 在页面已切换后，把同一次手势补发成点击新页面内容。
    if (event.cancelable) event.preventDefault();

    const button = buttons[Math.round(getPosition(event.clientX))];
    if (!button) return;
    setFooterActiveIndex(buttons.indexOf(button));
    // 不使用 pointer capture；此处只处理真正的拖动，并拦截它随后补发的一次 click。
    button.click();
    suppressNextNativeClick = true;
    window.setTimeout(() => { suppressNextNativeClick = false; }, 400);
  });

  footer.addEventListener('pointercancel', () => {
    drag = null;
    footer.classList.remove('is-dragging');
    updateFooterNav(_activeScreen);
  });

  // 兼容部分 Android WebView：补发的 click 可能已不在 footer 内，而是落到
  // 新页面刚渲染的首张院校卡片，因此必须在 document 捕获阶段拦截。
  document.addEventListener('click', (event) => {
    if (!suppressNextNativeClick) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    suppressNextNativeClick = false;
  }, true);

  footer.addEventListener('click', (event) => {
    const button = event.target.closest('.footer-nav-btn');
    const index = buttons.indexOf(button);
    if (index >= 0) setFooterActiveIndex(index);
  });
}

// 屏幕层级：home 为基础层，results / fail 为下钻层，用于推导过渡方向。
const SCREEN_TRANSITION_MS = 180;

const ENTER_CLASSES = ['screen-entering', 'screen-enter-forward', 'screen-enter-backward', 'screen-enter-cross'];
const EXIT_CLASSES = ['screen-exiting', 'screen-exit-forward', 'screen-exit-backward', 'screen-exit-cross'];

function showScreen(target, direction = 'cross') {
  target.classList.remove(...ENTER_CLASSES, ...EXIT_CLASSES);
  void target.offsetWidth; // 强制重排，确保动画可重复触发
  target.classList.add('is-active', 'screen-entering', `screen-enter-${direction}`);
  const cleanup = () => target.classList.remove('screen-entering', `screen-enter-${direction}`);
  target.addEventListener('animationend', (event) => {
    // 只响应屏幕自身的动画，避免子元素动画冒泡误清状态。
    if (event.target === target && event.animationName.startsWith('screenEnter')) cleanup();
  });
  window.setTimeout(cleanup, SCREEN_TRANSITION_MS + 150);
}

function setActiveScreen(screen) {
  const target = document.getElementById(`${screen}Screen`);
  const current = document.querySelector('.app-screen.is-active:not(.screen-exiting)');
  if (!target) return;

  // 任何情况下都只能保留一个活动主页面。旧版本动画被中断时可能遗留多个
  // is-active，导致后插入的“我的”页面盖住后续目标页面。
  document.querySelectorAll('.app-screen').forEach((page) => {
    if (page === target) return;
    page.classList.remove('is-active', ...ENTER_CLASSES, ...EXIT_CLASSES);
  });

  if (current && current !== target) {
    // 移动端 WebView 中“双页面同时滑动 + 毛玻璃”会显著掉帧。
    // 旧页立即卸载，只对新页做短暂轻量淡入。
    current.classList.remove('is-active', ...ENTER_CLASSES, ...EXIT_CLASSES);
    showScreen(target, 'cross');
    document.body.classList.add('is-screen-transitioning');
    window.setTimeout(() => document.body.classList.remove('is-screen-transitioning'), 220);
  } else {
    target.classList.add('is-active');
  }
  _activeScreen = screen;
  updateFooterNav(screen);
  if (screen === 'practice') { renderPracticeProgress(); updateWrongAnalysis(); }
  if (screen === 'exam') { _quizScope = SCOPE_EXAM; renderPaperProgressBadges(); }
  if (screen === 'drill') { _quizScope = SCOPE_DRILL; }
  window.scrollTo(0, 0);
}

function navigateTo(screen, { push = true } = {}) {
  hideDetail();
  hideModal();
  closeFilterSheet();
  setActiveScreen(screen);
  if (push) history.pushState({ view: screen }, '');
}

function openMyScreen() {
  const now = performance.now();
  // Android WebView 常在 pointerup 后补发 click；只接受其中第一次，避免双重导航。
  if (now - _lastProfileNavigationAt < 420) return;
  _lastProfileNavigationAt = now;
  navigateTo('my');
  // 先完成导航。即使旧版本写入的本地数据异常，也不能阻断进入“我的”页。
  try {
    renderMyPage();
  } catch (error) {
    console.warn('[My] 数据渲染失败，已展示静态页面：', error);
  }
}

function openAiFloat(view = 'chat') {
  const fab = document.getElementById('agentFloatingFab');
  const panel = document.getElementById('agentFloatingPanel');
  const backdrop = document.getElementById('agentFloatingBackdrop');
  const bubble = document.getElementById('agentWelcomeBubble');
  if (!fab || !panel || !backdrop) return;

  hideDetail();
  hideModal();
  closeFilterSheet();

  _aiFloatOpen = true;
  _aiFloatView = view;

  const dockClass = `is-docked-${_aiFloatDock}`;
  fab.className = `agent-fab is-open ${dockClass}`;
  panel.className = `agent-floating-panel ${dockClass}`;

  const welcomed = localStorage.getItem('ai_float_welcomed');
  if (!welcomed && bubble) {
    bubble.className = `agent-welcome-bubble ${dockClass}`;
  } else if (bubble) {
    bubble.className = 'agent-welcome-bubble is-faded';
  }

  backdrop.classList.remove('hidden');
  panel.classList.remove('hidden', 'is-closing');

  switchAiFloatView(view);

  if (view === 'chat' && !welcomed) {
    const messages = document.getElementById('agentMessages');
    if (messages) {
      const firstMsg = messages.querySelector('.agent-message.is-assistant p');
      if (firstMsg) {
        firstMsg.textContent = '欢迎使用您的AI考研助手！我是你的考研复习规划教练，可以帮你：分析目标院校的报录数据、制定个性化备考计划、解答考研政策与流程疑问。随时点击气泡和我聊聊吧～';
      }
    }
    localStorage.setItem('ai_float_welcomed', '1');
  }
}

function closeAiFloat() {
  const fab = document.getElementById('agentFloatingFab');
  const panel = document.getElementById('agentFloatingPanel');
  const backdrop = document.getElementById('agentFloatingBackdrop');
  const bubble = document.getElementById('agentWelcomeBubble');
  if (!panel || panel.classList.contains('hidden')) return;

  _aiFloatOpen = false;

  panel.classList.add('is-closing');
  backdrop.classList.add('hidden');
  if (bubble) bubble.classList.add('is-faded');

  clearTimeout(_aiFloatCloseTimer);
  _aiFloatCloseTimer = setTimeout(() => {
    panel.classList.add('hidden');
    panel.classList.remove('is-closing');
    if (fab) {
      fab.className = `agent-fab is-idle is-docked-${_aiFloatDock}`;
    }
  }, 240);
}

function toggleAiFloat() {
  if (_aiFloatOpen) { closeAiFloat(); }
  else { openAiFloat('chat'); }
}

function switchAiDock() {
  _aiFloatDock = _aiFloatDock === 'right' ? 'left' : 'right';
  localStorage.setItem('ai_dock_side', _aiFloatDock);

  const fab = document.getElementById('agentFloatingFab');
  const panel = document.getElementById('agentFloatingPanel');
  const bubble = document.getElementById('agentWelcomeBubble');
  const dockClass = `is-docked-${_aiFloatDock}`;

  if (fab) fab.className = `agent-fab is-open ${dockClass}`;
  if (panel) panel.className = `agent-floating-panel ${dockClass}`;
  if (bubble && !bubble.classList.contains('is-faded')) {
    bubble.className = `agent-welcome-bubble ${dockClass}`;
  }
}

function switchAiFloatView(view) {
  _aiFloatView = view;
  const chatView = document.getElementById('agentChatView');
  const proposalView = document.getElementById('agentProposalView');
  if (!chatView || !proposalView) return;

  if (view === 'proposal') {
    chatView.classList.remove('is-active');
    proposalView.classList.add('is-active');
    renderAgentProposal();
  } else {
    proposalView.classList.remove('is-active');
    chatView.classList.add('is-active');
    renderAgentStudyOverview();
  }
}

function proposalItems(proposal) {
  const data = proposal?.changes?.[0]?.data || {};
  const items = Array.isArray(data.items) ? data.items : [];
  const icons = { 数学: '∑', 英语: 'A', 政治: '政', 专业课: '专' };
  if (items.length) {
    return items.slice(0, 4).map((item, index) => ({
      subject: item.subject || ['数学', '英语', '政治'][index] || '学习',
      title: item.title || item.task || item.name || '专项复习',
      hours: item.hours || item.duration || '—',
      note: item.note || item.description || '按计划完成',
      icon: icons[item.subject] || '✦',
    }));
  }

  // 报考方案没有固定 items 结构；以安全的键值预览展示模型已校验过的 JSON。
  return Object.entries(data).slice(0, 4).map(([key, value]) => ({
    subject: '方案',
    title: key,
    hours: '',
    note: typeof value === 'string' ? value : JSON.stringify(value),
    icon: '⌁',
  }));
}

function renderAgentProposal(proposal = activeAgentProposal || fallbackStudyProposal) {
  activeAgentProposal = proposal;
  const list = document.getElementById('agentPlanItems');
  if (!list) return;
  const proposalType = proposal.proposalType || activeAgentProposalType || 'study';
  const items = proposalItems(proposal);
  const isPending = proposal?.status === 'pending';
  const title = proposalType === 'admission' ? '报考方案建议' : '下周学习计划';
  const titleEl = document.getElementById('agentProposalTitle');
  const metaEl = document.getElementById('agentProposalMeta');
  const badgeEl = document.getElementById('agentProposalBadge');
  const rationaleEl = document.getElementById('agentProposalRationale');
  const applyButton = document.getElementById('agentApplyProposalBtn');
  if (titleEl) titleEl.textContent = title;
  if (metaEl) metaEl.textContent = proposal?.createdAt ? '已根据当前云端数据生成' : '生成后会先等待你的确认';
  if (badgeEl) badgeEl.textContent = isPending ? '待确认' : proposal?.status === 'applied' ? '已应用' : '待生成';
  if (rationaleEl) rationaleEl.textContent = proposal?.rationale || proposal?.summary || fallbackStudyProposal.rationale;
  if (applyButton) {
    applyButton.disabled = !isPending;
    applyButton.textContent = isPending ? '✓ 应用这份计划' : proposal?.status === 'applied' ? '✓ 已应用到云端' : '先在对话中生成计划';
  }
  list.innerHTML = items.length ? items.map((item) => `
    <article class="agent-plan-item"><i>${escapeHtml(item.icon)}</i><span><strong>${escapeHtml(item.subject)} · ${escapeHtml(item.title)}</strong><small>${escapeHtml(item.note)}</small></span><b>${escapeHtml(String(item.hours))}</b></article>
  `).join('') : '<p class="agent-plan-empty">暂无待确认的方案。先发起对话，再选择生成计划。</p>';
}

function coachIntakeQuestions(metadata) {
  const questions = metadata?.coach?.questions;
  if (!Array.isArray(questions)) return [];
  return questions
    .filter((question) => typeof question === 'string' && question.trim())
    .slice(0, 6)
    .map((question) => question.trim().slice(0, 120));
}

function appendAgentMessage(text, type = 'user', { canCreateProposal = false, questions = [] } = {}) {
  const list = document.getElementById('agentMessages');
  if (!list) return null;
  const article = document.createElement('article');
  article.className = `agent-message is-${type}`;
  const intakeList = type === 'assistant' && questions.length
    ? `<ol class="agent-intake-questions">${questions.map((question) => `<li>${escapeHtml(question)}</li>`).join('')}</ol>`
    : '';
  article.innerHTML = type === 'assistant'
    ? `<i>✦</i><div><p>${escapeHtml(text)}</p>${intakeList}${canCreateProposal ? '<button type="button" data-create-agent-proposal>生成待确认计划 ↗</button>' : ''}</div>`
    : `<p>${escapeHtml(text)}</p>`;
  list.append(article);
  article.scrollIntoView({ behavior: 'smooth', block: 'end' });
  return article;
}

function renderAgentConversation(messages = []) {
  const list = document.getElementById('agentMessages');
  if (!list) return;
  list.innerHTML = '';
  if (!messages.length) {
    appendAgentMessage('你好，我是你的考研复习规划教练。我会先结合云端学习、计划与收藏院校了解你的情况；信息不足时会用几个关键问题补齐，再给你可执行的方案。', 'assistant');
    return;
  }
  messages.forEach((message) => {
    appendAgentMessage(message.content || '', message.role === 'assistant' ? 'assistant' : 'user', {
      canCreateProposal: Boolean(message.metadata?.canCreateProposal),
      questions: coachIntakeQuestions(message.metadata),
    });
  });
}

function updateAgentContext(context) {
  const section = document.querySelector('.agent-context');
  if (!section) return;
  const totalSeconds = Number(context?.study30d?.duration_s || 0);
  const sessions = Number(context?.study30d?.session_count || 0);
  const topSubject = context?.study30d?.bySubject?.[0]?.subject || '暂未记录';
  const title = section.querySelector('b');
  const updated = section.querySelector('small');
  const chips = section.querySelectorAll('p span');
  if (title) title.textContent = '教练正在结合你的云端数据给建议';
  if (updated) updated.textContent = '刚刚同步';
  if (chips[0]) chips[0].textContent = `近 30 天 ${formatDuration(totalSeconds)}`;
  if (chips[1]) chips[1].textContent = `${sessions} 条学习记录`;
  if (chips[2]) chips[2].textContent = `${topSubject}投入最多`;
}

async function ensureAgentConversation() {
  const user = getMyAuthProfile();
  if (!user) throw new AgentApiError('请先登录后再使用 AI 学习顾问', 401);
  if (activeAgentConversationUserId !== user.id) {
    activeAgentConversationId = null;
    activeAgentConversationUserId = user.id;
  }
  if (activeAgentConversationId) {
    try {
      return await getAgentConversation(activeAgentConversationId);
    } catch (error) {
      // 会话可能已在其他设备删除。仅在 404 时重建，其他错误应由调用方显示。
      if (!(error instanceof AgentApiError) || error.status !== 404) throw error;
      activeAgentConversationId = null;
    }
  }
  const conversations = await listAgentConversations();
  const existing = (conversations?.data || []).find((item) => item.agentType === KAOYAN_COACH_AGENT_TYPE);
  if (existing?.id) {
    activeAgentConversationId = existing.id;
    activeAgentConversationUserId = user.id;
    return getAgentConversation(existing.id);
  }
  const created = await createAgentConversation({
    agentType: KAOYAN_COACH_AGENT_TYPE,
    title: '',
    context: { entry: 'prep', experience: 'kaoyan-coach' },
  });
  const createdId = created?.conversation?.id;
  if (!createdId) throw new AgentApiError('创建 AI 对话失败，请稍后重试', 502, created || null);
  activeAgentConversationId = createdId;
  activeAgentConversationUserId = user.id;
  return { conversation: created?.conversation, messages: [] };
}

function promptAgentLogin() {
  alert('登录后即可保存考研规划对话、同步学习数据并应用待确认计划。');
  openMyScreen();
  document.getElementById('myAuthForm')?.classList.remove('hidden');
  document.getElementById('myOpenAuthBtn').hidden = true;
  document.getElementById('myAuthNameInput')?.focus();
}

async function openAgentChat() {
  if (!getMyAuthProfile()) {
    promptAgentLogin();
    return;
  }
  openAiFloat('chat');
  setText('agentStatus', '✦ 同步中');
  const list = document.getElementById('agentMessages');
  if (list) list.innerHTML = '<article class="agent-message is-assistant"><i>✦</i><p>正在同步对话与学习数据…</p></article>';
  try {
    const [conversation, context] = await Promise.all([ensureAgentConversation(), getAgentContext()]);
    renderAgentConversation(conversation?.messages || []);
    updateAgentContext(context?.context);
    setText('agentStatus', '✦ 已同步');
  } catch (error) {
    setText('agentStatus', '✦ 未同步');
    const section = document.querySelector('.agent-context');
    if (section) {
      const title = section.querySelector('b');
      const updated = section.querySelector('small');
      if (title) title.textContent = '云端数据暂未同步';
      if (updated) updated.textContent = '请稍后重试';
      section.querySelectorAll('p span').forEach((chip) => { chip.textContent = '—'; });
    }
    renderAgentConversation([]);
    appendAgentMessage(`暂时无法同步对话：${error instanceof Error ? error.message : '请稍后重试'}`, 'assistant');
  }
}

async function askAgent(question, proposalType = activeAgentProposalType) {
  const text = String(question || '').trim();
  if (!text) return;
  if (!getMyAuthProfile()) {
    promptAgentLogin();
    return;
  }
  if (agentChatLoading) return;
  activeAgentProposalType = proposalType === 'admission' ? 'admission' : 'study';
  activeAgentQuestions[activeAgentProposalType] = text;
  agentChatLoading = true;
  appendAgentMessage(text, 'user');
  const input = document.getElementById('agentChatInput');
  if (input) input.value = '';
  const submit = document.querySelector('#agentChatForm button[type="submit"]');
  if (submit) submit.disabled = true;
  const pending = appendAgentMessage('正在结合你的学习、计划和收藏院校整理建议…', 'assistant');
  try {
    const conversation = await ensureAgentConversation();
    const conversationId = conversation?.conversation?.id || activeAgentConversationId;
    const response = await sendAgentConversationMessage(conversationId, text);
    pending?.remove();
    appendAgentMessage(response?.message?.content || '我暂时没有生成有效回复，请重试。', 'assistant', {
      canCreateProposal: response?.message?.metadata?.canCreateProposal === true,
      questions: coachIntakeQuestions(response?.message?.metadata),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'AI 服务暂时不可用，请稍后重试。';
    const textEl = pending?.querySelector('p');
    if (textEl) textEl.textContent = `未能生成回复：${message}`;
  } finally {
    agentChatLoading = false;
    if (submit) submit.disabled = false;
  }
}

async function generateAgentProposal(proposalType = activeAgentProposalType) {
  if (!getMyAuthProfile()) {
    promptAgentLogin();
    return;
  }
  const type = proposalType === 'admission' ? 'admission' : 'study';
  activeAgentProposalType = type;
  const question = activeAgentQuestions[type] || (type === 'admission'
    ? '请基于我的当前报考信息，给出一份可确认的择校方案。'
    : '请基于我的当前学习记录，生成一份下周可执行的学习计划。');
  activeAgentProposal = {
    ...fallbackStudyProposal,
    proposalType: type,
    status: 'generating',
    summary: '正在生成待确认的云端计划，请稍候…',
    rationale: '模型建议不会直接修改任何数据，生成后仍需由你确认。',
  };
  renderAgentProposal(activeAgentProposal);
  switchAiFloatView('proposal');
  if (!_aiFloatOpen) openAiFloat('proposal');
  try {
    const response = await createAgentProposal({
      proposalType: type,
      question,
      agentType: KAOYAN_COACH_AGENT_TYPE,
      context: { clientEntry: 'agent-chat' },
    });
    activeAgentProposal = response?.proposal || fallbackStudyProposal;
  } catch (error) {
    activeAgentProposal = {
      ...fallbackStudyProposal,
      proposalType: type,
      status: 'failed',
      summary: `计划生成失败：${error instanceof Error ? error.message : '请稍后重试'}`,
      rationale: '你的现有学习计划没有被修改。',
    };
  }
  renderAgentProposal(activeAgentProposal);
}

async function loadLatestAgentProposal() {
  if (!getMyAuthProfile()) return fallbackStudyProposal;
  const response = await listAgentProposals();
  const pending = (response?.data || []).find((proposal) => proposal.status === 'pending');
  activeAgentProposal = pending || fallbackStudyProposal;
  if (pending?.proposalType) activeAgentProposalType = pending.proposalType;
  return activeAgentProposal;
}

async function openAgentProposal() {
  if (!getMyAuthProfile()) {
    promptAgentLogin();
    return;
  }
  openAiFloat('proposal');
  try {
    renderAgentProposal(await loadLatestAgentProposal());
  } catch (error) {
    renderAgentProposal({
      ...fallbackStudyProposal,
      status: 'failed',
      summary: `暂时无法读取计划：${error instanceof Error ? error.message : '请稍后重试'}`,
    });
  }
}

function openDetailPage(result) {
  _detailReturnScreen = _activeScreen;
  showDetail(result, {
    degree: currentDegree,
    zone: currentZone,
    favoriteNames: favoriteNamesForCurrentView(),
  });
  history.pushState({ view: 'detail', returnScreen: _detailReturnScreen }, '');
}

function closeDetailPage() {
  if (history.state?.view === 'detail') {
    history.back();
    return;
  }
  hideDetail();
  navigateTo(_detailReturnScreen, { push: false });
}

function openEditModal({ footerIndex = null } = {}) {
  closeFilterSheet();
  _footerOverlayIndex = Number.isInteger(footerIndex) ? footerIndex : null;
  if (_footerOverlayIndex !== null) setFooterActiveIndex(_footerOverlayIndex);
  showModal();
  history.pushState({ view: 'modal', returnScreen: _activeScreen }, '');
}

function closeEditModal() {
  if (history.state?.view === 'modal') {
    history.back();
    return;
  }
  hideModal();
  restoreFooterNavAfterOverlay();
}

// ==================== UI 初始化 ====================
function initUI() {
  initCombobox('categorySelect', { placeholder: '🔍 选择学科门类...', emitChange: true });
  updateCategorySelect();
  initCombobox('majorSelect', { placeholder: '🔍 输入关键词筛选专业...', alwaysShowAll: true });
  updateMajorSelect();
  initSheetMajorCombobox();
  checkMajorVisibility();
  initProvinceSelect();
}

function initProvinceSelect() {
  const select = document.getElementById('provinceSelect');
  const provinces = [...new Set(UNIVERSITIES.map(u => u.province))].sort();
  provinces.forEach(p => {
    const opt = document.createElement('option');
    opt.value = p;
    opt.textContent = p;
    select.appendChild(opt);
  });
}

// ---------- 通用 combobox 初始化 ----------
function initCombobox(dropdownId, { placeholder, emitChange = false, alwaysShowAll = false } = {}) {
  const dropdown = document.getElementById(dropdownId);
  const trigger = dropdown.querySelector('.major-trigger');
  const panel = dropdown.querySelector('.major-panel');
  const triggerInput = trigger.querySelector('.major-trigger-input');
  dropdown._selectedValue = '';

  // 提供 .value getter/setter 以兼容旧 <select> API
  Object.defineProperty(dropdown, 'value', {
    get() { return this._selectedValue; },
    set(v) {
      this._selectedValue = v;
      panel.querySelectorAll('.listbox-item').forEach((item) => {
        item.setAttribute('aria-selected', item.dataset.value === v ? 'true' : 'false');
      });
      if (!dropdown.classList.contains('open')) {
        triggerInput.value = v || '';
        triggerInput.placeholder = v ? '' : placeholder;
      }
    },
    configurable: true,
  });

  function openDropdown() {
    dropdown.classList.add('open');
    trigger.setAttribute('aria-expanded', 'true');
    triggerInput.removeAttribute('readonly');
    triggerInput.value = '';
    triggerInput.placeholder = placeholder;
    triggerInput.focus();
    const selected = panel.querySelector('.listbox-item[aria-selected="true"]');
    if (selected) selected.scrollIntoView({ block: 'nearest' });
  }

  function closeDropdown() {
    dropdown.classList.remove('open');
    trigger.setAttribute('aria-expanded', 'false');
    triggerInput.setAttribute('readonly', '');
    triggerInput.value = dropdown._selectedValue || '';
    triggerInput.placeholder = dropdown._selectedValue ? '' : placeholder;
  }

  function selectAndClose(value) {
    dropdown.value = value;
    closeDropdown();
    if (emitChange) dropdown.dispatchEvent(new Event('change'));
  }

  // 触发器点击 → 切换下拉
  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    dropdown.classList.contains('open') ? closeDropdown() : openDropdown();
  });

  // 输入框搜索过滤
  triggerInput.addEventListener('input', () => {
    const q = triggerInput.value.toLowerCase().trim();
    panel.querySelectorAll('.listbox-item').forEach((item) => {
      const text = item.dataset.value.toLowerCase();
      const match = !q || text.includes(q) || (alwaysShowAll && item.dataset.value === '不限专业');
      item.style.display = match ? '' : 'none';
    });
  });

  // 聚焦时打开
  triggerInput.addEventListener('focus', () => {
    if (!dropdown.classList.contains('open')) openDropdown();
  });

  // 失焦关闭（延迟以允许面板点击）
  triggerInput.addEventListener('blur', () => {
    setTimeout(() => {
      if (!dropdown.contains(document.activeElement)) closeDropdown();
    }, 150);
  });

  // 输入框键盘操作
  triggerInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeDropdown();
      triggerInput.blur();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const items = [...panel.querySelectorAll('.listbox-item:not([style*="display: none"])')];
      if (items.length) items[0].focus();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const selected = panel.querySelector('.listbox-item[aria-selected="true"]');
      if (selected) selectAndClose(selected.dataset.value);
    }
  });

  // 面板鼠标选择
  panel.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const item = e.target.closest('.listbox-item');
    if (!item) return;
    selectAndClose(item.dataset.value);
  });

  // 面板键盘导航
  panel.addEventListener('keydown', (e) => {
    const items = [...panel.querySelectorAll('.listbox-item:not([style*="display: none"])')];
    const idx = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      (items[idx + 1] || items[0])?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      idx <= 0 ? triggerInput.focus() : items[idx - 1].focus();
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (idx >= 0) selectAndClose(items[idx].dataset.value);
    } else if (e.key === 'Escape') {
      closeDropdown();
      triggerInput.focus();
    }
  });

  // 点击外部关闭
  document.addEventListener('click', (e) => {
    if (!dropdown.contains(e.target)) closeDropdown();
  });
}

function updateCategorySelect() {
  const dropdown = document.getElementById('categorySelect');
  const panel = dropdown.querySelector('.major-panel');
  const categories = getCategories(currentDegree);
  const prevValue = dropdown._selectedValue;
  panel.innerHTML = '';
  let restored = false;
  for (const cat of categories) {
    const item = document.createElement('div');
    item.className = 'listbox-item';
    item.setAttribute('role', 'option');
    item.textContent = cat;
    item.dataset.value = cat;
    if (cat === prevValue) {
      item.setAttribute('aria-selected', 'true');
      restored = true;
    }
    panel.appendChild(item);
  }
  if (!restored) dropdown._selectedValue = '';
  const triggerInput = dropdown.querySelector('.major-trigger-input');
  if (!dropdown.classList.contains('open')) {
    triggerInput.value = dropdown._selectedValue || '';
    triggerInput.placeholder = dropdown._selectedValue ? '' : '🔍 选择学科门类...';
  }
  checkMajorVisibility();
}

function updateMajorSelect() {
  const dropdown = document.getElementById('majorSelect');
  const panel = dropdown.querySelector('.major-panel');
  const category = document.getElementById('categorySelect').value;
  const searchQuery = (dropdown.querySelector('.major-trigger-input').value || '').toLowerCase().trim();
  const allMajors = getMajorsForCategory(category);
  const filtered = searchQuery
    ? allMajors.filter((m) => m === '不限专业' || m.toLowerCase().includes(searchQuery))
    : allMajors;
  const prevValue = dropdown._selectedValue;
  panel.innerHTML = '';
  let restored = false;
  for (const m of filtered) {
    const item = document.createElement('div');
    item.className = 'listbox-item';
    item.setAttribute('role', 'option');
    item.textContent = m;
    item.dataset.value = m;
    if (m === prevValue) {
      item.setAttribute('aria-selected', 'true');
      restored = true;
    }
    panel.appendChild(item);
  }
  if (!restored) dropdown._selectedValue = '';
  // Update trigger input
  const triggerInput = dropdown.querySelector('.major-trigger-input');
  if (!dropdown.classList.contains('open')) {
    triggerInput.value = dropdown._selectedValue || '';
    triggerInput.placeholder = dropdown._selectedValue ? '' : '🔍 输入关键词筛选专业...';
  }
}

function checkMajorVisibility() {
  const category = document.getElementById('categorySelect').value;
  const majorGroup = document.getElementById('majorGroup');
  const majorLabel = document.getElementById('majorLabel');
  const show = hasSubMajors(category);
  majorGroup.style.display = show ? 'block' : 'none';
  if (show) {
    const isEng = category === '工学';
    majorLabel.textContent = isEng ? '🔧 工学专业方向' : '💼 专硕专业方向';
    document.getElementById('majorSelect').querySelector('.major-trigger-input').value = '';
    updateMajorSelect();
  }
}

// ==================== 事件绑定 ====================
function bindEvents() {
  // 学位类型切换
  document.getElementById('degreeToggle').addEventListener('click', (e) => {
    const btn = e.target.closest('.toggle-btn');
    if (!btn) return;
    const value = btn.dataset.value;
    if (value === currentDegree) return;
    document
      .querySelectorAll('#degreeToggle .toggle-btn')
      .forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    currentDegree = value;
    updateCategorySelect();
    // 切换学位后，选中新门类列表的第一个
    const catDropdown = document.getElementById('categorySelect');
    const firstItem = catDropdown.querySelector('.major-panel .listbox-item');
    catDropdown.value = firstItem ? firstItem.dataset.value : '';
    checkMajorVisibility();
    updateHomeDashboard();
    clearResults();
  });

  // 分区切换
  document.getElementById('zoneToggle').addEventListener('click', (e) => {
    const btn = e.target.closest('.toggle-btn');
    if (!btn) return;
    const value = btn.dataset.value;
    if (value === currentZone) return;
    document
      .querySelectorAll('#zoneToggle .toggle-btn')
      .forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    currentZone = value;
    updateHomeDashboard();
    clearResults();
  });

  // 省份筛选
  document.getElementById('provinceSelect').addEventListener('change', (e) => {
    currentProvince = e.target.value;
    updateHomeDashboard();
    clearResults();
  });

  // 学习形式切换
  document.getElementById('studyModeToggle').addEventListener('click', (e) => {
    const btn = e.target.closest('.toggle-btn');
    if (!btn) return;
    const value = btn.dataset.value;
    if (value === currentStudyMode) return;
    document
      .querySelectorAll('#studyModeToggle .toggle-btn')
      .forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    currentStudyMode = value;
    updateHomeDashboard();
    clearResults();
  });

  // 门类切换
  document.getElementById('categorySelect').addEventListener('change', () => {
    checkMajorVisibility();
    updateHomeDashboard();
    clearResults();
  });

  // 筛选抽屉：独立界面，但与首页共用同一份查询状态。
  document.querySelectorAll('[data-open-filter]').forEach((button) => button.addEventListener('click', openFilterSheet));
  document.getElementById('openFilterNavBtn').addEventListener('click', () => {
    if (currentResults.length) navigateTo('results');
    else doSearch();
  });
  document.getElementById('closeFilterSheetBtn').addEventListener('click', closeFilterSheet);
  document.getElementById('filterSheetBackdrop').addEventListener('click', closeFilterSheet);
  document.getElementById('homeNavBtn').addEventListener('click', () => {
    navigateTo('home');
  });
  document.getElementById('prepNavBtn').addEventListener('click', () => navigateTo('prep'));
  document.getElementById('practiceNavBtn').addEventListener('click', () => { navigateTo('practice'); renderPracticeProgress(); updateWrongAnalysis(); });

  // 错题集：筛选 + 移除
  document.getElementById('practiceScreen')?.addEventListener('click', (e) => {
    const filterTab = e.target.closest('.mistake-filter-tab');
    if (filterTab) {
      const filter = filterTab.dataset.mistakeFilter || 'all';
      renderMistakeCollection(filter);
      return;
    }
    const removeBtn = e.target.closest('[data-remove-mistake]');
    if (removeBtn) {
      const id = removeBtn.dataset.removeMistake;
      if (id) removeFromMistakeBook(id);
      return;
    }
  });
  const profileNavButton = document.getElementById('profileNavBtn');
  profileNavButton.addEventListener('pointerup', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    openMyScreen();
  });
  profileNavButton.addEventListener('click', openMyScreen);
  document.getElementById('prepTaskList').addEventListener('click', handlePrepTaskClick);
  document.getElementById('startStudyBtn').addEventListener('click', toggleStudyTimer);
  document.getElementById('openTimerBtn').addEventListener('click', toggleStudyTimer);
  document.getElementById('dailyCheckinBtn').addEventListener('click', () => {
    const button = document.getElementById('dailyCheckinBtn');
    button.textContent = '✓ 已打卡（本机）';
    button.disabled = true;
  });
  document.getElementById('prepStatsBtn').addEventListener('click', () => openAiFloat('proposal'));
  document.getElementById('agentPlanLink')?.addEventListener('click', () => generateAgentProposal());
  document.getElementById('agentMessages')?.addEventListener('click', (event) => {
    if (event.target.closest('[data-create-agent-proposal]')) generateAgentProposal();
  });
  document.getElementById('agentOpenChatBtn')?.addEventListener('click', () => switchAiFloatView('chat'));
  document.querySelectorAll('[data-agent-prompt]').forEach((button) => {
    button.addEventListener('click', () => askAgent(button.dataset.agentPrompt, button.dataset.agentProposalType));
  });
  document.getElementById('agentChatForm')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const input = document.getElementById('agentChatInput');
    if (input) askAgent(input.value);
  });
  document.getElementById('agentAdjustProposalBtn')?.addEventListener('click', openAgentChat);
  document.getElementById('agentApplyProposalBtn')?.addEventListener('click', async () => {
    const button = document.getElementById('agentApplyProposalBtn');
    if (!button) return;
    if (!activeAgentProposal?.id || activeAgentProposal.status !== 'pending') return;
    button.disabled = true;
    button.textContent = '正在应用…';
    try {
      const response = await applyAgentProposal(activeAgentProposal.id);
      activeAgentProposal = { ...activeAgentProposal, status: 'applied' };
      if (response?.planType === 'study' && response?.plan) {
        studyPlanState = response.plan;
        renderStudyPlan(response.plan.plan);
      }
      if (response?.planType === 'admission' && response?.plan) {
        admissionPlanState = response.plan;
      }
      await refreshAuthenticatedData();
      renderAgentProposal(activeAgentProposal);
    } catch (error) {
      if (error instanceof AgentApiError && error.status === 409) {
        await refreshAuthenticatedData();
        try { await loadLatestAgentProposal(); } catch { /* 保留原提案错误提示 */ }
        renderAgentProposal(activeAgentProposal);
      } else {
        button.disabled = false;
        button.textContent = '应用这份计划';
      }
      alert(error instanceof Error ? error.message : '应用计划失败，请稍后再试。');
    }
  });

  // AI 悬浮窗事件
  const agentFab = document.getElementById('agentFloatingFab');
  const agentBackdrop = document.getElementById('agentFloatingBackdrop');
  const agentPanel = document.getElementById('agentFloatingPanel');

  if (agentFab) {
    agentFab.addEventListener('click', () => {
      if (_aiFloatOpen) { closeAiFloat(); }
      else { openAgentChat(); }
    });
  }

  if (agentBackdrop) {
    agentBackdrop.addEventListener('click', closeAiFloat);
  }

  // 点击气泡直接关闭
  const welcomeBubble = document.getElementById('agentWelcomeBubble');
  if (welcomeBubble) {
    welcomeBubble.addEventListener('click', () => {
      clearTimeout(_aiFloatCloseTimer);
      welcomeBubble.classList.add('is-faded');
      localStorage.setItem('ai_float_welcomed', '1');
    });
  }

  if (agentPanel) {
    agentPanel.addEventListener('click', (e) => {
      const action = e.target.closest('[data-action]')?.dataset?.action;
      if (action === 'switch-dock') switchAiDock();
      if (action === 'close-float') closeAiFloat();
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && _aiFloatOpen) closeAiFloat();
  });

  // prepNavBtn: float 展开时先关闭，再进入备考页
  const prepNavBtnEl = document.getElementById('prepNavBtn');
  if (prepNavBtnEl) {
    prepNavBtnEl.addEventListener('click', (e) => {
      if (_aiFloatOpen) {
        e.stopImmediatePropagation();
        closeAiFloat();
        setTimeout(() => navigateTo('prep'), 260);
      }
    }, true);
  }

  document.getElementById('themeToggleBtn').addEventListener('click', toggleStudyTheme);
  document.getElementById('myOpenAuthBtn').addEventListener('click', () => {
    document.getElementById('myAuthForm').classList.remove('hidden');
    document.getElementById('myOpenAuthBtn').hidden = true;
    setAuthFormMode(document.getElementById('myAuthForm').dataset.mode || 'register');
    document.getElementById('myAuthNameInput').focus();
  });
  document.getElementById('myCloseAuthBtn').addEventListener('click', () => {
    document.getElementById('myAuthForm').classList.add('hidden');
    document.getElementById('myOpenAuthBtn').hidden = false;
    showAuthError('');
  });
  document.getElementById('myAuthSwitchBtn').addEventListener('click', () => {
    const form = document.getElementById('myAuthForm');
    setAuthFormMode(form.dataset.mode === 'login' ? 'register' : 'login');
  });
  document.getElementById('myAuthForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = document.getElementById('myAuthForm');
    const username = document.getElementById('myAuthNameInput').value.trim();
    const password = document.getElementById('myAuthPasswordInput').value;
    const email = document.getElementById('myAuthAccountInput').value.trim();
    const submit = document.getElementById('myAuthSubmitBtn');
    showAuthError('');
    submit.disabled = true;
    submit.textContent = form.dataset.mode === 'login' ? '登录中…' : '注册中…';
    try {
      if (form.dataset.mode === 'login') await login({ username, password });
      else await register({ username, password, email });
      localStorage.removeItem('my_auth_profile');
      form.reset();
      form.classList.add('hidden');
      document.getElementById('myOpenAuthBtn').hidden = true;
      activeAgentConversationId = null;
      activeAgentConversationUserId = null;
      await refreshAuthenticatedData();
      renderMyPage();
    } catch (error) {
      showAuthError(error instanceof Error ? error.message : '登录失败，请稍后重试。');
    } finally {
      submit.disabled = false;
      submit.textContent = form.dataset.mode === 'login' ? '登录' : '注册并登录';
    }
  });
  document.getElementById('myLogoutBtn').addEventListener('click', async () => {
    const button = document.getElementById('myLogoutBtn');
    button.disabled = true;
    try {
      await logout();
      activeAgentConversationId = null;
      activeAgentConversationUserId = null;
      activeAgentProposal = null;
      await refreshAuthenticatedData();
      renderMyPage();
    } catch (error) {
      alert(error instanceof Error ? error.message : '退出登录失败，请稍后重试。');
    } finally {
      button.disabled = false;
    }
  });
  window.addEventListener('kaoyan-auth-change', (event) => {
    const nextUserId = Number(event.detail?.user?.id) || null;
    if (nextUserId !== authenticatedUserId) {
      authenticatedUserId = nextUserId;
      // 让旧账号的异步请求失效，并且不在切换后短暂展示其计划或对话。
      authenticatedDataLoadVersion += 1;
      resetAuthenticatedUiState();
      if (nextUserId) {
        cloudFavoritesState = { userId: nextUserId, records: [], loaded: false, loading: true, error: null };
      } else {
        renderOfflinePrepTasks();
      }
    }
    renderMyStudyData();
    renderPrepStudyData();
    renderPrepPlanMeta();
    renderAgentStudyOverview();
    renderMyPage();
  });
  document.querySelectorAll('[data-practice-action], #resumePracticeBtn, #allWrongBtn, #wrongAnalysisBtn').forEach((button) => {
    button.addEventListener('click', () => {
      const action = button.dataset.practiceAction;
      if (button.id === 'resumePracticeBtn') {
        const progress = loadPracticeProgress();
        if (!progress?.lastSubject) return;
        // 上次停在哪张卷就回哪张卷，否则回专项练习
        if (progress.lastScope === 'exam' && progress.lastYear) {
          navigateTo('exam');
          setTimeout(() => openPaper(progress.lastYear, progress.lastSubject), 50);
        } else {
          navigateTo('drill');
          setTimeout(() => switchDrillSubject(progress.lastSubject), 50);
        }
        return;
      }
      if (action === '历年真题') {
        navigateTo('exam');
        setTimeout(showPaperPicker, 50);
        return;
      }
      if (action === '专项练习') {
        const subject = button.dataset.chapter || 'math';
        navigateTo('drill');
        setTimeout(() => {
          switchDrillSubject(subject);
          enterTopicSelectMode(subject);
        }, 80);
        return;
      }
      if (action === '单词系统') {
        navigateTo('word');
        return;
      }
      if (action === '错题本') {
        const subject = button.dataset.subject || 'math';
        startMistakeReview(subject);
        return;
      }
      if (button.id === 'allWrongBtn') {
        const { total, bySubject } = (() => {
          try { const raw = localStorage.getItem('mistake_book_v2'); const book = raw ? JSON.parse(raw) : []; const by = {}; book.forEach(e => { const s = e.subject || 'math'; if (!by[s]) by[s] = []; by[s].push(e); }); return { total: book.length, bySubject: by }; } catch { return { total: 0, bySubject: {} }; }
        })();
        if (total === 0) { alert('暂无错题记录'); return; }
        const top = Object.entries(bySubject).sort((a, b) => b[1].length - a[1].length)[0];
        startMistakeReview(top[0]);
        return;
      }
      alert(`${action || '题库功能'}正在准备中，学习记录会同步到这里。`);
    });
  });
  initializeFooterSlider();
  initWordSystem();
  initExamSystem();
  document.getElementById('resultsBackBtn').addEventListener('click', () => navigateTo('home'));
  document.getElementById('resultsFilterBtn').addEventListener('click', openFilterSheet);
  document.getElementById('resultContext').addEventListener('click', openFilterSheet);
  document.getElementById('failBackBtn').addEventListener('click', () => navigateTo('home'));
  document.getElementById('homeSeeAllBtn').addEventListener('click', doSearch);
  document.getElementById('homeRecommendCard').addEventListener('click', (e) => {
    const uni = findUniversity(e.currentTarget.dataset.uniName);
    if (uni) openUniversityDetail(uni);
  });
  document.getElementById('scoreInput').addEventListener('input', updateHomeDashboard);
  document.getElementById('sheetDegreeSelect').addEventListener('change', (e) => {
    setActiveToggle('sheetDegreeOptions', e.target.value);
    populateSheetCategories(e.target.value, document.getElementById('sheetCategorySelect').value);
    populateSheetMajors(document.getElementById('sheetCategorySelect').value);
    updateSheetEstimate();
  });
  document.getElementById('sheetCategorySelect').addEventListener('change', (e) => {
    setActiveToggle('sheetCategoryOptions', e.target.value);
    populateSheetMajors(e.target.value);
    updateSheetEstimate();
  });
  document.getElementById('sheetMajorSelect').addEventListener('change', updateSheetEstimate);
  document.getElementById('sheetProvinceSelect').addEventListener('change', (e) => {
    setActiveToggle('sheetProvinceOptions', e.target.value);
    updateSheetProvinceLabel();
    updateSheetEstimate();
  });
  document.getElementById('sheetScoreInput').addEventListener('input', updateSheetEstimate);
  ['sheetZoneToggle', 'sheetStudyModeToggle'].forEach((containerId) => {
    document.getElementById(containerId).addEventListener('click', (e) => {
      const button = e.target.closest('button[data-value]');
      if (button) {
        setActiveToggle(containerId, button.dataset.value);
        updateSheetEstimate();
      }
    });
  });
  [
    ['sheetDegreeOptions', 'sheetDegreeSelect'],
    ['sheetCategoryOptions', 'sheetCategorySelect'],
    ['sheetProvinceOptions', 'sheetProvinceSelect'],
  ].forEach(([containerId, selectId]) => {
    document.getElementById(containerId).addEventListener('click', (e) => {
      const button = e.target.closest('button[data-value]');
      if (!button) return;
      const select = document.getElementById(selectId);
      if (select.value === button.dataset.value) return;
      select.value = button.dataset.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      if (containerId === 'sheetProvinceOptions') {
        document.getElementById('sheetProvinceOptions').classList.remove('is-expanded');
        document.getElementById('sheetProvinceExpandBtn').setAttribute('aria-expanded', 'false');
      }
    });
  });
  document.getElementById('sheetProvinceExpandBtn').addEventListener('click', () => {
    const options = document.getElementById('sheetProvinceOptions');
    const expanded = options.classList.toggle('is-expanded');
    document.getElementById('sheetProvinceExpandBtn').setAttribute('aria-expanded', String(expanded));
  });
  document.getElementById('sheetUniSearch').addEventListener('input', debounce((e) => {
    renderSheetSearchMatches(e.target.value);
  }, 120));
  document.getElementById('sheetSearchMatches').addEventListener('click', (e) => {
    const item = e.target.closest('.sheet-search-result');
    if (!item) return;
    const uni = findUniversity(item.dataset.uniName);
    if (uni) {
      closeFilterSheet();
      openUniversityDetail(uni);
    }
  });
  document.getElementById('sheetQuickUniversity').addEventListener('click', (e) => {
    const uni = findUniversity(e.currentTarget.dataset.uniName);
    if (uni) {
      closeFilterSheet();
      openUniversityDetail(uni);
    }
  });
  document.getElementById('applyFilterSheetBtn').addEventListener('click', applyFilterSheet);
  document.getElementById('openDataManagerBtn').addEventListener('click', openEditModal);
  initMyPageEvents();
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeFilterSheet();
  });

  // 查询按钮
  document.getElementById('searchBtn').addEventListener('click', doSearch);
  document.getElementById('scoreInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') doSearch();
  });

  // 排序
  document.getElementById('sortSelect').addEventListener('change', (e) => {
    currentResults = sortResults(currentResults, e.target.value);
    renderResults(currentResults, { degree: currentDegree, zone: currentZone });
  });

  // 院校卡片点击
  document.getElementById('resultsList').addEventListener('click', (e) => {
    if (e.target.closest('[data-load-more-results]')) {
      renderMoreResults();
      return;
    }
    const card = e.target.closest('.result-card');
    if (!card) return;
    const idx = parseInt(card.dataset.index);
    if (!isNaN(idx) && currentResults[idx]) {
      openDetailPage(currentResults[idx]);
    }
  });

  // 详情页返回
  document.getElementById('detailBackBtn').addEventListener('click', closeDetailPage);

  // 校园实景按钮
  document.getElementById('detailPhotoBtn').addEventListener('click', () => {
    const name = document.getElementById('detailName').textContent;
    const url = `https://image.baidu.com/search/index?tn=baiduimage&word=${encodeURIComponent(name + ' 校园')}`;
    window.open(url, '_blank');
  });

  // 收藏按钮
  document.getElementById('detailFavBtn').addEventListener('click', async () => {
    const name = document.getElementById('detailName').textContent;
    await toggleUniversityFavorite(name);
  });

  // B区尝试
  document.getElementById('tryBZoneBtn').addEventListener('click', () => {
    currentZone = 'B';
    setActiveToggle('zoneToggle', 'B');
    doSearch();
  });

  // 原项目的数据维护能力保留为“数据”入口：自定义院校、JSON 导入和导出。
  document.getElementById('uniList').addEventListener('click', (e) => {
    const deleteButton = e.target.closest('.uni-edit-del');
    if (deleteButton) {
      const row = deleteButton.closest('.uni-edit-item');
      if (row) handleDeleteUniversity(row.dataset.uniName);
      return;
    }
    const row = e.target.closest('.uni-edit-item');
    const uni = row && findUniversity(row.dataset.uniName);
    if (uni) {
      closeEditModal();
      setTimeout(() => openUniversityDetail(uni), 0);
    }
  });
  document.getElementById('closeModalBtn').addEventListener('click', closeEditModal);
  document.getElementById('exportDataBtn').addEventListener('click', exportAllData);
  document.getElementById('editModal').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeEditModal();
  });
  document.querySelectorAll('.modal-tab').forEach((tab) => {
    tab.addEventListener('click', () => switchModalTab(tab.dataset.tab));
  });
  document.getElementById('uniSearchInput').addEventListener('input', (e) => renderUniEditList(e.target.value));
  document.getElementById('addUniForm').addEventListener('submit', (e) => {
    e.preventDefault();
    handleAddUniversity();
  });
  document.getElementById('importBtn').addEventListener('click', handleImport);

  // 初始化 FAB 位置
  const fab = document.getElementById('agentFloatingFab');
  if (fab) fab.className = `agent-fab is-idle is-docked-${_aiFloatDock}`;

}

// ==================== 搜索 ====================
function doSearch() {
  const scoreInput = document.getElementById('scoreInput');
  const score = parseInt(scoreInput.value, 10);
  const hasScore = !isNaN(score) && score > 0 && score <= 500;

  const category = document.getElementById('categorySelect').value;
  if (!category) return;

  const majorSelect = document.getElementById('majorSelect');
  const major = hasSubMajors(category) ? majorSelect.value : null;

  const searchScore = hasScore ? score : 0;
  saveLastSearch({ score: hasScore ? score : null, degree: currentDegree, category, zone: currentZone, province: currentProvince, studyMode: currentStudyMode, major });

  const result = matchUniversities(searchScore, currentDegree, category, currentZone, major, currentProvince, currentStudyMode);
  currentResults = result.results;

  renderNationalLine(result, {
    userScore: searchScore,
    category,
    degree: currentDegree,
    zone: currentZone,
  });
  renderResults(result.results, { degree: currentDegree, zone: currentZone });

  if (hasScore && result.passed === false) {
    const diff = score - result.nationalLine.score;
    document.getElementById('failLineLabel').textContent = `${currentZone} 区${category}国家线为 ${result.nationalLine.score} 分`;
    document.getElementById('failDiffBadge').textContent = `差 ${Math.abs(diff)} 分`;
    document.getElementById('failScoreValue').textContent = score;
    document.getElementById('failFilterMeta').textContent = `${currentDegree === 'xueshuo' ? '学硕' : '专硕'} · ${category}`;
    document.getElementById('failMsg').textContent = `别急，切换 B 区后仍有机会进入匹配池。`;
    renderFailComparison(score, category, major);
    navigateTo('fail');
  } else {
    navigateTo('results');
  }
}

function renderFailComparison(score, category, major) {
  const compare = document.getElementById('failComparison');
  const zones = ['A', 'B'].map((zone) => ({
    zone,
    result: matchUniversities(score, currentDegree, category, zone, major, currentProvince, currentStudyMode),
  }));
  compare.innerHTML = zones.map(({ zone, result }) => {
    const line = result.nationalLine?.score;
    const diff = typeof line === 'number' ? score - line : null;
    const pass = diff !== null && diff >= 0;
    const text = diff === null ? '暂无数据' : pass ? `高出 ${diff} 分` : `还差 ${Math.abs(diff)} 分`;
    return `<div class="fail-zone-card ${pass ? 'is-pass' : 'is-fail'}"><span>${zone} 区</span><strong>${line ?? '—'} 分</strong><small>${pass ? '已过线' : text}</small></div>`;
  }).join('');
  const bZone = zones.find((item) => item.zone === 'B')?.result;
  document.getElementById('failBZoneCount').textContent = `${bZone?.results.length || 0} 所院校等待加入你的歌单`;
}

// ==================== 状态管理 ====================
function clearResults() {
  currentResults = [];
  document.getElementById('resultsSection').style.display = '';
  document.getElementById('nationalLineCard').style.display = 'none';
  if (_activeScreen !== 'home') navigateTo('home', { push: false });
}

function restoreLastSearch() {
  const last = getLastSearch();
  if (!last) return;

  const savedScore = Number(last.score);
  if (Number.isFinite(savedScore) && savedScore >= 0 && savedScore <= 500) {
    document.getElementById('scoreInput').value = savedScore;
  }
  const canRestoreProgram =
    ['xueshuo', 'zhuanshuo'].includes(last.degree)
    && getCategories(last.degree).includes(last.category);
  if (canRestoreProgram) {
    currentDegree = last.degree;
    document.querySelectorAll('#degreeToggle .toggle-btn').forEach((b) => {
      b.classList.remove('active');
      if (b.dataset.value === last.degree) b.classList.add('active');
    });
    updateCategorySelect();
  }
  const catDropdown = document.getElementById('categorySelect');
  const availableCategories = getCategories(currentDegree);
  if (canRestoreProgram) {
    catDropdown.value = last.category;
    catDropdown.dispatchEvent(new Event('change'));
  } else if (!availableCategories.includes(catDropdown.value)) {
    catDropdown.value = availableCategories.includes('工学') ? '工学' : availableCategories[0];
    catDropdown.dispatchEvent(new Event('change'));
  }
  if (
    last.major
    && hasSubMajors(catDropdown.value)
    && getMajorsForCategory(catDropdown.value).includes(last.major)
  ) {
    document.getElementById('majorSelect').value = last.major;
  }
  if (['A', 'B', 'all'].includes(last.zone)) {
    currentZone = last.zone;
    document.querySelectorAll('#zoneToggle .toggle-btn').forEach((b) => {
      b.classList.remove('active');
      if (b.dataset.value === last.zone) b.classList.add('active');
    });
  } else {
    currentZone = 'A';
    setActiveToggle('zoneToggle', currentZone);
  }
  if ([...document.getElementById('provinceSelect').options].some((option) => option.value === last.province)) {
    currentProvince = last.province;
    document.getElementById('provinceSelect').value = last.province;
  }
  if (['all', '全日制', '非全日制'].includes(last.studyMode)) {
    currentStudyMode = last.studyMode;
    document.querySelectorAll('#studyModeToggle .toggle-btn').forEach((b) => {
      b.classList.remove('active');
      if (b.dataset.value === last.studyMode) b.classList.add('active');
    });
  }
}

function normalizeSearchState() {
  const categorySelect = document.getElementById('categorySelect');
  const validCategories = getCategories(currentDegree);

  // 早期版本可能保存了“专硕 + 工学”这类不再存在的组合；回到可靠默认值。
  if (!validCategories.includes(categorySelect.value)) {
    currentDegree = 'xueshuo';
    setActiveToggle('degreeToggle', currentDegree);
    updateCategorySelect();
    categorySelect.value = '工学';
    checkMajorVisibility();
  }

  if (!['A', 'B', 'all'].includes(currentZone)) {
    currentZone = 'A';
    setActiveToggle('zoneToggle', currentZone);
  }
  if (!['all', '全日制', '非全日制'].includes(currentStudyMode)) {
    currentStudyMode = 'all';
    setActiveToggle('studyModeToggle', currentStudyMode);
  }
}

// ==================== 导航历史管理 ====================
function initHistoryNav() {
  history.replaceState({ view: 'home' }, '');

  window.addEventListener('popstate', (e) => {
    const view = (e.state && e.state.view) || 'home';
    hideDetail();
    hideModal();
    if (['home', 'prep', 'practice', 'results', 'fail', 'my', 'word', 'exam', 'drill'].includes(view)) setActiveScreen(view);
    restoreFooterNavAfterOverlay();
  });
}

// ==================== 单词系统 ====================
function initWordSystem() {
  const wordBackBtn = document.getElementById('wordBackBtn');
  const wordLookupTab = document.getElementById('wordLookupTab');
  const sentenceAnalyzeTab = document.getElementById('sentenceAnalyzeTab');
  const wordLookupPanel = document.getElementById('wordLookupPanel');
  const sentenceAnalyzePanel = document.getElementById('sentenceAnalyzePanel');
  const wordSearchForm = document.getElementById('wordSearchForm');
  const wordSearchInput = document.getElementById('wordSearchInput');
  const sentenceAnalyzeForm = document.getElementById('sentenceAnalyzeForm');
  const sentenceInput = document.getElementById('sentenceInput');
  const wordResult = document.getElementById('wordResult');
  const sentenceResult = document.getElementById('sentenceResult');

  if (!wordBackBtn || !wordLookupTab || !sentenceAnalyzeTab || !wordSearchForm || !wordSearchInput || !sentenceAnalyzeForm || !sentenceInput) return;

  wordBackBtn.addEventListener('click', () => navigateTo('practice'));

  wordLookupTab.addEventListener('click', () => {
    wordLookupTab.classList.add('is-active');
    sentenceAnalyzeTab.classList.remove('is-active');
    wordLookupPanel.classList.remove('hidden');
    sentenceAnalyzePanel.classList.add('hidden');
  });

  sentenceAnalyzeTab.addEventListener('click', () => {
    sentenceAnalyzeTab.classList.add('is-active');
    wordLookupTab.classList.remove('is-active');
    wordLookupPanel.classList.add('hidden');
    sentenceAnalyzePanel.classList.remove('hidden');
  });

  wordSearchForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const word = wordSearchInput.value.trim().toLowerCase();
    if (!word) return;
    await lookupWord(word);
  });

  sentenceAnalyzeForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const sentence = sentenceInput.value.trim();
    if (!sentence) return;
    analyzeSentence(sentence);
  });
}

async function lookupWord(word) {
  const resultEl = document.getElementById('wordResult');
  if (!resultEl) return;
  resultEl.innerHTML = '<div class="word-loading">查询中...</div>';

  try {
    const baseUrl = import.meta.env.DEV ? '/dict' : 'https://api.dictionaryapi.dev';
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    const resp = await fetch(`${baseUrl}/api/v2/entries/en/${encodeURIComponent(word)}`, {
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!resp.ok) {
      throw new Error(resp.status === 404 ? `未查询到"${word}"的信息，请检查拼写是否正确。` : `查询失败(${resp.status})，请稍后重试。`);
    }
    const data = await resp.json();
    renderWordData(data[0]);
  } catch (err) {
    if (err.name === 'AbortError') {
      resultEl.innerHTML = '<div class="word-error">查询超时，请检查网络连接后重试。</div>';
    } else {
      resultEl.innerHTML = `<div class="word-error">${err.message}</div>`;
    }
  }
}

async function translateEnToZh(text) {
  try {
    const baseUrl = import.meta.env.DEV ? '/translate' : 'https://api.mymemory.translated.net';
    const resp = await fetch(`${baseUrl}/get?q=${encodeURIComponent(text)}&langpair=en|zh`);
    if (!resp.ok) return '';
    const data = await resp.json();
    return data?.responseData?.translatedText || '';
  } catch {
    return '';
  }
}

function renderWordData(data) {
  const el = document.getElementById('wordResult');
  if (!el) return;
  const phonetic = data.phonetics?.find(p => p.text)?.text || '';
  const audioUrl = data.phonetics?.find(p => p.audio)?.audio || '';
  const meanings = data.meanings || [];

  // Definitions
  const defLines = meanings.flatMap(m =>
    m.definitions.slice(0, 2).map(d => `<span>${m.partOfSpeech}.</span> ${d.definition}`)
  );

  // Examples
  const examples = [];
  meanings.forEach(m => {
    m.definitions.forEach(d => {
      if (d.example) examples.push(d.example);
    });
  });

  // Word forms from meanings
  const formMap = {};
  meanings.forEach(m => {
    const pos = m.partOfSpeech.toLowerCase();
    if (pos === 'adjective') formMap['形容词'] = data.word;
    if (pos === 'adverb') formMap['副词'] = data.word;
    if (pos === 'noun') formMap['名词'] = `${data.word}（${data.word.endsWith('s') ? '复数' : '可数/不可数'}）`;
    if (pos === 'verb') {
      formMap['动词过去式'] = `${data.word}${data.word.endsWith('e') ? 'd' : 'ed'}`;
      formMap['过去分词'] = `${data.word}${data.word.endsWith('e') ? 'd' : 'ed'}`;
      formMap['现在分词'] = `${data.word.endsWith('e') ? data.word.slice(0, -1) : data.word}ing`;
      formMap['第三人称单数'] = `${data.word}s`;
    }
  });

  let html = '<div class="word-result-card">';

  // Head
  html += '<div class="word-result-head">';
  html += `<h2>${data.word || ''}</h2>`;
  html += '<span id="wordCnHead" class="word-cn-head">翻译中...</span>';
  if (phonetic) html += `<span>${phonetic}</span>`;
  if (audioUrl) {
    html += `<button class="word-speaker-btn" type="button" onclick="new Audio('${audioUrl}').play()">🔊</button>`;
  }
  html += '</div>';

  // Definitions
  if (defLines.length) {
    html += `<p class="word-result-defs"><strong>【释义】</strong><br>${defLines.map((d, i) => `${i + 1}. ${d}<br><small class="word-cn" data-def-idx="${i}">翻译中...</small>`).join('<br>')}</p>`;
  }

  // Word forms
  const formEntries = Object.entries(formMap);
  if (formEntries.length) {
    html += '<div class="word-result-section"><h3>【形态变换】</h3><dl class="word-forms-list">';
    formEntries.forEach(([k, v]) => {
      html += `<div><dt>${k}:</dt><dd>${v}</dd></div>`;
    });
    html += '</dl></div>';
  }

  // Exam importance
  html += '<div class="word-result-section"><h3>【考研重要性】</h3>';
  html += '<p>频次等级: 中频（基于语料库估算，仅供参考）<br>常见考法: 同义替换 | 固定搭配 | 阅读完形</p>';
  html += '</div>';

  // Examples
  if (examples.length) {
    html += '<div class="word-result-section"><h3>【例句】</h3><ul class="word-examples-list">';
    examples.slice(0, 4).forEach(ex => {
      html += `<li>${ex}</li>`;
    });
    html += '</ul></div>';
  }

  html += '</div>';
  el.innerHTML = html;

  // 异步获取中文翻译
  translateEnToZh(data.word).then(zh => {
    const headCn = el.querySelector('#wordCnHead');
    if (headCn && zh) headCn.textContent = zh;
  });
  const defTexts = meanings.flatMap(m => m.definitions.slice(0, 2).map(d => d.definition));
  if (defTexts.length) {
    defTexts.forEach(async (defText, i) => {
      const zh = await translateEnToZh(defText);
      const cnEl = el.querySelector(`.word-cn[data-def-idx="${i}"]`);
      if (cnEl && zh) cnEl.textContent = zh;
    });
  }
}

function analyzeSentence(sentence) {
  const words = sentence.match(/[a-zA-Z]+(?:'\w+)?/g) || [];
  const posTags = guessPartsOfSpeech(words);

  let html = '<div class="word-result-card">';

  // Sentence
  html += '<div class="word-result-head"><h2>📝 句子分析</h2></div>';
  html += `<p class="word-result-translation"><strong>原句：</strong>${sentence}</p>`;

  // Structure hint
  html += '<div class="word-result-section"><h3>【句子结构】</h3>';
  const hasVerb = posTags.some(w => w.pos === 'verb');
  if (hasVerb) {
    const subject = posTags.find(w => w.pos === 'noun' || w.pos === 'pronoun')?.word || '—';
    const verb = posTags.find(w => w.pos === 'verb')?.word || '—';
    html += `<p>主干：${subject} + ${verb} + ...（请结合上下文确认完整结构）</p>`;
  } else {
    html += '<p>暂未检测到明显谓语结构，请确认是否为完整英语句子。</p>';
  }
  html += '</div>';

  // Parts of speech
  html += '<div class="word-result-section"><h3>【词性标注】</h3><dl class="word-pos-list">';
  posTags.forEach(w => {
    html += `<div><dt>${w.word}</dt><dd>— ${w.posCN} — ${w.hint || ''}</dd></div>`;
  });
  html += '</dl></div>';

  // Grammar points hint
  html += '<div class="word-result-section"><h3>【语法知识点】</h3>';
  html += '<p>请结合句子实际结构，自行判断倒装、虚拟语气、从句等语法现象，或使用 AI 教练获取详细分析。</p>';
  html += '</div>';

  html += '</div>';
  const sentenceEl = document.getElementById('sentenceResult');
  if (sentenceEl) sentenceEl.innerHTML = html;
}

function guessPartsOfSpeech(words) {
  const commonNouns = new Set(['success', 'work', 'people', 'time', 'life', 'way', 'day', 'man', 'woman', 'child', 'world', 'school', 'student', 'teacher', 'book', 'problem', 'solution']);
  const commonVerbs = new Set(['is', 'are', 'was', 'were', 'be', 'been', 'have', 'has', 'had', 'do', 'does', 'did', 'can', 'will', 'would', 'could', 'should', 'may', 'might', 'must', 'shall', 'achieve', 'make', 'take', 'get', 'go', 'come', 'see', 'know', 'think', 'say', 'find', 'give', 'work', 'understand', 'improve', 'leave', 'finish']);
  const commonAdj = new Set(['good', 'great', 'important', 'significant', 'hard', 'difficult', 'easy', 'successful', 'only', 'new', 'old', 'high', 'low', 'small', 'large', 'better', 'best', 'first', 'last']);
  const commonAdv = new Set(['only', 'very', 'also', 'just', 'now', 'then', 'there', 'here', 'always', 'never', 'often', 'usually', 'well', 'really', 'quite', 'too', 'hard']);
  const commonPrep = new Set(['in', 'on', 'at', 'by', 'for', 'with', 'from', 'to', 'of', 'about', 'as', 'into', 'through', 'after', 'before', 'between', 'during', 'without', 'within', 'over', 'under']);
  const commonPron = new Set(['i', 'you', 'he', 'she', 'it', 'we', 'they', 'me', 'him', 'her', 'us', 'them', 'my', 'your', 'his', 'its', 'our', 'their']);
  const commonDet = new Set(['a', 'an', 'the', 'this', 'that', 'these', 'those', 'each', 'every', 'some', 'any', 'no', 'many', 'much', 'few']);
  const commonConj = new Set(['and', 'or', 'but', 'so', 'because', 'if', 'when', 'while', 'although', 'though', 'unless', 'until', 'than', 'whether', 'not']);

  return words.map(w => {
    const lower = w.toLowerCase();
    if (commonPron.has(lower)) return { word: w, pos: 'pronoun', posCN: '代词', hint: '' };
    if (commonPrep.has(lower)) return { word: w, pos: 'preposition', posCN: '介词', hint: '' };
    if (commonDet.has(lower)) return { word: w, pos: 'determiner', posCN: '限定词', hint: '' };
    if (commonConj.has(lower)) return { word: w, pos: 'conjunction', posCN: '连词', hint: '' };
    if (commonAdv.has(lower)) return { word: w, pos: 'adverb', posCN: '副词', hint: '' };
    if (commonAdj.has(lower)) return { word: w, pos: 'adjective', posCN: '形容词', hint: '' };
    if (commonVerbs.has(lower)) return { word: w, pos: 'verb', posCN: '动词', hint: '' };
    if (commonNouns.has(lower)) return { word: w, pos: 'noun', posCN: '名词', hint: '' };
    if (lower.endsWith('ly')) return { word: w, pos: 'adverb', posCN: '副词', hint: '-ly结尾' };
    if (lower.endsWith('ing')) return { word: w, pos: 'verb/gerund', posCN: '动词/动名词', hint: '-ing形式' };
    if (lower.endsWith('ed') && lower.length > 3) return { word: w, pos: 'verb/adj', posCN: '动词/形容词', hint: '-ed形式' };
    if (lower.endsWith('tion') || lower.endsWith('sion') || lower.endsWith('ness') || lower.endsWith('ment')) return { word: w, pos: 'noun', posCN: '名词', hint: '名词后缀' };
    return { word: w, pos: 'unknown', posCN: '未知', hint: '请手动判断' };
  });
}

// ==================== 刷题引擎（历年真题整卷 / 专项练习组卷 共用） ====================
//
// 两个页面共用同一套 DOM 结构与作答逻辑，靠 scope 区分：
//   exam  → #examScreen，题目来自 getPaper(年份, 科目) 的整卷
//   drill → #drillScreen，题目来自完整题库 + 章节/知识点筛选
// 作答状态按 sessionKey() 隔离，两边互不覆盖。

const SCOPE_EXAM = 'exam';
const SCOPE_DRILL = 'drill';

const QUIZ_BANK = QUESTION_BANK;

let _quizScope = SCOPE_EXAM;
let _examYear = RECENT_EXAM_YEARS[0];
const _activeSubject = { [SCOPE_EXAM]: 'math', [SCOPE_DRILL]: 'math' };

// 作答状态，键为 sessionKey()
const _quizState = {};

// 以下两个筛选只对专项练习生效，按科目存
const _chapterFilter = { math: 'all', politics: 'all', english: 'all' };
const _topicFilter = { math: new Set(), politics: new Set(), english: new Set() };
// 一页纸考点速览里的「刷本考点」：按考点编号筛题，与章节/知识点筛选互斥
const _pointFilter = { math: new Set(), politics: new Set(), english: new Set() };

// 错题复习模式：置入后 getFilteredQuestions 返回这批题而非题库
const _mistakeReviewQuestions = {};
let _mistakeFilter = 'all';

/** 同一张卷 / 同一个科目的作答状态键；整卷带年份，换年份即换一份状态 */
function sessionKey(subject, scope = _quizScope) {
  return scope === SCOPE_EXAM ? `exam:${_examYear}:${subject}` : `drill:${subject}`;
}

function currentSubject(scope = _quizScope) {
  return _activeSubject[scope];
}

/** 按 scope 定位刷题容器：真题页只有一个，专项练习页每科一个 */
function getQuizContainer(subject, scope = _quizScope) {
  const root = document.getElementById(scope === SCOPE_EXAM ? 'examScreen' : 'drillScreen');
  if (!root) return null;
  return root.querySelector(`.exam-quiz-container[data-subject="${subject}"]`)
    || root.querySelector('.exam-quiz-container');
}

function getFilteredQuestions(subject, scope = _quizScope) {
  const key = sessionKey(subject, scope);
  const review = _mistakeReviewQuestions[key];
  if (review && review.length > 0) return review;

  if (scope === SCOPE_EXAM) return getPaper(_examYear, subject);

  let all = QUIZ_BANK[subject] || [];
  const points = _pointFilter[subject];
  if (points && points.size > 0) {
    return all.filter(q => points.has(q.pointNo));
  }
  const chapterFilter = _chapterFilter[subject] || 'all';
  if (chapterFilter !== 'all') {
    all = all.filter(q => q.chapter === chapterFilter);
  }
  const topics = _topicFilter[subject];
  if (topics && topics.size > 0) {
    all = all.filter(q => topics.has(q.topic));
  }
  return all;
}

function getQuizState(subject, scope = _quizScope) {
  const key = sessionKey(subject, scope);
  if (!_quizState[key]) {
    _quizState[key] = { index: 0, score: 0, wrongIds: new Set(), answered: false, answers: {} };
  }
  return _quizState[key];
}

function resetQuizState(subject, scope = _quizScope) {
  _quizState[sessionKey(subject, scope)] = { index: 0, score: 0, wrongIds: new Set(), answered: false, answers: {} };
}

// ========== 专项练习：知识点多选 ==========

function drillPanel(subject) {
  const id = `drillPanel${subject[0].toUpperCase()}${subject.slice(1)}`;
  return document.getElementById(id);
}

function enterTopicSelectMode(subject) {
  _topicFilter[subject] = new Set();
  _pointFilter[subject] = new Set();
  const panel = document.getElementById(`topicSelectPanel_${subject}`);
  if (panel) {
    panel.classList.remove('hidden');
    panel.querySelectorAll('input[type="checkbox"]').forEach(cb => { cb.checked = false; });
    const countEl = document.getElementById(`topicSelectCount_${subject}`);
    if (countEl) countEl.textContent = '0';
    panel.querySelector('.exam-start-btn')?.setAttribute('disabled', '');
  }
  const subjectPanel = drillPanel(subject);
  if (subjectPanel) {
    const chapterScroll = subjectPanel.querySelector('.exam-chapter-scroll');
    const topicCloud = subjectPanel.querySelector('.exam-topic-cloud');
    if (chapterScroll) chapterScroll.style.display = 'none';
    if (topicCloud) topicCloud.style.display = 'none';
  }
}

function exitTopicSelectMode(subject) {
  _topicFilter[subject] = new Set();
  const panel = document.getElementById(`topicSelectPanel_${subject}`);
  if (panel) panel.classList.add('hidden');
  const subjectPanel = drillPanel(subject);
  if (subjectPanel) {
    const chapterScroll = subjectPanel.querySelector('.exam-chapter-scroll');
    const topicCloud = subjectPanel.querySelector('.exam-topic-cloud');
    if (chapterScroll) chapterScroll.style.display = '';
    if (topicCloud) topicCloud.style.display = '';
  }
}

function updateTopicSelectCount(subject) {
  const panel = document.getElementById(`topicSelectPanel_${subject}`);
  if (!panel) return;
  const count = panel.querySelectorAll('input[type="checkbox"]:checked').length;
  const countEl = document.getElementById(`topicSelectCount_${subject}`);
  if (countEl) countEl.textContent = String(count);
  const startBtn = panel.querySelector('.exam-start-btn');
  if (startBtn) {
    if (count > 0) startBtn.removeAttribute('disabled');
    else startBtn.setAttribute('disabled', '');
  }
}

function isTopicSelectModeActive(subject = currentSubject(SCOPE_DRILL)) {
  const panel = document.getElementById(`topicSelectPanel_${subject}`);
  return !!panel && !panel.classList.contains('hidden');
}

// ========== 历年真题：选卷 ==========

const EXAM_PAPER_PROGRESS_KEY = 'exam_paper_progress_v1';

function loadPaperProgress() {
  try {
    const raw = localStorage.getItem(EXAM_PAPER_PROGRESS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch { return {}; }
}

function savePaperProgress(year, subject, entry) {
  const all = loadPaperProgress();
  all[`${year}:${subject}`] = { ...entry, updatedAt: Date.now() };
  try {
    localStorage.setItem(EXAM_PAPER_PROGRESS_KEY, JSON.stringify(all));
  } catch { /* quota exceeded */ }
}

function renderPaperProgressBadges() {
  const all = loadPaperProgress();
  document.querySelectorAll('[data-paper-progress]').forEach((el) => {
    const entry = all[el.dataset.paperProgress];
    if (!entry || !entry.answered) { el.textContent = '未作答'; el.classList.remove('is-done'); return; }
    const pct = entry.total > 0 ? Math.round((entry.answered / entry.total) * 100) : 0;
    const rate = entry.objective > 0 ? Math.round((entry.correct / entry.objective) * 100) : null;
    el.textContent = `已作答 ${pct}%${rate !== null ? ` · 正确率 ${rate}%` : ''}`;
    el.classList.toggle('is-done', pct >= 100);
  });
}

function switchExamYear(year) {
  if (!RECENT_EXAM_YEARS.includes(year)) return;
  _examYear = year;
  document.querySelectorAll('.exam-year-tab').forEach((tab) => {
    tab.classList.toggle('is-active', tab.dataset.examYear === year);
  });
  document.querySelectorAll('[data-year-group]').forEach((group) => {
    group.classList.toggle('hidden', group.dataset.yearGroup !== year);
  });
}

function showPaperPicker() {
  _quizScope = SCOPE_EXAM;
  document.getElementById('examPaperPicker')?.classList.remove('hidden');
  document.getElementById('examPaperRunner')?.classList.add('hidden');
  renderPaperProgressBadges();
}

/** 打开某年某科的整卷 */
function openPaper(year, subject) {
  const questions = getPaper(year, subject);
  if (!questions.length) return;

  _quizScope = SCOPE_EXAM;
  _examYear = year;
  _activeSubject[SCOPE_EXAM] = subject;

  const picker = document.getElementById('examPaperPicker');
  const runner = document.getElementById('examPaperRunner');
  if (picker) picker.classList.add('hidden');
  if (runner) runner.classList.remove('hidden');

  const container = runner?.querySelector('.exam-quiz-container');
  if (container) container.dataset.subject = subject;

  const meta = getPaperMeta(year, subject);
  const subjectName = PAPER_SUBJECTS.find(s => s.id === subject)?.name || subject;
  const titleEl = document.getElementById('examPaperTitle');
  if (titleEl) titleEl.textContent = `${year} 年${subjectName}真题`;

  if (container) {
    const strong = container.querySelector('.exam-quiz-start strong');
    const small = container.querySelector('.exam-quiz-start small');
    const icon = container.querySelector('.exam-quiz-start-icon');
    if (strong) strong.textContent = `整卷 ${meta.count} 题`;
    if (small) {
      const subjective = meta.count - meta.objectiveCount;
      small.textContent = subjective > 0
        ? `客观题 ${meta.objectiveCount} 道可判分 · 主观题 ${subjective} 道看解析`
        : '每题作答后立即展开解析';
    }
    if (icon) icon.textContent = '📝';
    showQuizStart(container, subject);
  }
}

function initExamSystem() {
  const examScreen = document.getElementById('examScreen');
  if (examScreen) {
    examScreen.addEventListener('click', (e) => {
      if (e.target.closest('#examBackBtn')) {
        clearMistakeReview(currentSubject(SCOPE_EXAM), SCOPE_EXAM);
        navigateTo('practice');
        return;
      }
      const yearTab = e.target.closest('.exam-year-tab');
      if (yearTab) { switchExamYear(yearTab.dataset.examYear); return; }

      const paperCard = e.target.closest('.exam-paper-card');
      if (paperCard && !paperCard.disabled) {
        openPaper(paperCard.dataset.paperYear, paperCard.dataset.paperSubject);
        return;
      }
      if (e.target.closest('[data-action="exit-paper"]')) { showPaperPicker(); return; }

      handleQuizClick(e, SCOPE_EXAM);
    });
  }

  const drillScreen = document.getElementById('drillScreen');
  if (drillScreen) {
    drillScreen.addEventListener('click', (e) => {
      if (e.target.closest('#drillBackBtn')) {
        clearMistakeReview(currentSubject(SCOPE_DRILL), SCOPE_DRILL);
        navigateTo('practice');
        return;
      }
      if (e.target.closest('#drillTopicBtn')) {
        _quizScope = SCOPE_DRILL;
        const subject = currentSubject(SCOPE_DRILL);
        if (isTopicSelectModeActive(subject)) exitTopicSelectMode(subject);
        else enterTopicSelectMode(subject);
        refreshDrillStart(subject);
        return;
      }

      const tab = e.target.closest('.exam-subject-tab');
      if (tab) {
        const subject = tab.dataset.subject;
        if (subject && subject !== currentSubject(SCOPE_DRILL)) {
          clearMistakeReview(currentSubject(SCOPE_DRILL), SCOPE_DRILL);
          switchDrillSubject(subject);
        }
        return;
      }

      const chip = e.target.closest('.exam-chapter-chip');
      if (chip) {
        _quizScope = SCOPE_DRILL;
        const subject = currentSubject(SCOPE_DRILL);
        const container = chip.closest('.exam-panel');
        if (container) {
          container.querySelectorAll('.exam-chapter-chip').forEach(c => c.classList.remove('is-active'));
          chip.classList.add('is-active');
        }
        _chapterFilter[subject] = chip.dataset.chapterAll === 'true' ? 'all' : (chip.dataset.chapterName || 'all');
        // 章节筛选与「刷本考点」互斥，点章节即退出单考点模式
        _pointFilter[subject] = new Set();
        refreshDrillStart(subject);
        return;
      }

      const onepagerChip = e.target.closest('[data-onepager-section]');
      if (onepagerChip) {
        document.querySelectorAll('#onepagerFilters .exam-onepager-chip').forEach(c => c.classList.remove('is-active'));
        onepagerChip.classList.add('is-active');
        filterOnepager({ section: onepagerChip.dataset.onepagerSection || 'all' });
        return;
      }

      const topicCheckbox = e.target.closest('.exam-topic-checkbox input[type="checkbox"]');
      if (topicCheckbox) {
        updateTopicSelectCount(topicCheckbox.dataset.subject || currentSubject(SCOPE_DRILL));
        return;
      }

      handleQuizClick(e, SCOPE_DRILL);
    });

    // 考点速览的关键词搜索
    drillScreen.addEventListener('input', (e) => {
      if (!e.target.closest('#onepagerSearch')) return;
      filterOnepager({ keyword: e.target.value });
    });
  }
}

/** 刷新专项练习开始卡片上的题量文案，并把作答区复位到起始态 */
function refreshDrillStart(subject, prefix = '共') {
  const container = getQuizContainer(subject, SCOPE_DRILL);
  if (!container) return;
  const filtered = getFilteredQuestions(subject, SCOPE_DRILL);
  const strong = container.querySelector('.exam-quiz-start strong');
  if (strong) strong.textContent = `${prefix} ${filtered.length} 道题`;
  showQuizStart(container, subject, SCOPE_DRILL);
}

/** 两个页面共用的作答区点击处理 */
function handleQuizClick(e, scope) {
  const actionBtn = e.target.closest('[data-action]');
  if (actionBtn) {
    const container = actionBtn.closest('.exam-quiz-container');
    const onepagerHost = actionBtn.closest('#politicsOnepager');
    const subject = container?.dataset.subject || (onepagerHost ? 'politics' : currentSubject(scope));
    _quizScope = scope;
    const action = actionBtn.dataset.action;
    if (action === 'start-quiz') startQuiz(subject);
    else if (action === 'next-question') nextQuestion(subject);
    else if (action === 'prev-question') prevQuestion(subject);
    else if (action === 'retry-quiz') retryQuiz(subject);
    else if (action === 'review-mistakes') reviewMistakes(subject);
    else if (action === 'reveal-solution') revealSolution(subject);
    else if (action === 'toggle-onepager') toggleOnepager();
    else if (action === 'drill-point') {
      const pointNo = parseInt(actionBtn.dataset.pointNo, 10);
      if (!Number.isNaN(pointNo)) drillByPoint(subject, pointNo);
    } else if (action === 'submit-multi') {
      const picked = Array.from(container?.querySelectorAll('.exam-quiz-option.is-selected') || [])
        .map(btn => btn.dataset.option);
      handleAnswer(subject, picked);
    } else if (action === 'start-topic-quiz') {
      const panel = document.getElementById(`topicSelectPanel_${subject}`);
      if (!panel) return;
      const checked = panel.querySelectorAll('input[type="checkbox"]:checked');
      _topicFilter[subject] = new Set(Array.from(checked).map(cb => cb.dataset.topic));
      if (_topicFilter[subject].size === 0) return;
      _pointFilter[subject] = new Set();
      const panelEl = document.getElementById(`topicSelectPanel_${subject}`);
      if (panelEl) panelEl.classList.add('hidden');
      const subjectPanel = drillPanel(subject);
      subjectPanel?.querySelector('.exam-chapter-scroll')?.style.removeProperty('display');
      subjectPanel?.querySelector('.exam-topic-cloud')?.style.removeProperty('display');
      refreshDrillStart(subject, '专项刷题 ·');
      startQuiz(subject);
    } else if (action === 'exit-topic-mode') {
      exitTopicSelectMode(subject);
      refreshDrillStart(subject);
    }
    return;
  }

  const navDot = e.target.closest('.exam-quiz-nav-dot');
  if (navDot) {
    const container = navDot.closest('.exam-quiz-container');
    const subject = container?.dataset.subject || currentSubject(scope);
    _quizScope = scope;
    const idx = parseInt(navDot.dataset.questionIndex, 10);
    if (!Number.isNaN(idx)) jumpToQuestion(subject, idx);
    return;
  }

  const optionBtn = e.target.closest('.exam-quiz-option');
  if (optionBtn) {
    const container = optionBtn.closest('.exam-quiz-container');
    const subject = container?.dataset.subject || currentSubject(scope);
    _quizScope = scope;
    const st = getQuizState(subject);
    if (st.answered) return;
    const question = getFilteredQuestions(subject)[st.index];
    // 多选题：点选项只做勾选，选够两项后点「提交答案」才判分
    if (isMultipleChoice(question)) {
      optionBtn.classList.toggle('is-selected');
      const picked = Array.from(container.querySelectorAll('.exam-quiz-option.is-selected')).map(btn => btn.dataset.option);
      const submitBtn = container.querySelector('.exam-quiz-submit');
      if (submitBtn) submitBtn.disabled = !canSubmitSelection(question, picked);
      return;
    }
    handleAnswer(subject, optionBtn.dataset.option);
  }
}

// ========== 一页纸考点速览 ==========

function toggleOnepager(open) {
  const body = document.getElementById('onepagerBody');
  const toggle = document.getElementById('onepagerToggle');
  if (!body) return;
  const nextOpen = open === undefined ? body.classList.contains('hidden') : open;
  body.classList.toggle('hidden', !nextOpen);
  toggle?.setAttribute('aria-expanded', String(nextOpen));
  const arrow = toggle?.querySelector('.exam-onepager-arrow');
  if (arrow) arrow.textContent = nextOpen ? '收起' : '展开';
}

/** 考点卡按分区与关键词过滤；分组里没有可见卡片就整组隐藏 */
function filterOnepager({ section, keyword } = {}) {
  const list = document.getElementById('onepagerList');
  if (!list) return;
  const activeChip = document.querySelector('#onepagerFilters .exam-onepager-chip.is-active');
  const sectionKey = section !== undefined ? section : (activeChip?.dataset.onepagerSection || 'all');
  const searchEl = document.getElementById('onepagerSearch');
  const kw = String(keyword !== undefined ? keyword : (searchEl?.value || '')).trim().toLowerCase();

  let matched = 0;
  list.querySelectorAll('.exam-onepager-card').forEach(card => {
    const groupKey = card.closest('.exam-onepager-group')?.dataset.sectionKey;
    const inSection = sectionKey === 'all' || groupKey === sectionKey;
    const hitKeyword = !kw || (card.dataset.search || '').includes(kw);
    const visible = inSection && hitKeyword;
    card.classList.toggle('hidden', !visible);
    if (visible) matched += 1;
  });

  list.querySelectorAll('.exam-onepager-group').forEach(group => {
    const visible = group.querySelectorAll('.exam-onepager-card:not(.hidden)').length;
    group.classList.toggle('hidden', visible === 0);
    if (visible > 0 && (kw || sectionKey !== 'all')) group.setAttribute('open', '');
  });

  document.getElementById('onepagerEmpty')?.classList.toggle('hidden', matched > 0);
}

/** 「刷本考点」：只刷这个考点对应的题目 */
function drillByPoint(subject, pointNo) {
  const point = ONEPAGER_POINTS.find(p => p.no === pointNo);
  _quizScope = SCOPE_DRILL;
  _activeSubject[SCOPE_DRILL] = subject;
  clearMistakeReview(subject, SCOPE_DRILL);
  _chapterFilter[subject] = 'all';
  _topicFilter[subject] = new Set();
  _pointFilter[subject] = new Set([pointNo]);

  const panel = drillPanel(subject);
  panel?.querySelectorAll('.exam-chapter-chip').forEach((chip, i) => chip.classList.toggle('is-active', i === 0));
  toggleOnepager(false);
  refreshDrillStart(subject, point ? `考点${String(pointNo).padStart(3, '0')} ·` : '共');
  startQuiz(subject);
  getQuizContainer(subject, SCOPE_DRILL)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function switchDrillSubject(subject, { keepReview = false } = {}) {
  _quizScope = SCOPE_DRILL;
  _activeSubject[SCOPE_DRILL] = subject;
  // 错题复习列表优先级高于章节/知识点筛选，不清掉的话专项练习会只剩上次的错题
  if (!keepReview) clearMistakeReview(subject, SCOPE_DRILL);
  _chapterFilter[subject] = 'all';
  _pointFilter[subject] = new Set();
  const wasTopicMode = isTopicSelectModeActive();
  _topicFilter[subject] = new Set();
  if (wasTopicMode) enterTopicSelectMode(subject);

  document.querySelectorAll('#drillScreen .exam-subject-tab').forEach(t => {
    t.classList.toggle('is-active', t.dataset.subject === subject);
  });
  document.querySelectorAll('#drillScreen .exam-panel').forEach(p => p.classList.add('hidden'));
  const panel = drillPanel(subject);
  panel?.classList.remove('hidden');
  panel?.querySelectorAll('.exam-chapter-chip').forEach((c, i) => {
    c.classList.toggle('is-active', i === 0);
  });
  refreshDrillStart(subject);
}

// ========== Quiz Engine ==========

function startQuiz(subject) {
  resetQuizState(subject);
  const quizContainer = getQuizContainer(subject);
  if (!quizContainer) return;
  quizContainer.querySelector('.exam-quiz-start')?.classList.add('hidden');
  quizContainer.querySelector('.exam-quiz-summary')?.classList.add('hidden');
  quizContainer.querySelector('.exam-quiz-active')?.classList.remove('hidden');
  renderCurrentQuestion(quizContainer, subject);
  updateProgress(subject);
}

function showQuizStart(quizContainer, subject, scope = _quizScope) {
  resetQuizState(subject, scope);
  quizContainer.querySelector('.exam-quiz-start')?.classList.remove('hidden');
  quizContainer.querySelector('.exam-quiz-active')?.classList.add('hidden');
  quizContainer.querySelector('.exam-quiz-summary')?.classList.add('hidden');
}

const QUIZ_TYPE_LABEL = { '选择': '单选', '单选': '单选', '多选': '多选', '填空': '填空', '解答': '解答', '证明': '证明', '阅读': '阅读', '完形': '完形', '翻译': '翻译', '新题型': '新题型', '写作': '写作' };
const QUIZ_TYPE_ICON = { '解答': '📐', '证明': '🔷', '填空': '✏️', '选择': '📋', '单选': '📋', '多选': '📋', '阅读': '📖', '完形': '✏️', '翻译': '📝', '新题型': '📋', '写作': '✍️' };

/** 一页纸题目的考点出处：把 解析 与 原书考点 连起来 */
function onepagerOriginHTML(q) {
  if (!q?.pointNo) return '';
  const point = ONEPAGER_POINTS.find((p) => p.no === q.pointNo);
  if (!point) return '';
  return `<div class="exam-quiz-origin">📌 一页纸 · 知识点 ${String(point.no).padStart(3, '0')}「${point.title}」 · P${point.page}</div>`;
}

/** 解析区 HTML：正确 / 错误 / 主观题参考解析共用 */
function solutionHTML(q, state) {
  const correctAnswer = String(q.answer ?? '').trim();
  let banner;
  let head = '';
  if (state === 'correct') {
    banner = `<div class="exam-quiz-correct-banner">✓ 回答正确！</div>`;
  } else if (state === 'wrong') {
    banner = `<div class="exam-quiz-wrong-banner">✗ 回答错误</div>`;
    head = `<strong>正确答案：${correctAnswer.toUpperCase()}</strong><br>`;
  } else {
    banner = `<div class="exam-quiz-reveal-banner">📖 参考解析</div>`;
    if (correctAnswer) head = `<strong>参考答案：${correctAnswer}</strong><br>`;
  }
  return `${banner}
    <div class="exam-quiz-explanation">${head}<strong>解析：</strong>${q.solution || '暂无解析'}</div>
    ${onepagerOriginHTML(q)}
    ${q.tips ? `<div class="exam-quiz-tips"><strong>💡 提示：</strong>${q.tips}</div>` : ''}`;
}

function renderCurrentQuestion(quizContainer, subject) {
  const questions = getFilteredQuestions(subject);
  const st = getQuizState(subject);
  const q = questions[st.index];
  if (!q) return;

  const questionEl = quizContainer.querySelector('.exam-quiz-question');
  const optionsEl = quizContainer.querySelector('.exam-quiz-options');
  const revealEl = quizContainer.querySelector('.exam-quiz-reveal');
  const feedbackEl = quizContainer.querySelector('.exam-quiz-feedback');
  const nextBtn = quizContainer.querySelector('.exam-quiz-next');
  const prevBtn = quizContainer.querySelector('.exam-quiz-prev');

  const prev = st.answers[st.index];
  const wasAnswered = !!prev;
  const objective = isObjective(q);

  if (feedbackEl) { feedbackEl.classList.remove('hidden'); feedbackEl.innerHTML = ''; }
  if (prevBtn) prevBtn.classList.toggle('hidden', st.index <= 0);
  st.answered = wasAnswered;

  let questionHTML = '';
  if (q.passage) questionHTML += `<div class="exam-quiz-passage">${q.passage}</div>`;
  questionHTML += `<div class="exam-quiz-q-head">
    <span class="exam-quiz-q-badge">${QUIZ_TYPE_ICON[q.type] || '📝'} ${QUIZ_TYPE_LABEL[q.type] || q.type}题</span>
    <span class="exam-quiz-q-topic">${q.chapter} · ${q.topic}</span>
  </div>`;
  questionHTML += `<p class="exam-quiz-q-text">${q.question}</p>`;
  if (questionEl) questionEl.innerHTML = questionHTML;

  if (objective) {
    const labels = ['A', 'B', 'C', 'D', 'E', 'F'];
    const multi = isMultipleChoice(q);
    const correctLetters = normalizeSelection(q.answer);
    const selectedLetters = wasAnswered ? normalizeSelection(prev.selectedOption) : [];
    if (optionsEl) {
      const optionHTML = q.options.map((o, i) => {
        const label = labels[i];
        let cls = 'exam-quiz-option';
        if (wasAnswered) {
          if (correctLetters.includes(label)) cls += ' is-correct';
          if (selectedLetters.includes(label)) cls += correctLetters.includes(label) ? ' is-selected' : ' is-wrong';
        }
        return `<button type="button" class="${cls}" data-option="${label}" ${wasAnswered ? 'disabled' : ''}>
          <span class="exam-quiz-option-letter">${label}</span>
          <span class="exam-quiz-option-text">${o.replace(/^[A-F][.、]\s*/, '')}</span>
        </button>`;
      }).join('');
      // 多选题支持多选后提交；单选点一下即判分
      const submitHTML = multi && !wasAnswered
        ? `<button type="button" class="exam-quiz-submit" data-action="submit-multi" disabled>提交答案（多选题，选出所有正确项）</button>`
        : '';
      optionsEl.innerHTML = optionHTML + submitHTML;
      optionsEl.style.display = '';
    }
    revealEl?.classList.add('hidden');
    if (nextBtn) nextBtn.classList.toggle('hidden', !wasAnswered || prev?.isCorrect);
    if (wasAnswered && feedbackEl) {
      if (multi) removeMultiSubmitButton(quizContainer);
      feedbackEl.innerHTML = solutionHTML(q, prev.isCorrect ? 'correct' : 'wrong');
    }
  } else {
    // 填空/解答/翻译/写作等无选项题：给「查看解析」出口，否则无法离开本题
    if (optionsEl) { optionsEl.innerHTML = ''; optionsEl.style.display = 'none'; }
    revealEl?.classList.toggle('hidden', wasAnswered);
    if (nextBtn) nextBtn.classList.toggle('hidden', !wasAnswered);
    if (wasAnswered && feedbackEl) feedbackEl.innerHTML = solutionHTML(q, 'revealed');
  }

  renderQuestionNavigator(quizContainer, subject);
  updateProgress(subject);
}

function renderQuestionNavigator(quizContainer, subject) {
  const navEl = quizContainer.querySelector('.exam-quiz-navigator');
  if (!navEl) return;
  const questions = getFilteredQuestions(subject);
  const st = getQuizState(subject);
  navEl.innerHTML = questions.map((q, i) => {
    const answer = st.answers[i];
    let cls = 'exam-quiz-nav-dot';
    if (i === st.index) cls += ' is-current';
    else if (answer?.revealed) cls += ' is-viewed';
    else if (answer?.isCorrect) cls += ' is-correct';
    else if (answer) cls += ' is-wrong';
    return `<button type="button" class="${cls}" data-question-index="${i}" aria-label="第${i + 1}题">${i + 1}</button>`;
  }).join('');
}

function prevQuestion(subject) {
  const st = getQuizState(subject);
  if (st.index <= 0) return;
  st.index--;
  const quizContainer = getQuizContainer(subject);
  if (!quizContainer) return;
  renderCurrentQuestion(quizContainer, subject);
  quizContainer.querySelector('.exam-quiz-question')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function jumpToQuestion(subject, index) {
  const questions = getFilteredQuestions(subject);
  const st = getQuizState(subject);
  if (index < 0 || index >= questions.length || index === st.index) return;
  st.index = index;
  const quizContainer = getQuizContainer(subject);
  if (!quizContainer) return;
  renderCurrentQuestion(quizContainer, subject);
  quizContainer.querySelector('.exam-quiz-question')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/** 主观题：展开参考答案与解析，不计分 */
function revealSolution(subject) {
  const questions = getFilteredQuestions(subject);
  const st = getQuizState(subject);
  const q = questions[st.index];
  if (!q || st.answered) return;
  st.answered = true;
  st.answers[st.index] = { revealed: true };

  const quizContainer = getQuizContainer(subject);
  if (!quizContainer) return;
  quizContainer.querySelector('.exam-quiz-reveal')?.classList.add('hidden');
  const feedbackEl = quizContainer.querySelector('.exam-quiz-feedback');
  if (feedbackEl) {
    feedbackEl.classList.remove('hidden');
    feedbackEl.innerHTML = solutionHTML(q, 'revealed');
  }
  quizContainer.querySelector('.exam-quiz-next')?.classList.remove('hidden');

  renderQuestionNavigator(quizContainer, subject);
  updateProgress(subject);
  recordQuizProgress(subject, st);
}

/** 多选题提交后收起提交按钮，避免二次点击 */
function removeMultiSubmitButton(quizContainer) {
  quizContainer?.querySelector('.exam-quiz-submit')?.remove();
}

function handleAnswer(subject, selection) {
  const questions = getFilteredQuestions(subject);
  const st = getQuizState(subject);
  const q = questions[st.index];
  if (!q || st.answered) return;

  const picked = normalizeSelection(selection);
  if (!picked.length) return;
  // 多选题必须选够两个才能提交，否则只当是切换选项
  if (isMultipleChoice(q) && !canSubmitSelection(q, picked)) return;
  st.answered = true;

  const isCorrect = isAnswerCorrect(q, picked);
  st.answers[st.index] = { selectedOption: formatSelection(picked), isCorrect };

  const quizContainer = getQuizContainer(subject);
  if (!quizContainer) return;

  const correctLetters = normalizeSelection(q.answer);
  removeMultiSubmitButton(quizContainer);
  quizContainer.querySelectorAll('.exam-quiz-option').forEach(btn => {
    btn.disabled = true;
    const opt = btn.dataset.option;
    if (correctLetters.includes(opt)) btn.classList.add('is-correct');
    if (picked.includes(opt) && !correctLetters.includes(opt)) btn.classList.add('is-wrong');
    if (picked.includes(opt)) btn.classList.add('is-selected');
  });

  const feedbackEl = quizContainer.querySelector('.exam-quiz-feedback');
  const nextBtn = quizContainer.querySelector('.exam-quiz-next');
  if (isCorrect) {
    st.score++;
    if (_mistakeReviewQuestions[sessionKey(subject)]?.length > 0) removeFromMistakeBook(q.id);
    if (feedbackEl) {
      feedbackEl.classList.remove('hidden');
      feedbackEl.innerHTML = solutionHTML(q, 'correct');
    }
    if (nextBtn) nextBtn.classList.add('hidden');
    // 这 2s 内用户可能切屏（真题↔专项）或换一卷，届时自动翻页会落到别的会话上
    const advanceKey = sessionKey(subject);
    const advanceContainer = quizContainer;
    setTimeout(() => {
      if (sessionKey(subject) !== advanceKey) return;
      if (getQuizContainer(subject) !== advanceContainer) return;
      nextQuestion(subject);
    }, 2000);
  } else {
    st.wrongIds.add(q.id);
    addToMistakeBook(q, subject, formatSelection(picked));
    if (feedbackEl) {
      feedbackEl.classList.remove('hidden');
      feedbackEl.innerHTML = solutionHTML(q, 'wrong');
    }
    if (nextBtn) nextBtn.classList.remove('hidden');
  }

  renderQuestionNavigator(quizContainer, subject);
  updateProgress(subject);
  recordQuizProgress(subject, st);
  updateWrongAnalysis();
}

function nextQuestion(subject) {
  const questions = getFilteredQuestions(subject);
  const st = getQuizState(subject);
  st.index++;
  const quizContainer = getQuizContainer(subject);
  if (!quizContainer) return;
  if (st.index >= questions.length) {
    showQuizSummary(quizContainer, subject);
    return;
  }
  renderCurrentQuestion(quizContainer, subject);
  quizContainer.querySelector('.exam-quiz-question')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function updateProgress(subject) {
  const questions = getFilteredQuestions(subject);
  const st = getQuizState(subject);
  const total = questions.length;
  const answeredCount = Object.keys(st.answers).length;
  st.score = Object.values(st.answers).filter(a => a?.isCorrect).length;
  const quizContainer = getQuizContainer(subject);
  if (!quizContainer) return;
  const counter = quizContainer.querySelector('.exam-quiz-counter');
  const bar = quizContainer.querySelector('.exam-quiz-progress-bar i');
  if (counter) counter.textContent = `${Math.min(st.index + 1, total)} / ${total}`;
  if (bar) bar.style.width = total > 0 ? `${(answeredCount / total) * 100}%` : '0%';
}

function showQuizSummary(quizContainer, subject) {
  const questions = getFilteredQuestions(subject);
  const st = getQuizState(subject);
  quizContainer.querySelector('.exam-quiz-active')?.classList.add('hidden');
  const summaryEl = quizContainer.querySelector('.exam-quiz-summary');
  summaryEl?.classList.remove('hidden');
  if (!summaryEl) return;

  // 正确率只按可判分的客观题算，主观题单独计数
  const objectiveTotal = questions.filter(isObjective).length;
  const subjectiveTotal = questions.length - objectiveTotal;
  const pct = objectiveTotal > 0 ? Math.round((st.score / objectiveTotal) * 100) : 0;

  const icon = summaryEl.querySelector('.exam-quiz-summary-icon');
  const title = summaryEl.querySelector('.exam-quiz-summary-title');
  const detail = summaryEl.querySelector('.exam-quiz-summary-detail');
  const isMistakeReview = _mistakeReviewQuestions[sessionKey(subject)]?.length > 0;

  if (icon) icon.textContent = objectiveTotal === 0 ? '📖' : pct >= 80 ? '🎉' : pct >= 50 ? '📚' : '💪';
  if (title) {
    title.textContent = objectiveTotal === 0
      ? '本卷主观题已看完'
      : isMistakeReview
        ? `错题复习完成！正确率 ${pct}%`
        : pct >= 80 ? `太棒了！正确率 ${pct}%` : pct >= 50 ? `继续加油！正确率 ${pct}%` : `再接再厉！正确率 ${pct}%`;
  }
  if (detail) {
    if (isMistakeReview) {
      const remaining = loadMistakeBook().filter(e => e.subject === subject).length;
      detail.textContent = `${questions.length} 道错题中答对 ${st.score} 题${remaining > 0 ? `，还有 ${remaining} 道错题待消灭` : '，错题已全部消灭！🎉'}`;
    } else {
      const parts = [];
      if (objectiveTotal > 0) parts.push(`客观题 ${objectiveTotal} 道答对 ${st.score} 道`);
      if (subjectiveTotal > 0) parts.push(`主观题 ${subjectiveTotal} 道已看解析`);
      if (st.wrongIds.size > 0) parts.push(`${st.wrongIds.size} 道错题已加入错题本`);
      detail.textContent = parts.join('，');
    }
  }

  recordQuizProgress(subject, st);
  updateWrongAnalysis();
}

function retryQuiz(subject) {
  const key = sessionKey(subject);
  if (_mistakeReviewQuestions[key]?.length > 0) {
    const book = loadMistakeBook().filter(e => e.subject === subject);
    if (book.length > 0) _mistakeReviewQuestions[key] = book.map(entryToQuestion);
    else clearMistakeReview(subject);
  }
  const quizContainer = getQuizContainer(subject);
  if (!quizContainer) return;
  quizContainer.querySelector('.exam-quiz-summary')?.classList.add('hidden');
  resetQuizState(subject);
  quizContainer.querySelector('.exam-quiz-active')?.classList.remove('hidden');
  renderCurrentQuestion(quizContainer, subject);
  updateProgress(subject);
}

function reviewMistakes(subject) {
  const st = getQuizState(subject);
  if (st.wrongIds.size === 0) { navigateTo('practice'); return; }
  const wrongIds = Array.from(st.wrongIds);
  const mistakes = loadMistakeBook().filter(e => wrongIds.includes(e.questionId));
  if (mistakes.length === 0) { navigateTo('practice'); return; }
  // 错题跨年份，统一在专项练习页复习
  enterMistakeReview(subject, mistakes, '本组错题', '错题重练 · 彻底搞懂', '🔄');
}

// Convert a mistake-book entry back to quiz question format
function entryToQuestion(e) {
  return {
    id: e.questionId, type: e.type || '选择', chapter: e.chapter || '', topic: e.topic || '',
    difficulty: 'P0', year: '', question: e.question, options: e.options || [],
    answer: e.correctAnswer, solution: e.solution || '', tips: e.tips || '',
  };
}

/** 进入专项练习页的错题复习模式 */
function enterMistakeReview(subject, mistakes, strongText, smallText, icon) {
  _quizScope = SCOPE_DRILL;
  _activeSubject[SCOPE_DRILL] = subject;
  _chapterFilter[subject] = 'all';
  _topicFilter[subject] = new Set();
  _mistakeReviewQuestions[sessionKey(subject, SCOPE_DRILL)] = mistakes.map(entryToQuestion);
  navigateTo('drill');
  setTimeout(() => {
    switchDrillSubject(subject, { keepReview: true });
    updateMistakeReviewUI(subject, mistakes.length, strongText, smallText, icon);
  }, 100);
}

function startMistakeReview(subject) {
  const mistakes = loadMistakeBook().filter(e => e.subject === subject);
  if (mistakes.length === 0) {
    alert((SUBJECT_LABELS[subject] || subject) + '暂无错题记录');
    return;
  }
  enterMistakeReview(subject, mistakes, '错题复习', '消灭薄弱环节 · 每题都是软肋', '🔴');
}

function clearMistakeReview(subject, scope = _quizScope) {
  delete _mistakeReviewQuestions[sessionKey(subject, scope)];
}

function updateMistakeReviewUI(subject, count, strongText, smallText, icon) {
  const quizContainer = getQuizContainer(subject, SCOPE_DRILL);
  if (!quizContainer) return;
  const strong = quizContainer.querySelector('.exam-quiz-start strong');
  if (strong) strong.textContent = `${strongText} ${count} 道`;
  const small = quizContainer.querySelector('.exam-quiz-start small');
  if (small) small.textContent = smallText;
  const iconEl = quizContainer.querySelector('.exam-quiz-start-icon');
  if (iconEl) iconEl.textContent = icon;
  showQuizStart(quizContainer, subject, SCOPE_DRILL);
}

function removeFromMistakeBook(questionId) {
  const book = loadMistakeBook();
  const filtered = book.filter(e => e.questionId !== questionId);
  if (filtered.length === book.length) return;
  try {
    localStorage.setItem(MISTAKE_BOOK_KEY, JSON.stringify(filtered));
  } catch { /* quota exceeded */ }
  // Also remove from active mistake review if present
  Object.keys(_mistakeReviewQuestions).forEach(sub => {
    if (_mistakeReviewQuestions[sub]) {
      _mistakeReviewQuestions[sub] = _mistakeReviewQuestions[sub].filter(q => q.id !== questionId);
    }
  });
  renderMistakeCollection();
  updateWrongAnalysis();
  renderPracticeProgress();
}

// ========== Mistake Book ==========
const MISTAKE_BOOK_KEY = 'mistake_book_v2';

function loadMistakeBook() {
  try {
    const raw = localStorage.getItem(MISTAKE_BOOK_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

function addToMistakeBook(question, subject, userAnswer) {
  const book = loadMistakeBook();
  // Don't add duplicates
  if (book.some(e => e.questionId === question.id)) return;
  book.push({
    questionId: question.id,
    subject,
    chapter: question.chapter,
    topic: question.topic,
    type: question.type,
    question: question.question,
    options: question.options || [],
    correctAnswer: question.answer,
    userAnswer,
    solution: question.solution,
    tips: question.tips || '',
    addedAt: Date.now(),
  });
  try {
    localStorage.setItem(MISTAKE_BOOK_KEY, JSON.stringify(book));
  } catch { /* quota exceeded */ }
}

function getMistakeCount() {
  return loadMistakeBook().length;
}

// ==================== AI 错题分析 ====================

function analyzeMistakes() {
  const book = loadMistakeBook();
  if (book.length === 0) {
    return { text: '暂无错题记录，继续保持！✨', hasData: false };
  }

  const SUBJECT_NAMES = { math: '数学', politics: '政治', english: '英语' };
  const bySubject = {};
  book.forEach(e => {
    const s = e.subject || 'other';
    if (!bySubject[s]) bySubject[s] = { total: 0, byChapter: {}, byType: {} };
    bySubject[s].total++;
    const ch = e.chapter || '未知';
    bySubject[s].byChapter[ch] = (bySubject[s].byChapter[ch] || 0) + 1;
    const t = e.type || '选择';
    bySubject[s].byType[t] = (bySubject[s].byType[t] || 0) + 1;
  });

  const topSubject = Object.entries(bySubject).sort((a, b) => b[1].total - a[1].total)[0];
  if (!topSubject) return { text: '暂无错题记录，继续保持！✨', hasData: false };
  const subjectName = SUBJECT_NAMES[topSubject[0]] || topSubject[0];

  const worstChapter = Object.entries(topSubject[1].byChapter).sort((a, b) => b[1] - a[1])[0];
  const worstType = Object.entries(topSubject[1].byType).sort((a, b) => b[1] - a[1])[0];

  const total = book.length;
  const recentCount = book.filter(e => (Date.now() - e.addedAt) < 7 * 24 * 3600 * 1000).length;

  let text = `${subjectName} ${topSubject[1].total} 道错题`;
  if (worstChapter) text += `，${worstChapter[0]} 章节最薄弱（${worstChapter[1]}题）`;
  if (worstType && worstType[0] !== '选择') text += `，${worstType[0]}题型需加强`;
  if (recentCount > 0) text += `。近7天新增 ${recentCount} 道`;
  text += '，建议针对性刷题巩固。';

  return { text, hasData: true };
}

function updateWrongAnalysis() {
  const btn = document.getElementById('wrongAnalysisBtn');
  if (!btn) return;
  const small = btn.querySelector('small');
  if (!small) return;
  const analysis = analyzeMistakes();
  small.textContent = analysis.text;
  renderMistakeCollection();
}

// ==================== 错题集详情列表 ====================

function renderMistakeCollection(filter = null) {
  if (filter === null) filter = _mistakeFilter;
  else _mistakeFilter = filter;
  const listEl = document.getElementById('mistakeDetailList');
  const countEl = document.getElementById('mistakeTotalCount');
  const tabs = document.querySelectorAll('#mistakeFilterTabs .mistake-filter-tab');
  if (!listEl) return;

  const book = loadMistakeBook();
  const filtered = filter === 'all' ? book : book.filter(e => e.subject === filter);

  // Update count
  if (countEl) countEl.textContent = book.length > 0 ? `（共 ${book.length} 道）` : '';

  // Update filter tab counts
  tabs.forEach(tab => {
    const f = tab.dataset.mistakeFilter;
    const count = f === 'all' ? book.length : book.filter(e => e.subject === f).length;
    const label = { all: '全部', math: '数学', politics: '政治', english: '英语' }[f] || f;
    tab.textContent = `${label} ${count}`;
    tab.classList.toggle('is-active', f === filter);
  });

  if (filtered.length === 0) {
    listEl.innerHTML = `<div class="mistake-empty">${filter === 'all' ? '暂无错题记录，继续加油！✨' : '该科目暂无错题 ✨'}</div>`;
    return;
  }

  const SUBJECT_META = { math: { name: '数学', color: '#d96c5f' }, politics: { name: '政治', color: '#d99b3d' }, english: { name: '英语', color: '#6d7bd6' } };

  listEl.innerHTML = filtered.map(e => {
    const meta = SUBJECT_META[e.subject] || { name: e.subject || '未知', color: '#888' };
    const labels = ['A', 'B', 'C', 'D', 'E', 'F'];
    const userOptIdx = labels.indexOf(e.userAnswer);
    const userOptText = userOptIdx >= 0 && e.options?.[userOptIdx]
      ? e.options[userOptIdx].replace(/^[A-F][.、]\s*/, '')
      : '';
    const correctOptIdx = labels.indexOf(e.correctAnswer);
    const correctOptText = correctOptIdx >= 0 && e.options?.[correctOptIdx]
      ? e.options[correctOptIdx].replace(/^[A-F][.、]\s*/, '')
      : (e.correctAnswer || '');
    const optionsHtml = e.options?.length
      ? `<div class="mistake-card-answers">
          <div class="mistake-card-a is-wrong"><b>你的答案 ${escapeHtml(e.userAnswer || '')}</b> ${escapeHtml(userOptText)}</div>
          <div class="mistake-card-a is-correct"><b>正确答案 ${escapeHtml(e.correctAnswer || '')}</b> ${escapeHtml(correctOptText)}</div>
        </div>`
      : '';
    const solutionHtml = e.solution
      ? `<div class="mistake-card-solution"><strong>解析：</strong>${escapeHtml(e.solution)}</div>`
      : '';
    return `<div class="mistake-card" data-mistake-id="${escapeHtml(e.questionId)}">
      <div class="mistake-card-head">
        <span class="mistake-card-badge" style="background:${meta.color}20;color:${meta.color}">${meta.name} · ${escapeHtml(e.chapter || '')}</span>
        <span class="mistake-card-type">${escapeHtml(e.type || '选择')}题</span>
        <button type="button" class="mistake-card-remove" data-remove-mistake="${escapeHtml(e.questionId)}" aria-label="移除错题">×</button>
      </div>
      <p class="mistake-card-q">${escapeHtml(e.question)}</p>
      ${optionsHtml}
      ${solutionHtml}
    </div>`;
  }).join('');
}

// ==================== 练习进度追踪 ====================
const PRACTICE_PROGRESS_KEY = 'practice_progress_v1';
const SUBJECT_LABELS = { math: '数学', politics: '政治', english: '英语' };
const SUBJECT_ICONS = { math: '∑', politics: '政', english: 'A' };

function loadPracticeProgress() {
  try {
    const raw = localStorage.getItem(PRACTICE_PROGRESS_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function savePracticeProgress(data) {
  try {
    localStorage.setItem(PRACTICE_PROGRESS_KEY, JSON.stringify({
      ...data,
      updatedAt: Date.now(),
    }));
  } catch { /* quota exceeded, silently skip */ }
}

function recordQuizProgress(subject, quizState) {
  const questions = getFilteredQuestions(subject);
  const total = questions.length;
  const viewed = quizState.index + 1;
  const progress = loadPracticeProgress() || {};

  const updated = {
    ...progress,
    lastSubject: subject,
    lastScope: _quizScope,
    lastYear: _quizScope === SCOPE_EXAM ? _examYear : null,
    lastAccessTime: Date.now(),
    subjectProgress: {
      ...(progress.subjectProgress || {}),
      [subject]: {
        viewed: Math.max(viewed, progress.subjectProgress?.[subject]?.viewed || 0),
        total,
        percentage: total > 0 ? Math.round((Math.max(viewed, progress.subjectProgress?.[subject]?.viewed || 0) / total) * 100) : 0,
        score: quizState.score,
      },
    },
  };
  savePracticeProgress(updated);

  // 整卷另外记一份卷面进度，供真题页的卷卡片显示
  if (_quizScope === SCOPE_EXAM) {
    savePaperProgress(_examYear, subject, {
      answered: Object.keys(quizState.answers).length,
      correct: quizState.score,
      total,
      objective: questions.filter(isObjective).length,
    });
    renderPaperProgressBadges();
  }

  renderPracticeProgress();
}

function countQuestionsBySubject(subject) {
  const bank = QUIZ_BANK[subject] || [];
  return bank.length;
}

function renderPracticeProgress() {
  const btn = document.getElementById('resumePracticeBtn');
  if (!btn) return;

  const progress = loadPracticeProgress();
  const ring = document.getElementById('resumeRing');
  const label = document.getElementById('resumeLabel');
  const subject = document.getElementById('resumeSubject');
  const detail = document.getElementById('resumeDetail');

  if (!progress || !progress.lastSubject) {
    btn.style.display = 'none';
    return;
  }

  btn.style.display = '';
  const sp = progress.subjectProgress?.[progress.lastSubject] || {};
  const pct = sp.percentage || 0;
  const viewed = sp.viewed || 0;
  const total = sp.total || 0;
  const subjLabel = SUBJECT_LABELS[progress.lastSubject] || progress.lastSubject;
  const subjIcon = SUBJECT_ICONS[progress.lastSubject] || '';

  if (ring) {
    ring.textContent = pct + '%';
    ring.style.borderColor = pct >= 80 ? '#63ffc6' : pct >= 40 ? '#ffc66d' : '#d9ff42';
  }
  if (label) label.textContent = pct > 0 ? '继续上次练习' : '开始练习';
  if (subject) subject.textContent = `${subjIcon} ${subjLabel}`;
  if (detail) {
    const mc = getMistakeCount();
    const scoreInfo = sp.score !== undefined ? `得分 ${sp.score}/${total}` : `${total} 道真题`;
    detail.textContent = pct > 0
      ? `${scoreInfo} · 已完成 ${pct}%${mc > 0 ? ` · 错题 ${mc}` : ''}`
      : `${total} 道真题待练习`;
  }
  updateWrongAnalysis();
}
const LOCAL_VERSION = '4.7';
const UPDATE_CHECK_URL = 'https://forever322.github.io/kaoyan-app/version.json';
const DISMISSED_KEY = 'update_dismissed_v';
const isAndroid = /Android/i.test(navigator.userAgent);

async function checkForUpdate() {
  // APK 内嵌资源在 file:// 协议下运行，不应被远程网页版本覆盖。
  if (location.protocol === 'file:') return;
  try {
    const resp = await fetch(UPDATE_CHECK_URL + '?t=' + Date.now());
    if (!resp.ok) return;
    const data = await resp.json();
    if (data.version !== LOCAL_VERSION) {
      // 用户点击「暂不」后，同一版本不再弹出
      if (localStorage.getItem(DISMISSED_KEY + data.version)) return;
      showUpdateBanner(data.version, data.apkUrl);
    }
  } catch {
    // 无网络或检查失败，静默跳过
  }
}

function showUpdateBanner(remoteVersion, apkUrl) {
  const banner = document.createElement('div');
  banner.style.cssText = 'position:fixed;bottom:80px;left:16px;right:16px;z-index:100;background:#1a73e8;color:#fff;padding:12px 16px;border-radius:12px;display:flex;align-items:center;gap:12px;font-size:0.9rem;box-shadow:0 4px 16px rgba(0,0,0,0.3);animation:slideUp 0.3s ease-out';

  if (isAndroid) {
    // Android TWA: 引导用户下载新 APK（优先 CNB 国内镜像）
    const downloadUrl = apkUrl ? `${apkUrl}/v${remoteVersion}/app-release.apk` : 'https://cnb.cool/lvcdy/kaoyan-app/-/releases';
    banner.innerHTML = `
      <span style="flex:1">🔄 发现新版本 v${remoteVersion}</span>
      <button id="updateYes" style="background:#fff;color:#1a73e8;border:none;padding:6px 14px;border-radius:6px;font-weight:600;cursor:pointer">下载更新</button>
      <button id="updateNo" style="background:transparent;color:#fff;border:1px solid rgba(255,255,255,0.5);padding:6px 14px;border-radius:6px;cursor:pointer">暂不</button>
    `;
    document.body.appendChild(banner);
    document.getElementById('updateYes').onclick = () => { window.open(downloadUrl, '_blank'); };
  } else {
    // PWA / Web: 刷新页面即可获取最新资源（SW 网络优先策略保证拉到新版）
    banner.innerHTML = `
      <span style="flex:1">🔄 发现新版本 v${remoteVersion}，刷新即可更新</span>
      <button id="updateYes" style="background:#fff;color:#1a73e8;border:none;padding:6px 14px;border-radius:6px;font-weight:600;cursor:pointer">刷新</button>
      <button id="updateNo" style="background:transparent;color:#fff;border:1px solid rgba(255,255,255,0.5);padding:6px 14px;border-radius:6px;cursor:pointer">暂不</button>
    `;
    document.body.appendChild(banner);
    document.getElementById('updateYes').onclick = () => { location.reload(); };
  }

  document.getElementById('updateNo').onclick = () => {
    banner.style.display = 'none';
    localStorage.setItem(DISMISSED_KEY + remoteVersion, '1');
  };
}

function setActiveToggle(containerId, value) {
  document.querySelectorAll(`#${containerId} button`).forEach((button) => {
    button.classList.toggle('active', button.dataset.value === value);
  });
}

function buildDetailResult(uni) {
  const userScore = parseInt(document.getElementById('scoreInput').value, 10) || 0;
  const category = document.getElementById('categorySelect').value;
  const major = hasSubMajors(category) ? document.getElementById('majorSelect').value : null;
  const admissionScores = getAdmissionScores(uni.name, category, currentDegree, major);
  const matchResult = evaluateMatch(userScore, admissionScores);
  return {
    university: uni,
    admissionScores,
    verdict: matchResult.verdict,
    verdictLabel: matchResult.label,
    verdictClass: matchResult.cssClass,
    avgScore: matchResult.avgScore,
    studyMode: currentStudyMode === 'all' ? null : currentStudyMode,
  };
}

function openUniversityDetail(uni) {
  openDetailPage(buildDetailResult(uni));
}

function populateSheetCategories(degree, selectedValue = '') {
  const select = document.getElementById('sheetCategorySelect');
  const options = document.getElementById('sheetCategoryOptions');
  const categories = getCategories(degree);
  select.innerHTML = categories.map((category) => `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`).join('');
  const fallback = categories.includes('工学') ? '工学' : categories[0];
  select.value = categories.includes(selectedValue) ? selectedValue : fallback;
  options.innerHTML = categories.map((category) => `<button type="button" data-value="${escapeHtml(category)}" role="radio">${escapeHtml(category)}</button>`).join('');
  setActiveToggle('sheetCategoryOptions', select.value);
}

function populateSheetMajors(category, selectedValue = '') {
  const row = document.getElementById('sheetMajorRow');
  const select = document.getElementById('sheetMajorSelect');
  const shouldShow = hasSubMajors(category);
  row.hidden = !shouldShow;
  if (!shouldShow) {
    select.innerHTML = '';
    renderSheetMajorOptions();
    return;
  }
  const majors = getMajorsForCategory(category);
  const currentMajor = selectedValue || document.getElementById('majorSelect').value;
  select.innerHTML = majors.map((major) => `<option value="${escapeHtml(major)}">${escapeHtml(major)}</option>`).join('');
  select.value = majors.includes(currentMajor) ? currentMajor : majors[0];
  renderSheetMajorOptions();
}

function initSheetMajorCombobox() {
  const dropdown = document.getElementById('sheetMajorSelectDisplay');
  const select = document.getElementById('sheetMajorSelect');
  if (!dropdown || !select) return;
  const trigger = dropdown.querySelector('.sheet-major-trigger');
  const input = dropdown.querySelector('.sheet-major-input');
  const panel = dropdown.querySelector('.sheet-major-panel');
  const render = () => {
    const selected = select.value;
    input.value = dropdown.classList.contains('open') ? '' : selected;
    input.placeholder = selected ? '' : '选择专业方向';
    panel.querySelectorAll('.sheet-major-option').forEach((item) => {
      item.setAttribute('aria-selected', item.dataset.value === selected ? 'true' : 'false');
    });
  };
  const close = () => {
    dropdown.classList.remove('open');
    trigger.setAttribute('aria-expanded', 'false');
    input.setAttribute('readonly', '');
    render();
  };
  const open = () => {
    dropdown.classList.add('open');
    trigger.setAttribute('aria-expanded', 'true');
    input.removeAttribute('readonly');
    input.value = '';
    input.placeholder = '搜索专业方向';
    input.focus();
    panel.querySelector(`[data-value="${CSS.escape(select.value)}"]`)?.scrollIntoView({ block: 'nearest' });
  };
  trigger.addEventListener('click', (event) => {
    event.stopPropagation();
    dropdown.classList.contains('open') ? close() : open();
  });
  input.addEventListener('input', () => {
    const query = input.value.trim().toLowerCase();
    panel.querySelectorAll('.sheet-major-option').forEach((item) => {
      item.hidden = Boolean(query) && !item.dataset.value.toLowerCase().includes(query);
    });
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
    if (event.key === 'Enter') {
      event.preventDefault();
      panel.querySelector('.sheet-major-option:not([hidden])')?.click();
    }
  });
  panel.addEventListener('mousedown', (event) => {
    event.preventDefault();
    const option = event.target.closest('.sheet-major-option');
    if (!option) return;
    select.value = option.dataset.value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    close();
  });
  input.addEventListener('blur', () => setTimeout(() => {
    if (!dropdown.contains(document.activeElement)) close();
  }, 120));
  select.addEventListener('change', render);
  document.addEventListener('click', (event) => {
    if (!dropdown.contains(event.target)) close();
  });
  dropdown._render = render;
  render();
}

function renderSheetMajorOptions() {
  const dropdown = document.getElementById('sheetMajorSelectDisplay');
  const select = document.getElementById('sheetMajorSelect');
  if (!dropdown || !select) return;
  dropdown.querySelector('.sheet-major-panel').innerHTML = [...select.options]
    .map((option) => `<button type="button" class="sheet-major-option" role="option" data-value="${escapeHtml(option.value)}" aria-selected="false">${escapeHtml(option.textContent)}</button>`)
    .join('');
  dropdown._render?.();
}

function populateSheetProvinces() {
  const source = document.getElementById('provinceSelect');
  const select = document.getElementById('sheetProvinceSelect');
  const options = document.getElementById('sheetProvinceOptions');
  select.innerHTML = [...source.options]
    .map((option) => `<option value="${escapeHtml(option.value)}">${escapeHtml(option.textContent)}</option>`)
    .join('');
  select.value = currentProvince;
  options.innerHTML = [...select.options]
    .map((option) => `<button type="button" data-value="${escapeHtml(option.value)}" role="radio">${escapeHtml(option.textContent)}</button>`)
    .join('');
  setActiveToggle('sheetProvinceOptions', select.value);
  updateSheetProvinceLabel();
}

function updateSheetProvinceLabel() {
  const select = document.getElementById('sheetProvinceSelect');
  const current = select.options[select.selectedIndex];
  document.getElementById('sheetProvinceCurrent').textContent = current?.textContent || '全部省份';
}

function currentSheetChoice(containerId) {
  return document.querySelector(`#${containerId} button.active`)?.dataset.value || 'all';
}

function updateHomeDashboard() {
  const score = parseInt(document.getElementById('scoreInput')?.value, 10) || 0;
  const category = document.getElementById('categorySelect')?.value || '工学';
  const major = hasSubMajors(category) ? document.getElementById('majorSelect')?.value : null;
  const match = matchUniversities(score, currentDegree, category, currentZone, major, currentProvince, currentStudyMode);
  const line = match.nationalLine?.score;
  const diff = typeof line === 'number' ? score - line : null;
  const degreeLabel = currentDegree === 'xueshuo' ? '学硕' : '专硕';
  const zoneLabel = currentZone === 'all' ? 'A/B 区' : `${currentZone} 区`;
  const modeLabel = currentStudyMode === 'all' ? '全日制' : currentStudyMode;

  document.getElementById('homeDegreeChip').textContent = `♧ ${degreeLabel}`;
  document.getElementById('homeCategoryChip').textContent = `♙ ${category}`;
  document.getElementById('homeZoneChip').textContent = `⌾ ${zoneLabel}`;
  document.getElementById('homeScoreState').textContent = diff === null ? '等待输入' : diff >= 0 ? '状态正热' : '再冲一点';
  document.getElementById('homeLineStatus').textContent = diff === null
    ? '输入分数，立即计算国家线差值'
    : diff >= 0 ? `✓ 超过 ${zoneLabel}${category}线 ${diff} 分` : `△ 距 ${zoneLabel}${category}线还差 ${Math.abs(diff)} 分`;
  document.getElementById('homeScoreNote').textContent = match.results.length
    ? `已为你准备好 ${match.results.length} 所院校`
    : '调整条件，发现更多可能';

  const recommendation = findUniversity('清华大学') || match.results[0]?.university;
  if (!recommendation) return;
  const recommendationResult = buildDetailResult(recommendation);
  const scores = recommendationResult.admissionScores?.map((item) => item.score).filter(Boolean) || [];
  const min = scores.length ? Math.min(...scores) : '—';
  const max = scores.length ? Math.max(...scores) : '—';
  document.getElementById('homeRecommendCard').dataset.uniName = recommendation.name;
  document.getElementById('homeRecommendName').textContent = recommendation.name;
  document.getElementById('homeRecommendMeta').textContent = `${category} · ${degreeLabel} · ${recommendation.zone}区 · ${modeLabel}`;
  document.getElementById('homeRecommendScore').textContent = `近 4 年院线 ${min} — ${max} 分`;
  document.getElementById('homeRecommendLevel').textContent = recommendation.level;
  document.getElementById('homeRecommendVerdict').textContent = recommendationResult.verdictLabel || '参考';
  document.getElementById('homeRecommendMeter').style.width = `${Math.max(22, Math.min(96, diff === null ? 72 : 58 + diff / 3))}%`;
}

function closeFilterSheet() {
  const sheet = document.getElementById('filterSheet');
  if (sheet.classList.contains('hidden')) return;
  clearTimeout(_filterCloseTimer);
  sheet.classList.add('is-closing');
  sheet.setAttribute('aria-hidden', 'true');
  _filterCloseTimer = setTimeout(() => {
    sheet.classList.add('hidden');
    sheet.classList.remove('is-closing');
  }, 260);
  restoreFooterNavAfterOverlay();
}

function openFilterSheet({ footerIndex = null } = {}) {
  _footerOverlayIndex = Number.isInteger(footerIndex) ? footerIndex : null;
  if (_footerOverlayIndex !== null) setFooterActiveIndex(_footerOverlayIndex);
  const category = document.getElementById('categorySelect').value;
  document.getElementById('sheetScoreInput').value = document.getElementById('scoreInput').value;
  document.getElementById('sheetDegreeSelect').value = currentDegree;
  setActiveToggle('sheetDegreeOptions', currentDegree);
  populateSheetCategories(currentDegree, category);
  populateSheetMajors(category, document.getElementById('majorSelect').value);
  populateSheetProvinces();
  setActiveToggle('sheetZoneToggle', currentZone);
  setActiveToggle('sheetStudyModeToggle', currentStudyMode);
  updateSheetEstimate();
  document.getElementById('sheetUniSearch').value = '';
  document.getElementById('sheetSearchMatches').innerHTML = '';
  const sheet = document.getElementById('filterSheet');
  clearTimeout(_filterCloseTimer);
  sheet.querySelector('.filter-sheet-panel').scrollTop = 0;
  sheet.classList.remove('hidden', 'is-closing');
  sheet.setAttribute('aria-hidden', 'false');
}

function updateSheetEstimate() {
  const score = parseInt(document.getElementById('sheetScoreInput').value, 10) || 0;
  const degree = document.getElementById('sheetDegreeSelect').value;
  const category = document.getElementById('sheetCategorySelect').value;
  const zone = currentSheetChoice('sheetZoneToggle');
  const studyMode = currentSheetChoice('sheetStudyModeToggle');
  const major = hasSubMajors(category) ? document.getElementById('sheetMajorSelect').value : null;
  const province = document.getElementById('sheetProvinceSelect').value || 'all';
  const result = category
    ? matchUniversities(score, degree, category, zone, major, province, studyMode)
    : { results: [] };
  document.getElementById('sheetMatchCount').textContent = `预计显示 ${result.results.length} 所院校`;
}

function renderSheetSearchMatches(query) {
  const container = document.getElementById('sheetSearchMatches');
  const normalized = query.trim().toLowerCase();
  if (!normalized) {
    container.innerHTML = '';
    return;
  }
  const matches = UNIVERSITIES
    .filter((uni) => uni.name.toLowerCase().includes(normalized) || uni.province.toLowerCase().includes(normalized))
    .slice(0, 5);
  container.innerHTML = matches.length
    ? matches.map((uni) => `<button type="button" class="sheet-search-result" data-uni-name="${escapeHtml(uni.name)}"><span><strong>${escapeHtml(uni.name)}</strong><small>${escapeHtml(uni.province)} · ${escapeHtml(uni.zone)}区</small></span><em>${escapeHtml(uni.level)}</em></button>`).join('')
    : '<p class="sheet-search-empty">没有找到相符院校</p>';
}

function applyFilterSheet() {
  const degree = document.getElementById('sheetDegreeSelect').value;
  const category = document.getElementById('sheetCategorySelect').value;
  const score = document.getElementById('sheetScoreInput').value;
  currentDegree = degree;
  setActiveToggle('degreeToggle', degree);
  updateCategorySelect();
  document.getElementById('categorySelect').value = category;
  checkMajorVisibility();
  if (hasSubMajors(category)) {
    document.getElementById('majorSelect').value = document.getElementById('sheetMajorSelect').value;
  }
  currentProvince = document.getElementById('sheetProvinceSelect').value || 'all';
  document.getElementById('provinceSelect').value = currentProvince;
  currentZone = currentSheetChoice('sheetZoneToggle');
  currentStudyMode = currentSheetChoice('sheetStudyModeToggle');
  setActiveToggle('zoneToggle', currentZone);
  setActiveToggle('studyModeToggle', currentStudyMode);
  document.getElementById('scoreInput').value = score;
  updateHomeDashboard();
  closeFilterSheet();
  doSearch();
}

// ==================== 我的页 ====================

function renderMyPage() {
  const auth = getMyAuthProfile();
  const profileName = document.getElementById('myProfileName');
  const profileMeta = document.getElementById('myProfileMeta');
  const authTitle = document.getElementById('myAuthTitle');
  const authDescription = document.getElementById('myAuthDescription');
  const authButton = document.getElementById('myOpenAuthBtn');
  const logoutButton = document.getElementById('myLogoutBtn');
  const authForm = document.getElementById('myAuthForm');
  const authCard = document.getElementById('myAuthCard');
  if (auth) {
    if (authCard) authCard.dataset.authState = 'signed-in';
    profileName.textContent = auth.username || '研友';
    profileMeta.textContent = auth.email ? `已登录 · ${auth.email}` : '已登录 · 云端同步已开启';
    authTitle.textContent = '账号已登录';
    authDescription.textContent = '学习记录、计划和 AI 建议会同步到当前账号。';
    authButton.hidden = true;
    authButton.disabled = false;
    logoutButton.hidden = false;
    if (authForm) authForm.classList.add('hidden');
  } else {
    if (authCard) authCard.dataset.authState = 'signed-out';
    profileName.textContent = '未登录';
    profileMeta.textContent = '登录后同步你的备考数据';
    authTitle.textContent = '登录后，学习数据不会丢';
    authDescription.textContent = '跨设备同步目标院校、学习计划与 AI 建议。';
    authButton.textContent = '登录 / 注册';
    authButton.hidden = false;
    authButton.disabled = false;
    logoutButton.hidden = true;
  }
  // 报考方案优先显示已确认的云端计划；本地目标仅保留为离线回退。
  const localTarget = getTargetScore() || {};
  const cloudTarget = normalizedAdmissionPlan(admissionPlanState.plan);
  const hasCloudTarget = Boolean(cloudTarget.university || cloudTarget.major || cloudTarget.score || cloudTarget.majorCode);
  const localDegree = localTarget.score ? (localTarget.degree === 'xueshuo' ? '学硕' : '专硕') : '学硕';
  const targetName = hasCloudTarget
    ? [cloudTarget.university, cloudTarget.major].filter(Boolean).join(' · ') || '已保存云端报考方案'
    : '北京邮电大学 · 软件工程';
  setText('myTargetPlanLabel', hasCloudTarget ? '已确认的云端报考方案' : '本机目标档案');
  setText('myTargetUniversity', targetName);
  setText('myTargetScore', hasCloudTarget ? (cloudTarget.score || '—') : (localTarget.score || '365'));
  setText('myTargetDegree', hasCloudTarget ? (cloudTarget.degree || '待补充') : localDegree);
  setText('myTargetCategory', hasCloudTarget ? (cloudTarget.category || '待补充') : (localTarget.category || '工学'));
  setText('myTargetPlanCode', hasCloudTarget ? (cloudTarget.majorCode || '已同步') : '083500');

  // 收藏院校：登录后仅展示当前账号的 MySQL 数据；离线时保留本机收藏。
  const cloudFavorites = cloudFavoritesForCurrentUser();
  const favs = favoriteRecordsForView();
  setText('myFavCount', String(favs.length));
  const favSyncStatus = document.getElementById('myFavSyncStatus');
  if (favSyncStatus) {
    favSyncStatus.textContent = !auth
      ? '本机收藏'
      : cloudFavorites?.loading
        ? '正在同步…'
        : cloudFavorites?.loaded
          ? '已同步'
          : '同步失败';
  }
  const favList = document.getElementById('myFavList');
  if (favList && favs.length === 0) {
    const emptyText = !auth
      ? '登录后可跨设备保存收藏院校。'
      : cloudFavorites?.loading
        ? '正在读取你的云端收藏…'
        : cloudFavorites?.error
          ? '暂时无法读取云端收藏，请稍后重试。'
          : '暂未收藏院校；在学校详情页点 ☆ 即可加入。';
    favList.innerHTML = `<p id="myFavEmpty" class="my-favorites-empty">${escapeHtml(emptyText)}</p>`;
  } else if (favList) {
    favList.innerHTML = favs.map((favorite) => {
      const name = favorite.universityName;
      const localUniversity = findUniversity(name);
      const province = favorite.province || localUniversity?.province || '';
      const level = favorite.level || localUniversity?.level || '';
      const zone = favorite.zone || localUniversity?.zone || '';
      const meta = [province, level, zone ? `${zone}区` : ''].filter(Boolean).join(' · ');
      return `<article class="my-favorite-row">
        <button class="my-favorite-item" type="button" data-uni-name="${escapeHtml(name)}"><span><strong>${escapeHtml(name)}</strong><small>${escapeHtml(meta || '已收藏院校')}</small></span></button>
        <button class="my-favorite-remove" type="button" data-uni-name="${escapeHtml(name)}" title="取消收藏" aria-label="取消收藏 ${escapeHtml(name)}">×</button>
      </article>`;
    }).join('');
  }

  // 浏览历史
  const history = getBrowseHistory();
  const hist = Array.isArray(history) ? history : [];
  const histList = document.getElementById('myHistoryList');
  const histEmpty = ensureMyListPlaceholder(histList, 'myHistoryEmpty');
  if (histList && hist.length === 0) {
    histList.innerHTML = '';
    histList.appendChild(histEmpty);
    histEmpty.style.display = '';
  } else if (histList) {
    histEmpty.style.display = 'none';
    histList.innerHTML = hist.map(name => {
      const uni = findUniversity(name);
      const meta = uni ? `${uni.province} · ${uni.zone}区` : '';
      return `<button class="my-list-item" type="button" data-uni-name="${escapeHtml(name)}">
        <div class="my-list-item-main"><strong>${escapeHtml(name)}</strong><small>${meta}</small></div>
        <div class="my-list-item-actions">
          <span class="my-list-item-badge">${uni ? uni.level : ''}</span>
        </div>
      </button>`;
    }).join('');
    histList.appendChild(histEmpty);
  }
  renderMyStudyData();
}

function ensureMyListPlaceholder(list, id) {
  if (!list) return document.createElement('div');
  let placeholder = document.getElementById(id);
  if (!placeholder) {
    placeholder = document.createElement('div');
    placeholder.id = id;
  }
  return placeholder;
}

function initMyPageEvents() {
  // 编辑目标
  document.getElementById('myEditTargetBtn').addEventListener('click', async () => {
    if (admissionPlanSaving) return;
    const localTarget = getTargetScore() || {};
    const cloudTarget = normalizedAdmissionPlan(admissionPlanState.plan);
    const isCloud = Boolean(getMyAuthProfile());
    const currentDegree = cloudTarget.degree.includes('专') ? 'zhuanshuo'
      : cloudTarget.degree.includes('学') ? 'xueshuo'
        : (localTarget.degree || 'xueshuo');
    const newScore = prompt('请输入目标分数（0-500）：', cloudTarget.score || localTarget.score || '');
    if (newScore === null) return;
    const score = parseInt(newScore, 10);
    if (isNaN(score) || score < 0 || score > 500) { alert('请输入 0-500 之间的分数'); return; }

    const degree = confirm(`当前为${currentDegree === 'xueshuo' ? '学硕' : '专硕'}。点击「确定」选择学硕，点击「取消」选择专硕`) ? 'xueshuo' : 'zhuanshuo';

    const categories = getCategories(degree);
    const catList = categories.join(' / ');
    const category = prompt(`请输入目标门类（${catList}）：`, cloudTarget.category || localTarget.category || '工学');
    if (!category || !categories.includes(category)) {
      alert(`无效门类。可选：${catList}`);
      return;
    }

    const nextLocalTarget = { score, degree, category };
    if (!isCloud) {
      saveTargetScore(nextLocalTarget);
      renderMyPage();
      return;
    }

    admissionPlanSaving = true;
    try {
      const nextPlan = {
        ...(admissionPlanState.plan && typeof admissionPlanState.plan === 'object' ? admissionPlanState.plan : {}),
        targetScore: score,
        degree: degree === 'xueshuo' ? '学硕' : '专硕',
        category,
      };
      const response = await updateUserPlan('admission', nextPlan, admissionPlanState.revision);
      admissionPlanState = {
        plan: response?.plan || nextPlan,
        revision: Number(response?.revision ?? admissionPlanState.revision),
        updatedAt: response?.updatedAt || admissionPlanState.updatedAt,
      };
      saveTargetScore(nextLocalTarget);
      renderPrepPlanMeta();
      renderMyPage();
    } catch (error) {
      if (error instanceof StudyApiError && error.status === 409) await refreshAuthenticatedData();
      alert(error instanceof Error ? `报考方案同步失败：${error.message}` : '报考方案同步失败，请稍后重试。');
    } finally {
      admissionPlanSaving = false;
    }
  });

  // 收藏列表：点击跳转详情 / 删除
  document.getElementById('myFavList').addEventListener('click', async (e) => {
    const delBtn = e.target.closest('.my-favorite-remove');
    if (delBtn) {
      e.stopPropagation();
      await toggleUniversityFavorite(delBtn.dataset.uniName);
      return;
    }
    const item = e.target.closest('.my-favorite-item');
    if (item) {
      const uni = findUniversity(item.dataset.uniName);
      if (uni) {
        const result = buildDetailResult(uni);
        openDetailPage(result);
      }
    }
  });

  // 浏览历史：点击跳转详情
  document.getElementById('myHistoryList').addEventListener('click', (e) => {
    const item = e.target.closest('.my-list-item');
    if (item) {
      const uni = findUniversity(item.dataset.uniName);
      if (uni) {
        const result = buildDetailResult(uni);
        openDetailPage(result);
      }
    }
  });

  // 清空历史
  document.getElementById('myClearHistoryBtn').addEventListener('click', () => {
    if (confirm('确定清空所有浏览记录？')) {
      clearBrowseHistory();
      renderMyPage();
    }
  });

  // 快捷操作
  document.getElementById('myOpenDataBtn').addEventListener('click', () => openEditModal());
  document.getElementById('myOpenDataBtn2').addEventListener('click', () => openEditModal());
  document.getElementById('myExportBtn').addEventListener('click', exportAllData);
  document.getElementById('myShareBtn').addEventListener('click', () => {
    const url = location.href;
    if (navigator.share) {
      navigator.share({ title: '考研择校助手', url }).catch(() => {});
    } else {
      navigator.clipboard.writeText(url).then(() => alert('链接已复制到剪贴板！')).catch(() => alert('复制失败，请手动复制地址栏链接'));
    }
  });
  document.getElementById('myFeedbackBtn').addEventListener('click', () => {
    window.open('https://github.com/Forever322/kaoyan-app/issues/new', '_blank');
  });
}
