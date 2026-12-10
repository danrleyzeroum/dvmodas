(() => {
  const config = window.QIA_CONFIG;
  const client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
  const state = {
    pages: [], comics: [], series: [], libraryGroups: [],
    sourceUrl: '', seriesTitle: '', seriesChapters: [], activeSeriesChapter: null,
    editingSeriesId: null, editingComicId: null, originalEditSeriesId: '', autoEpisodeTitle: '',
    seriesChangeToken: 0, editSeriesChangeToken: 0, returnToImportAfterSeriesSave: false
  };
  const $ = (id) => document.getElementById(id);
  const comicCols = config.columns.comic;
  const pageCols = config.columns.page;
  const seriesCols = config.columns.series;
  const GEMINI_KEY_STORAGE = 'qia-gemini-api-key';
  let toastTimer;

  try { $('gemini-key').value = localStorage.getItem(GEMINI_KEY_STORAGE) || ''; }
  catch { status('publish-status', 'Não foi possível acessar o armazenamento local para a chave Gemini.', true); }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  }
  function imageProxyUrl(src, referer) {
    if (!src || src.startsWith('/api/image-proxy?')) return src;
    const query = `url=${encodeURIComponent(src)}${referer ? `&referer=${encodeURIComponent(referer)}` : ''}`;
    return `/api/image-proxy?${query}`;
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
  }
  function toast(text) {
    const node = $('toast');
    node.textContent = text;
    node.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove('show'), 3200);
  }
  function setLoggedIn(session) {
    $('login-panel').classList.toggle('hidden', Boolean(session));
    $('dashboard').classList.toggle('hidden', !session);
    if (session) loadLibrary().catch((error) => status('library-status', error.message, true));
  }
  async function verifySession() {
    const { data, error } = await client.auth.getSession();
    if (error) { status('login-status', error.message, true); return; }
    setLoggedIn(data.session);
  }
  $('login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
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
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closePreview();
      closeComicEdit();
    }
  });
  $('comic-edit-modal').addEventListener('click', (event) => {
    if (event.target === $('comic-edit-modal')) closeComicEdit();
  });
  $('sign-out').addEventListener('click', async () => {
    const { error } = await client.auth.signOut();
    if (error) { toast(`Não foi possível sair: ${error.message}`); return; }
    setLoggedIn(null);
  });
  client.auth.onAuthStateChange((_event, session) => setLoggedIn(session));

  function activateAdminTab(name) {
    document.querySelectorAll('.tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.tab === name));
    ['import', 'library', 'series'].forEach((tabName) => {
      $(`tab-${tabName}`).classList.toggle('hidden', tabName !== name);
    });
    if (name === 'library' || name === 'series') {
      loadLibrary().catch((error) => status(name === 'series' ? 'series-admin-status' : 'library-status', error.message, true));
    }
  }
  document.querySelectorAll('.tab').forEach((tab) => tab.addEventListener('click', () => {
    activateAdminTab(tab.dataset.tab);
  }));
  function getSeriesById(id) {
    return state.series.find((series) => String(series[seriesCols.id]) === String(id));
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
    $('series-completion-status').value = series[seriesCols.status] || 'Em andamento';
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
        <div><strong>${escapeHtml(series[seriesCols.name])}</strong><span>${escapeHtml(series[seriesCols.category] || '')} · ${escapeHtml(series[seriesCols.status] || 'Em andamento')} · ${count} episódio(s)</span></div>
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
      await loadLibrary();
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
  $('add-urls').addEventListener('click', () => {
    const urls = $('manual-image-urls').value.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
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
          <button type="button" data-action="translate-gemini" data-index="${index}">Traduzir com IA</button>
          <button type="button" data-action="translate-ocr" data-index="${index}">Traduzir com OCR</button>
          <button type="button" data-action="remove" data-index="${index}" class="remove-page">Remover</button>
        </div>
      </article>`).join('');
    $('import-pages').querySelectorAll('.page-preview').forEach((image, index) => {
      image.addEventListener('error', () => {
        image.hidden = true;
        image.nextElementSibling.hidden = false;
      }, { once: true });
      image.addEventListener('click', () => openPreview(state.pages[index]));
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
      page.pt = JSON.stringify(page.balloons);
      saveActiveChapterDraft(true);
    }));
    $('import-pages').querySelectorAll('[data-action]').forEach((button) => button.addEventListener('click', () => {
      const index = Number(button.dataset.index);
      if (button.dataset.action === 'remove') {
        state.pages.splice(index, 1);
      } else if (button.dataset.action === 'translate-gemini' || button.dataset.action === 'translate-ocr') {
        translateSinglePage(index, button, button.dataset.action === 'translate-gemini' ? 'gemini' : 'ocr');
        return;
      } else {
        const target = button.dataset.action === 'up' ? index - 1 : index + 1;
        [state.pages[index], state.pages[target]] = [state.pages[target], state.pages[index]];
      }
      renderPages();
      saveActiveChapterDraft(true);
    }));
  }
  async function translate(text) {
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
      const endpoint = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(chunk)}&langpair=en|pt-BR`;
      const response = await fetch(endpoint);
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
  async function translateBalloonsWithOcr(page, pageNumber, pageCount) {
    if (!window.Tesseract?.createWorker) throw new Error('Tesseract.js não carregou. Verifique sua conexão e tente novamente.');
    const imageResponse = await fetch(imageProxyUrl(page.src, page.referer));
    if (!imageResponse.ok) throw new Error(`Não foi possível carregar a imagem (${imageResponse.status}).`);
    const imageBlob = await imageResponse.blob();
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
            status('publish-status', `OCR gratuito: analisando página ${pageNumber} de ${pageCount} (${Math.round((progress.progress || 0) * 100)}%)…`);
          }
        }
      });
      try {
        await worker.setParameters({ tessedit_pageseg_mode: '11' });
        const recognition = await worker.recognize(canvas);
        const blocks = groupOcrWords(recognition.data?.words, bitmap.width, bitmap.height, scaleFactor);
        const balloons = [];
        for (const block of blocks) {
          balloons.push({
            box_2d: block.box_2d,
            original: block.text,
            translated: await translate(block.text)
          });
        }
        return balloons;
      } finally {
        await worker.terminate();
      }
    } finally {
      bitmap.close();
    }
  }
  async function geminiImageData(page) {
    const pageIndex = state.pages.indexOf(page);
    const preview = pageIndex >= 0
      ? $('import-pages').querySelector(`.page-item[data-index="${pageIndex}"] .page-preview`)
      : null;
    let source = preview?.complete && preview.naturalWidth && preview.naturalHeight ? preview : null;
    let bitmap;
    if (!source) {
      const response = await fetch(imageProxyUrl(page.src, page.referer));
      if (!response.ok) throw new Error(`Não foi possível preparar a imagem para o Gemini (${response.status}).`);
      bitmap = await createImageBitmap(await response.blob());
      source = bitmap;
    }

    try {
      const sourceWidth = source.naturalWidth || source.width;
      const sourceHeight = source.naturalHeight || source.height;
      if (!sourceWidth || !sourceHeight) throw new Error('A imagem da página não possui dimensões válidas.');
      const scale = Math.min(1, 1600 / Math.max(sourceWidth, sourceHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(sourceWidth * scale));
      canvas.height = Math.max(1, Math.round(sourceHeight * scale));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Não foi possível preparar a imagem para o Gemini.');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.85);
    } finally {
      bitmap?.close();
    }
  }
  function wait(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }
  async function translatePageWithFallback(page, apiKey, pageNumber, pageCount, progressId = 'publish-status') {
    let geminiError = null;
    if (apiKey) {
      try {
        const balloons = await translateBalloonsWithGemini(page, apiKey, pageNumber, pageCount, progressId);
        return { balloons, engine: 'Gemini' };
      } catch (error) {
        geminiError = error;
      }
    } else {
      geminiError = new Error('Chave Gemini não informada');
    }

    const attempts = geminiError.attempts || (apiKey ? 1 : 0);
    status(progressId, `Página ${pageNumber}: Gemini indisponível ou falhou${attempts ? ` após ${attempts} tentativa(s)` : ''} — tentando OCR gratuito…`);
    try {
      const balloons = await translateBalloonsWithOcr(page, pageNumber, pageCount);
      status(progressId, `Página ${pageNumber}: ${apiKey ? `Gemini falhou após ${attempts} tentativa(s)` : 'Sem chave Gemini'} — traduzida com OCR.`);
      return { balloons, engine: 'OCR gratuito' };
    } catch (ocrError) {
      throw new Error(`Gemini: ${geminiError.message}; OCR: ${ocrError.message}`);
    }
  }
  async function translateBalloonsWithGemini(page, apiKey, pageNumber, pageCount, progressId = 'publish-status') {
    const retryDelays = [3000, 6000, 10000];
    const imageData = await geminiImageData(page);
    for (let attempt = 1; attempt <= 3; attempt++) {
      const response = await fetch('/api/translate-page', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageData, apiKey })
      });
      let payload;
      try { payload = await response.json(); }
      catch { /* Non-JSON errors still use the HTTP status below. */ }
      const result = payload && typeof payload === 'object' ? payload : {};
      if (!response.ok) {
        const message = result.error || `Gemini respondeu HTTP ${response.status}.`;
        const retryable = [429, 503].includes(response.status);
        if (retryable && attempt < 3) {
          status(progressId, `Página ${pageNumber} de ${pageCount}: servidor ocupado (HTTP ${response.status}), tentando novamente (${attempt + 1}/3)…`);
          await wait(retryDelays[attempt - 1]);
          continue;
        }
        const failure = new Error(`${message} (HTTP ${response.status})`);
        failure.attempts = attempt;
        if (retryable) {
          status(progressId, `Página ${pageNumber} de ${pageCount}: tentativa ${attempt}/3 falhou; aguardando antes do OCR…`);
          await wait(retryDelays[2]);
        }
        throw failure;
      }
      if (!Array.isArray(result.balloons)) throw new Error('Resposta da IA sem lista de balões.');
      return result.balloons;
    }
    throw new Error('Gemini excedeu o limite de tentativas.');
  }
  async function translateSinglePage(index, button, engine) {
    const apiKey = $('gemini-key').value.trim();
    const page = state.pages[index];
    if (isPagePtBr(page)) {
      status('publish-status', `Página ${index + 1} marcada como pt-BR; tradução ignorada.`);
      return;
    }
    if (engine === 'gemini' && !apiKey) {
      status('publish-status', 'Informe a chave da API do Gemini para traduzir esta página.', true);
      return;
    }
    const pageButtons = [...button.closest('.page-controls').querySelectorAll('button')];
    pageButtons.forEach((actionButton) => { actionButton.disabled = true; });
    setSeriesOpenButtonsDisabled(true);
    try {
      status('publish-status', `Traduzindo a página ${index + 1} com ${engine === 'gemini' ? 'Gemini' : 'OCR gratuito'}…`);
      const balloons = engine === 'gemini'
        ? await translateBalloonsWithGemini(page, apiKey, index + 1, state.pages.length)
        : await translateBalloonsWithOcr(page, index + 1, state.pages.length);
      page.balloons = balloons;
      page.balloonMode = true;
      page.pt = JSON.stringify(balloons);
      saveActiveChapterDraft(true);
      renderPages();
      status('publish-status', `Página ${index + 1} traduzida com ${engine === 'gemini' ? 'Gemini' : 'OCR gratuito'}.`);
    } catch (error) {
      status('publish-status', `Falha ao traduzir a página ${index + 1}: ${error.message}`, true);
    } finally {
      pageButtons.forEach((actionButton) => { if (actionButton.isConnected) actionButton.disabled = false; });
      setSeriesOpenButtonsDisabled(false);
    }
  }
  $('translate-all').addEventListener('click', async () => {
    const candidates = state.pages.map((page, index) => ({ page, index }))
      .filter(({ page }) => !isPagePtBr(page) && page.en.trim() && !page.pt.trim());
    if (!candidates.length) { status('publish-status', 'Preencha o texto original nas páginas que deseja traduzir.'); return; }
    $('translate-all').disabled = true;
    setSeriesOpenButtonsDisabled(true);
    for (let i = 0; i < candidates.length; i++) {
      status('publish-status', `Traduzindo ${i + 1} de ${candidates.length}…`);
      try { candidates[i].page.pt = await translate(candidates[i].page.en); }
      catch (error) { status('publish-status', `A tradução da página ${candidates[i].index + 1} falhou: ${error.message}. Você pode preencher o texto manualmente.`, true); }
    }
    saveActiveChapterDraft(true);
    renderPages();
    $('translate-all').disabled = false;
    setSeriesOpenButtonsDisabled(false);
    status('publish-status', 'Tradução pronta. Revise as legendas antes de publicar.');
  });

  $('gemini-key').addEventListener('input', () => {
    try {
      if ($('gemini-key').value.trim()) localStorage.setItem(GEMINI_KEY_STORAGE, $('gemini-key').value.trim());
      else localStorage.removeItem(GEMINI_KEY_STORAGE);
    } catch (error) {
      status('publish-status', `Não foi possível salvar a chave no navegador: ${error.message}`, true);
    }
  });
  async function runBalloonTranslation(engine) {
    const apiKey = engine === 'gemini' ? $('gemini-key').value.trim() : '';
    if (!state.pages.length) { status('publish-status', 'Adicione ao menos uma página antes de traduzir.', true); return; }
    const pages = state.pages.map((page, index) => ({ page, index }))
      .filter(({ page }) => !isPagePtBr(page) && !hasTranslatedBalloons(page));
    const skipped = state.pages.length - pages.length;
    if (!pages.length) {
      status('publish-status', 'Todas as páginas já têm balões traduzidos ou estão marcadas como pt-BR.');
      return;
    }
    if (engine === 'gemini' && !apiKey) {
      status('publish-status', 'Informe a chave da API do Gemini para usar este motor.', true);
      return;
    }
    const buttons = [$('translate-balloon-gemini'), $('translate-balloon-ocr')];
    const pageButtons = [...document.querySelectorAll('[data-action="translate-gemini"], [data-action="translate-ocr"]')];
    buttons.forEach((button) => { button.disabled = true; });
    pageButtons.forEach((button) => { button.disabled = true; });
    setSeriesOpenButtonsDisabled(true);
    const failures = [];
    let geminiPages = 0;
    let ocrPages = 0;
    try {
      for (let workIndex = 0; workIndex < pages.length; workIndex++) {
        if (workIndex > 0) await wait(1500);
        const { page, index } = pages[workIndex];
        try {
          let balloons;
          if (engine === 'gemini') {
            const result = await translatePageWithFallback(page, apiKey, index + 1, state.pages.length);
            balloons = result.balloons;
            if (result.engine === 'Gemini') geminiPages++;
            else ocrPages++;
          } else {
            status('publish-status', `Traduzindo com OCR gratuito — página ${index + 1} de ${state.pages.length}…`);
            balloons = await translateBalloonsWithOcr(page, index + 1, state.pages.length);
            ocrPages++;
          }
          page.balloons = balloons;
          page.balloonMode = true;
          page.pt = JSON.stringify(balloons);
          saveActiveChapterDraft(true);
        } catch (error) {
          failures.push(`Página ${index + 1}: ${error.message}`);
        }
      }
      renderPages();
      const count = engine === 'gemini' ? geminiPages + ocrPages : ocrPages;
      const label = engine === 'gemini'
        ? `${geminiPages} com Gemini e ${ocrPages} com OCR`
        : 'OCR gratuito';
      if (failures.length) {
        status('publish-status', `${count ? `${count} página(s) traduzida(s): ${label}. ` : ''}${skipped ? `${skipped} página(s) ignorada(s). ` : ''}Falhas: ${failures.join(' | ')}`, true);
      } else {
        status('publish-status', `${count} página(s) traduzida(s): ${label}. ${skipped ? `${skipped} página(s) já traduzida(s) ou pt-BR ignorada(s). ` : ''}Revise e edite os textos antes de publicar.`);
        toast(engine === 'gemini' ? `Gemini e OCR: ${count} página(s) traduzida(s).` : `OCR: ${count} página(s) traduzida(s).`);
      }
    } finally {
      buttons.forEach((button) => { button.disabled = false; });
      pageButtons.forEach((button) => { if (button.isConnected) button.disabled = false; });
      setSeriesOpenButtonsDisabled(false);
    }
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
        const balloons = page.balloonMode ? page.balloons : window.QIABalloons.parse(page.pt);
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
      [pageCols.portuguese]: skipTranslation || page.ptBr ? null :
        (page.balloonMode ? JSON.stringify(page.balloons || []) : (page.pt || '').trim() || null)
    }));
    const { error: pagesError } = await client.from(config.tables.pages).insert(rows);
    if (pagesError) {
      const rollback = await client.from(config.tables.comics).delete().eq('id', comic.id);
      if (rollback.error) throw new Error(`${pagesError.message}; também falhou a remoção do registro parcial: ${rollback.error.message}`);
      throw pagesError;
    }
    return comic;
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
    const apiKey = autoTranslate ? $('gemini-key').value.trim() : '';
    if (!chapters.length) { status('series-status', 'Marque ao menos um capítulo para importar.', true); return; }
    const button = $('import-series-selected');
    button.disabled = true;
    $('rename-series-episodes').disabled = true;
    setSeriesOpenButtonsDisabled(true);
    const failures = [];
    const translationWarnings = [];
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
      for (let chapterIndex = 0; chapterIndex < chapters.length; chapterIndex++) {
        if (chapterIndex > 0) await wait(3000);
        const chapter = chapters[chapterIndex];
        try {
          status('series-status', `Importando capítulo ${chapterIndex + 1} de ${chapters.length}: ${chapter.title}…`);
          const draft = await loadChapterDraft(chapter, 'series-status');
          const pages = draft.pages;
          if (autoTranslate) {
            for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
              if (pageIndex > 0) await wait(1500);
              const page = pages[pageIndex];
              if (isPagePtBr(page, batchIsPtBr || chapter.ptBr, false) || hasTranslatedBalloons(page)) continue;
              try {
                const result = await translatePageWithFallback(page, apiKey, pageIndex + 1, pages.length, 'series-status');
                page.balloons = result.balloons;
                page.balloonMode = true;
                page.pt = JSON.stringify(result.balloons);
                chapter.pages = clonePages(pages);
                chapter.loaded = true;
                chapter.edited = true;
                updateChapterEditedBadge(chapter);
              } catch (error) {
                translationWarnings.push(`${chapter.title}, página ${pageIndex + 1}: ${error.message}`);
                status('series-status', `${chapter.title}, página ${pageIndex + 1}: Gemini e OCR falharam; o capítulo será publicado sem essa tradução.`);
              }
            }
          }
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
      status('series-status', `${imported} capítulo(s) importado(s).${translationWarnings.length ? ` Avisos de tradução (capítulos publicados sem essas traduções): ${translationWarnings.join(' | ')}.` : ''}${failures.length ? ` Falhas: ${failures.join(' | ')}` : ''}`, failures.length > 0);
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
      status('publish-status', 'Publicado com sucesso. O quadrinho já está na vitrine.');
      toast('Quadrinho publicado!');
      await loadLibrary();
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
          <div><strong>${escapeHtml(group.name)}</strong><span>${group.comics.length} ${group.comics.length === 1 ? 'episódio' : 'episódios'}</span></div>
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
            ${cover ? `<img loading="lazy" src="${escapeHtml(imageProxyUrl(cover))}" alt="" onerror="this.remove()">` : ''}
            <div class="admin-comic-info"><strong>${escapeHtml(title)}</strong><span>${order ? `Episódio ${escapeHtml(order)} · ` : ''}${escapeHtml(category)}</span></div>
            <button type="button" data-edit-comic="${escapeHtml(comic.id)}">Editar</button>
            <button type="button" data-read="${escapeHtml(comic.id)}">Abrir no leitor</button>
            <button type="button" data-pdf="${escapeHtml(comic.id)}">Baixar PDF</button>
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
    renderSeriesSelect('comic-series');
    if (previousSeriesSelection && !$('comic-series').value) $('episode-order').value = '';
    renderSeriesSelect('edit-comic-series');
    renderSeriesManagement();
    renderAdminLibrary();
    status('library-status', '');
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
        return {
          src: page[pageCols.image],
          en: page[pageCols.english] || '',
          pt: window.QIABalloons.isStructured(translation) ? '' : translation,
          balloons: window.QIABalloons.parse(translation),
          balloonMode: window.QIABalloons.isStructured(translation)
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
