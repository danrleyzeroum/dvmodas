(() => {
  const config = window.QIA_CONFIG;
  const client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
  const state = {
    pages: [], comics: [], series: [], libraryGroups: [], libraryLoaded: false,
    sourceUrl: '', seriesTitle: '', seriesChapters: [], activeSeriesChapter: null,
    editingSeriesId: null, editingComicId: null, originalEditSeriesId: '', autoEpisodeTitle: '',
    seriesChangeToken: 0, editSeriesChangeToken: 0, returnToImportAfterSeriesSave: false,
    brokenImageComics: new Set(), visualEditPageIndex: null,
    activeTranslation: null, translationQueue: [], translationQueueRunning: false,
    translationQueueStats: null, translationDockClosed: false, translationDockTimer: null,
    refreshLibraryAfterTranslationQueue: false, translationQueueDrainCallbacks: [],
    lastTranslationQueueCompletedAt: 0,
    selectedVisualBalloonIndex: null, createVisualBalloon: false,
    hasDefaultGeminiKey: false, hasCustomGeminiKey: false, geminiStatusLoaded: false,
    geminiStatusError: '', geminiStorageError: '', savedGeminiKey: ''
  };
  const $ = (id) => document.getElementById(id);
  const comicCols = config.columns.comic;
  const pageCols = config.columns.page;
  const seriesCols = config.columns.series;
  const GEMINI_KEY_STORAGE = 'qia-gemini-api-key';
  const SERIES_GLOSSARY_STORAGE = 'qia-series-glossary:';
  const ADMIN_THEME_STORAGE = 'qia-public-theme';
  const PT_BR_MARKER = '{"qia_ptbr":true}';
  let toastTimer;

  try {
    $('gemini-key').value = localStorage.getItem(GEMINI_KEY_STORAGE) || '';
    state.hasCustomGeminiKey = Boolean($('gemini-key').value);
    state.savedGeminiKey = $('gemini-key').value;
  } catch { state.geminiStorageError = 'Não foi possível acessar o armazenamento local para a chave Gemini.'; }
  try {
    if (localStorage.getItem(ADMIN_THEME_STORAGE) === 'dark') document.body.classList.add('editorial-dark');
  } catch { /* Keep the default editorial theme if local storage is unavailable. */ }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  }
  function getSeriesGlossary(seriesId) {
    if (!seriesId) return '';
    try { return localStorage.getItem(`${SERIES_GLOSSARY_STORAGE}${seriesId}`) || ''; }
    catch (error) { throw new Error(`Não foi possível ler o glossário desta série: ${error.message}`); }
  }
  function saveSeriesGlossary(seriesId, glossary) {
    if (!seriesId) return;
    try {
      if (glossary.trim()) localStorage.setItem(`${SERIES_GLOSSARY_STORAGE}${seriesId}`, glossary.trim());
      else localStorage.removeItem(`${SERIES_GLOSSARY_STORAGE}${seriesId}`);
    } catch (error) { throw new Error(`Série salva, mas não foi possível salvar o glossário no navegador: ${error.message}`); }
  }
  function parsePageTranslation(value) {
    let parsed = value;
    if (typeof value === 'string') {
      try { parsed = JSON.parse(value); } catch { parsed = value; }
    }
    if (parsed && !Array.isArray(parsed) && typeof parsed === 'object' && Array.isArray(parsed.balloons)) {
      return {
        balloons: window.QIABalloons.parse(parsed.balloons),
        structured: window.QIABalloons.isStructured(parsed.balloons),
        engine: ['gemini', 'ocr'].includes(parsed.engine) ? parsed.engine : ''
      };
    }
    const engine = Array.isArray(parsed)
      ? (parsed.find((balloon) => ['gemini', 'ocr'].includes(balloon?.engine))?.engine || '')
      : '';
    return {
      balloons: window.QIABalloons.parse(value),
      structured: window.QIABalloons.isStructured(value),
      engine
    };
  }
  function serializePageTranslation(page) {
    return JSON.stringify({
      version: 1,
      engine: ['gemini', 'ocr'].includes(page.engine) ? page.engine : 'manual',
      balloons: page.balloons || []
    });
  }
  function imageProxyUrl(src, referer) {
    if (!src || src.startsWith('/api/image-proxy?')) return src;
    const query = `url=${encodeURIComponent(src)}${referer ? `&referer=${encodeURIComponent(referer)}` : ''}`;
    return `/api/image-proxy?${query}`;
  }
  function renderComicCoverPreview() {
    const image = $('comic-cover-preview');
    const placeholder = $('comic-cover-preview-placeholder');
    const src = $('comic-cover').value.trim() || state.pages[0]?.src || '';
    image.classList.add('hidden');
    placeholder.classList.remove('hidden');
    image.onload = () => {
      image.classList.remove('hidden');
      placeholder.classList.add('hidden');
    };
    image.onerror = () => {
      image.classList.add('hidden');
      placeholder.classList.remove('hidden');
    };
    if (src) image.src = imageProxyUrl(src);
    else image.removeAttribute('src');
  }
  function previewUrl(page) {
    const referer = page.referer || state.sourceUrl || '';
    return imageProxyUrl(page.src, referer);
  }
  function openPreview(page) {
    const modal = $('preview-modal');
    $('preview-modal-image').src = previewUrl(page);
    $('preview-modal-link').href = page.src;
    modal.classList.remove('hidden');
  }
  function closePreview() {
    $('preview-modal').classList.add('hidden');
    $('preview-modal-image').removeAttribute('src');
  }
  function status(id, text, isError) {
    const node = $(id);
    node.textContent = text;
    node.classList.toggle('error', Boolean(isError));
    node.classList.toggle('success', Boolean(text && !isError && /sucesso/i.test(text)));
  }
  function getPageQueueItem(page, engine) {
    if (state.activeTranslation?.page === page && state.activeTranslation.engine === engine) return state.activeTranslation;
    return state.translationQueue.find((item) => item.page === page && item.engine === engine) || null;
  }
  function pageActionButtonMarkup(page, index, engine) {
    const queued = getPageQueueItem(page, engine);
    const action = engine === 'gemini' ? 'translate-gemini' : 'translate-ocr';
    const label = engine === 'gemini' ? 'Traduzir com IA' : 'Traduzir com OCR';
    if (!queued) return `<button type="button" data-action="${action}" data-index="${index}">${label}</button>`;
    const isActive = state.activeTranslation === queued;
    const displayEngine = queued.progressEngine || engine;
    const percent = Math.max(0, Math.min(100, Math.round(queued.percent || 0)));
    const buttonText = isActive
      ? displayEngine === 'gemini' ? 'Traduzindo com IA...' : `Lendo OCR ${percent}%...`
      : 'Na fila...';
    const spinner = isActive ? '<span class="translation-spinner" aria-hidden="true"></span>' : '';
    return `<button type="button" data-action="${action}" data-index="${index}" class="${isActive ? 'is-translating' : ''}" disabled>${spinner}${buttonText}</button>`;
  }
  function renderTranslationDock() {
    const panel = $('translation-progress-panel');
    const active = state.activeTranslation;
    const queuedItems = state.translationQueue;
    const hasSummary = Boolean(state.translationQueueStats?.summary);
    if (state.translationDockClosed || (!active && !queuedItems.length && !hasSummary)) {
      panel.classList.add('hidden');
      return;
    }
    panel.classList.remove('hidden');
    panel.classList.toggle('ocr', (active?.progressEngine || active?.engine) === 'ocr');
    panel.classList.toggle('complete', !active && hasSummary && !state.translationQueueStats.failed);
    panel.classList.toggle('error', !active && hasSummary && Boolean(state.translationQueueStats.failed || state.translationQueueStats.cancelled));
    $('translation-queue-count').textContent = `${active ? 1 : 0} ativo(s) · ${queuedItems.length} na fila`;
    $('translation-active-item').classList.toggle('hidden', !active);
    $('cancel-translation').disabled = !active || active.cancelable === false || active.controller.signal.aborted;
    if (active) {
      $('translation-progress-label').textContent = active.currentMessage || active.label;
      $('translation-progress-percent').textContent = `${Math.round(active.percent || 0)}%`;
      $('translation-progress-fill').style.width = `${Math.max(0, Math.min(100, active.percent || 0))}%`;
      panel.querySelector('[role="progressbar"]').setAttribute('aria-valuenow', String(Math.round(active.percent || 0)));
    }
    $('translation-queue-list').innerHTML = queuedItems.map((item, index) => `
      <li><span>#${index + (active ? 2 : 1)} • ${escapeHtml(item.label)}</span>
        <button type="button" data-remove-translation="${escapeHtml(item.id)}" aria-label="Remover ${escapeHtml(item.label)} da fila">×</button></li>`).join('');
    const summary = $('translation-queue-summary');
    summary.textContent = state.translationQueueStats?.summary || '';
    summary.classList.toggle('hidden', !hasSummary || Boolean(active || queuedItems.length));
    $('translation-dock-toggle').setAttribute('aria-expanded', String(!panel.classList.contains('minimized')));
  }
  function updateTranslationProgress(message, pageFraction = 0, engine = 'gemini', active = state.activeTranslation) {
    if (!active || active !== state.activeTranslation) return;
    active.currentMessage = message;
    active.percent = Math.max(0, Math.min(100, Math.round(pageFraction * 100)));
    active.progressEngine = engine;
    if (active.item) {
      active.item.percent = active.percent;
      active.item.progressEngine = engine;
    }
    renderTranslationDock();
    if (active.item) setTranslationQueueButton(active.item, 'active');
  }
  function finishTranslationQueue() {
    const stats = state.translationQueueStats || { translated: 0, failed: 0, cancelled: 0 };
    const summary = `Fila concluída: ${stats.translated} página(s) traduzida(s)${stats.failed ? ` · ${stats.failed} falha(s)` : ''}${stats.cancelled ? ` · ${stats.cancelled} cancelada(s)` : ''}.`;
    stats.summary = summary;
    renderTranslationDock();
    clearTimeout(state.translationDockTimer);
    state.translationDockTimer = setTimeout(() => {
      if (!state.activeTranslation && !state.translationQueue.length) {
        state.translationQueueStats = null;
        state.translationDockClosed = true;
        renderTranslationDock();
      }
    }, 4000);
  }
  function setTranslationQueueButton(item, phase) {
    if (!item.page || !['gemini', 'ocr'].includes(item.engine)) return;
    const pageIndex = state.pages.indexOf(item.page);
    if (pageIndex < 0) return;
    const action = item.engine === 'gemini' ? 'translate-gemini' : 'translate-ocr';
    const button = $('import-pages').querySelector(`.page-controls [data-action="${action}"][data-index="${pageIndex}"]`);
    if (!button) return;
    if (phase === 'done' || phase === 'error' || phase === 'cancelled' || phase === 'removed') {
      button.disabled = false;
      button.classList.remove('is-translating');
      button.textContent = item.engine === 'gemini' ? 'Traduzir com IA' : 'Traduzir com OCR';
      return;
    }
    button.disabled = true;
    button.classList.toggle('is-translating', phase === 'active');
    const displayEngine = item.progressEngine || item.engine;
    const percent = Math.max(0, Math.min(100, Math.round(item.percent || 0)));
    button.innerHTML = phase === 'active'
      ? `<span class="translation-spinner" aria-hidden="true"></span>${displayEngine === 'gemini' ? 'Traduzindo com IA...' : `Lendo OCR ${percent}%...`}`
      : 'Na fila...';
  }
  function enqueueTranslationJobs(items, onDrain) {
    const queuedKeys = new Set(state.translationQueue.map((item) => item.dedupeKey).filter(Boolean));
    if (state.activeTranslation?.dedupeKey) queuedKeys.add(state.activeTranslation.dedupeKey);
    items = items.filter((item) => {
      if (item.dedupeKey && queuedKeys.has(item.dedupeKey)) return false;
      if (item.dedupeKey) queuedKeys.add(item.dedupeKey);
      if (item.page && (state.activeTranslation?.page === item.page && state.activeTranslation.engine === item.engine ||
          state.translationQueue.some((queued) => queued.page === item.page && queued.engine === item.engine))) return false;
      return true;
    });
    if (!items.length) return 0;
    if (state.translationDockTimer) clearTimeout(state.translationDockTimer);
    if (!state.translationQueueRunning && !state.activeTranslation) {
      state.translationQueueStats = { translated: 0, failed: 0, cancelled: 0, summary: '' };
      state.translationQueueDrainCallbacks = [];
    }
    if (onDrain) state.translationQueueDrainCallbacks.push(onDrain);
    state.translationDockClosed = false;
    items.forEach((item) => {
      item.id = `translation-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      item.percent = 0;
      state.translationQueue.push(item);
      setTranslationQueueButton(item, 'queued');
    });
    if (items.some((item) => item.group === 'library')) $('stop-translate-library').disabled = false;
    renderTranslationDock();
    if (!state.translationQueueRunning) void processTranslationQueue();
    return items.length;
  }
  async function processTranslationQueue() {
    if (state.translationQueueRunning) return;
    state.translationQueueRunning = true;
    try {
      while (state.translationQueue.length) {
        const item = state.translationQueue.shift();
        const active = {
          ...item,
          item,
          controller: new AbortController(),
          cancelable: item.cancelable !== false,
          currentMessage: item.activeLabel || item.label,
          percent: 0
        };
        state.activeTranslation = active;
        setTranslationQueueButton(item, 'active');
        renderTranslationDock();
        try {
          if (state.lastTranslationQueueCompletedAt) {
            const remaining = Math.max(0, 3000 - (Date.now() - state.lastTranslationQueueCompletedAt));
            if (remaining > 0) {
              const message = 'Aguardando intervalo seguro antes do próximo item...';
              updateTranslationProgress(message, 0, item.engine, active);
              await wait(remaining, active.controller.signal);
            }
          }
          await item.run(active.controller.signal, (message, fraction, engine = item.engine) =>
            updateTranslationProgress(message, fraction, engine, active), active);
          if (active.controller.signal.aborted) throw new DOMException('Tradução cancelada.', 'AbortError');
          active.percent = 100;
          if (item.countsAsPage !== false) state.translationQueueStats.translated++;
          item.onDone?.();
        } catch (error) {
          if (active.controller.signal.aborted || error.name === 'AbortError') {
            state.translationQueueStats.cancelled++;
            item.onCancel?.(error);
          } else {
            state.translationQueueStats.failed++;
            item.onError?.(error);
          }
        } finally {
          state.lastTranslationQueueCompletedAt = Date.now();
          setTranslationQueueButton(item, active.controller.signal.aborted ? 'cancelled' : 'done');
          state.activeTranslation = null;
          if (state.pages.includes(item.page)) renderPages();
          renderTranslationDock();
        }
      }
      if (state.refreshLibraryAfterTranslationQueue) {
        state.refreshLibraryAfterTranslationQueue = false;
        try { await loadLibrary(); }
        catch (error) { status('library-status', `Tradução finalizada, mas a biblioteca não pôde ser atualizada: ${error.message}`, true); }
      }
      const callbacks = state.translationQueueDrainCallbacks.splice(0);
      for (const callback of callbacks) await callback(state.translationQueueStats);
      $('stop-translate-library').disabled = true;
      finishTranslationQueue();
    } finally {
      state.translationQueueRunning = false;
    }
  }
  function removeTranslationQueueItem(id) {
    const index = state.translationQueue.findIndex((item) => item.id === id);
    if (index < 0) return;
    const [item] = state.translationQueue.splice(index, 1);
    setTranslationQueueButton(item, 'removed');
    if (state.pages.includes(item.page)) renderPages();
    renderTranslationDock();
    if (!state.translationQueue.length && !state.activeTranslation && !state.translationQueueRunning) finishTranslationQueue();
  }
  $('translation-queue-list').addEventListener('click', (event) => {
    const button = event.target.closest('[data-remove-translation]');
    if (button) removeTranslationQueueItem(button.dataset.removeTranslation);
  });
  $('translation-dock-minimize').addEventListener('click', () => {
    $('translation-progress-panel').classList.add('minimized');
    renderTranslationDock();
  });
  $('translation-dock-toggle').addEventListener('click', () => {
    $('translation-progress-panel').classList.remove('minimized');
    state.translationDockClosed = false;
    renderTranslationDock();
  });
  $('translation-dock-close').addEventListener('click', () => {
    state.translationDockClosed = true;
    $('translation-progress-panel').classList.add('hidden');
  });
  function throwIfTranslationCancelled(signal) {
    if (signal?.aborted) throw new DOMException('Tradução cancelada.', 'AbortError');
  }
  function cancelTranslation() {
    const active = state.activeTranslation;
    if (!active || active.cancelable === false) return;
    active.controller.abort();
    $('cancel-translation').disabled = true;
    active.currentMessage = 'Cancelando item atual...';
    renderTranslationDock();
  }
  $('cancel-translation').addEventListener('click', cancelTranslation);
  function setGeminiKeyStatus(text, kind = '') {
    const node = $('gemini-key-status');
    node.textContent = text;
    node.classList.toggle('error', kind === 'error');
    node.classList.toggle('success', kind === 'success');
  }
  function updateAdminThemeButton() {
    const dark = document.body.classList.contains('editorial-dark');
    $('admin-theme-toggle').innerHTML = `${dark ? '☀' : '☾'} <span>${dark ? 'Modo Claro Editorial' : 'Modo Escuro'}</span>`;
    $('admin-theme-toggle').setAttribute('aria-label', dark ? 'Ativar modo claro editorial' : 'Ativar modo escuro');
  }
  function updateAdminIndicators() {
    $('admin-series-count').textContent = `Séries: ${state.libraryLoaded ? state.series.length : '—'}`;
    $('admin-episode-count').textContent = `Episódios publicados: ${state.libraryLoaded ? state.comics.length : '—'}`;
    const indicator = $('admin-gemini-indicator');
    const fixedKey = state.hasDefaultGeminiKey;
    indicator.classList.toggle('is-ready', fixedKey);
    indicator.classList.toggle('is-pending', !fixedKey);
    indicator.textContent = fixedKey
      ? 'Chave Fixa do Gemini ativa'
      : state.hasCustomGeminiKey ? 'Gemini: chave local ativa' : 'Chave Fixa do Gemini não detectada';
  }
  function renderGeminiKeyStatus() {
    const enteredKey = $('gemini-key').value.trim();
    const hasUnsavedKey = Boolean(enteredKey) && enteredKey !== state.savedGeminiKey;
    $('save-gemini-key').classList.toggle('hidden', !hasUnsavedKey);
    $('reset-gemini-key').classList.toggle('hidden', !state.hasCustomGeminiKey);
    if (hasUnsavedKey) {
      setGeminiKeyStatus('Chave digitada. Salve para guardá-la neste navegador.');
    } else if (state.hasCustomGeminiKey && !enteredKey && state.hasDefaultGeminiKey) {
      setGeminiKeyStatus('Campo vazio: usando a chave fixa do servidor; a chave personalizada continua salva neste navegador.', 'success');
    } else if (state.hasCustomGeminiKey && !enteredKey) {
      setGeminiKeyStatus('A chave personalizada está salva, mas o campo está vazio. Restaure a chave salva ou digite outra para usar.', 'error');
    } else if (state.hasCustomGeminiKey) {
      setGeminiKeyStatus('Chave personalizada ativa neste navegador.', 'success');
    } else if (state.hasDefaultGeminiKey) {
      $('gemini-key').placeholder = 'Usando chave fixa do servidor (digite aqui apenas se quiser trocar)';
      setGeminiKeyStatus(
        state.geminiStorageError
          ? `Chave fixa do servidor ativa (pronta em qualquer dispositivo). ${state.geminiStorageError}`
          : 'Chave fixa do servidor ativa (pronta em qualquer dispositivo)',
        'success'
      );
    } else if (state.geminiStatusError) {
      setGeminiKeyStatus(state.geminiStatusError, 'error');
    } else if (state.geminiStatusLoaded) {
      $('gemini-key').placeholder = 'AIza… ou AQ.…';
      setGeminiKeyStatus('Nenhuma chave fixa detectada. Configure GEMINI_API_KEY no Cloudflare ou salve uma chave personalizada.', 'error');
    } else {
      setGeminiKeyStatus('Verificando chave Gemini do servidor…');
    }
    updateAdminIndicators();
  }
  async function loadGeminiStatus() {
    try {
      const response = await fetch('/api/gemini-status', { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `Resposta HTTP ${response.status}`);
      state.hasDefaultGeminiKey = Boolean(result.hasDefaultKey);
      state.geminiStatusLoaded = true;
      state.geminiStatusError = '';
    } catch (error) {
      state.geminiStatusError = `Não foi possível verificar a chave do servidor: ${error.message}`;
      state.geminiStatusLoaded = true;
    }
    renderGeminiKeyStatus();
  }
  function toast(text) {
    const node = $('toast');
    node.textContent = text;
    node.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove('show'), 3200);
  }
  function setLoggedIn(session) {
    if (session && session.user.email?.toLowerCase() !== 'danrleyzeroum@gmail.com') {
      status('login-status', 'Acesso exclusivo do administrador.', true);
      session = null;
    }
    if (!session) $('vip-rows').replaceChildren();
    $('login-panel').classList.toggle('hidden', Boolean(session));
    $('dashboard').classList.toggle('hidden', !session);
    $('admin-tabs').classList.toggle('hidden', !session);
    if (session) loadLibrary().catch((error) => status('library-status', error.message, true));
  }
  async function verifySession() {
    const { data, error } = await client.auth.getSession();
    if (error) { status('login-status', error.message, true); return; }
    setLoggedIn(data.session);
  }
  $('login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if ($('login-email').value.trim().toLowerCase() !== 'danrleyzeroum@gmail.com') {
      status('login-status', 'Acesso exclusivo do administrador.', true);
      return;
    }
    status('login-status', 'Validando acesso…');
    const { error } = await client.auth.signInWithPassword({ email: $('login-email').value.trim(), password: $('login-password').value });
    if (error) { status('login-status', error.message, true); return; }
    $('login-password').value = '';
    status('login-status', '');
  });
  $('close-preview').addEventListener('click', closePreview);
  $('preview-modal').addEventListener('click', (event) => {
    if (event.target === $('preview-modal')) closePreview();
  });
  $('preview-modal-image').addEventListener('error', () => {
    $('preview-modal-image').alt = 'Não foi possível carregar a imagem ampliada.';
  });
  $('close-balloon-editor').addEventListener('click', closeBalloonEditor);
  $('balloon-editor-modal').addEventListener('click', (event) => {
    if (event.target === $('balloon-editor-modal')) closeBalloonEditor();
  });
  $('balloon-editor-stage').addEventListener('pointerdown', startManualBalloon);
  $('save-balloon-editor').addEventListener('click', () => {
    const page = state.pages[state.visualEditPageIndex];
    if (page?.balloonMode) page.pt = serializePageTranslation(page);
    saveActiveChapterDraft(true);
    closeBalloonEditor();
    renderPages();
    status('publish-status', 'Ajustes dos balões salvos no rascunho.');
  });
  $('add-balloon-editor').addEventListener('click', () => {
    state.createVisualBalloon = true;
    $('balloon-editor-stage').classList.add('creating-balloon');
    $('balloon-editor-empty').textContent = 'Clique e arraste na imagem para desenhar o novo balão.';
    $('balloon-editor-empty').classList.remove('hidden');
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closePreview();
      closeBalloonEditor();
      closeComicEdit();
    }
    if ($('balloon-editor-modal').classList.contains('hidden')) return;
    if (event.key === 'Tab') {
      const inputs = [...$('balloon-editor-texts').querySelectorAll('textarea')];
      const currentIndex = inputs.indexOf(document.activeElement);
      if (currentIndex >= 0 && (event.shiftKey ? currentIndex === 0 : currentIndex === inputs.length - 1) && inputs.length) {
        event.preventDefault();
        inputs[event.shiftKey ? inputs.length - 1 : 0].focus();
      }
    }
    if (event.key === 'Delete' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName) &&
      state.selectedVisualBalloonIndex != null) {
      const page = state.pages[state.visualEditPageIndex];
      if (!page?.balloons?.[state.selectedVisualBalloonIndex]) return;
      page.balloons.splice(state.selectedVisualBalloonIndex, 1);
      state.selectedVisualBalloonIndex = null;
      page.pt = serializePageTranslation(page);
      saveActiveChapterDraft(true);
      renderBalloonEditor();
      $('balloon-editor-empty').classList.toggle('hidden', Boolean(page.balloons.length));
    }
  });
  $('comic-edit-modal').addEventListener('click', (event) => {
    if (event.target === $('comic-edit-modal')) closeComicEdit();
  });
  $('admin-sign-out').addEventListener('click', async () => {
    const token = localStorage.getItem('qia-portal-token');
    if (token) await client.rpc('qia_portal', { op: 'logout', token });
    localStorage.removeItem('qia-portal-token');
    const { error } = await client.auth.signOut();
    if (error) { toast(`Não foi possível sair: ${error.message}`); return; }
    setLoggedIn(null);
  });
  client.auth.onAuthStateChange((_event, session) => setLoggedIn(session));
  loadGeminiStatus();
  updateAdminThemeButton();
  updateAdminIndicators();
  $('admin-theme-toggle').addEventListener('click', () => {
    document.body.classList.toggle('editorial-dark');
    updateAdminThemeButton();
    try { localStorage.setItem(ADMIN_THEME_STORAGE, document.body.classList.contains('editorial-dark') ? 'dark' : 'light'); }
    catch (error) { toast(`Não foi possível salvar o tema neste navegador: ${error.message}`); }
  });

  function activateAdminTab(name) {
    if (name === 'tools') manageUsers();
    document.querySelectorAll('.tab').forEach((tab) => {
      const active = tab.dataset.tab === name;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-pressed', String(active));
    });
    ['import', 'library', 'series', 'tools'].forEach((tabName) => {
      $(`tab-${tabName}`).classList.toggle('hidden', tabName !== name);
    });
    if (name === 'library' || name === 'series') {
      loadLibrary().catch((error) => status(name === 'series' ? 'series-admin-status' : 'library-status', error.message, true));
    }
  }
  document.querySelectorAll('.tab').forEach((tab) => tab.addEventListener('click', () => {
    activateAdminTab(tab.dataset.tab);
  }));
  document.querySelectorAll('[data-open-admin-tools]').forEach((button) => button.addEventListener('click', () => {
    activateAdminTab(button.dataset.openAdminTools);
  }));
  document.querySelectorAll('[data-run-admin-tool]').forEach((button) => button.addEventListener('click', () => {
    const action = $(button.dataset.runAdminTool);
    if (action && !action.disabled) action.click();
    if (action?.disabled) toast('A ferramenta está ocupada no momento.');
  }));
  function getSeriesById(id) {
    return state.series.find((series) => String(series[seriesCols.id]) === String(id));
  }
  function getComicSeriesId(comic) {
    if (comic?.[comicCols.seriesId]) return comic[comicCols.seriesId];
    const name = String(comic?.[comicCols.series] || '').trim().toLocaleLowerCase('pt-BR');
    return state.series.find((series) =>
      String(series[seriesCols.name] || '').trim().toLocaleLowerCase('pt-BR') === name
    )?.[seriesCols.id] || '';
  }
  function displaySeriesStatus(value) {
    return /complet|finaliz|encerrad/i.test(String(value || '')) ? 'Completo' : 'Em andamento';
  }
  function renderSeriesSelect(id, selectedId) {
    const select = $(id);
    const selected = selectedId === undefined ? select.value : String(selectedId || '');
    select.innerHTML = `<option value="">Nenhuma (Quadrinho avulso)</option>${state.series.map((series) =>
      `<option value="${escapeHtml(series[seriesCols.id])}">${escapeHtml(series[seriesCols.name])}</option>`
    ).join('')}`;
    select.value = state.series.some((series) => String(series[seriesCols.id]) === selected) ? selected : '';
  }
  async function getNextEpisodeOrder(seriesId) {
    if (!seriesId) return 1;
    const { data, error } = await client.from(config.tables.comics)
      .select(comicCols.episodeOrder).eq(comicCols.seriesId, seriesId);
    if (error) throw error;
    const highest = (data || []).reduce((maximum, comic) => {
      const order = Number(comic[comicCols.episodeOrder]);
      return Number.isInteger(order) && order > maximum ? order : maximum;
    }, 0);
    return highest + 1;
  }
  async function findOrCreateSeries(name, category = '', synopsis = '', cover = '') {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('Informe o nome da série para importar os episódios.');
    const normalized = cleanName.toLocaleLowerCase('pt-BR');
    let series = state.series.find((item) =>
      String(item[seriesCols.name] || '').trim().toLocaleLowerCase('pt-BR') === normalized
    );
    if (!series) {
      const { data, error } = await client.from(config.tables.series).select('*')
        .eq(seriesCols.name, cleanName).limit(1);
      if (error) throw error;
      series = data?.[0];
    }
    if (!series) {
      const payload = {
        [seriesCols.name]: cleanName,
        [seriesCols.category]: String(category || '').trim() || null,
        [seriesCols.synopsis]: String(synopsis || '').trim() || null,
        [seriesCols.cover]: String(cover || '').trim() || null,
        [seriesCols.status]: 'Em andamento'
      };
      const { data, error } = await client.from(config.tables.series).insert(payload).select('*').single();
      if (error) throw error;
      series = data;
    }
    if (!state.series.some((item) => String(item[seriesCols.id]) === String(series[seriesCols.id]))) {
      state.series.push(series);
    }
    updateAdminIndicators();
    renderSeriesSelect('comic-series', series[seriesCols.id]);
    renderSeriesSelect('edit-comic-series');
    renderSeriesManagement();
    return series;
  }
  function clearSeriesForm() {
    state.editingSeriesId = null;
    $('series-form').reset();
    $('save-series').textContent = 'Cadastrar série';
  }
  function editSeries(id) {
    const series = getSeriesById(id);
    if (!series) return;
    activateAdminTab('series');
    state.editingSeriesId = series[seriesCols.id];
    $('series-name').value = series[seriesCols.name] || '';
    $('series-category').value = series[seriesCols.category] || '';
    $('series-synopsis').value = series[seriesCols.synopsis] || '';
    $('series-cover').value = series[seriesCols.cover] || '';
    $('series-completion-status').value = displaySeriesStatus(series[seriesCols.status]);
    try { $('series-glossary').value = getSeriesGlossary(id); }
    catch (error) { status('series-admin-status', error.message, true); }
    $('save-series').textContent = 'Salvar alterações';
    $('series-name').focus();
  }
  async function addEpisodeToSeries(id) {
    const series = getSeriesById(id);
    if (!series) return;
    saveActiveChapterDraft();
    state.activeSeriesChapter = null;
    state.pages = [];
    state.sourceUrl = '';
    state.autoEpisodeTitle = '';
    $('source-url').value = '';
    $('scrape-mode').value = 'chapter';
    $('comic-title').value = '';
    $('comic-cover').value = '';
    $('comic-synopsis').value = series[seriesCols.synopsis] || '';
    $('comic-category').value = series[seriesCols.category] || '';
    $('episode-order').value = '';
    $('comic-ptbr').checked = false;
    $('series-ptbr').checked = false;
    renderSeriesSelect('comic-series', series[seriesCols.id]);
    renderPages();
    activateAdminTab('import');
    try {
      const nextOrder = await getNextEpisodeOrder(series[seriesCols.id]);
      $('episode-order').value = String(nextOrder);
      state.autoEpisodeTitle = `Episódio ${nextOrder}`;
      $('comic-title').value = state.autoEpisodeTitle;
      $('comic-title').focus();
      status('publish-status', `Pronto para adicionar ${state.autoEpisodeTitle} a ${series[seriesCols.name]}.`);
    } catch (error) {
      status('publish-status', `Não foi possível calcular o próximo episódio: ${error.message}`, true);
    }
  }
  function renderSeriesManagement() {
    $('admin-series-list').innerHTML = state.series.map((series) => {
      const id = series[seriesCols.id];
      const name = String(series[seriesCols.name] || '').trim().toLocaleLowerCase('pt-BR');
      const count = state.comics.filter((comic) =>
        String(comic[comicCols.seriesId] || '') === String(id) ||
        (!comic[comicCols.seriesId] && String(comic[comicCols.series] || '').trim().toLocaleLowerCase('pt-BR') === name)
      ).length;
      return `<article class="admin-series-item">
        <div><strong>${escapeHtml(series[seriesCols.name])}</strong><span>${escapeHtml(series[seriesCols.category] || '')} · ${displaySeriesStatus(series[seriesCols.status])} · ${count} episódio(s)</span></div>
        <div class="admin-series-actions"><button type="button" data-add-series-episode="${escapeHtml(id)}">+ Adicionar episódio</button><button type="button" data-edit-series="${escapeHtml(id)}">Editar</button><button type="button" class="delete-series" data-delete-series="${escapeHtml(id)}">Excluir série</button></div>
      </article>`;
    }).join('') || '<p class="message">Ainda não há séries cadastradas.</p>';
    $('admin-series-list').querySelectorAll('[data-edit-series]').forEach((button) => {
      button.addEventListener('click', () => editSeries(button.dataset.editSeries));
    });
    $('admin-series-list').querySelectorAll('[data-add-series-episode]').forEach((button) => {
      button.addEventListener('click', () => addEpisodeToSeries(button.dataset.addSeriesEpisode));
    });
    $('admin-series-list').querySelectorAll('[data-delete-series]').forEach((button) => {
      button.addEventListener('click', () => deleteSeries(button.dataset.deleteSeries));
    });
  }
  $('comic-series').addEventListener('change', async () => {
    const seriesId = $('comic-series').value;
    const requestToken = ++state.seriesChangeToken;
    const previousSuggestion = state.autoEpisodeTitle;
    state.autoEpisodeTitle = '';
    if (!seriesId) {
      $('episode-order').value = '';
      if ($('comic-title').value === previousSuggestion) $('comic-title').value = '';
      return;
    }
    const series = getSeriesById(seriesId);
    if (!series) return;
    if (!$('comic-category').value.trim()) $('comic-category').value = series[seriesCols.category] || '';
    try {
      const nextOrder = await getNextEpisodeOrder(seriesId);
      if (requestToken !== state.seriesChangeToken || $('comic-series').value !== seriesId) return;
      $('episode-order').value = String(nextOrder);
      state.autoEpisodeTitle = `Episódio ${nextOrder}`;
      $('comic-title').value = state.autoEpisodeTitle;
    } catch (error) {
      status('publish-status', `Não foi possível calcular o próximo episódio: ${error.message}`, true);
    }
  });
  $('edit-comic-series').addEventListener('change', async () => {
    const seriesId = $('edit-comic-series').value;
    const requestToken = ++state.editSeriesChangeToken;
    if (!seriesId) { $('edit-comic-order').value = ''; return; }
    if (String(seriesId) === String(state.originalEditSeriesId)) return;
    try {
      const nextOrder = await getNextEpisodeOrder(seriesId);
      if (requestToken === state.editSeriesChangeToken && $('edit-comic-series').value === seriesId) {
        $('edit-comic-order').value = String(nextOrder);
      }
    }
    catch (error) { status('comic-edit-status', error.message, true); }
  });
  $('comic-title').addEventListener('input', () => {
    if ($('comic-title').value !== state.autoEpisodeTitle) state.autoEpisodeTitle = '';
  });
  $('new-series-shortcut').addEventListener('click', () => {
    clearSeriesForm();
    $('series-name').value = state.seriesTitle || '';
    $('series-category').value = $('comic-category').value;
    $('series-synopsis').value = $('comic-synopsis').value;
    state.returnToImportAfterSeriesSave = true;
    activateAdminTab('series');
    $('series-name').focus();
  });
  $('series-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = $('series-name').value.trim();
    if (!name) { status('series-admin-status', 'Informe o nome da série.', true); return; }
    const editingExistingSeries = Boolean(state.editingSeriesId);
    const glossary = $('series-glossary').value;
    const payload = {
      [seriesCols.name]: name,
      [seriesCols.category]: $('series-category').value.trim() || null,
      [seriesCols.synopsis]: $('series-synopsis').value.trim() || null,
      [seriesCols.cover]: $('series-cover').value.trim() || null,
      [seriesCols.status]: $('series-completion-status').value
    };
    const submit = $('save-series');
    submit.disabled = true;
    try {
      let saved;
      if (state.editingSeriesId) {
        const previous = getSeriesById(state.editingSeriesId);
        const { data, error } = await client.from(config.tables.series).update(payload)
          .eq(seriesCols.id, state.editingSeriesId).select('*').single();
        if (error) throw error;
        saved = data;
        if (previous && previous[seriesCols.name] !== name) {
          const { error: comicError } = await client.from(config.tables.comics)
            .update({ [comicCols.series]: name }).eq(comicCols.seriesId, state.editingSeriesId);
          if (comicError) throw new Error(`Série atualizada, mas não foi possível sincronizar o nome nos episódios: ${comicError.message}`);
          const { error: legacyError } = await client.from(config.tables.comics)
            .update({ [comicCols.seriesId]: state.editingSeriesId, [comicCols.series]: name })
            .is(comicCols.seriesId, null).eq(comicCols.series, previous[seriesCols.name]);
          if (legacyError) throw new Error(`Nome salvo, mas não foi possível vincular episódios antigos: ${legacyError.message}`);
        }
      } else {
        const { data, error } = await client.from(config.tables.series).insert(payload).select('*').single();
        if (error) throw error;
        saved = data;
      }
      saveSeriesGlossary(saved[seriesCols.id], glossary);
      clearSeriesForm();
      await loadLibrary();
      if (!editingExistingSeries) renderSeriesSelect('comic-series', saved[seriesCols.id]);
      if (state.returnToImportAfterSeriesSave) {
        state.returnToImportAfterSeriesSave = false;
        activateAdminTab('import');
        $('comic-series').dispatchEvent(new Event('change'));
      }
      status('series-admin-status', 'Série salva.');
      toast('Série salva.');
    } catch (error) {
      status('series-admin-status', `Não foi possível salvar a série: ${error.message}`, true);
    } finally { submit.disabled = false; }
  });
  $('cancel-series-edit').addEventListener('click', () => {
    state.returnToImportAfterSeriesSave = false;
    clearSeriesForm();
  });
  async function deleteSeries(id) {
    const series = getSeriesById(id);
    if (!series || !window.confirm(`Excluir a série “${series[seriesCols.name]}”? Os quadrinhos serão mantidos como avulsos.`)) return;
    try {
      const { error: unlinkError } = await client.from(config.tables.comics).update({
        [comicCols.seriesId]: null,
        [comicCols.series]: null,
        [comicCols.episodeOrder]: null
      }).eq(comicCols.seriesId, id);
      if (unlinkError) throw unlinkError;
      const { error: legacyError } = await client.from(config.tables.comics).update({
        [comicCols.series]: null,
        [comicCols.episodeOrder]: null
      }).is(comicCols.seriesId, null).eq(comicCols.series, series[seriesCols.name]);
      if (legacyError) throw legacyError;
      const { error } = await client.from(config.tables.series).delete().eq(seriesCols.id, id);
      if (error) throw error;
      if (String(state.editingSeriesId) === String(id)) clearSeriesForm();
      await loadLibrary();
      status('series-admin-status', 'Série excluída; os quadrinhos foram mantidos e desvinculados.');
    } catch (error) {
      status('series-admin-status', `Não foi possível excluir a série: ${error.message}`, true);
    }
  }
  $('comic-edit-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const seriesId = $('edit-comic-series').value;
    const series = getSeriesById(seriesId);
    let order = null;
    if (seriesId) {
      const orderValue = $('edit-comic-order').value.trim();
      order = Number(orderValue);
      if (orderValue && (!Number.isInteger(order) || order < 1)) {
        status('comic-edit-status', 'O número do episódio deve ser um inteiro maior que zero.', true);
        return;
      }
      if (!orderValue) {
        try { order = await getNextEpisodeOrder(seriesId); }
        catch (error) { status('comic-edit-status', error.message, true); return; }
      }
    }
    const payload = {
      [comicCols.title]: $('edit-comic-title').value.trim(),
      [comicCols.seriesId]: series?.[seriesCols.id] || null,
      [comicCols.series]: series?.[seriesCols.name] || null,
      [comicCols.episodeOrder]: order
    };
    if (!payload[comicCols.title]) { status('comic-edit-status', 'Informe um título.', true); return; }
    try {
      const { error } = await client.from(config.tables.comics).update(payload).eq('id', state.editingComicId);
      if (error) throw error;
      closeComicEdit();
      await resetImportFormAfterPublish(series?.[seriesCols.id] || '');
      status('publish-status', 'Episódio atualizado com sucesso! Formulário limpo para a próxima importação.');
      await loadLibrary().catch((error) => status('library-status', `Episódio salvo, mas a biblioteca não atualizou: ${error.message}`, true));
      toast('Episódio atualizado.');
    } catch (error) {
      status('comic-edit-status', `Não foi possível salvar as alterações: ${error.message}`, true);
    }
  });
  function openComicEdit(id) {
    const comic = state.comics.find((item) => String(item.id) === String(id));
    if (!comic) return;
    state.editingComicId = comic.id;
    state.originalEditSeriesId = String(comic[comicCols.seriesId] || '');
    $('edit-comic-title').value = comic[comicCols.title] || '';
    $('edit-comic-order').value = comic[comicCols.episodeOrder] ?? '';
    renderSeriesSelect('edit-comic-series', state.originalEditSeriesId);
    $('comic-edit-status').textContent = '';
    $('comic-edit-modal').classList.remove('hidden');
  }
  function closeComicEdit() {
    $('comic-edit-modal').classList.add('hidden');
    state.editingComicId = null;
  }
  $('close-comic-edit').addEventListener('click', closeComicEdit);
  $('cancel-comic-edit').addEventListener('click', closeComicEdit);
  $('new-series-shortcut').setAttribute('aria-label', 'Ir para o cadastro de uma nova série');
  async function requestScrape(url, mode = 'chapter') {
    const response = await fetch(`/api/scrape?url=${encodeURIComponent(url)}&mode=${encodeURIComponent(mode)}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Resposta ${response.status}`);
    return data;
  }
  async function extractChapterPages(url, progressId, title) {
    const result = await requestScrape(url, 'chapter');
    if (result.type === 'series') throw new Error('Este link ainda aponta para uma série. Abra um capítulo específico.');
    const pages = [];
    if (result.pageUrls?.length) {
      for (let offset = 0; offset < result.pageUrls.length; offset += 3) {
        const batch = result.pageUrls.slice(offset, offset + 3);
        status(progressId, `Extraindo páginas ${offset + 1}–${offset + batch.length} de ${result.pageUrls.length}…`);
        const results = await Promise.all(batch.map(async (pageUrl) => {
          const response = await fetch(`/api/scrape-page?url=${encodeURIComponent(pageUrl)}`);
          const data = await response.json();
          if (!response.ok) throw new Error(data.error || `Resposta ${response.status}`);
          if (!data.image) throw new Error(`Nenhuma imagem principal em ${pageUrl}`);
          return { src: data.image, referer: pageUrl, en: '', pt: '', balloons: [], balloonMode: false };
        }));
        pages.push(...results);
      }
    } else {
      pages.push(...(result.images || []).map((src) => ({ src, referer: url, en: '', pt: '', balloons: [], balloonMode: false })));
    }
    if (!pages.length) throw new Error('Nenhuma página foi encontrada neste capítulo.');
    return { title: result.title || title || 'Sem título', pages };
  }
  function clonePages(pages) {
    return (pages || []).map((page) => ({
      ...page,
      balloons: Array.isArray(page.balloons) ? page.balloons.map((balloon) => ({
        ...balloon,
        box_2d: Array.isArray(balloon.box_2d) ? [...balloon.box_2d] : balloon.box_2d
      })) : []
    }));
  }
  function openBalloonEditor(index) {
    const page = state.pages[index];
    if (!page) return;
    state.visualEditPageIndex = index;
    state.selectedVisualBalloonIndex = null;
    state.createVisualBalloon = false;
    $('balloon-editor-stage').classList.remove('creating-balloon');
    $('balloon-editor-empty').textContent = 'Esta página ainda não tem balões. Clique em “Novo balão” e arraste sobre a imagem para criar uma caixa.';
    $('balloon-editor-title').textContent = `Ajustar balões · Página ${index + 1}`;
    $('balloon-editor-empty').classList.toggle('hidden', Boolean(page.balloons?.length));
    $('balloon-editor-modal').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    $('balloon-editor-image').onload = renderBalloonEditor;
    $('balloon-editor-image').onerror = () => {
      $('balloon-editor-empty').textContent = 'Não foi possível carregar a imagem para o editor.';
      $('balloon-editor-empty').classList.remove('hidden');
    };
    $('balloon-editor-image').src = previewUrl(page);
    if ($('balloon-editor-image').complete && $('balloon-editor-image').naturalWidth) renderBalloonEditor();
  }
  function closeBalloonEditor() {
    $('balloon-editor-modal').classList.add('hidden');
    $('balloon-editor-image').removeAttribute('src');
    state.visualEditPageIndex = null;
    state.selectedVisualBalloonIndex = null;
    state.createVisualBalloon = false;
    $('balloon-editor-stage').classList.remove('creating-balloon');
    if ($('preview-modal').classList.contains('hidden') && $('comic-edit-modal').classList.contains('hidden')) {
      document.body.style.overflow = '';
    }
  }
  function renderBalloonEditor() {
    const index = state.visualEditPageIndex;
    const page = state.pages[index];
    if (!page) return;
    const boxes = $('balloon-editor-overlays');
    const fields = $('balloon-editor-texts');
    boxes.innerHTML = '';
    fields.innerHTML = '';
    for (let balloonIndex = 0; balloonIndex < (page.balloons || []).length; balloonIndex++) {
      const balloon = page.balloons[balloonIndex];
      const [ymin, xmin, ymax, xmax] = balloon.box_2d;
      const box = document.createElement('div');
      box.className = 'balloon-edit-box';
      box.dataset.balloonIndex = String(balloonIndex);
      box.classList.toggle('selected', balloonIndex === state.selectedVisualBalloonIndex);
      box.style.left = `${xmin / 10}%`;
      box.style.top = `${ymin / 10}%`;
      box.style.width = `${(xmax - xmin) / 10}%`;
      box.style.height = `${(ymax - ymin) / 10}%`;
      box.textContent = balloon.translated || balloon.original || '';
      const handle = document.createElement('span');
      handle.className = 'balloon-edit-resize';
      handle.setAttribute('aria-label', 'Redimensionar balão');
      box.append(handle);
      boxes.append(box);

      const label = document.createElement('label');
      label.textContent = `Balão ${balloonIndex + 1} · Tradução`;
      const input = document.createElement('textarea');
      input.value = balloon.translated || '';
      input.rows = 2;
      input.dataset.balloonIndex = String(balloonIndex);
      input.addEventListener('input', () => {
        balloon.translated = input.value;
        box.firstChild.textContent = input.value;
      });
      input.addEventListener('focus', () => { state.selectedVisualBalloonIndex = balloonIndex; box.classList.add('selected'); });
      label.append(input);
      fields.append(label);
      box.addEventListener('pointerdown', (event) => {
        if (event.target === handle) return;
        state.selectedVisualBalloonIndex = balloonIndex;
        box.classList.add('selected');
        moveVisualBalloon(event, box, page, balloonIndex, false);
      });
      handle.addEventListener('pointerdown', (event) => {
        state.selectedVisualBalloonIndex = balloonIndex;
        box.classList.add('selected');
        moveVisualBalloon(event, box, page, balloonIndex, true);
      });
    }
  }
  function startManualBalloon(event) {
    if (!state.createVisualBalloon || $('balloon-editor-modal').classList.contains('hidden') ||
      event.target.closest('.balloon-edit-box')) return;
    const image = $('balloon-editor-image');
    const bounds = image.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    event.preventDefault();
    const startX = Math.max(bounds.left, Math.min(bounds.right, event.clientX));
    const startY = Math.max(bounds.top, Math.min(bounds.bottom, event.clientY));
    const preview = document.createElement('div');
    preview.className = 'balloon-create-preview';
    $('balloon-editor-overlays').append(preview);
    $('balloon-editor-stage').setPointerCapture(event.pointerId);
    const updatePreview = (pointerEvent) => {
      const currentX = Math.max(bounds.left, Math.min(bounds.right, pointerEvent.clientX));
      const currentY = Math.max(bounds.top, Math.min(bounds.bottom, pointerEvent.clientY));
      const left = Math.min(startX, currentX) - bounds.left;
      const top = Math.min(startY, currentY) - bounds.top;
      preview.style.left = `${left / bounds.width * 100}%`;
      preview.style.top = `${top / bounds.height * 100}%`;
      preview.style.width = `${Math.max(1, Math.abs(currentX - startX)) / bounds.width * 100}%`;
      preview.style.height = `${Math.max(1, Math.abs(currentY - startY)) / bounds.height * 100}%`;
    };
    const finish = (pointerEvent) => {
      updatePreview(pointerEvent);
      $('balloon-editor-stage').removeEventListener('pointermove', updatePreview);
      $('balloon-editor-stage').removeEventListener('pointerup', finish);
      $('balloon-editor-stage').removeEventListener('pointercancel', finish);
      preview.remove();
      const page = state.pages[state.visualEditPageIndex];
      if (!page) return;
      const endX = Math.max(bounds.left, Math.min(bounds.right, pointerEvent.clientX));
      const endY = Math.max(bounds.top, Math.min(bounds.bottom, pointerEvent.clientY));
      const left = Math.min(startX, endX) - bounds.left;
      const top = Math.min(startY, endY) - bounds.top;
      const right = Math.max(startX, endX) - bounds.left;
      const bottom = Math.max(startY, endY) - bounds.top;
      if (right - left < 6 || bottom - top < 6) {
        status('publish-status', 'Arraste uma área maior para criar o balão.');
        return;
      }
      const normalize = (coordinate, extent) => Math.max(0, Math.min(1000, Math.round(coordinate / extent * 1000)));
      page.balloons = page.balloons || [];
      page.balloons.push({
        box_2d: [normalize(top, bounds.height), normalize(left, bounds.width), normalize(bottom, bounds.height), normalize(right, bounds.width)],
        original: '',
        translated: ''
      });
      page.balloonMode = true;
      state.selectedVisualBalloonIndex = page.balloons.length - 1;
      state.createVisualBalloon = false;
      $('balloon-editor-stage').classList.remove('creating-balloon');
      renderBalloonEditor();
      $('balloon-editor-texts').querySelectorAll('textarea')[state.selectedVisualBalloonIndex]?.focus();
      saveActiveChapterDraft(true);
    };
    $('balloon-editor-stage').addEventListener('pointermove', updatePreview);
    $('balloon-editor-stage').addEventListener('pointerup', finish);
    $('balloon-editor-stage').addEventListener('pointercancel', finish);
  }
  function moveVisualBalloon(event, element, page, balloonIndex, resize) {
    event.preventDefault();
    const stage = $('balloon-editor-stage').getBoundingClientRect();
    const balloon = page.balloons[balloonIndex];
    const start = {
      x: event.clientX,
      y: event.clientY,
      box: [...balloon.box_2d],
      width: stage.width,
      height: stage.height
    };
    element.setPointerCapture(event.pointerId);
    const onMove = (moveEvent) => {
      const dx = (moveEvent.clientX - start.x) / start.width * 1000;
      const dy = (moveEvent.clientY - start.y) / start.height * 1000;
      let [ymin, xmin, ymax, xmax] = start.box;
      if (resize) {
        ymax = Math.max(ymin + 10, Math.min(1000, ymax + dy));
        xmax = Math.max(xmin + 10, Math.min(1000, xmax + dx));
      } else {
        const height = ymax - ymin;
        const width = xmax - xmin;
        xmin = Math.max(0, Math.min(1000 - width, xmin + dx));
        xmax = xmin + width;
        ymin = Math.max(0, Math.min(1000 - height, ymin + dy));
        ymax = ymin + height;
      }
      balloon.box_2d = [Math.round(ymin), Math.round(xmin), Math.round(ymax), Math.round(xmax)];
      element.style.left = `${xmin / 10}%`;
      element.style.top = `${ymin / 10}%`;
      element.style.width = `${(xmax - xmin) / 10}%`;
      element.style.height = `${(ymax - ymin) / 10}%`;
    };
    const onEnd = () => {
      element.removeEventListener('pointermove', onMove);
      element.removeEventListener('pointerup', onEnd);
      element.removeEventListener('pointercancel', onEnd);
    };
    element.addEventListener('pointermove', onMove);
    element.addEventListener('pointerup', onEnd);
    element.addEventListener('pointercancel', onEnd);
  }
  function isPagePtBr(page, batchIsPtBr = false, includeComicFlag = true) {
    return Boolean(batchIsPtBr || page?.ptBr || (includeComicFlag && $('comic-ptbr').checked));
  }
  function hasTranslatedBalloons(page) {
    return Boolean(page.balloonMode && page.balloons?.some((balloon) =>
      typeof balloon.translated === 'string' && balloon.translated.trim()
    ));
  }
  function updateChapterEditedBadge(chapter) {
    const index = state.seriesChapters.indexOf(chapter);
    if (index < 0) return;
    const row = $('series-chapter-list').querySelector(`[data-series-index="${index}"]`);
    const title = row?.querySelector('.series-chapter-title > span:first-child');
    const badge = row?.querySelector('.series-edited-badge');
    if (title) title.textContent = chapter.title;
    if (badge) badge.hidden = !chapter.edited;
  }
  function saveActiveChapterDraft(markEdited = false) {
    const chapter = state.activeSeriesChapter;
    if (!chapter) return;
    const title = $('comic-title').value.trim();
    if (title) chapter.title = title;
    chapter.coverUrl = $('comic-cover').value.trim();
    chapter.sinopse = $('comic-synopsis').value;
    chapter.ptBr = $('comic-ptbr').checked;
    chapter.pages = clonePages(state.pages);
    chapter.loaded = true;
    if (markEdited) chapter.edited = true;
    updateChapterEditedBadge(chapter);
  }
  function setSeriesOpenButtonsDisabled(disabled) {
    $('series-chapter-list').querySelectorAll('[data-series-open]').forEach((button) => { button.disabled = disabled; });
  }
  async function loadChapterDraft(chapter, progressId) {
    if (!chapter.loaded) {
      const result = await extractChapterPages(chapter.url, progressId, chapter.title);
      chapter.title = chapter.title || result.title;
      chapter.pages = clonePages(result.pages);
      chapter.coverUrl = chapter.coverUrl || result.pages[0]?.src || '';
      chapter.sinopse = chapter.sinopse || '';
      chapter.ptBr = Boolean(chapter.ptBr);
      chapter.loaded = true;
    }
    return {
      title: chapter.title,
      coverUrl: chapter.coverUrl || chapter.pages[0]?.src || '',
      sinopse: chapter.sinopse || '',
      ptBr: Boolean(chapter.ptBr),
      pages: clonePages(chapter.pages)
    };
  }
  function renderSeriesChapters() {
    const panel = $('series-import-panel');
    const chapters = state.seriesChapters;
    panel.classList.toggle('hidden', chapters.length === 0);
    $('series-import-count').textContent = `${chapters.length} capítulo(s) encontrado(s)`;
    $('series-chapter-list').innerHTML = chapters.map((chapter, index) => `
      <article class="series-chapter-row" data-series-index="${index}">
        <label><input type="checkbox" data-series-selected="${index}" ${chapter.selected ? 'checked' : ''}>
          ${chapter.coverUrl ? `<img loading="lazy" src="${escapeHtml(imageProxyUrl(chapter.coverUrl))}" alt="">` : ''}
          <span class="series-chapter-title"><span>${escapeHtml(chapter.title)}</span><span class="series-edited-badge"${chapter.edited ? '' : ' hidden'}>Editado</span></span>
        </label>
        <button type="button" class="secondary-button" data-series-open="${index}">Abrir capítulo para editar</button>
      </article>`).join('');
    $('series-chapter-list').querySelectorAll('[data-series-selected]').forEach((checkbox) => {
      checkbox.addEventListener('change', () => { chapters[Number(checkbox.dataset.seriesSelected)].selected = checkbox.checked; });
    });
    $('series-chapter-list').querySelectorAll('[data-series-open]').forEach((button) => {
      button.addEventListener('click', () => loadChapterIntoEditor(chapters[Number(button.dataset.seriesOpen)]));
    });
  }
  async function loadChapterIntoEditor(chapter) {
    saveActiveChapterDraft();
    status('series-status', `Abrindo ${chapter.title}…`);
    $('series-chapter-list').querySelectorAll('[data-series-open]').forEach((button) => { button.disabled = true; });
    try {
      const draft = await loadChapterDraft(chapter, 'series-status');
      state.activeSeriesChapter = chapter;
      state.sourceUrl = chapter.url;
      $('source-url').value = chapter.url;
      $('scrape-mode').value = 'chapter';
      $('comic-title').value = draft.title;
      $('comic-cover').value = draft.coverUrl;
      $('comic-synopsis').value = draft.sinopse;
      $('comic-ptbr').checked = draft.ptBr;
      state.pages = draft.pages;
      renderPages();
      status('series-status', `${chapter.title}: ${state.pages.length} página(s) pronta(s) para revisar.`);
      status('scan-status', '');
    } catch (error) {
      status('series-status', `Não foi possível abrir o capítulo: ${error.message}`, true);
    } finally {
      $('series-chapter-list').querySelectorAll('[data-series-open]').forEach((button) => { button.disabled = false; });
    }
  }
  $('rename-series-episodes').addEventListener('click', () => {
    if (!state.seriesChapters.length) return;
    saveActiveChapterDraft();
    state.seriesChapters.forEach((chapter, index) => {
      chapter.title = `Episódio ${index + 1}`;
      chapter.edited = true;
    });
    if (state.activeSeriesChapter) $('comic-title').value = state.activeSeriesChapter.title;
    renderSeriesChapters();
  });
  ['comic-title', 'comic-cover', 'comic-synopsis'].forEach((id) => {
    $(id).addEventListener('input', () => saveActiveChapterDraft(true));
  });
  $('comic-cover').addEventListener('input', renderComicCoverPreview);
  $('comic-ptbr').addEventListener('change', () => saveActiveChapterDraft(true));
  $('scan-page').addEventListener('click', async () => {
    const url = $('source-url').value.trim();
    if (!url) { status('scan-status', 'Informe o endereço da página que deseja varrer.', true); return; }
    status('scan-status', 'Buscando a página…');
    $('scan-page').disabled = true;
    try {
      const result = await requestScrape(url, $('scrape-mode').value);
      state.sourceUrl = url;
      if (result.type === 'series' && Array.isArray(result.chapters)) {
        saveActiveChapterDraft();
        const existingChapters = new Map(state.seriesChapters.map((chapter) => [chapter.url, chapter]));
        state.seriesTitle = result.seriesTitle || result.title || '';
        state.seriesChapters = result.chapters.map((chapter) => {
          const existing = existingChapters.get(chapter.url);
          return existing ? {
            ...existing,
            coverUrl: existing.coverUrl || chapter.coverUrl,
            selected: existing.selected
          } : {
            ...chapter, pages: null, sinopse: '', ptBr: false, edited: false, loaded: false, selected: true
          };
        });
        state.activeSeriesChapter = null;
        const matchingSeries = state.series.find((series) =>
          String(series[seriesCols.name] || '').trim().toLocaleLowerCase('pt-BR') === state.seriesTitle.toLocaleLowerCase('pt-BR')
        );
        $('comic-series').value = matchingSeries ? String(matchingSeries[seriesCols.id]) : '';
        if (matchingSeries && !$('comic-category').value.trim()) {
          $('comic-category').value = matchingSeries[seriesCols.category] || '';
        }
        renderSeriesChapters();
        status('scan-status', `Série encontrada: ${state.seriesChapters.length} capítulo(s). Escolha capítulos para editar ou importar em lote.`);
        return;
      }
      saveActiveChapterDraft();
      state.seriesTitle = '';
      state.seriesChapters = [];
      state.activeSeriesChapter = null;
      renderSeriesChapters();
      if (!$('comic-title').value.trim() && result.title) $('comic-title').value = result.title;
      const chapter = await extractChapterPages(url, 'scan-status', result.title);
      state.pages = chapter.pages;
      renderPages();
      status('scan-status', `${state.pages.length} imagem(ns) encontrada(s). Remova capas, logos ou banners antes de publicar.`);
    } catch (error) {
      status('scan-status', `Não foi possível varrer a página: ${error.message}`, true);
    } finally { $('scan-page').disabled = false; }
  });
  async function manageUsers(op = 'list', usuario) {
    const rows = $('vip-rows');
    if (op === 'delete' && !confirm('Excluir definitivamente @' + usuario + ' e seu histórico?')) return;
    rows.inert = true;
    status('vip-status', 'Atualizando…');
    try {
      const { data, error } = await client.rpc('qia_portal', { op, args: { usuario } });
      if (error) throw error;
      const date = value => value ? new Date(value).toLocaleString('pt-BR') : '—';
      rows.replaceChildren();
      for (const user of data) {
        const admin = user.role === 'admin' || user.usuario_normalizado === 'danrleyzeroum@gmail.com';
        const vip = Date.parse(user.vip_ate) > Date.now();
        const row = rows.insertRow();
        for (const value of [user.usuario, admin ? 'Admin' : 'Usuário',
          admin ? 'VIP Vitalício' : vip ? 'VIP até ' + date(user.vip_ate) : 'Gratuito',
          date(user.created_at), date(user.ultimo_acesso)]) row.insertCell().textContent = value;
        const actions = row.insertCell();
        if (admin) actions.textContent = 'Protegido';
        else {
          for (const [action, label] of [['renew', vip ? 'Renovar +30 dias' : 'Tornar VIP (+30 dias)'],
            ['remove', 'Remover VIP'], ['delete', 'Excluir usuário']]) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = label;
            button.disabled = action === 'remove' && !vip;
            button.onclick = () => manageUsers(action, user.usuario_normalizado);
            actions.append(button);
          }
        }
      }
      status('vip-status', data.length + ' conta(s)');
    } catch (error) { status('vip-status', error.message, true); }
    finally { rows.inert = false; }
  }

  function compareFiles(a, b) {
    const filename = value => value.split(/[?#]/)[0].split('/').pop();
    return filename(a).localeCompare(filename(b), 'pt-BR', { numeric: true, sensitivity: 'base' });
  }
  $('sort-pages').onclick = () => {
    state.pages.sort((a,b) => compareFiles(a.src, b.src));
    renderPages();
    saveActiveChapterDraft(true);
  };
  $('copy-extractor').onclick = async () => {
    const command = String.raw`copy([...new Set([...document.querySelectorAll('img')].filter(i => (i.naturalWidth >= 400 || i.width >= 400)).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map(i => i.currentSrc || i.src).filter(u => u && /^https?:/.test(u)))].join('\n'))`;
    try {
      await navigator.clipboard.writeText(command);
      toast('Comando copiado. Execute no console da página de origem.');
    } catch { prompt('Copie o comando:', command); }
  };

  $('add-urls').addEventListener('click', () => {
    const urls = $('manual-image-urls').value.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
    if ($('auto-sort').checked) urls.sort(compareFiles);
    const referer = $('source-url').value.trim() || state.sourceUrl;
    for (const src of urls) {
      try {
        const parsed = new URL(src);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('URL inválida');
        state.pages.push({ src: parsed.href, referer, en: '', pt: '', balloons: [], balloonMode: false });
      } catch { status('scan-status', `URL de imagem inválida: ${src}`, true); }
    }
    $('manual-image-urls').value = '';
    renderPages();
    saveActiveChapterDraft(true);
  });
  function renderPages() {
    $('page-count').textContent = String(state.pages.length);
    $('import-pages').innerHTML = state.pages.map((page, index) => `
      <article class="page-item" data-index="${index}">
        <div class="page-preview-frame">
          <img class="page-preview" src="${escapeHtml(previewUrl(page))}" alt="Prévia da página ${index + 1}" loading="lazy">
          <a class="preview-fallback" href="${escapeHtml(page.src)}" target="_blank" rel="noopener noreferrer" hidden>Prévia indisponível · abrir imagem ↗</a>
        </div>
        <div class="page-fields">
          <label>Página ${index + 1} · Texto original<input data-field="en" data-index="${index}" value="${escapeHtml(page.en)}" placeholder="Texto do balão (opcional)"></label>
          ${page.engine ? `<span class="page-engine-badge ${page.engine}">${page.engine === 'gemini' ? 'IA Gemini' : 'OCR'}</span>` : ''}
          ${page.balloonMode ? `<div><strong>Balões detectados</strong>${page.balloons.map((balloon, balloonIndex) => `
            <div class="balloon-editor">
              <input data-balloon-field="original" data-index="${index}" data-balloon-index="${balloonIndex}" value="${escapeHtml(balloon.original)}" aria-label="Texto original do balão ${balloonIndex + 1}">
              <input data-balloon-field="translated" data-index="${index}" data-balloon-index="${balloonIndex}" value="${escapeHtml(balloon.translated)}" aria-label="Tradução do balão ${balloonIndex + 1}">
            </div>`).join('') || '<p class="message">Nenhum balão detectado nesta página.</p>'}</div>` :
            `<label>Tradução pt-BR<textarea data-field="pt" data-index="${index}" rows="2" placeholder="Tradução editável">${escapeHtml(page.pt)}</textarea></label>`}
          <label class="page-ptbr"><input type="checkbox" data-field="ptBr" data-index="${index}" ${page.ptBr ? 'checked' : ''}> pt-BR</label>
        </div>
        <div class="page-controls">
          <button type="button" data-action="up" data-index="${index}" aria-label="Mover para cima" ${index === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" data-action="down" data-index="${index}" aria-label="Mover para baixo" ${index === state.pages.length - 1 ? 'disabled' : ''}>↓</button>
          ${pageActionButtonMarkup(page, index, 'gemini')}
          ${pageActionButtonMarkup(page, index, 'ocr')}
          <button type="button" data-action="edit-balloons" data-index="${index}">Ajustar balões</button>
          <button type="button" data-action="remove" data-index="${index}" class="remove-page">Remover</button>
        </div>
      </article>`).join('');
    $('import-pages').querySelectorAll('.page-preview').forEach((image, index) => {
      image.addEventListener('error', () => {
        image.hidden = true;
        image.nextElementSibling.hidden = false;
      }, { once: true });
      image.addEventListener('click', () => openBalloonEditor(index));
    });
    $('import-pages').querySelectorAll('[data-field]').forEach((input) => {
      input.addEventListener(input.type === 'checkbox' ? 'change' : 'input', () => {
        state.pages[Number(input.dataset.index)][input.dataset.field] = input.type === 'checkbox' ? input.checked : input.value;
        saveActiveChapterDraft(true);
      });
    });
    $('import-pages').querySelectorAll('[data-balloon-field]').forEach((input) => input.addEventListener('input', () => {
      const page = state.pages[Number(input.dataset.index)];
      const balloon = page.balloons[Number(input.dataset.balloonIndex)];
      balloon[input.dataset.balloonField] = input.value;
      page.pt = serializePageTranslation(page);
      saveActiveChapterDraft(true);
    }));
    $('import-pages').querySelectorAll('[data-action]').forEach((button) => button.addEventListener('click', () => {
      const index = Number(button.dataset.index);
      if (button.dataset.action === 'remove') {
        state.pages.splice(index, 1);
      } else if (button.dataset.action === 'translate-gemini' || button.dataset.action === 'translate-ocr') {
        translateSinglePage(index, button.dataset.action === 'translate-gemini' ? 'gemini' : 'ocr');
        return;
      } else if (button.dataset.action === 'edit-balloons') {
        openBalloonEditor(index);
        return;
      } else {
        const target = button.dataset.action === 'up' ? index - 1 : index + 1;
        [state.pages[index], state.pages[target]] = [state.pages[target], state.pages[index]];
      }
      renderPages();
      saveActiveChapterDraft(true);
    }));
    renderComicCoverPreview();
  }
  async function translate(text, signal) {
    const chunks = [];
    for (const paragraph of String(text).split(/\r?\n/)) {
      let chunk = '';
      for (const word of paragraph.split(/\s+/).filter(Boolean)) {
        if (word.length > 450) {
          if (chunk) chunks.push(chunk);
          chunk = '';
          for (let offset = 0; offset < word.length; offset += 450) chunks.push(word.slice(offset, offset + 450));
        } else if (chunk && chunk.length + word.length + 1 > 450) {
          chunks.push(chunk);
          chunk = word;
        } else {
          chunk = chunk ? `${chunk} ${word}` : word;
        }
      }
      if (chunk) chunks.push(chunk);
    }
    if (!chunks.length) throw new Error('Não há texto para traduzir.');

    const translatedChunks = [];
    for (const chunk of chunks) {
      throwIfTranslationCancelled(signal);
      const endpoint = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(chunk)}&langpair=en|pt-BR`;
      const response = await fetch(endpoint, { signal });
      if (!response.ok) throw new Error(`MyMemory respondeu ${response.status}`);
      const data = await response.json();
      const responseText = JSON.stringify(data);
      if (/QUERY LENGTH LIMIT EXCEEDED|MYMEMORY WARNING/i.test(responseText)) {
        throw new Error('MyMemory retornou um aviso em vez da tradução. Tente novamente com um trecho menor.');
      }
      const result = data.responseData?.translatedText;
      if (!result) throw new Error('A resposta de tradução veio vazia.');
      translatedChunks.push(result);
    }
    return translatedChunks.join(' ');
  }
  function groupOcrWords(words, imageWidth, imageHeight, scaleFactor) {
    const recognizedWords = (words || []).map((word) => {
      const box = word.bbox || {};
      return {
        text: String(word.text || '').trim(),
        x0: Number(box.x0) / scaleFactor, y0: Number(box.y0) / scaleFactor,
        x1: Number(box.x1) / scaleFactor, y1: Number(box.y1) / scaleFactor,
        confidence: Number(word.confidence),
        width: (Number(box.x1) - Number(box.x0)) / scaleFactor,
        height: (Number(box.y1) - Number(box.y0)) / scaleFactor
      };
    }).filter((word) => word.text && /[a-zA-Z]{2,}/.test(word.text) &&
      [word.x0, word.y0, word.x1, word.y1, word.width, word.height].every(Number.isFinite) &&
      Number.isFinite(word.confidence) && word.confidence >= 60 &&
      word.width > 0 && word.height >= Math.max(2, imageHeight * 0.002) &&
      word.width <= imageWidth * 0.35 && word.height <= imageHeight * 0.08);

    const maxBoxWidth = imageWidth * 0.4;
    const maxBoxHeight = imageHeight * 0.3;
    const horizontalTolerance = imageWidth * 0.02;
    const verticalTolerance = imageHeight * 0.025;
    const parents = recognizedWords.map((_word, index) => index);
    const bounds = recognizedWords.map((word) => ({ x0: word.x0, y0: word.y0, x1: word.x1, y1: word.y1 }));
    const findRoot = (index) => {
      while (parents[index] !== index) {
        parents[index] = parents[parents[index]];
        index = parents[index];
      }
      return index;
    };
    for (let first = 0; first < recognizedWords.length; first++) {
      for (let second = first + 1; second < recognizedWords.length; second++) {
        const a = recognizedWords[first];
        const b = recognizedWords[second];
        const horizontalGap = Math.max(0, a.x0 - b.x1, b.x0 - a.x1);
        const verticalGap = Math.max(0, a.y0 - b.y1, b.y0 - a.y1);
        if (horizontalGap > horizontalTolerance || verticalGap > verticalTolerance) continue;

        const rootA = findRoot(first);
        const rootB = findRoot(second);
        if (rootA === rootB) continue;
        const merged = {
          x0: Math.min(bounds[rootA].x0, bounds[rootB].x0),
          y0: Math.min(bounds[rootA].y0, bounds[rootB].y0),
          x1: Math.max(bounds[rootA].x1, bounds[rootB].x1),
          y1: Math.max(bounds[rootA].y1, bounds[rootB].y1)
        };
        if (merged.x1 - merged.x0 > maxBoxWidth || merged.y1 - merged.y0 > maxBoxHeight) continue;
        parents[rootB] = rootA;
        bounds[rootA] = merged;
      }
    }

    const components = new Map();
    recognizedWords.forEach((word, index) => {
      const root = findRoot(index);
      if (!components.has(root)) components.set(root, { ...bounds[root], words: [] });
      components.get(root).words.push(word);
    });

    return Array.from(components.values()).map((component) => {
      const lines = [];
      for (const word of component.words.sort((a, b) => (a.y0 + a.y1) - (b.y0 + b.y1) || a.x0 - b.x0)) {
        const wordHeight = Math.max(1, word.height);
        const centerY = (word.y0 + word.y1) / 2;
        let line = lines.find((candidate) => {
          const candidateHeight = Math.max(1, candidate.y1 - candidate.y0);
          const candidateCenterY = (candidate.y0 + candidate.y1) / 2;
          const overlap = Math.max(0, Math.min(word.y1, candidate.y1) - Math.max(word.y0, candidate.y0));
          const horizontalGap = Math.max(0, word.x0 - candidate.x1, candidate.x0 - word.x1);
          return horizontalGap <= horizontalTolerance &&
            (overlap / Math.min(wordHeight, candidateHeight) >= 0.35 ||
              Math.abs(centerY - candidateCenterY) <= Math.max(wordHeight, candidateHeight) * 0.35);
        });
        if (!line) {
          line = { x0: word.x0, y0: word.y0, x1: word.x1, y1: word.y1, words: [] };
          lines.push(line);
        }
        line.x0 = Math.min(line.x0, word.x0);
        line.y0 = Math.min(line.y0, word.y0);
        line.x1 = Math.max(line.x1, word.x1);
        line.y1 = Math.max(line.y1, word.y1);
        line.words.push(word);
      }

      lines.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
      const box = component.words.reduce((result, word) => ({
        x0: Math.min(result.x0, word.x0), y0: Math.min(result.y0, word.y0),
        x1: Math.max(result.x1, word.x1), y1: Math.max(result.y1, word.y1)
      }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
      const boxWidth = box.x1 - box.x0;
      const boxHeight = box.y1 - box.y0;
      if (boxWidth > maxBoxWidth || boxHeight > maxBoxHeight) return null;
      const normalize = (coordinate, extent) => Math.max(0, Math.min(1000, Math.round(coordinate / extent * 1000)));
      return {
        box_2d: [normalize(box.y0, imageHeight), normalize(box.x0, imageWidth),
          normalize(box.y1, imageHeight), normalize(box.x1, imageWidth)],
        text: lines.map((line) => line.words.sort((a, b) => a.x0 - b.x0).map((word) => word.text).join(' ')).join('\n')
      };
    }).filter((block) => block && block.text && block.box_2d[2] > block.box_2d[0] && block.box_2d[3] > block.box_2d[1])
      .sort((a, b) => a.box_2d[0] - b.box_2d[0] || a.box_2d[1] - b.box_2d[1]);
  }
  async function translateBalloonsWithOcr(page, pageNumber, pageCount, progressId = 'publish-status', signal, onProgress) {
    throwIfTranslationCancelled(signal);
    if (!window.Tesseract?.createWorker) throw new Error('Tesseract.js não carregou. Verifique sua conexão e tente novamente.');
    onProgress?.(`Preparando imagem da página ${pageNumber}/${pageCount} para OCR...`, 0, 'ocr');
    const imageResponse = await fetch(imageProxyUrl(page.src, page.referer), { signal });
    if (!imageResponse.ok) throw new Error(`Não foi possível carregar a imagem (${imageResponse.status}).`);
    const imageBlob = await imageResponse.blob();
    throwIfTranslationCancelled(signal);
    const bitmap = await createImageBitmap(imageBlob);
    try {
      const scaleFactor = bitmap.width < 1600 ? 2 : 1;
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(bitmap.width * scaleFactor);
      canvas.height = Math.round(bitmap.height * scaleFactor);
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('Não foi possível preparar a imagem para o OCR.');
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const imageData = context.getImageData(0, 0, canvas.width, canvas.height);
      for (let offset = 0; offset < imageData.data.length; offset += 4) {
        const gray = imageData.data[offset] * 0.299 + imageData.data[offset + 1] * 0.587 + imageData.data[offset + 2] * 0.114;
        const normalized = Math.max(0, Math.min(1, (gray - 105) / 105));
        const smooth = normalized * normalized * (3 - 2 * normalized);
        const value = Math.round(smooth * 255);
        imageData.data[offset] = value;
        imageData.data[offset + 1] = value;
        imageData.data[offset + 2] = value;
      }
      context.putImageData(imageData, 0, 0);

      const worker = await window.Tesseract.createWorker('eng', 1, {
        logger: (progress) => {
          if (progress.status === 'recognizing text') {
            const percent = Math.round((progress.progress || 0) * 85);
            const message = `Executando OCR local na página ${pageNumber}/${pageCount} (${percent}%)...`;
            status(progressId, message);
            onProgress?.(message, percent / 100, 'ocr');
          }
        }
      });
      let workerTerminated = false;
      const terminateWorker = () => {
        if (workerTerminated) return Promise.resolve();
        workerTerminated = true;
        return worker.terminate();
      };
      const terminateOnAbort = () => { void terminateWorker(); };
      signal?.addEventListener('abort', terminateOnAbort, { once: true });
      try {
        await worker.setParameters({ tessedit_pageseg_mode: '11' });
        throwIfTranslationCancelled(signal);
        const recognition = await worker.recognize(canvas);
        const blocks = groupOcrWords(recognition.data?.words, bitmap.width, bitmap.height, scaleFactor);
        const balloons = [];
        for (let index = 0; index < blocks.length; index++) {
          throwIfTranslationCancelled(signal);
          const block = blocks[index];
          const percent = 85 + Math.round((index / Math.max(1, blocks.length)) * 15);
          const message = `Traduzindo texto OCR da página ${pageNumber}/${pageCount} (${percent}%)...`;
          status(progressId, message);
          onProgress?.(message, percent / 100, 'ocr');
          balloons.push({
            box_2d: block.box_2d,
            original: block.text,
            translated: await translate(block.text, signal)
          });
          const translatedPercent = 85 + Math.round(((index + 1) / Math.max(1, blocks.length)) * 15);
          const translatedMessage = `Traduzindo texto OCR da página ${pageNumber}/${pageCount} (${translatedPercent}%)...`;
          status(progressId, translatedMessage);
          onProgress?.(translatedMessage, translatedPercent / 100, 'ocr');
        }
        throwIfTranslationCancelled(signal);
        onProgress?.(`OCR concluído na página ${pageNumber}/${pageCount}.`, 1, 'ocr');
        return balloons;
      } finally {
        signal?.removeEventListener('abort', terminateOnAbort);
        await terminateWorker();
      }
    } finally {
      bitmap.close();
    }
  }
  async function geminiImageData(page, pageNumber, pageCount, signal, onProgress) {
    throwIfTranslationCancelled(signal);
    onProgress?.(`Preparando imagem da página ${pageNumber}/${pageCount}...`, 0, 'gemini');
    const pageIndex = state.pages.indexOf(page);
    const preview = pageIndex >= 0
      ? $('import-pages').querySelector(`.page-item[data-index="${pageIndex}"] .page-preview`)
      : null;
    let source = preview?.complete && preview.naturalWidth && preview.naturalHeight ? preview : null;
    let bitmap;
    if (!source) {
      const response = await fetch(imageProxyUrl(page.src, page.referer), { signal });
      if (!response.ok) throw new Error(`Não foi possível preparar a imagem para o Gemini (${response.status}).`);
      bitmap = await createImageBitmap(await response.blob());
      source = bitmap;
    }

    try {
      const sourceWidth = source.naturalWidth || source.width;
      const sourceHeight = source.naturalHeight || source.height;
      if (!sourceWidth || !sourceHeight) throw new Error('A imagem da página não possui dimensões válidas.');
      const scale = Math.min(1, 1200 / Math.max(sourceWidth, sourceHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(sourceWidth * scale));
      canvas.height = Math.max(1, Math.round(sourceHeight * scale));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Não foi possível preparar a imagem para o Gemini.');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      throwIfTranslationCancelled(signal);
      onProgress?.(`Imagem da página ${pageNumber}/${pageCount} pronta para o Gemini.`, 0.1, 'gemini');
      return canvas.toDataURL('image/jpeg', 0.82);
    } finally {
      bitmap?.close();
    }
  }
  function wait(milliseconds, signal) {
    throwIfTranslationCancelled(signal);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', cancel);
        resolve();
      }, milliseconds);
      const cancel = () => {
        clearTimeout(timer);
        reject(new DOMException('Tradução cancelada.', 'AbortError'));
      };
      signal?.addEventListener('abort', cancel, { once: true });
    });
  }
  async function translatePageWithFallback(page, apiKey, pageNumber, pageCount, progressId = 'publish-status', glossary, signal, onProgress) {
    let geminiError = null;
    try {
      const balloons = await translateBalloonsWithGemini(page, apiKey, pageNumber, pageCount, progressId, glossary, signal, onProgress, true);
      return { balloons, engine: 'gemini' };
    } catch (error) {
      if (signal?.aborted || error.name === 'AbortError') throw error;
      geminiError = error;
    }

    const attempts = geminiError.attempts || 1;
    const geminiReason = geminiError.message || 'erro desconhecido';
    const ocrMessage = `Gemini falhou após ${attempts} tentativa(s) na página ${pageNumber}; executando OCR local...`;
    status(progressId, `${ocrMessage} Motivo: ${geminiReason}`);
    onProgress?.(ocrMessage, 0, 'ocr');
    try {
      const balloons = await translateBalloonsWithOcr(page, pageNumber, pageCount, progressId, signal, onProgress);
      status(progressId, `Página ${pageNumber}: Gemini falhou após ${attempts} tentativa(s) (${geminiReason}) — traduzida com OCR.`);
      return { balloons, engine: 'ocr', geminiError: geminiReason };
    } catch (ocrError) {
      if (signal?.aborted || ocrError.name === 'AbortError') throw ocrError;
      throw new Error(`Gemini: ${geminiError.message}; OCR: ${ocrError.message}`);
    }
  }
  async function translateBalloonsWithGemini(page, apiKey, pageNumber, pageCount, progressId = 'publish-status', glossary, signal, onProgress, willFallbackToOcr = false) {
    const retryDelays = [3000, 6000, 10000];
    const imageData = await geminiImageData(page, pageNumber, pageCount, signal, onProgress);
    const seriesGlossary = glossary === undefined ? getSeriesGlossary($('comic-series').value) : glossary;
    for (let attempt = 1; attempt <= 3; attempt++) {
      throwIfTranslationCancelled(signal);
      const attemptMessage = `Tentativa ${attempt}/3 no Gemini para página ${pageNumber}...`;
      status(progressId, `Enviando página ${pageNumber}/${pageCount} para o Gemini (IA)... ${attempt === 1 ? '' : attemptMessage}`);
      onProgress?.(attempt === 1 ? `Enviando página ${pageNumber}/${pageCount} para o Gemini (IA)...` : attemptMessage, 0.1, 'gemini');
      let response;
      try {
        response = await fetch('/api/translate-page', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ imageData, apiKey, glossary: seriesGlossary }),
          signal
        });
      } catch (error) {
        if (signal?.aborted || error.name === 'AbortError') throw error;
        const retryable = /timeout|timed out|aborted/i.test(error.message || '');
        if (retryable) {
          const delay = retryDelays[attempt - 1];
          const nextAction = attempt < 3 ? `nova tentativa ${attempt + 1}/3` : willFallbackToOcr ? 'iniciando OCR' : 'encerrando sem OCR';
          const message = `Timeout no Gemini para página ${pageNumber}; ${nextAction} em ${delay / 1000}s...`;
          status(progressId, message);
          onProgress?.(message, 0.1, 'gemini');
          await wait(delay, signal);
          if (attempt < 3) continue;
        }
        error.attempts = attempt;
        throw error;
      }
      let payload;
      try { payload = await response.json(); }
      catch { /* Non-JSON errors still use the HTTP status below. */ }
      const result = payload && typeof payload === 'object' ? payload : {};
      if (!response.ok) {
        const message = result.error || `Gemini respondeu HTTP ${response.status}.`;
        const retryable = [429, 502, 503].includes(response.status) || /timeout|timed out|operation was aborted/i.test(message);
        if (retryable) {
          const delay = retryDelays[attempt - 1];
          const nextAction = attempt < 3 ? `tentativa ${attempt + 1}/3` : willFallbackToOcr ? 'iniciando OCR' : 'encerrando sem OCR';
          const retryMessage = `HTTP ${response.status} / timeout no Gemini para página ${pageNumber}; ${nextAction} em ${delay / 1000}s...`;
          status(progressId, retryMessage);
          onProgress?.(retryMessage, 0.1, 'gemini');
          await wait(delay, signal);
        }
        if (retryable && attempt < 3) {
          continue;
        }
        const failure = new Error(`${message} (HTTP ${response.status})`);
        failure.attempts = attempt;
        throw failure;
      }
      if (!Array.isArray(result.balloons)) throw new Error('Resposta da IA sem lista de balões.');
      onProgress?.(`Página ${pageNumber}/${pageCount} traduzida com Gemini.`, 1, 'gemini');
      return result.balloons;
    }
    throw new Error('Gemini excedeu o limite de tentativas.');
  }
  function enqueuePageTranslation(page, index, engine, { fallback = false, statusId = 'publish-status', glossary, prefix = '', enqueue = true } = {}) {
    const pageNumber = index + 1;
    const engineLabel = engine === 'gemini' ? 'IA Gemini' : 'OCR';
    const item = {
      page,
      engine,
      countsAsPage: true,
      label: `${prefix ? `${prefix} - ` : ''}Página ${pageNumber} (${engineLabel})`,
      activeLabel: `Traduzindo ${prefix ? `${prefix} - ` : ''}Página ${pageNumber} com ${engine === 'gemini' ? 'IA (Gemini)' : 'OCR'}...`,
      run: async (signal, report, active) => {
        const currentIndex = state.pages.indexOf(page);
        if (currentIndex < 0) throw new Error('A página foi removida antes da tradução.');
        const currentNumber = currentIndex + 1;
        const pageCount = state.pages.length;
        status(statusId, active.activeLabel);
        let balloons;
        if (engine === 'gemini') {
          if (fallback) {
            const result = await translatePageWithFallback(
              page, $('gemini-key').value.trim(), currentNumber, pageCount, statusId,
              glossary, signal, report
            );
            balloons = result.balloons;
            page.engine = result.engine;
          } else {
            balloons = await translateBalloonsWithGemini(
              page, $('gemini-key').value.trim(), currentNumber, pageCount,
              statusId, glossary, signal, report
            );
            page.engine = 'gemini';
          }
        } else {
          balloons = await translateBalloonsWithOcr(page, currentNumber, pageCount, statusId, signal, report);
          page.engine = 'ocr';
        }
        throwIfTranslationCancelled(signal);
        page.balloons = balloons;
        page.balloonMode = true;
        page.pt = serializePageTranslation(page);
        saveActiveChapterDraft(true);
        renderPages();
        status(statusId, `Página ${currentNumber} traduzida com ${page.engine === 'gemini' ? 'Gemini' : 'OCR gratuito'}.`);
        active.percent = 100;
      },
      onError: (error) => status(statusId, `Falha ao traduzir a página ${pageNumber}: ${error.message}`, true),
      onCancel: () => status(statusId, `Tradução da página ${pageNumber} cancelada.`)
    };
    if (enqueue) enqueueTranslationJobs([item]);
    return item;
  }
  function translateSinglePage(index, engine) {
    const page = state.pages[index];
    if (!page) return;
    if (isPagePtBr(page)) {
      status('publish-status', `Página ${index + 1} marcada como pt-BR; tradução ignorada.`);
      return;
    }
    enqueuePageTranslation(page, index, engine);
  }
  $('translate-all').addEventListener('click', () => {
    const candidates = state.pages.map((page, index) => ({ page, index }))
      .filter(({ page }) => !isPagePtBr(page) && page.en.trim() && !page.pt.trim());
    if (!candidates.length) { status('publish-status', 'Preencha o texto original nas páginas que deseja traduzir.'); return; }
    const episodeTitle = $('comic-title').value.trim() || 'Episódio';
    const jobs = candidates.map(({ page, index }) => ({
      page,
      engine: 'mymemory',
      countsAsPage: true,
      label: `${episodeTitle} - Página ${index + 1} (MyMemory)`,
      activeLabel: `Traduzindo ${episodeTitle} - Página ${index + 1} com MyMemory...`,
      run: async (signal, report, active) => {
        report(active.activeLabel, 0, 'gemini');
        page.pt = await translate(page.en, signal);
        throwIfTranslationCancelled(signal);
        saveActiveChapterDraft(true);
        renderPages();
        report(`Página ${index + 1} traduzida com MyMemory.`, 1, 'gemini');
      },
      onError: (error) => status('publish-status', `A tradução da página ${index + 1} falhou: ${error.message}. Você pode preencher o texto manualmente.`, true)
    }));
    enqueueTranslationJobs(jobs, () => status('publish-status', 'Tradução pronta. Revise as legendas antes de publicar.'));
  });

  $('gemini-key').addEventListener('input', () => {
    renderGeminiKeyStatus();
  });
  $('save-gemini-key').addEventListener('click', () => {
    const apiKey = $('gemini-key').value.trim();
    if (!apiKey) {
      setGeminiKeyStatus('Digite uma chave antes de salvar.', 'error');
      return;
    }
    try {
      localStorage.setItem(GEMINI_KEY_STORAGE, apiKey);
      state.savedGeminiKey = apiKey;
      state.hasCustomGeminiKey = true;
      renderGeminiKeyStatus();
    } catch (error) {
      setGeminiKeyStatus(`Não foi possível salvar a chave no navegador: ${error.message}`, 'error');
    }
  });
  $('reset-gemini-key').addEventListener('click', () => {
    try {
      localStorage.removeItem(GEMINI_KEY_STORAGE);
      $('gemini-key').value = '';
      state.savedGeminiKey = '';
      state.hasCustomGeminiKey = false;
      renderGeminiKeyStatus();
    } catch (error) {
      setGeminiKeyStatus(`Não foi possível remover a chave personalizada: ${error.message}`, 'error');
    }
  });
  function runBalloonTranslation(engine) {
    if (!state.pages.length) { status('publish-status', 'Adicione ao menos uma página antes de traduzir.', true); return; }
    const pages = state.pages.map((page, index) => ({ page, index }))
      .filter(({ page }) => !isPagePtBr(page) && !hasTranslatedBalloons(page));
    const skipped = state.pages.length - pages.length;
    if (!pages.length) {
      status('publish-status', 'Todas as páginas já têm balões traduzidos ou estão marcadas como pt-BR.');
      return;
    }
    const episodeTitle = $('comic-title').value.trim() || 'Episódio';
    let glossary = '';
    try { if (engine === 'gemini') glossary = getSeriesGlossary($('comic-series').value); }
    catch (error) { status('publish-status', `Não foi possível carregar o glossário da série: ${error.message}`, true); return; }
    const jobs = pages.map(({ page, index }) => enqueuePageTranslation(page, index, engine, {
      fallback: engine === 'gemini',
      glossary,
      prefix: episodeTitle,
      enqueue: false
    }));
    const queued = enqueueTranslationJobs(jobs);
    status('publish-status', `${queued} página(s) adicionada(s) à fila de tradução.${skipped ? ` ${skipped} página(s) já traduzidas ou pt-BR foram ignoradas.` : ''}`);
  }
  $('translate-balloon-gemini').addEventListener('click', () => runBalloonTranslation('gemini'));
  $('translate-balloon-ocr').addEventListener('click', () => runBalloonTranslation('ocr'));

  async function imageBlob(page) {
    const response = await fetch(imageProxyUrl(page.src, page.referer));
    if (!response.ok) throw new Error(`Falha ao obter a imagem (${response.status}): ${page.src}`);
    return response.blob();
  }
  async function buildPdf() {
    if (!window.jspdf?.jsPDF) throw new Error('jsPDF não carregou. Verifique sua conexão e tente novamente.');
    if (!state.pages.length) throw new Error('Adicione ao menos uma página antes de gerar o PDF.');
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
    for (let index = 0; index < state.pages.length; index++) {
      const page = state.pages[index];
      const objectUrl = URL.createObjectURL(await imageBlob(page));
      try {
        const image = new Image();
        await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; image.src = objectUrl; });
        if (index) pdf.addPage();
        const margin = 22;
        const balloons = page.balloonMode ? page.balloons : parsePageTranslation(page.pt).balloons;
        const availableHeight = pdf.internal.pageSize.getHeight() - margin * 2 - (page.pt.trim() && !balloons.length ? 55 : 0);
        const scale = Math.min((pdf.internal.pageSize.getWidth() - margin * 2) / image.naturalWidth, availableHeight / image.naturalHeight);
        const width = image.naturalWidth * scale;
        const height = image.naturalHeight * scale;
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Não foi possível preparar a imagem para o PDF.');
        context.drawImage(image, 0, 0);
        if (balloons.length) window.QIABalloons.draw(context, canvas.width, canvas.height, balloons);
        pdf.addImage(canvas.toDataURL('image/jpeg', .94), 'JPEG', (pdf.internal.pageSize.getWidth() - width) / 2, margin, width, height);
        if (page.pt.trim() && !balloons.length) {
          pdf.setFontSize(11);
          pdf.text(pdf.splitTextToSize(page.pt, pdf.internal.pageSize.getWidth() - 44), 22, margin + height + 15);
        }
      } finally { URL.revokeObjectURL(objectUrl); }
    }
    const title = $('comic-title').value.trim() || 'quadrinho';
    pdf.save(`${title.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'quadrinho'}.pdf`);
  }
  async function publishComicRecord({ title, seriesId, seriesName, episodeOrder, category, synopsis, cover, pages, skipTranslation = false }) {
    if (!title) throw new Error('Informe o título do quadrinho.');
    if (!pages.length) throw new Error('Adicione ao menos uma página.');
    const imageUrls = pages.map((page, index) => {
      try {
        const imageUrl = new URL(page.src);
        if (!['http:', 'https:'].includes(imageUrl.protocol)) throw new Error();
        return imageUrl.href;
      } catch { throw new Error(`A URL da página ${index + 1} não é válida.`); }
    });
    let coverUrl = null;
    if (cover) {
      try { coverUrl = new URL(cover).href; }
      catch { throw new Error('A URL da capa não é válida.'); }
      if (!['http:', 'https:'].includes(new URL(coverUrl).protocol)) {
        throw new Error('A URL da capa deve usar HTTP ou HTTPS.');
      }
    }

    const payload = {
      [comicCols.title]: title,
      [comicCols.seriesId]: seriesId || null,
      [comicCols.series]: seriesName || null,
      [comicCols.episodeOrder]: seriesId ? episodeOrder : null,
      [comicCols.category]: category || null,
      [comicCols.synopsis]: synopsis || null,
      [comicCols.cover]: coverUrl || imageUrls[0]
    };
    const { data: comic, error: comicError } = await client.from(config.tables.comics).insert(payload).select('id').single();
    if (comicError) throw comicError;
    const rows = pages.map((page, index) => ({
      [pageCols.comicId]: comic.id,
      [pageCols.number]: index + 1,
      [pageCols.image]: imageUrls[index],
      [pageCols.english]: (page.en || '').trim() || (page.balloonMode ? (page.balloons || []).map((balloon) => balloon.original).filter(Boolean).join('\n') : null),
      [pageCols.portuguese]: skipTranslation || page.ptBr ? PT_BR_MARKER :
        (page.balloonMode ? serializePageTranslation(page) : (page.pt || '').trim() || null)
    }));
    const { error: pagesError } = await client.from(config.tables.pages).insert(rows);
    if (pagesError) {
      const rollback = await client.from(config.tables.comics).delete().eq('id', comic.id);
      if (rollback.error) throw new Error(`${pagesError.message}; também falhou a remoção do registro parcial: ${rollback.error.message}`);
      throw pagesError;
    }
    return comic;
  }
  async function resetImportFormAfterPublish(seriesId) {
    state.pages = [];
    state.sourceUrl = '';
    state.seriesTitle = '';
    state.seriesChapters = [];
    state.activeSeriesChapter = null;
    state.editingComicId = null;
    state.autoEpisodeTitle = '';
    $('source-url').value = '';
    $('manual-image-urls').value = '';
    $('comic-title').value = '';
    $('comic-cover').value = '';
    $('comic-synopsis').value = '';
    $('comic-category').value = '';
    $('episode-order').value = '';
    $('comic-ptbr').checked = false;
    $('series-ptbr').checked = false;
    $('scrape-mode').value = 'chapter';
    $('series-import-panel').classList.add('hidden');
    renderSeriesSelect('comic-series', seriesId);
    const selectedSeries = getSeriesById($('comic-series').value);
    if (selectedSeries) {
      $('comic-category').value = selectedSeries[seriesCols.category] || '';
      try {
        const nextOrder = await getNextEpisodeOrder(selectedSeries[seriesCols.id]);
        $('episode-order').value = String(nextOrder);
        state.autoEpisodeTitle = `Episódio ${nextOrder}`;
        $('comic-title').value = state.autoEpisodeTitle;
      } catch (error) {
        toast(`Formulário limpo, mas não foi possível sugerir o próximo episódio: ${error.message}`);
      }
    }
    renderPages();
    activateAdminTab('import');
    $('tab-import').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  $('download-local').addEventListener('click', async () => {
    status('publish-status', 'Preparando seu PDF…');
    try { await buildPdf(); status('publish-status', 'PDF baixado no computador.'); }
    catch (error) { status('publish-status', `Não foi possível gerar o PDF: ${error.message}`, true); }
  });

  $('import-series-selected').addEventListener('click', async () => {
    saveActiveChapterDraft();
    const chapters = state.seriesChapters.filter((chapter) => chapter.selected);
    const autoTranslate = $('series-auto-translate').checked;
    const batchIsPtBr = $('series-ptbr').checked;
    if (!chapters.length) { status('series-status', 'Marque ao menos um capítulo para importar.', true); return; }
    const button = $('import-series-selected');
    button.disabled = true;
    $('rename-series-episodes').disabled = true;
    setSeriesOpenButtonsDisabled(true);
    const failures = [];
    const translationWarnings = [];
    const geminiFallbacks = [];
    let imported = 0;
    try {
      const selectedSeries = getSeriesById($('comic-series').value);
      const requestedSeriesName = selectedSeries?.[seriesCols.name] || state.seriesTitle;
      const firstCover = chapters[0]?.coverUrl || '';
      const chapterImportSeries = await findOrCreateSeries(
        requestedSeriesName,
        $('comic-category').value,
        $('comic-synopsis').value,
        firstCover
      );
      $('comic-series').value = String(chapterImportSeries[seriesCols.id]);
      if (!$('comic-category').value.trim()) {
        $('comic-category').value = chapterImportSeries[seriesCols.category] || '';
      }
      let nextEpisodeOrder = await getNextEpisodeOrder(chapterImportSeries[seriesCols.id]);
      $('episode-order').value = String(nextEpisodeOrder);
      if (autoTranslate) {
        const queueJobs = [];
        for (let chapterIndex = 0; chapterIndex < chapters.length; chapterIndex++) {
          const chapter = chapters[chapterIndex];
          try {
            status('series-status', `Preparando capítulo ${chapterIndex + 1}/${chapters.length}: ${chapter.title}...`);
            const draft = await loadChapterDraft(chapter, 'series-status');
            const pages = draft.pages;
            if (!batchIsPtBr && !chapter.ptBr) {
              pages.forEach((page, pageIndex) => {
                if (isPagePtBr(page, false, false) || hasTranslatedBalloons(page)) return;
                const pageNumber = pageIndex + 1;
                queueJobs.push({
                  page,
                  engine: 'gemini',
                  group: 'series-import',
                  countsAsPage: true,
                  label: `${chapter.title} - Página ${pageNumber}/${pages.length} (Gemini + OCR)`,
                  activeLabel: `Traduzindo ${chapter.title} - Página ${pageNumber}/${pages.length} com Gemini...`,
                  run: async (signal, report) => {
                    const result = await translatePageWithFallback(
                      page, $('gemini-key').value.trim(), pageNumber, pages.length, 'series-status',
                      getSeriesGlossary(chapterImportSeries[seriesCols.id]), signal, report
                    );
                    throwIfTranslationCancelled(signal);
                    page.balloons = result.balloons;
                    page.balloonMode = true;
                    page.engine = result.engine;
                    page.pt = serializePageTranslation(page);
                    chapter.pages = clonePages(pages);
                    chapter.loaded = true;
                    chapter.edited = true;
                    updateChapterEditedBadge(chapter);
                    if (result.engine === 'ocr') geminiFallbacks.push(`${chapter.title}, página ${pageNumber}`);
                  },
                  onError: (error) => {
                    translationWarnings.push(`${chapter.title}, página ${pageNumber}: ${error.message}`);
                    status('series-status', `${chapter.title}, página ${pageNumber}: tradução falhou; o capítulo seguirá para publicação sem essa tradução.`, true);
                  },
                  onCancel: () => translationWarnings.push(`${chapter.title}, página ${pageNumber}: tradução cancelada`)
                });
              });
            }
            queueJobs.push({
              group: 'series-import',
              countsAsPage: false,
              cancelable: false,
              label: `Publicar ${chapter.title}`,
              activeLabel: `Publicando ${chapter.title}...`,
              run: async (signal) => {
                throwIfTranslationCancelled(signal);
                const episodeOrder = nextEpisodeOrder;
                await publishComicRecord({
                  title: chapter.title || draft.title,
                  seriesId: chapterImportSeries[seriesCols.id],
                  seriesName: chapterImportSeries[seriesCols.name],
                  episodeOrder,
                  category: $('comic-category').value.trim() || chapterImportSeries[seriesCols.category],
                  synopsis: chapter.sinopse || '',
                  cover: chapter.coverUrl || pages[0]?.src,
                  pages,
                  skipTranslation: batchIsPtBr || chapter.ptBr
                });
                chapter.selected = false;
                imported++;
                nextEpisodeOrder++;
                renderSeriesChapters();
              },
              onError: (error) => failures.push(`${chapter.title}: ${error.message}`)
            });
          } catch (error) {
            failures.push(`${chapter.title}: ${error.message}`);
          }
        }
        if (queueJobs.length) {
          state.refreshLibraryAfterTranslationQueue = true;
          enqueueTranslationJobs(queueJobs, async () => {
            renderSeriesChapters();
            status('series-status', `${imported} capítulo(s) importado(s).${geminiFallbacks.length ? ` Fallback Gemini→OCR em ${geminiFallbacks.join(' | ')}.` : ''}${translationWarnings.length ? ` Avisos de tradução: ${translationWarnings.join(' | ')}.` : ''}${failures.length ? ` Falhas: ${failures.join(' | ')}` : ''}`, failures.length > 0);
            if (imported) toast(`${imported} capítulo(s) publicado(s) na série.`);
            button.disabled = false;
          });
          status('series-status', `${queueJobs.filter((job) => job.countsAsPage).length} página(s) e ${chapters.length} capítulo(s) adicionados à fila de tradução/publicação.`);
          $('rename-series-episodes').disabled = false;
          setSeriesOpenButtonsDisabled(false);
          return;
        }
        button.disabled = false;
        $('rename-series-episodes').disabled = false;
        setSeriesOpenButtonsDisabled(false);
        status('series-status', `Nenhum capítulo pôde ser preparado para a fila.${failures.length ? ` Falhas: ${failures.join(' | ')}` : ''}`, true);
        return;
      }
      for (let chapterIndex = 0; chapterIndex < chapters.length; chapterIndex++) {
        if (chapterIndex > 0) await wait(3000);
        const chapter = chapters[chapterIndex];
        try {
          status('series-status', `Importando capítulo ${chapterIndex + 1} de ${chapters.length}: ${chapter.title}…`);
          const draft = await loadChapterDraft(chapter, 'series-status');
          const pages = draft.pages;
          await publishComicRecord({
            title: chapter.title || draft.title,
            seriesId: chapterImportSeries[seriesCols.id],
            seriesName: chapterImportSeries[seriesCols.name],
            episodeOrder: nextEpisodeOrder,
            category: $('comic-category').value.trim() || chapterImportSeries[seriesCols.category],
            synopsis: chapter.sinopse || '',
            cover: chapter.coverUrl || pages[0]?.src,
            pages,
            skipTranslation: batchIsPtBr || chapter.ptBr
          });
          chapter.selected = false;
          imported++;
          nextEpisodeOrder++;
        } catch (error) {
          failures.push(`${chapter.title}: ${error.message}`);
        }
      }
      renderSeriesChapters();
      try { await loadLibrary(); }
      catch (error) { failures.push(`Biblioteca: ${error.message}`); }
    } catch (error) {
      failures.push(`Série: ${error.message}`);
    }
    try {
      renderSeriesChapters();
      status('series-status', `${imported} capítulo(s) importado(s).${geminiFallbacks.length ? ` Fallbacks Gemini→OCR: ${geminiFallbacks.join(' | ')}.` : ''}${translationWarnings.length ? ` Avisos de tradução (capítulos publicados sem essas traduções): ${translationWarnings.join(' | ')}.` : ''}${failures.length ? ` Falhas: ${failures.join(' | ')}` : ''}`, failures.length > 0);
      if (imported) toast(`${imported} capítulo(s) publicado(s) na série.`);
    } finally {
      button.disabled = false;
      $('rename-series-episodes').disabled = false;
      setSeriesOpenButtonsDisabled(false);
    }
  });

  $('publish-comic').addEventListener('click', async () => {
    const title = $('comic-title').value.trim();
    if (!title) { status('publish-status', 'Informe o título do quadrinho.', true); return; }
    if (!state.pages.length) { status('publish-status', 'Adicione ao menos uma página.', true); return; }
    $('publish-comic').disabled = true;
    try {
      status('publish-status', 'Salvando URLs originais e dados no Supabase…');
      const selectedSeries = getSeriesById($('comic-series').value);
      let episodeOrder = null;
      if (selectedSeries) {
        const orderValue = $('episode-order').value.trim();
        episodeOrder = Number(orderValue);
        if (orderValue && (!Number.isInteger(episodeOrder) || episodeOrder < 1)) {
          throw new Error('O número do episódio deve ser um inteiro maior que zero.');
        }
        if (!orderValue) {
          episodeOrder = await getNextEpisodeOrder(selectedSeries[seriesCols.id]);
        }
      }
      await publishComicRecord({
        title,
        seriesId: selectedSeries?.[seriesCols.id] || null,
        seriesName: selectedSeries?.[seriesCols.name] || null,
        episodeOrder,
        category: $('comic-category').value.trim(),
        synopsis: $('comic-synopsis').value.trim(),
        cover: $('comic-cover').value.trim() || state.pages[0].src,
        pages: state.pages,
        skipTranslation: $('comic-ptbr').checked
      });
      await resetImportFormAfterPublish(selectedSeries?.[seriesCols.id] || '');
      status('publish-status', 'Episódio publicado com sucesso! Formulário limpo para o próximo.');
      toast('Quadrinho publicado!');
      await loadLibrary().catch((error) => status('library-status', `Publicado, mas a biblioteca não atualizou: ${error.message}`, true));
    } catch (error) {
      status('publish-status', `Falha ao publicar: ${error.message}`, true);
    } finally { $('publish-comic').disabled = false; }
  });
  function adminSeriesGroups() {
    const groups = new Map();
    const ensureGroup = (key, series, name) => {
      if (!groups.has(key)) groups.set(key, { key, series, name, comics: [] });
      return groups.get(key);
    };
    for (const series of state.series) {
      const id = series[seriesCols.id];
      ensureGroup(`series:${id}`, series, series[seriesCols.name] || 'Série sem nome');
    }
    for (const comic of state.comics) {
      const name = String(comic[comicCols.series] || '').trim();
      let seriesId = comic[comicCols.seriesId];
      if (!seriesId && name) {
        const match = state.series.find((series) =>
          String(series[seriesCols.name] || '').trim().toLocaleLowerCase('pt-BR') === name.toLocaleLowerCase('pt-BR')
        );
        if (match) seriesId = match[seriesCols.id];
      }
      if (seriesId) {
        const series = getSeriesById(seriesId);
        ensureGroup(`series:${seriesId}`, series, series?.[seriesCols.name] || name || `Série ${seriesId}`).comics.push(comic);
      } else if (name) {
        ensureGroup(`legacy:${name.toLocaleLowerCase('pt-BR')}`, null, name).comics.push(comic);
      } else {
        ensureGroup('unassigned', null, 'Avulsos').comics.push(comic);
      }
    }
    const groupsList = [...groups.values()];
    const episodeOrder = (comic) => {
      const value = Number(comic[comicCols.episodeOrder]);
      return Number.isInteger(value) && value > 0 ? value : Number.POSITIVE_INFINITY;
    };
    groupsList.forEach((group) => group.comics.sort((a, b) =>
      episodeOrder(a) - episodeOrder(b) ||
      String(a[comicCols.title] || '').localeCompare(String(b[comicCols.title] || ''), 'pt-BR', { numeric: true, sensitivity: 'base' })
    ));
    groupsList.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' }));
    return groupsList;
  }
  function renderAdminLibrary() {
    state.libraryGroups = adminSeriesGroups();
    $('admin-library').innerHTML = state.libraryGroups.map((group, groupIndex) => `
      <section class="admin-library-group">
        <header class="admin-library-heading">
          <div><strong>${escapeHtml(group.name)}</strong><span>${group.comics.length} ${group.comics.length === 1 ? 'episódio' : 'episódios'}${group.series ? ` · <span class="admin-series-status-badge ${displaySeriesStatus(group.series[seriesCols.status]) === 'Completo' ? 'complete' : ''}">${displaySeriesStatus(group.series[seriesCols.status])}</span>` : ''}</span></div>
          <div class="admin-library-actions">
            ${group.series ? `<button type="button" data-add-series-episode="${escapeHtml(group.series[seriesCols.id])}">+ Adicionar episódio</button><button type="button" data-edit-series="${escapeHtml(group.series[seriesCols.id])}">Editar série</button>` : ''}
            ${group.key !== 'unassigned' && group.comics.length ? `<button type="button" data-standardize="${groupIndex}">Padronizar nomes (Episódio 1, 2, 3...)</button>` : ''}
          </div>
        </header>
        ${group.comics.map((comic) => {
          const title = comic[comicCols.title] || comic.title || comic.nome || 'Sem título';
          const cover = comic[comicCols.cover] || comic.cover_url || comic.capa || '';
          const order = comic[comicCols.episodeOrder];
          const category = comic[comicCols.category] || comic.category || '';
          return `<article class="admin-comic">
            ${cover ? `<img loading="lazy" src="${escapeHtml(imageProxyUrl(cover))}" alt="" onerror="this.remove()">` : '<div class="admin-comic-cover-placeholder" aria-hidden="true">▧</div>'}
            <div class="admin-comic-info"><strong>${escapeHtml(title)}</strong><span>${order ? `Episódio ${escapeHtml(order)} · ` : ''}${escapeHtml(category)}</span>${state.brokenImageComics.has(String(comic.id)) ? '<span class="broken-image-badge">Imagem quebrada</span>' : ''}</div>
            <button type="button" data-edit-comic="${escapeHtml(comic.id)}">Editar</button>
            <button type="button" data-read="${escapeHtml(comic.id)}">Abrir no leitor</button>
            <button type="button" data-pdf="${escapeHtml(comic.id)}">Baixar PDF</button>
            <button type="button" data-retranslate-comic="${escapeHtml(comic.id)}">Re-traduzir OCR com Gemini</button>
            <button type="button" class="delete-comic" data-delete="${escapeHtml(comic.id)}">Excluir</button>
          </article>`;
        }).join('')}
      </section>`).join('') || '<p class="message">Ainda não há quadrinhos publicados.</p>';
    $('admin-library').querySelectorAll('[data-read]').forEach((button) => button.addEventListener('click', () => {
      window.location.href = `./#comic-${encodeURIComponent(button.dataset.read)}`;
    }));
    $('admin-library').querySelectorAll('[data-pdf]').forEach((button) => button.addEventListener('click', () => downloadComicPdf(button.dataset.pdf)));
    $('admin-library').querySelectorAll('[data-delete]').forEach((button) => button.addEventListener('click', () => deleteComic(button.dataset.delete)));
    $('admin-library').querySelectorAll('[data-edit-comic]').forEach((button) => button.addEventListener('click', () => openComicEdit(button.dataset.editComic)));
    $('admin-library').querySelectorAll('[data-retranslate-comic]').forEach((button) => {
      button.addEventListener('click', async () => {
        button.disabled = true;
        try { await retranslateComicOcrPages(button.dataset.retranslateComic, 'library-status'); }
        catch (error) { status('library-status', `Falha ao re-traduzir páginas: ${error.message}`, true); }
        finally { if (button.isConnected) button.disabled = false; }
      });
    });
    $('admin-library').querySelectorAll('[data-edit-series]').forEach((button) => button.addEventListener('click', () => editSeries(button.dataset.editSeries)));
    $('admin-library').querySelectorAll('[data-add-series-episode]').forEach((button) => {
      button.addEventListener('click', () => addEpisodeToSeries(button.dataset.addSeriesEpisode));
    });
    $('admin-library').querySelectorAll('[data-standardize]').forEach((button) => button.addEventListener('click', () => {
      standardizeSeries(Number(button.dataset.standardize));
    }));
  }
  async function loadLibrary() {
    status('library-status', 'Carregando…');
    const previousSeriesSelection = $('comic-series').value;
    const [comicsResult, seriesResult] = await Promise.all([
      client.from(config.tables.comics).select('*'),
      client.from(config.tables.series).select('*').order(seriesCols.name, { ascending: true })
    ]);
    if (comicsResult.error) throw comicsResult.error;
    if (seriesResult.error) throw seriesResult.error;
    state.comics = (comicsResult.data || []).sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    state.series = seriesResult.data || [];
    state.libraryLoaded = true;
    updateAdminIndicators();
    renderSeriesSelect('comic-series');
    if (previousSeriesSelection && !$('comic-series').value) $('episode-order').value = '';
    renderSeriesSelect('edit-comic-series');
    renderSeriesManagement();
    renderAdminLibrary();
    status('library-status', '');
  }
  function libraryPageModel(row) {
    const translation = row[pageCols.portuguese] || '';
    const parsed = parsePageTranslation(translation);
    const markedPtBr = translation === PT_BR_MARKER;
    return {
      src: row[pageCols.image],
      en: row[pageCols.english] || '',
      pt: parsed.structured || markedPtBr ? '' : String(translation),
      balloons: parsed.balloons,
      balloonMode: parsed.structured,
      engine: parsed.engine,
      ptBr: Boolean(markedPtBr || row.ptBr || row.ptbr || row.pt_br || row.ja_em_ptbr)
    };
  }
  $('retranslate-comic-pages').addEventListener('click', async () => {
    if (!state.editingComicId) return;
    $('retranslate-comic-pages').disabled = true;
    try { await retranslateComicOcrPages(state.editingComicId, 'comic-edit-status'); }
    catch (error) { status('comic-edit-status', `Falha ao re-traduzir páginas: ${error.message}`, true); }
    finally { $('retranslate-comic-pages').disabled = false; }
  });
  function makeLibraryTranslationJob({ comic, row, page, pageNumber, pageCount, fallback, statusId }) {
    const title = comic[comicCols.title] || comic.id;
    return {
      page,
      engine: 'gemini',
      group: 'library',
      dedupeKey: `library:${comic.id}:${row[pageCols.number]}`,
      countsAsPage: true,
      label: `${title} - Página ${pageNumber}/${pageCount} (${fallback ? 'Gemini + OCR' : 'IA Gemini'})`,
      activeLabel: `Traduzindo ${title} - Página ${pageNumber}/${pageCount} com Gemini...`,
      run: async (signal, report, active) => {
        let result;
        result = fallback
          ? await translatePageWithFallback(
            page, $('gemini-key').value.trim(), pageNumber, pageCount, statusId,
            getSeriesGlossary(getComicSeriesId(comic)), signal, report
          )
          : {
            balloons: await translateBalloonsWithGemini(
              page, $('gemini-key').value.trim(), pageNumber, pageCount, statusId,
              getSeriesGlossary(getComicSeriesId(comic)), signal, report
            ),
            engine: 'gemini'
          };
        throwIfTranslationCancelled(signal);
        active.cancelable = false;
        renderTranslationDock();
        try {
          const { error } = await client.from(config.tables.pages).update({
            [pageCols.portuguese]: JSON.stringify({ version: 1, engine: result.engine, balloons: result.balloons })
          }).eq(pageCols.comicId, comic.id).eq(pageCols.number, row[pageCols.number]);
          if (error) throw error;
        } finally {
          active.cancelable = true;
          renderTranslationDock();
        }
        if (result.engine === 'ocr') {
          status(statusId, `${title}, página ${pageNumber}: traduzida com OCR após falha do Gemini.`);
        } else {
          status(statusId, `${title}, página ${pageNumber}: traduzida com Gemini.`);
        }
      },
      onError: (error) => status(statusId, `${title}, página ${pageNumber}: ${error.message}`, true),
      onCancel: () => status(statusId, `${title}, página ${pageNumber}: tradução cancelada.`)
    };
  }
  async function retranslateComicOcrPages(comicId, statusId) {
    const comic = state.comics.find((item) => String(item.id) === String(comicId));
    if (!comic) {
      status(statusId, 'O episódio não foi encontrado na biblioteca carregada.', true);
      return;
    }
    const { data, error } = await client.from(config.tables.pages).select('*')
      .eq(pageCols.comicId, comic.id).order(pageCols.number, { ascending: true });
    if (error) throw error;
    const jobs = (data || []).map((row, index) => ({ row, page: libraryPageModel(row), index }))
      .filter(({ row, page }) => row[pageCols.portuguese] !== PT_BR_MARKER && !page.ptBr &&
        (page.engine === 'ocr' || !page.engine));
    if (!jobs.length) {
      status(statusId, 'Não há páginas OCR ou sem motor registrado neste episódio.');
      return;
    }
    const title = comic[comicCols.title] || comic.id;
    enqueueTranslationJobs(jobs.map(({ row, page, index: pageIndex }) => makeLibraryTranslationJob({
      comic, row, page, pageNumber: Number(row[pageCols.number]) || pageIndex + 1,
      pageCount: jobs.length, fallback: false, statusId
    })));
    state.refreshLibraryAfterTranslationQueue = true;
    status(statusId, `${jobs.length} página(s) de "${title}" adicionada(s) à fila para re-tradução com Gemini.`);
  }
  $('translate-pending-library').addEventListener('click', translatePendingLibrary);
  $('stop-translate-library').addEventListener('click', () => {
    const removed = state.translationQueue.filter((item) => item.group === 'library');
    state.translationQueue = state.translationQueue.filter((item) => item.group !== 'library');
    removed.forEach((item) => setTranslationQueueButton(item, 'removed'));
    const activeLibraryJob = state.activeTranslation?.group === 'library';
    if (activeLibraryJob) cancelTranslation();
    renderTranslationDock();
    status('library-status', `${removed.length} página(s) da biblioteca removida(s) da fila.${activeLibraryJob ? ' Item ativo cancelando.' : ''}`);
  });
  async function translatePendingLibrary() {
    const jobs = [];
    $('translate-pending-library').disabled = true;
    try {
      for (const comic of state.comics) {
        const { data, error } = await client.from(config.tables.pages).select('*')
          .eq(pageCols.comicId, comic.id).order(pageCols.number, { ascending: true });
        if (error) throw error;
        const comicPtBr = Boolean(comic.ptBr || comic.ptbr || comic.pt_br || comic.ja_em_ptbr);
        for (const row of data || []) {
          const page = libraryPageModel(row);
          if (comicPtBr || page.ptBr || hasTranslatedBalloons(page)) continue;
          jobs.push({ comic, row, page });
        }
      }

      if (!jobs.length) {
        status('library-status', 'Não há páginas pendentes de tradução na biblioteca.');
        return;
      }
      enqueueTranslationJobs(jobs.map(({ comic, row, page }, index) => makeLibraryTranslationJob({
        comic, row, page, pageNumber: Number(row[pageCols.number]) || index + 1,
        pageCount: jobs.length, fallback: true, statusId: 'library-status'
      })));
      state.refreshLibraryAfterTranslationQueue = true;
      $('stop-translate-library').disabled = false;
      status('library-status', `${jobs.length} página(s) pendente(s) adicionada(s) à fila de tradução.`);
    } catch (error) {
      status('library-status', `Falha na tradução pendente: ${error.message}`, true);
    } finally {
      $('translate-pending-library').disabled = false;
    }
  }
  $('check-image-links').addEventListener('click', checkLibraryImageLinks);
  $('export-catalog-backup').addEventListener('click', exportCatalogBackup);
  async function fetchAllRows(table) {
    const pageSize = 1000;
    const rows = [];
    for (let offset = 0; ; offset += pageSize) {
      let query = client.from(table).select('*');
      query = table === config.tables.pages
        ? query.order(pageCols.comicId, { ascending: true }).order(pageCols.number, { ascending: true })
        : query.order('id', { ascending: true });
      const { data, error } = await query.range(offset, offset + pageSize - 1);
      if (error) throw error;
      rows.push(...(data || []));
      if (!data || data.length < pageSize) return rows;
    }
  }
  async function exportCatalogBackup() {
    const button = $('export-catalog-backup');
    button.disabled = true;
    status('library-status', 'Preparando backup completo do catálogo…');
    try {
      const [series, comics, pages] = await Promise.all([
        fetchAllRows(config.tables.series),
        fetchAllRows(config.tables.comics),
        fetchAllRows(config.tables.pages)
      ]);
      const seriesGlossaries = {};
      for (const item of series) {
        const glossary = getSeriesGlossary(item[seriesCols.id]);
        if (glossary) seriesGlossaries[String(item[seriesCols.id])] = glossary;
      }
      const pagesByComic = new Map();
      for (const page of pages) {
        const key = String(page[pageCols.comicId]);
        if (!pagesByComic.has(key)) pagesByComic.set(key, []);
        pagesByComic.get(key).push(page);
      }
      for (const comicPages of pagesByComic.values()) {
        comicPages.sort((a, b) => Number(a[pageCols.number]) - Number(b[pageCols.number]));
      }
      const backup = {
        format: 'quadrinhos-ia-catalog',
        version: 1,
        exportedAt: new Date().toISOString(),
        localData: { seriesGlossaries },
        tables: {
          [config.tables.series]: series,
          [config.tables.pages]: pages,
          [config.tables.comics]: comics.map((comic) => ({
            ...comic,
            [config.tables.pages]: pagesByComic.get(String(comic.id)) || []
          }))
        }
      };
      const date = new Date().toISOString().slice(0, 10);
      const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `quadrinhos-ia-backup-${date}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      status('library-status', `Backup completo exportado: ${series.length} série(s), ${comics.length} quadrinho(s) e ${pages.length} página(s).`);
    } catch (error) {
      status('library-status', `Não foi possível exportar o backup: ${error.message}`, true);
    } finally { button.disabled = false; }
  }
  async function checkLibraryImageLinks() {
    $('check-image-links').disabled = true;
    state.brokenImageComics.clear();
    const checks = [];
    try {
      for (const comic of state.comics) {
        const cover = comic[comicCols.cover];
        if (cover) checks.push({ comic, url: cover });
        const { data, error } = await client.from(config.tables.pages).select(pageCols.image)
          .eq(pageCols.comicId, comic.id).order(pageCols.number, { ascending: true });
        if (error) throw error;
        for (const row of data || []) if (row[pageCols.image]) checks.push({ comic, url: row[pageCols.image] });
      }
      let checked = 0;
      let failures = 0;
      const total = checks.length;
      const worker = async () => {
        while (checks.length) {
          const check = checks.shift();
          if (!check) return;
          try {
            const response = await fetch(imageProxyUrl(check.url), { cache: 'no-store' });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            await response.blob();
          } catch {
            state.brokenImageComics.add(String(check.comic.id));
            failures++;
          }
          checked++;
          status('library-status', `Verificando imagens: ${checked} de ${total}…`);
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, checks.length) }, worker));
      renderAdminLibrary();
      status('library-status', `Verificação concluída: ${checked} imagem(ns) testada(s), ${failures} falha(s).`, failures > 0);
    } catch (error) {
      status('library-status', `Não foi possível verificar as imagens: ${error.message}`, true);
    } finally {
      $('check-image-links').disabled = false;
    }
  }
  async function standardizeSeries(groupIndex) {
    const group = state.libraryGroups[groupIndex];
    if (!group || !group.comics.length || group.key === 'unassigned') return;
    if (!window.confirm(`Renomear e numerar os ${group.comics.length} episódios de “${group.name}”?`)) return;
    try {
      const series = group.series || await findOrCreateSeries(
        group.name,
        group.comics[0][comicCols.category] || '',
        group.comics[0][comicCols.synopsis] || '',
        group.comics[0][comicCols.cover] || ''
      );
      for (let index = 0; index < group.comics.length; index++) {
        const comic = group.comics[index];
        const { error } = await client.from(config.tables.comics).update({
          [comicCols.title]: `Episódio ${index + 1}`,
          [comicCols.episodeOrder]: index + 1,
          [comicCols.seriesId]: series[seriesCols.id],
          [comicCols.series]: series[seriesCols.name]
        }).eq('id', comic.id);
        if (error) throw new Error(`Falha ao atualizar o episódio ${index + 1}: ${error.message}`);
      }
      await loadLibrary();
      toast(`Série padronizada: ${group.comics.length} episódio(s).`);
    } catch (error) {
      status('library-status', `Não foi possível padronizar a série: ${error.message}`, true);
      try { await loadLibrary(); } catch (reloadError) {
        status('library-status', `Falha parcial ao padronizar: ${error.message}. Também não foi possível atualizar a lista: ${reloadError.message}`, true);
      }
    }
  }
  async function downloadComicPdf(id) {
    status('library-status', 'Carregando páginas para o PDF…');
    try {
      const { data, error } = await client.from(config.tables.pages).select('*').eq(pageCols.comicId, id).order(pageCols.number, { ascending: true });
      if (error) throw error;
      if (!data?.length) throw new Error('Este quadrinho não tem páginas.');
      state.pages = data.map((page) => {
        const translation = page[pageCols.portuguese] || '';
        const parsed = parsePageTranslation(translation);
        const markedPtBr = translation === PT_BR_MARKER;
        return {
          src: page[pageCols.image],
          en: page[pageCols.english] || '',
          pt: parsed.structured || markedPtBr ? '' : translation,
          balloons: parsed.balloons,
          balloonMode: parsed.structured,
          engine: parsed.engine,
          ptBr: markedPtBr
        };
      });
      const comic = state.comics.find((item) => String(item.id) === String(id));
      $('comic-title').value = comic?.[comicCols.title] || 'quadrinho';
      await buildPdf();
      status('library-status', 'PDF baixado.');
    } catch (error) { status('library-status', `Falha ao baixar PDF: ${error.message}`, true); }
  }
  async function deleteComic(id) {
    const comic = state.comics.find((item) => String(item.id) === String(id));
    const title = comic?.[comicCols.title] || comic?.title || 'este quadrinho';
    if (!window.confirm(`Excluir “${title}” e suas páginas? Esta ação não pode ser desfeita.`)) return;
    try {
      const { error: pageError } = await client.from(config.tables.pages).delete().eq(pageCols.comicId, id);
      if (pageError) throw pageError;
      const { error: comicError } = await client.from(config.tables.comics).delete().eq('id', id);
      if (comicError) throw comicError;
      await loadLibrary();
      toast('Quadrinho excluído.');
    } catch (error) { status('library-status', `Não foi possível excluir: ${error.message}`, true); }
  }
  $('refresh-library').addEventListener('click', () => loadLibrary().catch((error) => status('library-status', error.message, true)));
  verifySession();
})();
