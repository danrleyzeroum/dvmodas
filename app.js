(() => {
  const config = window.QIA_CONFIG;
  const client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
  const state = {
    comics: [], series: [], pageCounts: new Map(), seriesGroups: new Map(), current: null,
    page: 0, zoom: 1, vertical: false, captions: true, preloadImages: [],
    activeQuickFilter: 'all', sortMode: 'recent', heroIndex: 0, heroTimer: null,
    autoScrollFrame: 0, autoScrollTime: 0, autoScrollActive: false,
    focusMode: false, focusTimer: 0
  };
  const READER_MODE_KEY = 'qia-reader-mode';
  const READING_PROGRESS_KEY = 'qia-reading-progress';
  const READ_COMICS_KEY = 'qia-read-comics';
  const FAVORITES_KEY = 'qia-series-favorites';
  const BRIGHTNESS_KEY = 'qia-reader-brightness';
  const PT_BR_MARKER = '{"qia_ptbr":true}';
  const $ = (id) => document.getElementById(id);
  const col = config.columns;
  let toastTimer;
  try { state.vertical = localStorage.getItem(READER_MODE_KEY) === 'vertical'; }
  catch { /* Continue with single-page mode when local storage is unavailable. */ }
  try {
    const brightness = Math.max(50, Math.min(100, Number(localStorage.getItem(BRIGHTNESS_KEY)) || 100));
    $('reader-brightness').value = String(brightness);
    $('reader-brightness-value').textContent = `${brightness}%`;
  } catch { /* Use the default reader brightness. */ }

  function readFavorites() {
    try {
      const favorites = JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]');
      return new Set(Array.isArray(favorites) ? favorites.map(String) : []);
    } catch { return new Set(); }
  }
  function saveFavorites(favorites) {
    try { localStorage.setItem(FAVORITES_KEY, JSON.stringify([...favorites])); }
    catch { showToast('Não foi possível salvar Minha Lista neste navegador.'); }
  }
  function toggleFavorite(key) {
    const favorites = readFavorites();
    if (favorites.has(String(key))) favorites.delete(String(key));
    else favorites.add(String(key));
    saveFavorites(favorites);
    renderQuickFilters();
    renderComics();
    renderHero();
    return favorites.has(String(key));
  }

  function readStoredProgress() {
    try {
      const progress = JSON.parse(localStorage.getItem(READING_PROGRESS_KEY) || 'null');
      return progress && progress.comic_id != null ? progress : null;
    } catch { return null; }
  }
  function readCompletedComics() {
    try {
      const completed = JSON.parse(localStorage.getItem(READ_COMICS_KEY) || '[]');
      return new Set(Array.isArray(completed) ? completed.map(String) : []);
    } catch { return new Set(); }
  }
  function hasReachedEpisodeEnd() {
    if (!state.current || state.page < state.current.pages.length - 1) return false;
    const container = $('reader-pages');
    const lastImage = container.querySelector(`.reader-page[data-index="${state.current.pages.length - 1}"] img`);
    if (!lastImage?.complete || !lastImage.naturalWidth) return false;
    return !state.vertical || container.scrollTop + container.clientHeight >= container.scrollHeight - 24;
  }
  function saveReadingProgress() {
    if (!state.current) return;
    try {
      const progress = {
        serie_id: state.current.seriesId || null,
        comic_id: state.current.id,
        title: state.current.title,
        cover: state.current.cover || '',
        page: state.page,
        timestamp: Date.now()
      };
      localStorage.setItem(READING_PROGRESS_KEY, JSON.stringify(progress));
      renderContinueReading();
      if (hasReachedEpisodeEnd()) {
        const completed = readCompletedComics();
        if (!completed.has(String(state.current.id))) {
          completed.add(String(state.current.id));
          localStorage.setItem(READ_COMICS_KEY, JSON.stringify([...completed]));
        }
      }
    } catch {
      showToast('Não foi possível salvar seu progresso neste navegador.');
    }
  }
  function renderContinueReading() {
    const progress = readStoredProgress();
    const comic = progress && state.comics.find((item) => String(item.id) === String(progress.comic_id));
    const section = $('continue-reading');
    if (!progress || !comic) {
      section.classList.add('hidden');
      return;
    }
    $('continue-reading-name').textContent = comicValue(comic, 'title', ['title', 'nome']) || progress.title || 'Quadrinho';
    const pageCount = Number(state.pageCounts.get(String(comic.id)) || 0);
    $('continue-reading-position').textContent = `Página ${Math.min(Number(progress.page || 0) + 1, Math.max(pageCount, 1))}${pageCount ? ` de ${pageCount}` : ''}`;
    const cover = comicValue(comic, 'cover', ['cover_url', 'capa']) || progress.cover;
    const image = $('continue-reading-cover');
    const coverSrc = cover ? imageProxyUrl(cover) : '';
    if (image.dataset.source !== coverSrc) {
      image.dataset.source = coverSrc;
      if (coverSrc) image.src = coverSrc;
      else image.removeAttribute('src');
    }
    image.classList.toggle('hidden', !cover);
    $('continue-reading-button').onclick = () => openComic(comic.id, Number(progress.page) || 0);
    section.classList.remove('hidden');
  }

  function showToast(message) {
    const node = $('toast');
    node.textContent = message;
    node.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove('show'), 3000);
  }
  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  }
  function imageProxyUrl(src, referer) {
    if (!src || /^(?:data:|blob:)/i.test(src) || src.startsWith('/api/image-proxy?')) return src;
    const params = new URLSearchParams({ url: src });
    if (referer) params.set('referer', referer);
    return `/api/image-proxy?${params.toString()}`;
  }
  function comicValue(comic, key, fallbacks) {
    const names = [col.comic[key], ...(fallbacks || [])].filter(Boolean);
    for (const name of names) if (comic[name] != null) return comic[name];
    return '';
  }
  function pageValue(page, key, fallbacks) {
    const names = [col.page[key], ...(fallbacks || [])].filter(Boolean);
    for (const name of names) if (page[name] != null) return page[name];
    return '';
  }
  function parseStoredBalloons(value) {
    let parsed = value;
    if (typeof value === 'string') {
      try { parsed = JSON.parse(value); } catch { parsed = value; }
    }
    if (parsed && !Array.isArray(parsed) && typeof parsed === 'object' && Array.isArray(parsed.balloons)) {
      return {
        balloons: window.QIABalloons.parse(parsed.balloons),
        structured: window.QIABalloons.isStructured(parsed.balloons),
        engine: parsed.engine || ''
      };
    }
    return {
      balloons: window.QIABalloons.parse(value),
      structured: window.QIABalloons.isStructured(value),
      engine: Array.isArray(parsed) ? parsed.find((balloon) => balloon?.engine)?.engine || '' : ''
    };
  }
  function seriesValue(series, key) {
    const column = col.series?.[key];
    return column ? (series?.[column] ?? '') : '';
  }
  function isSeriesComplete(series) {
    return /complet|finaliz|encerrad/i.test(String(seriesValue(series, 'status') || ''));
  }
  function displaySeriesStatus(series) {
    return isSeriesComplete(series) ? 'Completo' : 'Em andamento';
  }
  function comicCategories(comic) {
    const value = comicValue(comic, 'category', ['category']);
    return [...new Set((Array.isArray(value) ? value : String(value || '').split(/[,;\n]/))
      .map((category) => String(category).trim()).filter(Boolean))];
  }

  async function loadComics() {
    const [comicsResult, seriesResult] = await Promise.all([
      client.from(config.tables.comics).select('*'),
      client.from(config.tables.series).select('*').order(col.series.name, { ascending: true })
    ]);
    if (comicsResult.error) throw comicsResult.error;
    if (seriesResult.error) throw seriesResult.error;
    state.comics = comicsResult.data || [];
    state.series = seriesResult.data || [];
    const counts = await Promise.all(state.comics.map((comic) =>
      client.from(config.tables.pages).select('*', { count: 'exact', head: true }).eq(col.page.comicId, comic.id)
    ));
    const countError = counts.find((result) => result.error);
    if (countError) throw countError.error;
    state.pageCounts = new Map(state.comics.map((comic, index) => [String(comic.id), counts[index].count || 0]));
    renderCategories();
    renderComics();
    renderHero();
    renderRecentEpisodes();
    renderContinueReading();
  }
  function renderCategories() {
    const seriesCategories = state.series.map((series) => String(seriesValue(series, 'category') || '').split(/[,;\n]/).map((value) => value.trim())).flat();
    const categories = [...new Set([...state.comics.flatMap(comicCategories), ...seriesCategories].filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const filters = [
      { key: 'all', label: 'Todos' },
      { key: 'ongoing', label: 'Em andamento' },
      { key: 'complete', label: 'Completos' },
      { key: 'favorites', label: 'Minha Lista' },
      ...categories.map((category) => ({ key: `genre:${category}`, label: category }))
    ];
    if (!filters.some((filter) => filter.key === state.activeQuickFilter)) state.activeQuickFilter = 'all';
    $('catalog-quick-filters').innerHTML = filters.map((filter) =>
      `<button type="button" class="catalog-filter-pill${filter.key === state.activeQuickFilter ? ' active' : ''}" data-quick-filter="${escapeHtml(filter.key)}" aria-pressed="${filter.key === state.activeQuickFilter}">${escapeHtml(filter.label)}</button>`
    ).join('');
    $('catalog-quick-filters').querySelectorAll('[data-quick-filter]').forEach((button) => {
      button.addEventListener('click', () => {
        state.activeQuickFilter = button.dataset.quickFilter;
        renderCategories();
        renderComics();
      });
    });
  }
  function seriesKeyForComic(comic) {
    const id = comicValue(comic, 'seriesId', []);
    if (id) return `series:${id}`;
    const name = String(comicValue(comic, 'series', ['serie', 'series']) || '').trim();
    if (!name) return '';
    const knownSeries = state.series.find((series) =>
      String(seriesValue(series, 'name') || '').trim().toLocaleLowerCase('pt-BR') === name.toLocaleLowerCase('pt-BR')
    );
    return knownSeries ? `series:${seriesValue(knownSeries, 'id')}` : `legacy:${name.toLocaleLowerCase('pt-BR')}`;
  }
  function categoriesForGroup(group) {
    const seriesCategory = group.series ? String(seriesValue(group.series, 'category') || '').split(/[,;\n]/) : [];
    return [...new Set([...seriesCategory, ...group.comics.flatMap(comicCategories)].map((value) => String(value).trim()).filter(Boolean))];
  }
  function sortEpisodes(comics) {
    return comics.sort((a, b) => {
      const aOrder = Number(comicValue(a, 'episodeOrder', []));
      const bOrder = Number(comicValue(b, 'episodeOrder', []));
      const validA = Number.isInteger(aOrder) && aOrder > 0;
      const validB = Number.isInteger(bOrder) && bOrder > 0;
      if (validA && validB && aOrder !== bOrder) return aOrder - bOrder;
      if (validA !== validB) return validA ? -1 : 1;
      return String(comicValue(a, 'title', ['title', 'nome']))
        .localeCompare(String(comicValue(b, 'title', ['title', 'nome'])), 'pt-BR', { numeric: true, sensitivity: 'base' });
    });
  }
  function renderComics() {
    const query = $('search').value.trim().toLocaleLowerCase('pt-BR');
    state.sortMode = $('catalog-sort').value;
    const favorites = readFavorites();
    const items = [];
    const groups = new Map();
    for (const series of state.series) {
      const key = `series:${seriesValue(series, 'id')}`;
      groups.set(key, { type: 'series', key, title: seriesValue(series, 'name') || 'Série sem nome', series, comics: [] });
    }
    for (const comic of state.comics) {
      const series = String(comicValue(comic, 'series', ['serie', 'series']) || '').trim();
      const key = seriesKeyForComic(comic);
      if (!key) {
        items.push({ type: 'comic', comic });
        continue;
      }
      if (!groups.has(key)) {
        const matched = state.series.find((item) => `series:${seriesValue(item, 'id')}` === key);
        groups.set(key, { type: 'series', key, title: series || seriesValue(matched, 'name') || 'Série', series: matched || null, comics: [] });
      }
      groups.get(key).comics.push(comic);
    }
    state.seriesGroups = new Map([...groups].map(([key, group]) => {
      sortEpisodes(group.comics);
      return [key, group];
    }));
    items.push(...state.seriesGroups.values());

    const visible = items.filter((item) => {
      const comics = item.type === 'series' ? item.comics : [item.comic];
      const matchesQuery = !query || (item.type === 'series' && item.title.toLocaleLowerCase('pt-BR').includes(query)) ||
        comics.some((comic) => String(comicValue(comic, 'title', ['title', 'nome']) || '').toLocaleLowerCase('pt-BR').includes(query));
      const filter = state.activeQuickFilter;
      const matchesFilter = filter === 'all' ||
        (filter === 'favorites' && item.type === 'series' && favorites.has(item.key)) ||
        (filter === 'ongoing' && item.type === 'series' && !isSeriesComplete(item.series)) ||
        (filter === 'complete' && item.type === 'series' && isSeriesComplete(item.series)) ||
        (filter.startsWith('genre:') && (item.type === 'series'
          ? categoriesForGroup(item).includes(filter.slice(6))
          : comicCategories(item.comic).includes(filter.slice(6))));
      return matchesQuery && matchesFilter;
    });
    const latestDate = (item) => {
      const dates = (item.type === 'series' ? item.comics : [item.comic])
        .map((comic) => Date.parse(comic.created_at || '') || 0);
      return Math.max(item.series ? Date.parse(item.series.created_at || '') || 0 : 0, ...dates);
    };
    visible.sort((a, b) => {
      if (state.sortMode === 'az') return a.title.localeCompare(b.title, 'pt-BR', { numeric: true, sensitivity: 'base' });
      if (state.sortMode === 'episodes') return b.comics.length - a.comics.length || a.title.localeCompare(b.title, 'pt-BR', { numeric: true, sensitivity: 'base' });
      return latestDate(b) - latestDate(a) || a.title.localeCompare(b.title, 'pt-BR', { numeric: true, sensitivity: 'base' });
    });
    $('comic-count').textContent = `${visible.length} ${visible.length === 1 ? 'item' : 'itens'}`;
    $('empty-state').classList.toggle('hidden', visible.length > 0);
    $('comic-grid').innerHTML = visible.map((item) => {
      const isSeries = item.type === 'series';
      const firstComic = isSeries ? item.comics[0] : item.comic;
      const title = isSeries ? item.title : comicValue(firstComic, 'title', ['title', 'nome']) || 'Sem título';
      const cover = (isSeries && item.series ? seriesValue(item.series, 'cover') : '') ||
        (firstComic ? comicValue(firstComic, 'cover', ['cover_url', 'capa']) : '');
      const categories = isSeries ? categoriesForGroup(item) : comicCategories(firstComic);
      const categoryTags = categories.length ? `<span class="comic-tag">${escapeHtml(categories.slice(0, 2).join(' · '))}</span>` : '';
      const pageCount = firstComic ? Number(firstComic.total_paginas ?? firstComic.page_count ?? state.pageCounts.get(String(firstComic.id)) ?? 0) : 0;
      const itemCount = isSeries ? `${item.comics.length} episódios` : (pageCount ? `${pageCount} páginas` : 'Abrir para ler');
      const identity = isSeries ? `data-series-key="${escapeHtml(item.key)}"` : `data-comic-id="${escapeHtml(firstComic.id)}"`;
      const label = isSeries ? `Abrir série ${title}` : `Ler ${title}`;
      return `<article class="comic-card" tabindex="0" role="button" ${identity} aria-label="${escapeHtml(label)}">
        <div class="comic-cover">${cover ? `<img loading="lazy" src="${escapeHtml(imageProxyUrl(cover))}" alt="Capa de ${escapeHtml(title)}" onerror="this.remove()">` : '<div class="cover-fallback" aria-hidden="true">✦</div>'}${categoryTags}${isSeries ? `<span class="series-count-badge">${item.comics.length} episódios</span><button type="button" class="favorite-toggle card-favorite${favorites.has(item.key) ? ' is-favorite' : ''}" data-favorite-key="${escapeHtml(item.key)}" aria-label="${favorites.has(item.key) ? 'Remover da' : 'Adicionar à'} Minha Lista">${favorites.has(item.key) ? '♥' : '♡'}</button>` : ''}</div>
        <h3 title="${escapeHtml(title)}">${escapeHtml(title)}</h3><span class="comic-meta">${itemCount}</span>
      </article>`;
    }).join('');
    $('comic-grid').querySelectorAll('[data-comic-id], [data-series-key]').forEach((card) => {
      const open = () => card.dataset.seriesKey ? openSeries(card.dataset.seriesKey) : openComic(card.dataset.comicId);
      card.addEventListener('click', open);
      card.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); } });
    });
    $('comic-grid').querySelectorAll('[data-favorite-key]').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        toggleFavorite(button.dataset.favoriteKey);
      });
    });
  }
  function featuredSeries() {
    const groups = [...state.seriesGroups.values()].filter((group) => group.comics.length);
    groups.sort((a, b) => {
      const latest = (group) => Math.max(
        Date.parse(group.series?.created_at || '') || 0,
        ...group.comics.map((comic) => Date.parse(comic.created_at || '') || 0)
      );
      return latest(b) - latest(a) || a.title.localeCompare(b.title, 'pt-BR', { sensitivity: 'base' });
    });
    return groups.slice(0, 5);
  }
  function setHeroIndex(index) {
    const slides = [...$('hero-slides').querySelectorAll('.hero-slide')];
    if (!slides.length) return;
    state.heroIndex = (index + slides.length) % slides.length;
    slides.forEach((slide, slideIndex) => {
      slide.classList.toggle('active', slideIndex === state.heroIndex);
      slide.setAttribute('aria-hidden', slideIndex === state.heroIndex ? 'false' : 'true');
    });
    $('hero-dots').querySelectorAll('button').forEach((dot, dotIndex) => {
      dot.classList.toggle('active', dotIndex === state.heroIndex);
      dot.setAttribute('aria-current', dotIndex === state.heroIndex ? 'true' : 'false');
    });
  }
  function renderHero() {
    const groups = featuredSeries();
    const favorites = readFavorites();
    clearInterval(state.heroTimer);
    $('hero-slides').innerHTML = groups.map((group, index) => {
      const firstComic = group.comics[0];
      const cover = (group.series && seriesValue(group.series, 'cover')) ||
        comicValue(firstComic, 'cover', ['cover_url', 'capa']) || '';
      const synopsis = (group.series && seriesValue(group.series, 'synopsis')) ||
        comicValue(firstComic, 'synopsis', ['sinopse']) || 'Entre nesta coleção e continue a aventura episódio por episódio.';
      const status = displaySeriesStatus(group.series);
      return `<article class="hero-slide${index === 0 ? ' active' : ''}" aria-hidden="${index === 0 ? 'false' : 'true'}">
        <div class="hero-slide-copy">
          <p class="eyebrow"><span class="live-dot"></span> EM DESTAQUE · ${escapeHtml(status)}</p>
          <h1>${escapeHtml(group.title)}</h1>
          <p class="hero-slide-summary">${escapeHtml(synopsis)}</p>
          <div class="hero-slide-actions"><button type="button" class="primary-button" data-hero-read="${escapeHtml(firstComic.id)}">Ler agora <span aria-hidden="true">→</span></button><button type="button" class="favorite-toggle hero-favorite${favorites.has(group.key) ? ' is-favorite' : ''}" data-hero-favorite="${escapeHtml(group.key)}" aria-label="${favorites.has(group.key) ? 'Remover da' : 'Adicionar à'} Minha Lista">${favorites.has(group.key) ? '♥' : '♡'} Minha Lista</button></div>
        </div>
        <div class="hero-slide-art">${cover ? `<img loading="${index ? 'lazy' : 'eager'}" src="${escapeHtml(imageProxyUrl(cover))}" alt="Capa de ${escapeHtml(group.title)}" onerror="this.remove()">` : '<div class="hero-cover-fallback" aria-hidden="true">✦</div>'}<span>${group.comics.length} episódios</span></div>
      </article>`;
    }).join('') || '<div class="hero-empty"><p class="eyebrow">QUADRINHOS IA</p><h1>Um universo de histórias ilustradas.</h1><p>Novas séries em destaque aparecerão aqui.</p></div>';
    $('hero-dots').innerHTML = groups.map((group, index) =>
      `<button type="button" aria-label="Mostrar ${escapeHtml(group.title)}" aria-current="${index === 0 ? 'true' : 'false'}" class="${index === 0 ? 'active' : ''}" data-hero-index="${index}"></button>`
    ).join('');
    $('hero-previous').disabled = groups.length < 2;
    $('hero-next').disabled = groups.length < 2;
    $('hero-previous').onclick = () => setHeroIndex(state.heroIndex - 1);
    $('hero-next').onclick = () => setHeroIndex(state.heroIndex + 1);
    $('hero-dots').querySelectorAll('[data-hero-index]').forEach((dot) => {
      dot.addEventListener('click', () => setHeroIndex(Number(dot.dataset.heroIndex)));
    });
    $('hero-slides').querySelectorAll('[data-hero-read]').forEach((button) => {
      button.addEventListener('click', () => openComic(button.dataset.heroRead));
    });
    $('hero-slides').querySelectorAll('[data-hero-favorite]').forEach((button) => {
      button.addEventListener('click', () => toggleFavorite(button.dataset.heroFavorite));
    });
    state.heroIndex = 0;
    if (groups.length > 1) state.heroTimer = setInterval(() => setHeroIndex(state.heroIndex + 1), 5500);
  }
  function renderRecentEpisodes() {
    const episodes = [...state.comics].sort((a, b) =>
      (Date.parse(b.created_at || '') || 0) - (Date.parse(a.created_at || '') || 0)
    ).slice(0, 10);
    const section = $('recent-episodes');
    if (!episodes.length) {
      section.classList.add('hidden');
      return;
    }
    $('recent-episodes-list').innerHTML = episodes.map((comic) => {
      const title = comicValue(comic, 'title', ['title', 'nome']) || 'Sem título';
      const cover = comicValue(comic, 'cover', ['cover_url', 'capa']);
      const series = comicValue(comic, 'series', ['serie', 'series']);
      const order = comicValue(comic, 'episodeOrder', []);
      return `<button type="button" class="recent-episode-card" data-recent-comic="${escapeHtml(comic.id)}">
        <span class="recent-episode-cover">${cover ? `<img loading="lazy" src="${escapeHtml(imageProxyUrl(cover))}" alt="" onerror="this.remove()">` : '✦'}</span>
        <span class="recent-episode-info"><strong>${escapeHtml(title)}</strong><small>${escapeHtml(series || (order ? `Episódio ${order}` : 'Quadrinho avulso'))}</small></span>
      </button>`;
    }).join('');
    $('recent-episodes-list').querySelectorAll('[data-recent-comic]').forEach((button) =>
      button.addEventListener('click', () => openComic(button.dataset.recentComic))
    );
    section.classList.remove('hidden');
  }
  function openSeries(key) {
    const group = state.seriesGroups.get(key);
    if (!group) return;
    $('series-dialog-title').textContent = group.title;
    const favoriteButton = $('series-favorite-toggle');
    const isFavorite = readFavorites().has(group.key);
    favoriteButton.textContent = isFavorite ? '♥' : '♡';
    favoriteButton.classList.toggle('is-favorite', isFavorite);
    favoriteButton.setAttribute('aria-label', isFavorite ? 'Remover série da Minha Lista' : 'Adicionar série à Minha Lista');
    favoriteButton.onclick = () => {
      const active = toggleFavorite(group.key);
      favoriteButton.textContent = active ? '♥' : '♡';
      favoriteButton.classList.toggle('is-favorite', active);
      favoriteButton.setAttribute('aria-label', active ? 'Remover série da Minha Lista' : 'Adicionar série à Minha Lista');
    };
    const completed = readCompletedComics();
    $('series-dialog-chapters').innerHTML = group.comics.map((comic) => {
      const title = comicValue(comic, 'title', ['title', 'nome']) || 'Sem título';
      const cover = comicValue(comic, 'cover', ['cover_url', 'capa']);
      const categories = comicCategories(comic).join(', ');
      const order = comicValue(comic, 'episodeOrder', []);
      const readClass = completed.has(String(comic.id)) ? ' is-read' : '';
      return `<article class="series-issue${readClass}">
        ${cover ? `<img loading="lazy" src="${escapeHtml(imageProxyUrl(cover))}" alt="">` : '<div class="series-issue-cover">✦</div>'}
        <div class="series-issue-info"><strong>${escapeHtml(title)}${readClass ? ' <span class="read-badge">Lido</span>' : ''}</strong>${order ? `<span class="series-issue-order">Episódio ${escapeHtml(order)}</span>` : ''}${categories ? `<span>${escapeHtml(categories)}</span>` : ''}</div>
        <button type="button" class="secondary-button" data-series-read="${escapeHtml(comic.id)}">Ler</button>
        <button type="button" class="secondary-button" data-series-pdf="${escapeHtml(comic.id)}">PDF</button>
      </article>`;
    }).join('') || '<p class="message">Esta série ainda não tem episódios cadastrados.</p>';
    $('series-dialog-chapters').querySelectorAll('[data-series-read]').forEach((button) => {
      button.addEventListener('click', () => {
        closeSeriesDialog();
        openComic(button.dataset.seriesRead);
      });
    });
    $('series-dialog-chapters').querySelectorAll('[data-series-pdf]').forEach((button) => {
      button.addEventListener('click', () => downloadSeriesPdf(button.dataset.seriesPdf));
    });
    $('series-dialog').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
  }
  function closeSeriesDialog() {
    $('series-dialog').classList.add('hidden');
    document.body.style.overflow = '';
  }
  function nextComicInSeries(comic) {
    const key = seriesKeyForComic(comic);
    const group = state.seriesGroups.get(key);
    if (!group) return null;
    const currentIndex = group.comics.findIndex((item) => String(item.id) === String(comic.id));
    return currentIndex >= 0 ? group.comics[currentIndex + 1] || null : null;
  }
  async function downloadSeriesPdf(id) {
    const comic = state.comics.find((item) => String(item.id) === String(id));
    if (!comic) return;
    try {
      const { data, error } = await client.from(config.tables.pages).select('*')
        .eq(col.page.comicId, comic.id).order(col.page.number, { ascending: true });
      if (error) throw error;
      if (!data?.length) throw new Error('Este capítulo não tem páginas.');
      const pages = data.map((page) => {
        const translation = pageValue(page, 'portuguese', ['texto_ptbr', 'traducao', 'translation']) || '';
        const parsed = parseStoredBalloons(translation);
        return {
          src: pageValue(page, 'image', ['image_url', 'url', 'imagem']),
          pt: parsed.structured || translation === PT_BR_MARKER ? '' : translation,
          balloons: parsed.balloons,
          engine: parsed.engine
        };
      });
      await createPdf(comicValue(comic, 'title', ['title', 'nome']) || 'Quadrinho', pages);
    } catch (error) {
      showToast(`Falha ao baixar PDF: ${error.message}`);
    }
  }
  async function openComic(id, resumePage = 0) {
    const comic = state.comics.find((item) => String(item.id) === String(id));
    if (!comic) return;
    const { data, error } = await client.from(config.tables.pages).select('*').eq(col.page.comicId, comic.id).order(col.page.number, { ascending: true });
    if (error) { showToast(`Não foi possível carregar as páginas: ${error.message}`); return; }
    if (!data || !data.length) { showToast('Este quadrinho ainda não tem páginas publicadas.'); return; }
    pauseAutoScroll();
    const nextComic = nextComicInSeries(comic);
    state.current = {
      id: comic.id,
      title: comicValue(comic, 'title', ['title', 'nome']) || 'Quadrinho',
      seriesId: comicValue(comic, 'seriesId', []),
      seriesKey: seriesKeyForComic(comic),
      cover: comicValue(comic, 'cover', ['cover_url', 'capa']),
      nextComicId: nextComic?.id || null,
      nextComicTitle: nextComic ? comicValue(nextComic, 'title', ['title', 'nome']) : '',
      pages: data.map((page) => {
        const translation = pageValue(page, 'portuguese', ['texto_ptbr', 'traducao', 'translation']) || '';
        const balloonData = parseStoredBalloons(translation);
        return {
          src: pageValue(page, 'image', ['image_url', 'url', 'imagem']),
          pt: balloonData.structured || translation === PT_BR_MARKER ? '' : translation,
          balloons: balloonData.balloons,
          en: pageValue(page, 'english', ['texto_original', 'original_text']) || ''
        };
      })
    };
    state.page = Math.max(0, Math.min(state.current.pages.length - 1, Number(resumePage) || 0));
    state.zoom = 1;
    $('reader-pages').scrollTop = 0;
    state.preloadImages = [];
    $('reader').classList.remove('hidden', 'chrome-hidden');
    document.body.style.overflow = 'hidden';
    renderReader();
    saveReadingProgress();
    if (state.vertical && state.page > 0) {
      requestAnimationFrame(() => $('reader-pages').querySelector(`.reader-page[data-index="${state.page}"]`)?.scrollIntoView({ block: 'start' }));
    }
  }
  function renderReader() {
    const pages = state.current?.pages || [];
    $('reader-title').textContent = state.current?.title || 'Leitor';
    $('reader-position').textContent = state.vertical ? `${pages.length} páginas` : `Página ${state.page + 1} de ${pages.length}`;
    $('reader-mode').textContent = state.vertical ? 'Rolagem contínua (Webtoon)' : 'Página única';
    $('reader-translation').textContent = state.captions ? 'Legenda: ligada' : 'Legenda: desligada';
    $('reader-autoscroll').classList.toggle('hidden', !state.vertical);
    $('reader-autoscroll-speed').classList.toggle('hidden', !state.vertical);
    $('reader-autoscroll').textContent = state.autoScrollActive ? '❚❚ Pausar' : '▶ Auto-scroll';
    $('previous-page').classList.toggle('hidden', state.vertical);
    $('next-page').classList.toggle('hidden', state.vertical);
    const list = state.vertical ? pages.map((_, i) => i) : [state.page];
    $('reader-pages').classList.toggle('vertical', state.vertical);
    $('reader-pages').innerHTML = list.map((index) => {
      const page = pages[index];
      const balloons = state.captions ? page.balloons : [];
      const caption = state.captions && !balloons.length ? (page.pt || page.en) : '';
      const overlays = balloons.map((balloon, balloonIndex) => {
        const [ymin, xmin, ymax, xmax] = balloon.box_2d.map((value) => Math.max(0, Math.min(1000, Number(value))));
        return `<div class="reader-balloon" data-balloon-index="${balloonIndex}" data-translation="${escapeHtml(balloon.translated)}" style="left:${xmin / 10}%;top:${ymin / 10}%;width:${(xmax - xmin) / 10}%;height:${(ymax - ymin) / 10}%">${escapeHtml(balloon.translated)}</div>`;
      }).join('');
      const imageUrl = imageProxyUrl(page.src);
      return `<div class="reader-page is-loading" data-index="${index}"><div class="page-image-wrap" style="--zoom:${state.zoom}"><div class="page-loading" role="status"><span class="page-loading-spinner"></span><span>Carregando página...</span></div><img src="${escapeHtml(imageUrl)}" data-image-url="${escapeHtml(imageUrl)}" data-manual-reload="0" alt="Página ${index + 1}" loading="${state.vertical || index > 2 ? 'lazy' : 'eager'}">${overlays ? `<div class="reader-balloons">${overlays}</div>` : ''}${caption ? `<div class="translation-bubble">${escapeHtml(caption)}</div>` : ''}</div></div>`;
    }).join('');
    applyReaderBrightness();
    $('reader-pages').querySelectorAll('.reader-page img').forEach((img) => {
      img.addEventListener('load', () => markReaderImageLoaded(img));
      img.addEventListener('error', () => retryReaderImage(img));
      if (img.complete) {
        if (img.naturalWidth) markReaderImageLoaded(img);
        else retryReaderImage(img);
      }
    });
    preloadUpcomingPages(state.page);
    updateNextEpisodeVisibility();
  }
  function markReaderImageLoaded(image) {
    const page = image.closest('.reader-page');
    page?.classList.remove('is-loading', 'is-error');
    page?.classList.add('is-loaded');
    fitBalloonText(image.closest('.page-image-wrap'));
    updateNextEpisodeVisibility();
    if (hasReachedEpisodeEnd()) saveReadingProgress();
    if (state.vertical && Number(page?.dataset.index) === state.page) {
      requestAnimationFrame(() => page?.scrollIntoView({ block: 'start' }));
    }
  }
  function retryReaderImage(image) {
    const page = image.closest('.reader-page');
    const attempt = Number(image.dataset.retryCount || 0);
    if (attempt < 2) {
      const nextAttempt = attempt + 1;
      image.dataset.retryCount = String(nextAttempt);
      page?.classList.remove('is-loaded', 'is-error');
      page?.classList.add('is-loading');
      const retryUrl = new URL(image.dataset.imageUrl, window.location.href);
      if (Number(image.dataset.manualReload)) retryUrl.searchParams.set('_r', image.dataset.manualReload);
      retryUrl.searchParams.set('_retry', String(nextAttempt));
      image.src = retryUrl.href;
      return;
    }
    page?.classList.remove('is-loading', 'is-loaded');
    page?.classList.add('is-error');
    const message = page?.querySelector('.page-loading > span:last-child');
    if (message) message.textContent = 'Não foi possível carregar a página.';
  }
  function reloadCurrentImage() {
    if (!state.current) return;
    const page = $('reader-pages').querySelector(`.reader-page[data-index="${state.page}"]`);
    const image = page?.querySelector('img');
    if (!image) return;
    const nextReload = Number(image.dataset.manualReload || 0) >= 2
      ? 1
      : Number(image.dataset.manualReload || 0) + 1;
    image.dataset.manualReload = String(nextReload);
    image.dataset.retryCount = '0';
    const reloadUrl = new URL(image.dataset.imageUrl, window.location.href);
    reloadUrl.searchParams.set('_r', String(nextReload));
    page.classList.remove('is-loaded', 'is-error');
    page.classList.add('is-loading');
    const message = page.querySelector('.page-loading > span:last-child');
    const spinner = page.querySelector('.page-loading-spinner');
    if (message) message.textContent = 'Recarregando imagem...';
    if (spinner) spinner.style.display = '';
    image.src = reloadUrl.href;
  }
  function preloadUpcomingPages(index) {
    state.preloadImages = [];
    if (!state.current) return;
    for (let nextIndex = index + 1; nextIndex <= Math.min(index + 2, state.current.pages.length - 1); nextIndex++) {
      const image = new Image();
      image.decoding = 'async';
      image.src = imageProxyUrl(state.current.pages[nextIndex].src);
      state.preloadImages.push(image);
    }
  }
    function applyReaderBrightness() {
      const brightness = Math.max(50, Math.min(100, Number($('reader-brightness').value) || 100));
      $('reader-pages').style.filter = `brightness(${brightness}%)`;
      $('reader-brightness-value').textContent = `${brightness}%`;
    }
    function pauseAutoScroll() {
      if (state.autoScrollFrame) cancelAnimationFrame(state.autoScrollFrame);
      state.autoScrollFrame = 0;
      state.autoScrollTime = 0;
      if (!state.autoScrollActive) return;
      state.autoScrollActive = false;
      $('reader-autoscroll').textContent = '▶ Auto-scroll';
    }
    function autoScrollFrame(timestamp) {
      if (!state.autoScrollActive || !state.vertical) return;
      const container = $('reader-pages');
      if (state.autoScrollTime) {
        const elapsed = Math.min(50, timestamp - state.autoScrollTime);
        const speed = Number($('reader-autoscroll-speed').value) || 1;
        container.scrollTop += elapsed * 0.035 * speed;
      }
      state.autoScrollTime = timestamp;
      if (container.scrollTop + container.clientHeight >= container.scrollHeight - 2) {
        pauseAutoScroll();
        return;
      }
      state.autoScrollFrame = requestAnimationFrame(autoScrollFrame);
    }
    function toggleAutoScroll() {
      if (!state.vertical) return;
      if (state.autoScrollActive) {
        pauseAutoScroll();
        return;
      }
      state.autoScrollActive = true;
      $('reader-autoscroll').textContent = '❚❚ Pausar';
      state.autoScrollFrame = requestAnimationFrame(autoScrollFrame);
    }
    function scheduleFocusHide() {
      clearTimeout(state.focusTimer);
      if (!state.focusMode || $('reader').classList.contains('hidden')) return;
      state.focusTimer = setTimeout(() => $('reader').classList.add('chrome-hidden'), 3000);
    }
    function showReaderChrome() {
      if ($('reader').classList.contains('hidden')) return;
      $('reader').classList.remove('chrome-hidden');
      scheduleFocusHide();
    }
    async function toggleFullscreenFocus() {
      if (state.focusMode) {
        state.focusMode = false;
        clearTimeout(state.focusTimer);
        $('reader').classList.remove('chrome-hidden');
        if (document.fullscreenElement) {
          try { await document.exitFullscreen(); }
          catch (error) { showToast(`Não foi possível sair da tela cheia: ${error.message}`); }
        }
        $('reader-fullscreen').textContent = 'Tela cheia';
        return;
      }
      state.focusMode = true;
      try {
        if ($('reader').requestFullscreen) await $('reader').requestFullscreen();
        $('reader-fullscreen').textContent = 'Sair da tela cheia';
        scheduleFocusHide();
      } catch (error) {
        state.focusMode = false;
        $('reader-fullscreen').textContent = 'Tela cheia';
        showToast(`Não foi possível ativar a tela cheia: ${error.message}`);
      }
  }
  function handleReaderScroll() {
    if (state.vertical && state.current) {
      const container = $('reader-pages');
      const center = container.getBoundingClientRect().top + container.clientHeight / 2;
      let closestIndex = state.page;
      let closestDistance = Infinity;
      container.querySelectorAll('.reader-page').forEach((page) => {
        const bounds = page.getBoundingClientRect();
        const distance = Math.abs(bounds.top + bounds.height / 2 - center);
        if (distance < closestDistance) {
          closestDistance = distance;
          closestIndex = Number(page.dataset.index);
        }
      });
      if (closestIndex !== state.page) {
        state.page = closestIndex;
        preloadUpcomingPages(state.page);
        saveReadingProgress();
      } else if (hasReachedEpisodeEnd()) {
        saveReadingProgress();
      }
    }
    updateNextEpisodeVisibility();
  }
  function updateNextEpisodeVisibility() {
    const button = $('next-episode');
    const current = state.current;
    const atEnd = hasReachedEpisodeEnd();
    button.classList.toggle('hidden', !current?.nextComicId || !atEnd);
    $('back-to-series').classList.toggle('hidden', !current?.seriesKey || !atEnd);
  }
  function fitBalloonText(wrapper) {
    if (!wrapper) return;
    const image = wrapper.querySelector('img');
    const pageIndex = Number(wrapper.closest('.reader-page')?.dataset.index);
    const page = state.current?.pages[pageIndex];
    if (!image?.naturalWidth || !image.naturalHeight || !page) return;
    if (!balloonMeasureContext) balloonMeasureContext = document.createElement('canvas').getContext('2d');
    if (!balloonMeasureContext) return;

    const displayScale = image.clientWidth / image.naturalWidth;
    if (!displayScale) return;
    wrapper.querySelectorAll('.reader-balloon').forEach((balloon) => {
      const index = Number(balloon.dataset.balloonIndex);
      const layout = window.QIABalloons.layout(
        balloonMeasureContext,
        image.naturalWidth,
        image.naturalHeight,
        page.balloons[index]
      );
      if (!layout) return;
      balloon.style.left = `${layout.x / image.naturalWidth * 100}%`;
      balloon.style.top = `${layout.y / image.naturalHeight * 100}%`;
      balloon.style.width = `${layout.boxWidth / image.naturalWidth * 100}%`;
      balloon.style.height = `${layout.boxHeight / image.naturalHeight * 100}%`;
      balloon.style.fontSize = `${layout.fontSize * displayScale}px`;
      balloon.style.padding = `${layout.insetY * displayScale}px ${layout.insetX * displayScale}px`;
      balloon.style.lineHeight = '1.15';
      balloon.textContent = layout.lines.join('\n');
    });
  }
  let balloonMeasureContext;
  window.addEventListener('resize', () => {
    window.requestAnimationFrame(() => {
      $('reader-pages').querySelectorAll('.page-image-wrap').forEach(fitBalloonText);
    });
  });
  function closeReader() {
    pauseAutoScroll();
    clearTimeout(state.focusTimer);
    state.focusMode = false;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch((error) => showToast(`Não foi possível sair da tela cheia: ${error.message}`));
    }
    $('reader').classList.add('hidden');
    document.body.style.overflow = '';
    state.current = null;
    state.preloadImages = [];
  }
  function changePage(delta) {
    if (!state.current || state.vertical) return;
    state.page = Math.max(0, Math.min(state.current.pages.length - 1, state.page + delta));
    state.zoom = 1;
    renderReader();
    saveReadingProgress();
  }
  async function proxyImage(src) {
    let lastError;
    for (let attempt = 1; attempt <= 3; attempt++) {
      let imageUrl;
      try {
        let url = imageProxyUrl(src);
        if (!/^(?:data:|blob:)/i.test(url)) {
          const parsed = new URL(url, window.location.href);
          parsed.searchParams.set('_r', String(attempt));
          url = parsed.href;
        }
        const response = await fetch(url, { cache: 'no-store' });
        if (!response.ok) throw new Error(`O proxy de imagem respondeu HTTP ${response.status}`);
        const blob = await response.blob();
        if (!blob.size) throw new Error('O proxy retornou uma imagem vazia.');
        imageUrl = URL.createObjectURL(blob);
        const image = new Image();
        image.src = imageUrl;
        await image.decode();
        return { image, imageUrl };
      } catch (error) {
        lastError = error;
        if (imageUrl) URL.revokeObjectURL(imageUrl);
        if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, attempt * 300));
      }
    }
    throw new Error(`Não foi possível carregar uma imagem íntegra após 3 tentativas: ${lastError?.message || 'erro desconhecido'}`);
  }
  async function createPdf(title, pages) {
    if (!window.jspdf?.jsPDF) throw new Error('A biblioteca jsPDF não carregou. Verifique a conexão e tente novamente.');
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
    for (let index = 0; index < pages.length; index++) {
      const p = pages[index];
      const { image, imageUrl } = await proxyImage(p.src);
      try {
        if (index) pdf.addPage();
        const margin = 24;
        const balloons = state.captions ? p.balloons : [];
        const availableHeight = pdf.internal.pageSize.getHeight() - margin * 2 - (state.captions && p.pt && !balloons.length ? 55 : 0);
        const scale = Math.min((pdf.internal.pageSize.getWidth() - margin * 2) / image.naturalWidth, availableHeight / image.naturalHeight);
        const width = image.naturalWidth * scale;
        const height = image.naturalHeight * scale;
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Não foi possível preparar a imagem para o PDF.');
        context.drawImage(image, 0, 0);
        if (balloons.length) window.QIABalloons.draw(context, canvas.width, canvas.height, balloons);
        pdf.addImage(canvas.toDataURL('image/jpeg', 0.94), 'JPEG', (pdf.internal.pageSize.getWidth() - width) / 2, margin, width, height);
        if (state.captions && p.pt && !balloons.length) {
          pdf.setFontSize(11);
          const lines = pdf.splitTextToSize(p.pt, pdf.internal.pageSize.getWidth() - 48);
          pdf.text(lines, 24, margin + height + 16);
        }
      } finally {
        if (imageUrl.startsWith('blob:')) URL.revokeObjectURL(imageUrl);
      }
    }
    const safeTitle = title.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'quadrinho';
    pdf.save(`${safeTitle}.pdf`);
  }

  $('search').addEventListener('input', renderComics);
  $('catalog-sort').addEventListener('change', renderComics);
  $('close-reader').addEventListener('click', closeReader);
  $('reader').addEventListener('click', (event) => { if (event.target === $('reader')) closeReader(); });
  $('close-series-dialog').addEventListener('click', closeSeriesDialog);
  $('series-dialog').addEventListener('click', (event) => { if (event.target === $('series-dialog')) closeSeriesDialog(); });
  $('previous-page').addEventListener('click', () => changePage(-1));
  $('next-page').addEventListener('click', () => changePage(1));
  $('reader-pages').addEventListener('scroll', handleReaderScroll, { passive: true });
  $('reader-pages').addEventListener('wheel', pauseAutoScroll, { passive: true });
  $('reader-pages').addEventListener('touchstart', pauseAutoScroll, { passive: true });
  $('reader').addEventListener('mousemove', showReaderChrome, { passive: true });
  $('reader').addEventListener('touchstart', pauseAutoScroll, { passive: true });
  $('reader').addEventListener('touchstart', showReaderChrome, { passive: true });
  $('reader-pages').addEventListener('click', (event) => {
    if (state.vertical || !window.matchMedia('(max-width: 760px)').matches || event.target.closest('button')) return;
    const bounds = $('reader-pages').getBoundingClientRect();
    const position = (event.clientX - bounds.left) / bounds.width;
    if (position < 0.25) changePage(-1);
    else if (position > 0.75) changePage(1);
    else {
      $('reader').classList.toggle('chrome-hidden');
    }
  });
  $('reader-reload-image').addEventListener('click', reloadCurrentImage);
  $('next-episode').addEventListener('click', () => {
    const nextId = state.current?.nextComicId;
    if (nextId) openComic(nextId);
  });
  $('back-to-series').addEventListener('click', () => {
    const key = state.current?.seriesKey;
    if (!key) return;
    closeReader();
    openSeries(key);
  });
  $('zoom-in').addEventListener('click', () => { state.zoom = Math.min(3, state.zoom + 0.25); renderReader(); });
  $('zoom-out').addEventListener('click', () => { state.zoom = Math.max(0.5, state.zoom - 0.25); renderReader(); });
  $('reader-mode').addEventListener('click', () => {
    const pageToKeep = state.page;
    state.vertical = !state.vertical;
    if (!state.vertical) pauseAutoScroll();
    try { localStorage.setItem(READER_MODE_KEY, state.vertical ? 'vertical' : 'single'); }
    catch { showToast('Não foi possível salvar a preferência de leitura.'); }
    renderReader();
    if (state.vertical) {
      requestAnimationFrame(() => $('reader-pages').querySelector(`.reader-page[data-index="${pageToKeep}"]`)?.scrollIntoView({ block: 'start' }));
    }
    saveReadingProgress();
  });
  $('reader-autoscroll').addEventListener('click', toggleAutoScroll);
  $('reader-brightness').addEventListener('input', () => {
    applyReaderBrightness();
    try { localStorage.setItem(BRIGHTNESS_KEY, $('reader-brightness').value); }
    catch { showToast('Não foi possível salvar o brilho neste navegador.'); }
  });
  $('reader-fullscreen').addEventListener('click', toggleFullscreenFocus);
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && state.focusMode) {
      state.focusMode = false;
      clearTimeout(state.focusTimer);
      $('reader').classList.remove('chrome-hidden');
      $('reader-fullscreen').textContent = 'Tela cheia';
    }
  });
  $('reader-translation').addEventListener('click', () => { state.captions = !state.captions; renderReader(); });
  $('reader-pdf').addEventListener('click', async () => {
    try { await createPdf(state.current.title, state.current.pages); }
    catch (error) { showToast(`Falha ao gerar PDF: ${error.message}`); }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (!$('series-dialog').classList.contains('hidden')) closeSeriesDialog();
      else if (!$('reader').classList.contains('hidden')) closeReader();
      return;
    }
    if ($('reader').classList.contains('hidden')) return;
    if (event.key === 'ArrowLeft') changePage(-1);
    if (event.key === 'ArrowRight') changePage(1);
    if (event.key === '+' || event.key === '=') { state.zoom = Math.min(3, state.zoom + 0.25); renderReader(); }
    if (event.key === '-') { state.zoom = Math.max(0.5, state.zoom - 0.25); renderReader(); }
  });
  function openComicFromHash() {
    const match = window.location.hash.match(/^#comic-(.+)$/);
    if (match) openComic(decodeURIComponent(match[1]));
  }
  window.addEventListener('hashchange', openComicFromHash);
  loadComics().then(openComicFromHash).catch((error) => {
    $('comic-count').textContent = 'Indisponível';
    $('load-error').textContent = `Não foi possível conectar à biblioteca do Supabase: ${error.message}`;
    $('load-error').classList.remove('hidden');
  });
})();
