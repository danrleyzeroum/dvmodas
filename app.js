(() => {
  const config = window.QIA_CONFIG;
  const client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
  const state = { comics: [], pageCounts: new Map(), current: null, page: 0, zoom: 1, vertical: false, captions: true };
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

  async function loadComics() {
    const { data, error } = await client.from(config.tables.comics).select('*');
    if (error) throw error;
    state.comics = (data || []).sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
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
    const categories = [...new Set(state.comics.map((q) => comicValue(q, 'category', ['category'])).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    select.innerHTML = '<option value="">Todas as categorias</option>' + categories.map((cat) => `<option value="${escapeHtml(cat)}">${escapeHtml(cat)}</option>`).join('');
    select.value = categories.includes(selected) ? selected : '';
  }
  function renderComics() {
    const query = $('search').value.trim().toLocaleLowerCase('pt-BR');
    const category = $('category-filter').value;
    const visible = state.comics.filter((comic) => {
      const title = comicValue(comic, 'title', ['title', 'nome']);
      return title.toLocaleLowerCase('pt-BR').includes(query) && (!category || comicValue(comic, 'category', ['category']) === category);
    });
    $('comic-count').textContent = `${visible.length} ${visible.length === 1 ? 'quadrinho' : 'quadrinhos'}`;
    $('empty-state').classList.toggle('hidden', visible.length > 0);
    $('comic-grid').innerHTML = visible.map((comic) => {
      const title = comicValue(comic, 'title', ['title', 'nome']) || 'Sem título';
      const cover = comicValue(comic, 'cover', ['cover_url', 'capa']);
      const categoryName = comicValue(comic, 'category', ['category']);
      const pageCount = Number(comic.total_paginas ?? comic.page_count ?? state.pageCounts.get(String(comic.id)) ?? 0);
      return `<article class="comic-card" tabindex="0" role="button" data-comic-id="${escapeHtml(comic.id)}" aria-label="Ler ${escapeHtml(title)}">
        <div class="comic-cover">${cover ? `<img loading="lazy" src="${escapeHtml(imageProxyUrl(cover))}" alt="Capa de ${escapeHtml(title)}" onerror="this.remove()">` : '<div class="cover-fallback" aria-hidden="true">✦</div>'}${categoryName ? `<span class="comic-tag">${escapeHtml(categoryName)}</span>` : ''}</div>
        <h3 title="${escapeHtml(title)}">${escapeHtml(title)}</h3><span class="comic-meta">${pageCount ? `${pageCount} páginas` : 'Abrir para ler'}</span>
      </article>`;
    }).join('');
    $('comic-grid').querySelectorAll('[data-comic-id]').forEach((card) => {
      const open = () => openComic(card.dataset.comicId);
      card.addEventListener('click', open);
      card.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); } });
    });
  }
  async function openComic(id) {
    const comic = state.comics.find((item) => String(item.id) === String(id));
    if (!comic) return;
    const { data, error } = await client.from(config.tables.pages).select('*').eq(col.page.comicId, comic.id).order(col.page.number, { ascending: true });
    if (error) { showToast(`Não foi possível carregar as páginas: ${error.message}`); return; }
    if (!data || !data.length) { showToast('Este quadrinho ainda não tem páginas publicadas.'); return; }
    state.current = {
      id: comic.id,
      title: comicValue(comic, 'title', ['title', 'nome']) || 'Quadrinho',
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
      const overlays = balloons.map((balloon) => {
        const [ymin, xmin, ymax, xmax] = balloon.box_2d.map((value) => Math.max(0, Math.min(1000, Number(value))));
        return `<div class="reader-balloon" style="left:${xmin / 10}%;top:${ymin / 10}%;width:${(xmax - xmin) / 10}%;height:${(ymax - ymin) / 10}%">${escapeHtml(balloon.translated)}</div>`;
      }).join('');
      return `<div class="reader-page" data-index="${index}"><div class="page-image-wrap" style="--zoom:${state.zoom}"><img src="${escapeHtml(imageProxyUrl(page.src))}" alt="Página ${index + 1}" loading="${index > 2 ? 'lazy' : 'eager'}">${overlays ? `<div class="reader-balloons">${overlays}</div>` : ''}${caption ? `<div class="translation-bubble">${escapeHtml(caption)}</div>` : ''}</div></div>`;
    }).join('');
    $('reader-pages').querySelectorAll('.reader-page img').forEach((img) => {
      img.addEventListener('click', (event) => {
        if (state.vertical) return;
        const bounds = img.getBoundingClientRect();
        const relativeX = (event.clientX - bounds.left) / bounds.width;
        changePage(relativeX < 0.38 ? -1 : 1);
      });
      img.addEventListener('load', () => fitBalloonText(img.closest('.page-image-wrap')));
      if (img.complete) fitBalloonText(img.closest('.page-image-wrap'));
    });
  }
  function fitBalloonText(wrapper) {
    if (!wrapper) return;
    wrapper.querySelectorAll('.reader-balloon').forEach((balloon) => {
      const bounds = balloon.getBoundingClientRect();
      let size = Math.max(7, Math.min(28, bounds.height * 0.28, bounds.width * 0.16));
      balloon.style.fontSize = `${size}px`;
      while ((balloon.scrollHeight > balloon.clientHeight || balloon.scrollWidth > balloon.clientWidth) && size > 7) {
        size -= 1;
        balloon.style.fontSize = `${size}px`;
      }
      window.addEventListener('resize', () => {
        $('reader-pages').querySelectorAll('.page-image-wrap').forEach(fitBalloonText);
      });
    });
  }
  function closeReader() {
    $('reader').classList.add('hidden');
    document.body.style.overflow = '';
    state.current = null;
  }
  function changePage(delta) {
    if (!state.current || state.vertical) return;
    state.page = Math.max(0, Math.min(state.current.pages.length - 1, state.page + delta));
    state.zoom = 1;
    renderReader();
  }
  async function proxyImage(src) {
    if (src.startsWith('data:')) return src;
    const url = src.startsWith('/api/image-proxy') ? src : `/api/image-proxy?url=${encodeURIComponent(src)}`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`O proxy de imagem respondeu ${response.status}`);
    return URL.createObjectURL(await response.blob());
  }
  async function createPdf(title, pages) {
    if (!window.jspdf?.jsPDF) throw new Error('A biblioteca jsPDF não carregou. Verifique a conexão e tente novamente.');
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
    for (let index = 0; index < pages.length; index++) {
      const p = pages[index];
      const imageUrl = await proxyImage(p.src);
      const image = new Image();
      try {
        await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; image.src = imageUrl; });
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
  $('previous-page').addEventListener('click', () => changePage(-1));
  $('next-page').addEventListener('click', () => changePage(1));
  $('zoom-in').addEventListener('click', () => { state.zoom = Math.min(3, state.zoom + 0.25); renderReader(); });
  $('zoom-out').addEventListener('click', () => { state.zoom = Math.max(0.5, state.zoom - 0.25); renderReader(); });
  $('reader-mode').addEventListener('click', () => { state.vertical = !state.vertical; renderReader(); });
  $('reader-translation').addEventListener('click', () => { state.captions = !state.captions; renderReader(); });
  $('reader-pdf').addEventListener('click', async () => {
    try { await createPdf(state.current.title, state.current.pages); }
    catch (error) { showToast(`Falha ao gerar PDF: ${error.message}`); }
  });
  document.addEventListener('keydown', (event) => {
    if ($('reader').classList.contains('hidden')) return;
    if (event.key === 'Escape') closeReader();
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
