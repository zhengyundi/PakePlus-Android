(() => {
  "use strict";

  const STORAGE_KEY = "agQuiz:v2:state";
  const GROUP_COUNT = 30;
  const GROUP_SIZE = 20;
  const RETRY_SIZE = 20;
  const TYPE_NAMES = { single: "单选题", multiple: "多选题", judge: "判断题" };
  const questions = Array.isArray(window.QUESTION_BANK) ? window.QUESTION_BANK : [];
  const questionById = new Map(questions.map((question) => [question.id, question]));
  const byType = Object.fromEntries(
    Object.keys(TYPE_NAMES).map((type) => [type, questions.filter((question) => question.type === type)])
  );
  const groups = Array.from({ length: GROUP_COUNT }, (_, index) => ({
    index,
    ids: [
      ...byType.single.slice(index * 8, index * 8 + 8),
      ...byType.multiple.slice(index * 4, index * 4 + 4),
      ...byType.judge.slice(index * 8, index * 8 + 8),
    ].map((question) => question.id),
  }));
  const $ = (id) => document.getElementById(id);
  const viewIds = ["home-view", "quiz-view", "complete-view", "mistakes-view"];
  let storageEnabled = true;
  let loadNotice = "";
  let toastTimer;
  let activeSession = null;
  let completionContext = null;
  let draftSelections = new Set();
  let state = loadState();

  function emptyState() {
    return { version: 2, last: null, groups: {}, retry: null, mistakes: {} };
  }

  function isObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function normalizeSelection(value, question) {
    if (typeof value !== "string") return "";
    const validKeys = new Set(question.options.map((option) => option.key));
    return [...new Set(value.toUpperCase().split(""))]
      .filter((key) => validKeys.has(key))
      .sort()
      .join("");
  }

  function validDate(value) {
    return typeof value === "string" && !Number.isNaN(Date.parse(value))
      ? value
      : new Date(0).toISOString();
  }

  function sanitizeResponses(rawResponses, ids) {
    const responses = {};
    if (!isObject(rawResponses)) return responses;
    for (const id of ids) {
      const raw = rawResponses[id];
      const question = questionById.get(id);
      if (!isObject(raw) || !question) continue;
      const selected = normalizeSelection(raw.selected, question);
      if (!selected) continue;
      responses[id] = {
        selected,
        correct: selected === question.answer,
        answeredAt: validDate(raw.answeredAt),
      };
    }
    return responses;
  }

  function sanitizeState(raw) {
    if (!isObject(raw) || raw.version !== 2) throw new Error(" unsupported state");
    const clean = emptyState();

    if (isObject(raw.groups)) {
      for (const group of groups) {
        const key = String(group.index);
        const rawGroup = raw.groups[key];
        if (!isObject(rawGroup)) continue;
        clean.groups[key] = {
          index: Number.isInteger(rawGroup.index)
            ? Math.min(GROUP_SIZE - 1, Math.max(0, rawGroup.index))
            : 0,
          responses: sanitizeResponses(rawGroup.responses, group.ids),
        };
      }
    }

    if (isObject(raw.retry)) {
      const ids = [...new Set(raw.retry.ids)]
        .filter((id) => typeof id === "string" && questionById.has(id))
        .slice(0, RETRY_SIZE);
      if (ids.length) {
        const filterType = ["all", ...Object.keys(TYPE_NAMES)].includes(raw.retry.filterType)
          ? raw.retry.filterType
          : "all";
        const groupIndex = Number.isInteger(raw.retry.groupIndex)
          && raw.retry.groupIndex >= 0
          && raw.retry.groupIndex < GROUP_COUNT
          ? raw.retry.groupIndex
          : null;
        clean.retry = {
          ids,
          index: Number.isInteger(raw.retry.index)
            ? Math.min(ids.length - 1, Math.max(0, raw.retry.index))
            : 0,
          responses: sanitizeResponses(raw.retry.responses, ids),
          filterType,
          groupIndex,
        };
      }
    }

    if (isObject(raw.mistakes)) {
      for (const question of questions) {
        const rawMistake = raw.mistakes[question.id];
        if (!isObject(rawMistake)) continue;
        if (rawMistake.status === "mastered") continue;
        const selected = normalizeSelection(rawMistake.lastSelected, question);
        if (!selected) continue;
        const errorCount = Math.max(1, Math.floor(Number(rawMistake.errorCount) || 1));
        clean.mistakes[question.id] = {
          errorCount,
          lastSelected: selected,
          updatedAt: validDate(rawMistake.updatedAt),
        };
      }
    }

    if (isObject(raw.last)) {
      if (raw.last.kind === "retry" && clean.retry) {
        clean.last = { kind: "retry" };
      } else if (
        raw.last.kind === "group"
        && Number.isInteger(raw.last.groupIndex)
        && raw.last.groupIndex >= 0
        && raw.last.groupIndex < GROUP_COUNT
      ) {
        clean.last = { kind: "group", groupIndex: raw.last.groupIndex };
      }
    }
    return clean;
  }

  function loadState() {
    let raw;
    try {
      raw = localStorage.getItem(STORAGE_KEY);
    } catch {
      storageEnabled = false;
      return emptyState();
    }
    if (!raw) return emptyState();
    try {
      return sanitizeState(JSON.parse(raw));
    } catch {
      loadNotice = "检测到无法读取的本机记录，已安全重置。新的答题记录会重新保存。";
      return emptyState();
    }
  }

  function updateStorageWarning() {
    $("storage-warning").hidden = storageEnabled;
    if (!storageEnabled) {
      $("storage-warning").textContent = "当前浏览器无法保存本机记录。本次可正常答题，但关闭页面后进度可能丢失。";
    }
  }

  function saveState() {
    updateHeaderStats();
    if (!storageEnabled) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      storageEnabled = false;
      updateStorageWarning();
    }
  }

  function makeElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function showToast(message) {
    clearTimeout(toastTimer);
    const toast = $("toast");
    toast.textContent = message;
    toast.hidden = false;
    toastTimer = setTimeout(() => {
      toast.hidden = true;
    }, 3200);
  }

  function allMainResponses() {
    return groups.flatMap((group) => {
      const saved = state.groups[String(group.index)];
      return saved ? Object.values(saved.responses) : [];
    });
  }

  function mistakeCount() {
    return Object.keys(state.mistakes).length;
  }

  function updateHeaderStats() {
    const responses = allMainResponses();
    const correct = responses.filter((response) => response.correct).length;
    const pending = mistakeCount();
    $("stat-total").textContent = String(questions.length);
    $("stat-answered").textContent = String(responses.length);
    $("stat-correct").textContent = String(correct);
    $("stat-pending").textContent = String(pending);
    $("header-pending-count").textContent = String(pending);
  }

  function switchView(viewName) {
    for (const id of viewIds) $(id).hidden = id !== `${viewName}-view`;
    const mistakeArea = viewName === "mistakes"
      || (activeSession?.kind === "retry" && ["quiz", "complete"].includes(viewName));
    $("home-nav").classList.toggle("is-active", !mistakeArea);
    $("mistakes-nav").classList.toggle("is-active", mistakeArea);
    updateHeaderStats();
    window.scrollTo(0, 0);
  }

  function renderHome() {
    updateHeaderStats();
    const grid = $("group-grid");
    grid.replaceChildren();
    for (const group of groups) {
      const saved = state.groups[String(group.index)];
      const answered = saved ? Object.keys(saved.responses).length : 0;
      const status = answered === 0 ? "未开始" : answered === GROUP_SIZE ? "已完成" : "进行中";
      const button = makeElement("button", "group-button");
      button.type = "button";
      if (answered === GROUP_SIZE) button.classList.add("is-complete");
      if (state.last?.kind === "group" && state.last.groupIndex === group.index) {
        button.classList.add("is-current");
      }
      button.setAttribute("aria-label", `第 ${group.index + 1} 组，已答 ${answered} 题，共 20 题，${status}`);
      button.append(
        makeElement("strong", "", `第 ${group.index + 1} 组`),
        makeElement("span", "group-progress", `已答 ${answered} / 20 题`),
        makeElement("span", "group-status", status)
      );
      button.addEventListener("click", () => startGroup(group.index));
      grid.append(button);
    }

    if (!state.last) {
      $("continue-label").textContent = "开始练习";
      $("last-session-description").textContent = "从第 1 组开始";
    } else if (state.last.kind === "group") {
      const index = state.last.groupIndex;
      const answered = Object.keys(state.groups[String(index)]?.responses || {}).length;
      $("continue-label").textContent = `继续第 ${index + 1} 组`;
      $("last-session-description").textContent = `已答 ${answered} / 20 题`;
    } else if (state.retry) {
      $("continue-label").textContent = "继续错题重练";
      $("last-session-description").textContent = `第 ${state.retry.index + 1} / ${state.retry.ids.length} 题`;
    }
  }

  function goHome() {
    activeSession = null;
    completionContext = null;
    draftSelections.clear();
    renderHome();
    switchView("home");
  }

  function startGroup(groupIndex) {
    const group = groups[groupIndex];
    if (!group) return;
    const key = String(groupIndex);
    if (!state.groups[key]) state.groups[key] = { index: 0, responses: {} };
    activeSession = { kind: "group", groupIndex, ids: group.ids, data: state.groups[key] };
    state.last = { kind: "group", groupIndex };
    draftSelections.clear();
    saveState();
    renderQuestion();
    switchView("quiz");
  }

  function resumeLast() {
    if (state.last?.kind === "group") {
      startGroup(state.last.groupIndex);
    } else if (state.last?.kind === "retry" && state.retry) {
      activeSession = {
        kind: "retry",
        ids: state.retry.ids,
        data: state.retry,
        filterType: state.retry.filterType,
        groupIndex: state.retry.groupIndex,
      };
      draftSelections.clear();
      renderQuestion();
      switchView("quiz");
    } else {
      startGroup(0);
    }
  }

  function currentQuestion() {
    if (!activeSession) return null;
    return questionById.get(activeSession.ids[activeSession.data.index]);
  }

  function formatAnswer(question, selected) {
    if (!selected) return "未作答";
    return selected.split("").map((key) => {
      const option = question.options.find((item) => item.key === key);
      return `${key}. ${option ? option.text : key}`;
    }).join("\n");
  }

  function renderQuestion() {
    const question = currentQuestion();
    if (!question || !activeSession) return;
    const { data, ids, kind, groupIndex } = activeSession;
    const response = data.responses[question.id];
    const answered = Object.keys(data.responses).length;
    draftSelections = new Set();

    $("quiz-back").textContent = kind === "retry" ? "返回错题库" : "返回选题";
    $("quiz-title").textContent = kind === "group"
      ? `第 ${groupIndex + 1} 组`
      : groupIndex !== null && groupIndex !== undefined
        ? `第 ${groupIndex + 1} 组错题重练`
        : "错题重练";
    $("quiz-progress-text").textContent = `第 ${data.index + 1} / ${ids.length} 题`;
    $("quiz-answered-text").textContent = `已答 ${answered} 题`;
    $("question-type").textContent = TYPE_NAMES[question.type];
    $("question-number").textContent = `大纲编号 ${question.no}`;
    $("question-stem").textContent = question.stem;
    $("multiple-hint").hidden = question.type !== "multiple" || Boolean(response);
    $("multiple-actions").hidden = question.type !== "multiple" || Boolean(response);
    renderOptions(question, response);
    renderFeedback(question, response);

    $("prev-question").disabled = data.index === 0;
    const onLast = data.index === ids.length - 1;
    $("next-question").textContent = onLast
      ? answered === ids.length
        ? kind === "group" ? "查看本组结果" : "查看重练结果"
        : "完成本次练习"
      : "下一题";
    updateHeaderStats();
  }

  function renderOptions(question, response) {
    const list = $("options-list");
    list.replaceChildren();
    for (const option of question.options) {
      const selected = response
        ? response.selected.includes(option.key)
        : draftSelections.has(option.key);
      const isCorrectAnswer = question.answer.includes(option.key);
      const button = makeElement("button", "option-button");
      button.type = "button";
      button.dataset.key = option.key;
      button.setAttribute("aria-pressed", String(selected));
      button.disabled = Boolean(response);
      if (selected) button.classList.add("is-selected");
      let stateText = "";
      if (response) {
        if (isCorrectAnswer) {
          button.classList.add("is-correct");
          stateText = selected ? "已选，正确" : "正确答案";
        }
        if (selected && !isCorrectAnswer) {
          button.classList.add("is-incorrect");
          stateText = "错选";
        }
      }
      button.append(
        makeElement("span", "option-key", option.key),
        makeElement("span", "option-text", option.text),
        makeElement("span", "option-state", stateText)
      );
      button.setAttribute(
        "aria-label",
        `${option.key}. ${option.text}${stateText ? `，${stateText}` : ""}`
      );
      button.addEventListener("click", () => {
        if (question.type === "multiple") {
          if (draftSelections.has(option.key)) draftSelections.delete(option.key);
          else draftSelections.add(option.key);
          updateDraftOptions();
        } else {
          submitAnswer(question, [option.key]);
        }
      });
      list.append(button);
    }
    $("submit-multiple").disabled = draftSelections.size === 0;
  }

  function updateDraftOptions() {
    for (const button of $("options-list").querySelectorAll(".option-button")) {
      const selected = draftSelections.has(button.dataset.key);
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-pressed", String(selected));
    }
    $("submit-multiple").disabled = draftSelections.size === 0;
  }

  function renderFeedback(question, response) {
    const feedback = $("feedback");
    feedback.hidden = !response;
    if (!response) return;
    feedback.classList.toggle("is-wrong", !response.correct);
    $("feedback-title").textContent = response.correct ? "回答正确" : "回答错误";
    $("feedback-user-answer").textContent = formatAnswer(question, response.selected);
    $("feedback-correct-answer").textContent = formatAnswer(question, question.answer);
    $("feedback-basis").textContent = question.basis || "原题库未提供答案依据。";
  }

  function submitAnswer(question, keys) {
    if (!activeSession || activeSession.data.responses[question.id]) return;
    const selected = [...keys].sort().join("");
    if (!selected) return;
    const correct = selected === question.answer;
    const now = new Date().toISOString();
    activeSession.data.responses[question.id] = { selected, correct, answeredAt: now };

    if (!correct) {
      const previous = state.mistakes[question.id];
      state.mistakes[question.id] = {
        errorCount: (previous?.errorCount || 0) + 1,
        lastSelected: selected,
        updatedAt: now,
      };
    } else if (activeSession.kind === "retry") {
      delete state.mistakes[question.id];
    }

    saveState();
    renderQuestion();
  }

  function goToQuestion(index) {
    if (!activeSession) return;
    activeSession.data.index = Math.min(activeSession.ids.length - 1, Math.max(0, index));
    draftSelections.clear();
    saveState();
    renderQuestion();
    window.scrollTo(0, 0);
  }

  function nextQuestion() {
    if (!activeSession) return;
    if (activeSession.data.index < activeSession.ids.length - 1) {
      goToQuestion(activeSession.data.index + 1);
      return;
    }
    const unanswered = activeSession.ids.filter((id) => !activeSession.data.responses[id]);
    if (unanswered.length) {
      goToQuestion(activeSession.ids.indexOf(unanswered[0]));
      showToast(`还有 ${unanswered.length} 题未作答，已定位到第一道未答题。`);
      return;
    }
    showCompletion();
  }

  function retryCandidates(filterType = "all", groupIndex = null) {
    const allowedIds = groupIndex === null ? null : new Set(groups[groupIndex].ids);
    return Object.entries(state.mistakes)
      .filter(([id]) => {
        const question = questionById.get(id);
        return question
          && (filterType === "all" || question.type === filterType)
          && (!allowedIds || allowedIds.has(id));
      })
      .sort(([idA, a], [idB, b]) => a.updatedAt.localeCompare(b.updatedAt) || idA.localeCompare(idB));
  }

  function startRetry(filterType = "all", groupIndex = null) {
    const ids = retryCandidates(filterType, groupIndex).slice(0, RETRY_SIZE).map(([id]) => id);
    if (!ids.length) {
      showToast("当前范围没有错题。");
      return;
    }
    state.retry = { ids, index: 0, responses: {}, filterType, groupIndex };
    state.last = { kind: "retry" };
    activeSession = { kind: "retry", ids, data: state.retry, filterType, groupIndex };
    draftSelections.clear();
    saveState();
    renderQuestion();
    switchView("quiz");
  }

  function showCompletion() {
    if (!activeSession) return;
    const { kind, ids, data, groupIndex, filterType } = activeSession;
    const responses = ids.map((id) => data.responses[id]).filter(Boolean);
    const correct = responses.filter((response) => response.correct).length;
    const pending = ids.filter((id) => state.mistakes[id]).length;
    const remaining = kind === "retry" ? retryCandidates(filterType, groupIndex).length : 0;
    const allClear = kind === "retry" && mistakeCount() === 0;
    const scopeClear = kind === "retry" && remaining === 0 && !allClear;
    completionContext = { kind, groupIndex, filterType, allClear, scopeClear };

    if (kind === "group") {
      $("complete-title").textContent = `第 ${groupIndex + 1} 组练习结果`;
      $("complete-description").textContent = `本组 ${ids.length} 题均已完成作答，答错题目已按题型收入错题库。`;
    } else if (allClear) {
      $("complete-title").textContent = "错题已全部答对";
      $("complete-description").textContent = "错题库已清空，可以从第 1 组重新开始答题。";
    } else if (scopeClear) {
      $("complete-title").textContent = "本组错题已全部答对";
      $("complete-description").textContent = "错题库中还有本组以外的错题，可继续练习。";
    } else {
      $("complete-title").textContent = "错题重练结果";
      $("complete-description").textContent = `本轮 ${ids.length} 题均已完成作答，答对的题目已从错题库移除。`;
    }
    $("complete-correct").textContent = String(correct);
    $("complete-wrong").textContent = String(responses.length - correct);
    $("complete-pending").textContent = String(kind === "group" ? pending : remaining);

    if (kind === "group") {
      $("complete-next").textContent = groupIndex === GROUP_COUNT - 1 ? "返回选题" : "下一组";
      $("complete-next").disabled = false;
      $("complete-retry").textContent = "重练本组错题";
      $("complete-retry").disabled = pending === 0;
      $("complete-home").textContent = "返回选题";
    } else if (allClear) {
      $("complete-next").textContent = "重新开始答题";
      $("complete-next").disabled = false;
      $("complete-retry").textContent = "查看错题库";
      $("complete-retry").disabled = false;
      $("complete-home").textContent = "返回首页";
    } else if (scopeClear) {
      $("complete-next").textContent = "查看错题库";
      $("complete-next").disabled = false;
      $("complete-retry").textContent = "查看错题库";
      $("complete-retry").disabled = false;
      $("complete-home").textContent = "返回首页";
    } else {
      $("complete-next").textContent = "再练剩余错题";
      $("complete-next").disabled = false;
      $("complete-retry").textContent = "查看错题库";
      $("complete-retry").disabled = false;
      $("complete-home").textContent = "返回首页";
    }
    switchView("complete");
  }

  function openMistakes() {
    activeSession = null;
    completionContext = null;
    draftSelections.clear();
    renderMistakes();
    switchView("mistakes");
  }

  function renderMistakes() {
    const filterType = $("mistake-type-filter").value;
    const entries = Object.entries(state.mistakes)
      .map(([id, mistake]) => ({ question: questionById.get(id), mistake }))
      .filter((entry) => entry.question)
      .filter(({ question }) => filterType === "all" || question.type === filterType)
      .sort((a, b) => b.mistake.updatedAt.localeCompare(a.mistake.updatedAt)
        || a.question.id.localeCompare(b.question.id, "zh-CN", { numeric: true }));
    const pendingCount = retryCandidates(filterType).length;

    $("mistake-count").textContent = `显示 ${entries.length} 题，错题库共 ${mistakeCount()} 题`;
    $("start-retry").textContent = `答错题（${pendingCount}）`;
    $("start-retry").disabled = pendingCount === 0;
    const list = $("mistake-list");
    list.replaceChildren();

    if (!entries.length) {
      const hasAny = mistakeCount() > 0;
      const empty = makeElement("div", "empty-state");
      empty.append(
        makeElement("h2", "", hasAny ? "当前筛选条件下暂无题目" : "错题库暂无记录"),
        makeElement(
          "p",
          "",
          hasAny ? "可切换题目类型查看其他记录。" : "练习中答错的题目会自动分类收录在这里。"
        )
      );
      if (!hasAny && state.last?.kind === "retry") {
        const restart = makeElement("button", "button button-primary", "重新开始答题");
        restart.type = "button";
        restart.addEventListener("click", () => openResetDialog("restart"));
        empty.append(restart);
      }
      list.append(empty);
      return;
    }

    for (const { question, mistake } of entries) {
      const card = makeElement("article", "mistake-card");
      const header = makeElement("header", "mistake-card-header");
      const meta = makeElement("div", "mistake-card-meta");
      meta.append(
        makeElement("span", "", `大纲编号 ${question.no}`),
        makeElement("span", "", `错误 ${mistake.errorCount} 次`)
      );
      header.append(makeElement("span", "type-badge", TYPE_NAMES[question.type]), meta);

      const answers = makeElement("div", "mistake-answers");
      const recent = makeElement("div");
      recent.append(
        makeElement("span", "", "最近作答"),
        makeElement("strong", "", formatAnswer(question, mistake.lastSelected))
      );
      const correct = makeElement("div");
      correct.append(
        makeElement("span", "", "正确答案"),
        makeElement("strong", "", formatAnswer(question, question.answer))
      );
      answers.append(recent, correct);

      const details = makeElement("details");
      details.append(
        makeElement("summary", "", "查看答案依据"),
        makeElement("p", "", question.basis || "原题库未提供答案依据。")
      );
      card.append(
        header,
        makeElement("h2", "mistake-stem", question.stem),
        answers,
        details
      );
      list.append(card);
    }
  }

  function clearProgress() {
    state = emptyState();
    activeSession = null;
    completionContext = null;
    draftSelections.clear();
    if (storageEnabled) {
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch {
        storageEnabled = false;
        updateStorageWarning();
      }
    }
    renderHome();
    switchView("home");
    showToast("本机答题记录已清空。");
  }

  function restartQuiz() {
    state.groups = {};
    state.retry = null;
    state.last = null;
    completionContext = null;
    saveState();
    startGroup(0);
    showToast("已从第 1 组重新开始答题。");
  }

  let resetDialogMode = "clear";

  function openResetDialog(mode) {
    resetDialogMode = mode;
    const restarting = mode === "restart";
    $("reset-title").textContent = restarting ? "确认重新开始答题" : "确认清空本机记录";
    $("reset-description").textContent = restarting
      ? "将清空 30 个题组已答记录，并从第 1 组重新开始答题。此操作无法撤销。"
      : "所有题组进度、答题结果和错题历史都将被删除，此操作无法撤销。";
    $("confirm-reset").textContent = restarting ? "重新开始" : "确认清空";
    $("reset-dialog").showModal();
  }

  function bindEvents() {
    $("brand-home").addEventListener("click", goHome);
    $("home-nav").addEventListener("click", goHome);
    $("mistakes-nav").addEventListener("click", openMistakes);
    $("continue-button").addEventListener("click", resumeLast);
    $("quiz-back").addEventListener("click", () => {
      if (activeSession?.kind === "retry") openMistakes();
      else goHome();
    });
    $("prev-question").addEventListener("click", () => {
      if (activeSession) goToQuestion(activeSession.data.index - 1);
    });
    $("next-question").addEventListener("click", nextQuestion);
    $("submit-multiple").addEventListener("click", () => {
      const question = currentQuestion();
      if (question) submitAnswer(question, [...draftSelections]);
    });
    $("complete-next").addEventListener("click", () => {
      if (!completionContext) return;
      if (completionContext.kind === "group") {
        if (completionContext.groupIndex === GROUP_COUNT - 1) goHome();
        else startGroup(completionContext.groupIndex + 1);
      } else if (completionContext.allClear) {
        openResetDialog("restart");
      } else if (completionContext.scopeClear) {
        openMistakes();
      } else {
        startRetry(completionContext.filterType, completionContext.groupIndex);
      }
    });
    $("complete-retry").addEventListener("click", () => {
      if (!completionContext) return;
      if (completionContext.kind === "group") startRetry("all", completionContext.groupIndex);
      else openMistakes();
    });
    $("complete-home").addEventListener("click", goHome);
    $("mistake-type-filter").addEventListener("change", renderMistakes);
    $("start-retry").addEventListener("click", () => startRetry($("mistake-type-filter").value));
    $("reset-progress").addEventListener("click", () => openResetDialog("clear"));
    $("reset-dialog").addEventListener("close", (event) => {
      if (event.target.returnValue !== "confirm") return;
      if (resetDialogMode === "restart") restartQuiz();
      else clearProgress();
    });
  }

  function initialize() {
    bindEvents();
    updateStorageWarning();
    if (questions.length !== 600 || groups.some((group) => group.ids.length !== GROUP_SIZE)) {
      $("continue-button").disabled = true;
      $("group-grid").replaceChildren();
      $("group-grid").append(
        makeElement("div", "empty-state", "题库加载失败，请确认 questions.js 与本页面位于同一目录后重新打开。")
      );
      switchView("home");
      return;
    }
    renderHome();
    switchView("home");
    if (loadNotice) showToast(loadNotice);
  }

  initialize();
})();
