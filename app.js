(() => {
  const config = window.QIA_CONFIG;
  const client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
  const state = { comics: [], series: [], pageCounts: new Map(), seriesGroups: new Map(), current: null, page: 0, zoom: 1, vertical: false, captions: true, preloadImages: [] };
  const $ = (id) => document.getElementById(id);
  const col = config.columns;
  let toastTimer;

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
  function seriesValue(series, key) {
    const column = col.series?.[key];
    return column ? (series?.[column] ?? '') : '';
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
  }
  function renderCategories() {
    const select = $('category-filter');
    const selected = select.value;
    const seriesCategories = state.series.map((series) => String(seriesValue(series, 'category') || '').split(/[,;\n]/).map((value) => value.trim())).flat();
    const categories = [...new Set([...state.comics.flatMap(comicCategories), ...seriesCategories].filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, 'pt-BR'));
    select.innerHTML = '<option value="">Todos os gêneros</option>' + categories.map((cat) => `<option value="${escapeHtml(cat)}">${escapeHtml(cat)}</option>`).join('');
    select.value = categories.includes(selected) ? selected : '';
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
    const category = $('category-filter').value;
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
      const matchesCategory = !category || (item.type === 'series'
        ? categoriesForGroup(item).includes(category)
        : comicCategories(item.comic).includes(category));
      return matchesQuery && matchesCategory;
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
        <div class="comic-cover">${cover ? `<img loading="lazy" src="${escapeHtml(imageProxyUrl(cover))}" alt="Capa de ${escapeHtml(title)}" onerror="this.remove()">` : '<div class="cover-fallback" aria-hidden="true">✦</div>'}${categoryTags}${isSeries ? `<span class="series-count-badge">${item.comics.length} episódios</span>` : ''}</div>
        <h3 title="${escapeHtml(title)}">${escapeHtml(title)}</h3><span class="comic-meta">${itemCount}</span>
      </article>`;
    }).join('');
    $('comic-grid').querySelectorAll('[data-comic-id], [data-series-key]').forEach((card) => {
      const open = () => card.dataset.seriesKey ? openSeries(card.dataset.seriesKey) : openComic(card.dataset.comicId);
      card.addEventListener('click', open);
      card.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); } });
    });
  }
  function openSeries(key) {
    const group = state.seriesGroups.get(key);
    if (!group) return;
    $('series-dialog-title').textContent = group.title;
    $('series-dialog-chapters').innerHTML = group.comics.map((comic) => {
      const title = comicValue(comic, 'title', ['title', 'nome']) || 'Sem título';
      const cover = comicValue(comic, 'cover', ['cover_url', 'capa']);
      const categories = comicCategories(comic).join(', ');
      const order = comicValue(comic, 'episodeOrder', []);
      return `<article class="series-issue">
        ${cover ? `<img loading="lazy" src="${escapeHtml(imageProxyUrl(cover))}" alt="">` : '<div class="series-issue-cover">✦</div>'}
        <div class="series-issue-info"><strong>${escapeHtml(title)}</strong>${order ? `<span class="series-issue-order">Episódio ${escapeHtml(order)}</span>` : ''}${categories ? `<span>${escapeHtml(categories)}</span>` : ''}</div>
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
        const structured = window.QIABalloons.isStructured(translation);
        return {
          src: pageValue(page, 'image', ['image_url', 'url', 'imagem']),
          pt: structured ? '' : translation,
          balloons: window.QIABalloons.parse(translation)
        };
      });
      await createPdf(comicValue(comic, 'title', ['title', 'nome']) || 'Quadrinho', pages);
    } catch (error) {
      showToast(`Falha ao baixar PDF: ${error.message}`);
    }
  }
  async function openComic(id) {
    const comic = state.comics.find((item) => String(item.id) === String(id));
    if (!comic) return;
    const { data, error } = await client.from(config.tables.pages).select('*').eq(col.page.comicId, comic.id).order(col.page.number, { ascending: true });
    if (error) { showToast(`Não foi possível carregar as páginas: ${error.message}`); return; }
    if (!data || !data.length) { showToast('Este quadrinho ainda não tem páginas publicadas.'); return; }
    const nextComic = nextComicInSeries(comic);
    state.current = {
      id: comic.id,
      title: comicValue(comic, 'title', ['title', 'nome']) || 'Quadrinho',
      nextComicId: nextComic?.id || null,
      nextComicTitle: nextComic ? comicValue(nextComic, 'title', ['title', 'nome']) : '',
      pages: data.map((page) => {
        const translation = pageValue(page, 'portuguese', ['texto_ptbr', 'traducao', 'translation']) || '';
        const balloonData = window.QIABalloons.isStructured(translation);
        return {
          src: pageValue(page, 'image', ['image_url', 'url', 'imagem']),
          pt: balloonData ? '' : translation,
          balloons: window.QIABalloons.parse(translation),
          en: pageValue(page, 'english', ['texto_original', 'original_text']) || ''
        };
      })
    };
    state.page = 0;
    state.zoom = 1;
    $('reader-pages').scrollTop = 0;
    state.preloadImages = [];
    $('reader').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    renderReader();
  }
  function renderReader() {
    const pages = state.current?.pages || [];
    $('reader-title').textContent = state.current?.title || 'Leitor';
    $('reader-position').textContent = state.vertical ? `${pages.length} páginas` : `Página ${state.page + 1} de ${pages.length}`;
    $('reader-mode').textContent = state.vertical ? 'Rolagem vertical' : 'Página única';
    $('reader-translation').textContent = state.captions ? 'Legenda: ligada' : 'Legenda: desligada';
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
      return `<div class="reader-page is-loading" data-index="${index}"><div class="page-image-wrap" style="--zoom:${state.zoom}"><div class="page-loading" role="status"><span class="page-loading-spinner"></span><span>Carregando página...</span></div><img src="${escapeHtml(imageUrl)}" data-image-url="${escapeHtml(imageUrl)}" data-manual-reload="0" alt="Página ${index + 1}" loading="${index > 2 ? 'lazy' : 'eager'}">${overlays ? `<div class="reader-balloons">${overlays}</div>` : ''}${caption ? `<div class="translation-bubble">${escapeHtml(caption)}</div>` : ''}</div></div>`;
    }).join('');
    $('reader-pages').querySelectorAll('.reader-page img').forEach((img) => {
      img.addEventListener('click', (event) => {
        if (state.vertical) return;
        const bounds = img.getBoundingClientRect();
        const relativeX = (event.clientX - bounds.left) / bounds.width;
        changePage(relativeX < 0.38 ? -1 : 1);
      });
      img.addEventListener('load', () => markReaderImageLoaded(img));
      img.addEventListener('error', () => retryReaderImage(img));
      if (img.complete) {
        if (img.naturalWidth) markReaderImageLoaded(img);
        else retryReaderImage(img);
      }
    });
    preloadUpcomingPages(state.page);
    handleReaderScroll();
  }
  function markReaderImageLoaded(image) {
    const page = image.closest('.reader-page');
    page?.classList.remove('is-loading', 'is-error');
    page?.classList.add('is-loaded');
    fitBalloonText(image.closest('.page-image-wrap'));
    if (state.vertical) handleReaderScroll();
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
      }
    }
    updateNextEpisodeVisibility();
  }
  function updateNextEpisodeVisibility() {
    const button = $('next-episode');
    const current = state.current;
    const pages = current?.pages || [];
    let atEnd = state.page >= pages.length - 1;
    if (state.vertical) {
      const container = $('reader-pages');
      atEnd = container.scrollTop + container.clientHeight >= container.scrollHeight - 24;
    }
    button.classList.toggle('hidden', !current?.nextComicId || !atEnd);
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
  $('category-filter').addEventListener('change', renderComics);
  $('close-reader').addEventListener('click', closeReader);
  $('reader').addEventListener('click', (event) => { if (event.target === $('reader')) closeReader(); });
  $('close-series-dialog').addEventListener('click', closeSeriesDialog);
  $('series-dialog').addEventListener('click', (event) => { if (event.target === $('series-dialog')) closeSeriesDialog(); });
  $('previous-page').addEventListener('click', () => changePage(-1));
  $('next-page').addEventListener('click', () => changePage(1));
  $('reader-pages').addEventListener('scroll', handleReaderScroll, { passive: true });
  $('reader-reload-image').addEventListener('click', reloadCurrentImage);
  $('next-episode').addEventListener('click', () => {
    const nextId = state.current?.nextComicId;
    if (nextId) openComic(nextId);
  });
  $('zoom-in').addEventListener('click', () => { state.zoom = Math.min(3, state.zoom + 0.25); renderReader(); });
  $('zoom-out').addEventListener('click', () => { state.zoom = Math.max(0.5, state.zoom - 0.25); renderReader(); });
  $('reader-mode').addEventListener('click', () => { state.vertical = !state.vertical; renderReader(); });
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
