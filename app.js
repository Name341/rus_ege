(() => {
  "use strict";

  const PROGRESS_KEY = "russian-ege-trainer-progress-v1";
  const IMPORT_KEY = "russian-ege-trainer-import-v1";
  const RETRY_KEY = "russian-ege-trainer-retries-v1";
  const RETRY_GAP = 3;
  const vowels = /[аеёиоуыэюя]/iu;
  const elements = {
    topicList: document.getElementById("topic-list"),
    topicSelect: document.getElementById("topic-select"),
    totalLabel: document.getElementById("total-label"),
    eyebrow: document.getElementById("card-eyebrow"),
    title: document.getElementById("card-title"),
    counter: document.getElementById("counter"),
    exercise: document.getElementById("exercise"),
    theoryCard: document.getElementById("theory-card"),
    theoryText: document.getElementById("theory-text"),
    theoryPage: document.getElementById("theory-page"),
    importer: document.getElementById("import-file"),
    importButton: document.getElementById("import-button"),
    message: document.getElementById("message")
  };

  function readStorage(key, fallback) {
    try {
      return JSON.parse(localStorage.getItem(key)) || fallback;
    } catch {
      return fallback;
    }
  }

  function saveStorage(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      showMessage("Не удалось сохранить данные в браузере.");
      return false;
    }
  }

  function validateData(data) {
    if (!data || !Array.isArray(data.topics) || !Array.isArray(data.cards)) {
      throw new Error("Нужны массивы topics и cards.");
    }
    const topics = new Set();
    for (const topic of data.topics) {
      if (!topic || typeof topic.id !== "string" || !topic.id || typeof topic.title !== "string" || !topic.title || topics.has(topic.id)) {
        throw new Error("У каждой темы должны быть уникальный id и название.");
      }
      if (topic.theory && (!Array.isArray(topic.theory) || topic.theory.some(item => !item || (typeof item.text !== "string" && typeof item.image !== "string")))) {
        throw new Error("Теория должна быть массивом фрагментов с текстом или изображением.");
      }
      topics.add(topic.id);
    }
    const ids = new Set();
    for (const card of data.cards) {
      if (!card || typeof card.id !== "string" || !card.id || ids.has(card.id) || !topics.has(card.topicId)) {
        throw new Error("Проверь id карточек и их привязку к темам.");
      }
      if (typeof card.prompt !== "string" || !card.prompt || !["stress", "input", "choice"].includes(card.type)) {
        throw new Error("Проверь тип и формулировку задания.");
      }
      if (card.type === "stress") {
        if (typeof card.word !== "string" || !Number.isInteger(card.answer) ||
            card.answer < 0 || card.answer >= Array.from(card.word).length ||
            !vowels.test(Array.from(card.word)[card.answer])) {
          throw new Error("Для ударения укажи слово и индекс ударной гласной.");
        }
      } else if (card.type === "input") {
        const answers = Array.isArray(card.answer) ? card.answer : [card.answer];
        if (typeof card.display !== "string" || !answers.length || answers.some(value => typeof value !== "string" || !value.trim())) {
          throw new Error("Для текстового задания укажи display и непустой answer.");
        }
      } else if (!Array.isArray(card.options) || card.options.length < 2 ||
                 card.options.some(option => typeof option !== "string") ||
                 typeof card.answer !== "string" || !card.options.includes(card.answer)) {
        throw new Error("Для выбора укажи options и ответ из этого списка.");
      }
      ids.add(card.id);
    }
    return data;
  }

  const base = validateData(window.TRAINER_DATA);
  let imported = readStorage(IMPORT_KEY, { topics: [], cards: [] });
  try { validateData(imported); } catch { imported = { topics: [], cards: [] }; }
  const progress = readStorage(PROGRESS_KEY, {});
  const savedSessions = readStorage(RETRY_KEY, {});
  const sessions = savedSessions && typeof savedSessions === "object" && !Array.isArray(savedSessions) ? savedSessions : {};
  const state = { topicId: "all", cards: [], pool: [], repeats: [], index: 0, selected: null, checked: false, theoryVisible: false };
  let messageTimer;
  let theoryRevision = 0;

  function allData() {
    const topics = new Map(base.topics.map(topic => [topic.id, topic]));
    for (const topic of imported.topics) topics.set(topic.id, topic);
    const cards = new Map(base.cards.map(card => [card.id, card]));
    for (const card of imported.cards) cards.set(card.id, card);
    return { topics: [...topics.values()], cards: [...cards.values()] };
  }

  function shuffle(items) {
    for (let i = items.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [items[i], items[j]] = [items[j], items[i]];
    }
    return items;
  }

  function saveSession() {
    if (state.repeats.includes("pending")) {
      sessions[state.topicId] = {
        pool: state.pool.map(card => card.id),
        cards: state.cards.map(card => card.id),
        repeats: state.repeats,
        index: state.index
      };
    } else {
      delete sessions[state.topicId];
    }
    try { localStorage.setItem(RETRY_KEY, JSON.stringify(sessions)); } catch { /* Continue in this tab when storage is unavailable. */ }
  }

  function shuffleCards() {
    const cards = allData().cards;
    const available = state.topicId === "all" ? cards : cards.filter(card => card.topicId === state.topicId);
    const byId = new Map(available.map(card => [card.id, card]));
    const saved = sessions[state.topicId];
    if (saved && Array.isArray(saved.pool) && Array.isArray(saved.cards) && Array.isArray(saved.repeats) &&
        saved.cards.length === saved.repeats.length && saved.cards.length &&
        saved.cards.every(id => byId.has(id)) && saved.pool.every(id => byId.has(id)) &&
        saved.repeats.every(value => value === null || value === "pending" || value === "done") &&
        saved.repeats.includes("pending") && Number.isInteger(saved.index) && saved.index >= 0 && saved.index < saved.cards.length) {
      const poolIds = [...new Set([...saved.pool, ...available.map(card => card.id)])];
      state.pool = poolIds.map(id => byId.get(id));
      state.cards = saved.cards.map(id => byId.get(id));
      state.repeats = [...saved.repeats];
      // Include newly imported cards without discarding already scheduled retries.
      for (const card of available) {
        if (!saved.pool.includes(card.id)) {
          state.cards.push(card);
          state.repeats.push(null);
        }
      }
      state.index = saved.index;
      return;
    }
    delete sessions[state.topicId];
    state.pool = shuffle([...available]);
    state.cards = [...state.pool];
    state.repeats = state.cards.map(() => null);
    state.index = 0;
  }

  function scheduleRetry(card) {
    // Keep at most one outstanding retry even after moving backwards through the queue.
    for (let i = state.cards.length - 1; i >= 0; i--) {
      if (i === state.index) continue;
      if (state.repeats[i] === "pending" && state.cards[i].id === card.id) {
        state.cards.splice(i, 1);
        state.repeats.splice(i, 1);
        if (i < state.index) state.index--;
      }
    }
    const others = state.pool.filter(item => item.id !== card.id);
    const gap = Math.min(RETRY_GAP, others.length);
    // At the end of the shuffled list, add other cards before inserting the retry.
    while (state.cards.length < state.index + 1 + gap) {
      const previous = state.cards[state.cards.length - 1];
      const choices = others.filter(item => item.id !== previous?.id);
      const candidates = choices.length ? choices : others;
      state.cards.push(candidates[Math.floor(Math.random() * candidates.length)]);
      state.repeats.push(null);
    }
    state.cards.splice(state.index + gap + 1, 0, card);
    state.repeats.splice(state.index + gap + 1, 0, "pending");
    saveSession();
  }

  function cardList() {
    return state.cards;
  }

  function el(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = value;
    return node;
  }

  function showMessage(message) {
    elements.message.textContent = message;
    elements.message.hidden = false;
    clearTimeout(messageTimer);
    messageTimer = setTimeout(() => { elements.message.hidden = true; }, 5000);
  }

  function wordCount(number) {
    const n = Math.abs(number) % 100;
    if (n >= 11 && n <= 14) return "заданий";
    if (n % 10 === 1) return "задание";
    if (n % 10 >= 2 && n % 10 <= 4) return "задания";
    return "заданий";
  }

  function resetCard() {
    state.selected = null;
    state.checked = false;
    state.theoryVisible = false;
  }

  function renderTopics() {
    const { topics, cards } = allData();
    elements.totalLabel.textContent = `${cards.length} ${wordCount(cards.length)}`;
    elements.topicList.replaceChildren();
    elements.topicSelect.replaceChildren();
    const availableTopics = topics.filter(topic => cards.some(card => card.topicId === topic.id));
    const entries = [{ id: "all", title: "Все задания", exam: "" }, ...availableTopics];
    for (const topic of entries) {
      const currentCards = topic.id === "all" ? cards : cards.filter(card => card.topicId === topic.id);
      const practiced = currentCards.filter(card => progress[card.id]?.correct).length;
      const button = el("button", `topic-button${state.topicId === topic.id ? " active" : ""}`);
      button.type = "button";
      button.setAttribute("aria-pressed", String(state.topicId === topic.id));
      const icon = el("span", "topic-icon", topic.id === "all" ? "Все" : (topic.exam || "—"));
      const title = el("span", "topic-title", topic.title);
      button.append(icon, title, el("span", "topic-count", `${practiced}/${currentCards.length}`));
      button.addEventListener("click", () => selectTopic(topic.id, true));
      elements.topicList.append(button);
      const label = topic.exam ? `№ ${topic.exam} — ${topic.title}` : topic.title;
      const option = el("option", "", `${label} · ${practiced}/${currentCards.length}`);
      option.value = topic.id;
      elements.topicSelect.append(option);
    }
    elements.topicSelect.value = state.topicId;
  }

  function selectTopic(topicId, restoreFocus = false) {
    saveSession();
    state.topicId = topicId;
    shuffleCards();
    resetCard();
    render();
    if (restoreFocus) elements.topicList.querySelector(".topic-button.active")?.focus();
  }

  function renderTheory(card, topic, scrollAfterImageLoad = false) {
    const revision = ++theoryRevision;
    const fragments = card.theory || topic?.theory || [];
    const visible = fragments.length > 0 && state.theoryVisible;
    elements.theoryCard.hidden = !visible;
    elements.theoryText.replaceChildren();
    elements.theoryPage.textContent = "";
    if (!visible) return;
    for (const fragment of fragments) {
      if (fragment.title) elements.theoryText.append(el("p", "theory-fragment-title", fragment.title));
      if (fragment.text) elements.theoryText.append(el("p", "", fragment.text));
      if (fragment.image) {
        const image = el("img", "theory-image");
        if (scrollAfterImageLoad) {
          image.addEventListener("load", () => {
            if (revision !== theoryRevision || !state.theoryVisible || cardList()[state.index] !== card) return;
            document.getElementById("theory-title")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
          }, { once: true });
        }
        image.src = fragment.image;
        image.loading = scrollAfterImageLoad ? "eager" : "lazy";
        image.alt = fragment.page ? `Фрагмент конспекта, страница ${fragment.page}` : "Фрагмент конспекта";
        elements.theoryText.append(image);
      }
    }
    const pages = [...new Set(fragments.map(fragment => fragment.page).filter(Boolean))];
    elements.theoryPage.textContent = pages.length ? `Конспект · стр. ${pages.join(", ")}` : "Конспект";
  }

  function normalize(value) {
    return value.normalize("NFC").trim().toLocaleLowerCase("ru-RU").replace(/\s+/gu, " ");
  }

  function gapAnswers(card) {
    if (card.type !== "input" || !card.display.includes("_")) return [];
    const masks = normalize(card.display).match(/[а-яё_]*_[а-яё_]*/gu) || [];
    const answers = Array.isArray(card.answer) ? card.answer : [card.answer];
    const results = [];

    for (const answer of answers) {
      const words = normalize(answer).match(/[а-яё]+/gu) || [];
      const matches = [];
      for (const mask of masks) {
        const pattern = new RegExp(`^${mask.split(/_+/u).join("([а-яё]+)")}$`, "u");
        const candidates = words.map((word, index) => ({ index, match: word.match(pattern) }))
          .filter(candidate => candidate.match);
        if (candidates.length !== 1 || (matches.length && candidates[0].index <= matches[matches.length - 1].index)) {
          matches.length = 0;
          break;
        }
        matches.push(candidates[0]);
      }
      if (matches.length === masks.length && matches.length) {
        results.push({
          letters: matches.flatMap(candidate => candidate.match.slice(1)).join(""),
          word: matches.length === 1 ? matches[0].match[0] : null
        });
      }
    }
    return results;
  }

  function displayAnswer(card) {
    if (card.type === "stress") {
      const letters = Array.from(card.word);
      letters[card.answer] = letters[card.answer].toLocaleUpperCase("ru-RU");
      return letters.join("");
    }
    return Array.isArray(card.answer) ? card.answer[0] : card.answer;
  }

  function checkAnswer(card, value) {
    if (card.type === "stress") return value === card.answer;
    const answers = Array.isArray(card.answer) ? card.answer : [card.answer];
    const input = normalize(value);
    if (answers.some(answer => normalize(answer) === input)) return true;
    const letters = input.replace(/[\s,;/]+/gu, "");
    return gapAnswers(card).some(answer => answer.letters === letters || answer.word === input);
  }

  function nextCard(direction) {
    const cards = cardList();
    if (direction > 0 && state.repeats[state.index] === "pending" && !state.checked) {
      state.repeats[state.index] = "done";
      scheduleRetry(cards[state.index]);
    }
    state.index = (state.index + direction + cards.length) % cards.length;
    // Remove completed duplicate entries when starting another full pass.
    if (direction > 0 && state.index === 0 && !state.repeats.includes("pending")) {
      saveSession();
      shuffleCards();
    }
    saveSession();
    resetCard();
    render();
  }

  function renderCard() {
    const cards = cardList();
    const card = cards[state.index];
    elements.exercise.replaceChildren();
    if (!card) {
      elements.eyebrow.textContent = "ПРАКТИКА";
      elements.title.textContent = "Заданий пока нет";
      elements.counter.textContent = "0 / 0";
      elements.theoryCard.hidden = true;
      elements.exercise.append(el("p", "empty-state", "Добавь набор заданий, чтобы начать тренировку."));
      return;
    }
    const topic = allData().topics.find(item => item.id === card.topicId);
    elements.eyebrow.textContent = topic?.exam ? `ЗАДАНИЕ ${topic.exam} ЕГЭ` : "ПРАКТИКА";
    elements.title.textContent = topic?.title || "Практика";
    const originalIndex = state.pool.findIndex(item => item.id === card.id) + 1;
    elements.counter.textContent = `${state.repeats[state.index] ? "Повтор · " : ""}${originalIndex} / ${state.pool.length}`;
    const gaps = gapAnswers(card);
    const oldGapPrompt = /^Вставь пропущенные буквы и запиши (?:слово(?: с пропуском)?|сочетание) целиком\.$/u;
    const instruction = gaps.length && oldGapPrompt.test(card.prompt)
      ? "Впиши пропущенные буквы или напиши слово целиком."
      : card.prompt;
    elements.exercise.append(el("p", "instruction", instruction));
    if (gaps.length && instruction === card.prompt && !instruction.includes("пропущенные буквы или")) {
      elements.exercise.append(el("p", "instruction", "Можно ввести пропущенные буквы или слово целиком."));
    }

    let input;
    let checkButton;
    if (card.type === "stress") {
      const container = el("div", "word-area");
      const word = el("div", "word");
      Array.from(card.word).forEach((letter, index) => {
        if (!vowels.test(letter)) {
          word.append(document.createTextNode(letter));
          return;
        }
        const button = el("button", `vowel${state.selected === index ? " selected" : ""}`, letter);
        button.type = "button";
        button.setAttribute("aria-label", `Гласная ${letter}, позиция ${index + 1}`);
        button.setAttribute("aria-pressed", String(state.selected === index));
        button.disabled = state.checked;
        button.addEventListener("click", () => {
          state.selected = index;
          renderCard();
          elements.exercise.querySelector(".vowel.selected")?.focus();
        });
        word.append(button);
      });
      container.append(word);
      elements.exercise.append(container);
    } else if (card.type === "input") {
      if (card.display) {
        const display = el("div", "word-area");
        display.append(el("div", card.display.length > 24 ? "word word-compact" : "word", card.display));
        elements.exercise.append(display);
      }
      const form = el("form", "answer-form");
      input = el("input", "answer-input");
      input.type = "text";
      input.autocomplete = "off";
      input.placeholder = gaps.length ? "Буквы или слово целиком" : (card.placeholder || "Напиши ответ");
      input.setAttribute("aria-label", "Ответ");
      input.value = typeof state.selected === "string" ? state.selected : "";
      input.disabled = state.checked;
      input.addEventListener("input", () => {
        state.selected = input.value;
        checkButton.disabled = !input.value.trim();
      });
      form.append(input);
      form.addEventListener("submit", event => {
        event.preventDefault();
        if (state.selected?.trim() && !state.checked) submitAnswer();
      });
      elements.exercise.append(form);
    } else {
      const choices = el("div", "choices");
      if (card.display) elements.exercise.append(el("p", "choice-display", card.display));
      for (const option of card.options) {
        const button = el("button", `choice${state.selected === option ? " selected" : ""}`, option);
        button.type = "button";
        button.disabled = state.checked;
        button.setAttribute("aria-pressed", String(state.selected === option));
        button.addEventListener("click", () => {
          state.selected = option;
          renderCard();
          elements.exercise.querySelector(".choice.selected")?.focus();
        });
        choices.append(button);
      }
      elements.exercise.append(choices);
    }

    if (state.checked) {
      const correct = checkAnswer(card, state.selected);
      const feedback = el("div", `feedback${correct ? " correct" : ""}`);
      feedback.append(el("strong", "", correct ? "Верно! " : "Почти! "));
      const explanation = card.note ? " " + card.note : "";
      const feedbackText = correct && !gaps.length
        ? (card.note || "Отличная работа.")
        : `Правильный ответ: ${displayAnswer(card)}.${explanation}`;
      feedback.append(document.createTextNode(feedbackText));
      if (!correct) {
        const retryMessage = state.pool.length === 1 ? "Повторим это задание ещё раз."
          : state.pool.length === 2 ? "Повторим это задание после следующего вопроса."
          : "Повторим это задание через несколько вопросов.";
        const retryNotice = el("p", "retry-notice", retryMessage);
        retryNotice.style.marginTop = "8px";
        feedback.append(retryNotice);
      }
      if (!correct && !(card.theory || topic?.theory || []).length) {
        const unavailable = el("p", "theory-unavailable", "Для этого задания фрагмент конспекта пока не прикреплён.");
        unavailable.style.marginTop = "8px";
        feedback.append(unavailable);
      }
      elements.exercise.append(feedback);
    }
    const actions = el("div", "action-row");
    checkButton = el("button", "primary", state.checked ? "Следующее задание" : "Проверить ответ");
    checkButton.type = "button";
    checkButton.disabled = !state.checked && (state.selected === null || state.selected === "");
    checkButton.addEventListener("click", () => state.checked ? nextCard(1) : submitAnswer());
    actions.append(checkButton);
    if (cards.length > 1) {
      const previous = el("button", "secondary", "Назад");
      previous.type = "button";
      previous.addEventListener("click", () => nextCard(-1));
      actions.append(previous);
      if (!state.checked) {
        const skip = el("button", "secondary", "Пропустить");
        skip.type = "button";
        skip.addEventListener("click", () => nextCard(1));
        actions.append(skip);
      }
    }
    const fragments = card.theory || topic?.theory || [];
    if (fragments.length) {
      const theoryButton = el("button", "secondary", state.theoryVisible ? "Скрыть конспект" : "Показать конспект");
      theoryButton.type = "button";
      theoryButton.setAttribute("aria-controls", "theory-card");
      theoryButton.setAttribute("aria-expanded", String(state.theoryVisible));
      theoryButton.addEventListener("click", () => {
        state.theoryVisible = !state.theoryVisible;
        theoryButton.textContent = state.theoryVisible ? "Скрыть конспект" : "Показать конспект";
        theoryButton.setAttribute("aria-expanded", String(state.theoryVisible));
        renderTheory(card, topic, state.theoryVisible);
        if (state.theoryVisible) {
          document.getElementById("theory-title")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
        }
      });
      actions.append(theoryButton);
    }
    if (card.sourcePage) actions.append(el("span", "source", `Ошибки · стр. ${card.sourcePage}`));
    elements.exercise.append(actions);
    renderTheory(card, topic);

    function submitAnswer() {
      const correct = checkAnswer(card, state.selected);
      if (state.repeats[state.index] === "pending") state.repeats[state.index] = "done";
      if (!correct) scheduleRetry(card);
      else saveSession();
      const existing = progress[card.id] || { attempts: 0, correct: false };
      progress[card.id] = { attempts: existing.attempts + 1, correct: existing.correct || correct };
      saveStorage(PROGRESS_KEY, progress);
      state.checked = true;
      if (!correct) state.theoryVisible = true;
      renderTopics();
      renderCard();
      if (!correct && window.matchMedia?.("(max-width: 760px)").matches) {
        elements.exercise.querySelector(".feedback")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
      }
    }
  }

  function render() {
    renderTopics();
    renderCard();
  }

  elements.topicSelect.addEventListener("change", event => selectTopic(event.target.value));
  elements.importButton.addEventListener("click", () => elements.importer.click());

  elements.importer.addEventListener("change", async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const incoming = validateData(JSON.parse(await file.text()));
      const topics = new Map(imported.topics.map(topic => [topic.id, topic]));
      const cards = new Map(imported.cards.map(card => [card.id, card]));
      for (const topic of incoming.topics) topics.set(topic.id, topic);
      for (const card of incoming.cards) cards.set(card.id, card);
      const merged = validateData({ topics: [...new Map([...base.topics, ...topics.values()].map(item => [item.id, item])).values()], cards: [...new Map([...base.cards, ...cards.values()].map(item => [item.id, item])).values()] });
      if (!merged) throw new Error("Не удалось объединить набор.");
      const next = { topics: [...topics.values()], cards: [...cards.values()] };
      if (!saveStorage(IMPORT_KEY, next)) return;
      saveSession();
      imported = next;
      state.topicId = "all";
      shuffleCards();
      resetCard();
      render();
      showMessage(`Добавлен набор: ${incoming.cards.length} ${wordCount(incoming.cards.length)}.`);
    } catch (error) {
      showMessage(`Не удалось загрузить набор. ${error.message}`);
    } finally {
      event.target.value = "";
    }
  });

  shuffleCards();
  render();
})();
