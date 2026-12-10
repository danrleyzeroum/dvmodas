(() => {
  const config = window.QIA_CONFIG;
  const client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
  const state = { pages: [], comics: [] };
  const $ = (id) => document.getElementById(id);
  const comicCols = config.columns.comic;
  const pageCols = config.columns.page;
  let toastTimer;

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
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
  $('sign-out').addEventListener('click', async () => {
    const { error } = await client.auth.signOut();
    if (error) { toast(`Não foi possível sair: ${error.message}`); return; }
    setLoggedIn(null);
  });
  client.auth.onAuthStateChange((_event, session) => setLoggedIn(session));

  document.querySelectorAll('.tab').forEach((tab) => tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((item) => item.classList.toggle('active', item === tab));
    $('tab-import').classList.toggle('hidden', tab.dataset.tab !== 'import');
    $('tab-library').classList.toggle('hidden', tab.dataset.tab !== 'library');
    if (tab.dataset.tab === 'library') loadLibrary().catch((error) => status('library-status', error.message, true));
  }));
  async function requestScrape(url) {
    const response = await fetch(`/api/scrape?url=${encodeURIComponent(url)}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Resposta ${response.status}`);
    return data;
  }
  $('scan-page').addEventListener('click', async () => {
    const url = $('source-url').value.trim();
    if (!url) { status('scan-status', 'Informe o endereço da página que deseja varrer.', true); return; }
    status('scan-status', 'Buscando a página…');
    $('scan-page').disabled = true;
    try {
      const result = await requestScrape(url);
      if (!$('comic-title').value.trim() && result.title) $('comic-title').value = result.title;
      state.pages = result.images.map((src) => ({ src, en: '', pt: '' }));
      renderPages();
      status('scan-status', `${state.pages.length} imagem(ns) encontrada(s). Remova capas, logos ou banners antes de publicar.`);
    } catch (error) {
      status('scan-status', `Não foi possível varrer a página: ${error.message}`, true);
    } finally { $('scan-page').disabled = false; }
  });
  $('add-files').addEventListener('click', () => {
    const files = [...$('image-files').files];
    for (const file of files) {
      if (!file.type.startsWith('image/')) continue;
      state.pages.push({ src: URL.createObjectURL(file), file, en: '', pt: '' });
    }
    $('image-files').value = '';
    renderPages();
  });
  $('add-urls').addEventListener('click', () => {
    const urls = $('manual-image-urls').value.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
    for (const src of urls) {
      try {
        const parsed = new URL(src);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('URL inválida');
        state.pages.push({ src: parsed.href, en: '', pt: '' });
      } catch { status('scan-status', `URL de imagem inválida: ${src}`, true); }
    }
    $('manual-image-urls').value = '';
    renderPages();
  });
  function renderPages() {
    $('page-count').textContent = String(state.pages.length);
    $('import-pages').innerHTML = state.pages.map((page, index) => `
      <article class="page-item" data-index="${index}">
        <img src="${escapeHtml(page.src)}" alt="Prévia da página ${index + 1}">
        <div class="page-fields">
          <label>Página ${index + 1} · Texto original<input data-field="en" data-index="${index}" value="${escapeHtml(page.en)}" placeholder="Texto do balão (opcional)"></label>
          <label>Tradução pt-BR<textarea data-field="pt" data-index="${index}" rows="2" placeholder="Tradução editável">${escapeHtml(page.pt)}</textarea></label>
        </div>
        <div class="page-controls">
          <button type="button" data-action="up" data-index="${index}" aria-label="Mover para cima" ${index === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" data-action="down" data-index="${index}" aria-label="Mover para baixo" ${index === state.pages.length - 1 ? 'disabled' : ''}>↓</button>
          <button type="button" data-action="remove" data-index="${index}" class="remove-page">Remover</button>
        </div>
      </article>`).join('');
    $('import-pages').querySelectorAll('[data-field]').forEach((input) => input.addEventListener('input', () => {
      state.pages[Number(input.dataset.index)][input.dataset.field] = input.value;
    }));
    $('import-pages').querySelectorAll('[data-action]').forEach((button) => button.addEventListener('click', () => {
      const index = Number(button.dataset.index);
      if (button.dataset.action === 'remove') {
        const [removed] = state.pages.splice(index, 1);
        if (removed.file) URL.revokeObjectURL(removed.src);
      } else {
        const target = button.dataset.action === 'up' ? index - 1 : index + 1;
        [state.pages[index], state.pages[target]] = [state.pages[target], state.pages[index]];
      }
      renderPages();
    }));
  }
  async function translate(text) {
    const endpoint = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=en|pt-BR`;
    const response = await fetch(endpoint);
    if (!response.ok) throw new Error(`MyMemory respondeu ${response.status}`);
    const data = await response.json();
    const result = data.responseData?.translatedText;
    if (!result) throw new Error('A resposta de tradução veio vazia.');
    return result;
  }
  $('translate-all').addEventListener('click', async () => {
    const candidates = state.pages.map((page, index) => ({ page, index })).filter(({ page }) => page.en.trim() && !page.pt.trim());
    if (!candidates.length) { status('publish-status', 'Preencha o texto original nas páginas que deseja traduzir.'); return; }
    $('translate-all').disabled = true;
    for (let i = 0; i < candidates.length; i++) {
      status('publish-status', `Traduzindo ${i + 1} de ${candidates.length}…`);
      try { candidates[i].page.pt = await translate(candidates[i].page.en); }
      catch (error) { status('publish-status', `A tradução da página ${candidates[i].index + 1} falhou: ${error.message}. Você pode preencher o texto manualmente.`, true); }
    }
    renderPages();
    $('translate-all').disabled = false;
    status('publish-status', 'Tradução pronta. Revise as legendas antes de publicar.');
  });

  async function imageBlob(page) {
    if (page.file) return page.file;
    if (page.src.startsWith('data:')) {
      const response = await fetch(page.src);
      return response.blob();
    }
    const response = await fetch(`/api/image-proxy?url=${encodeURIComponent(page.src)}`);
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
        const availableHeight = pdf.internal.pageSize.getHeight() - margin * 2 - (page.pt.trim() ? 55 : 0);
        const scale = Math.min((pdf.internal.pageSize.getWidth() - margin * 2) / image.naturalWidth, availableHeight / image.naturalHeight);
        const width = image.naturalWidth * scale;
        const height = image.naturalHeight * scale;
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Não foi possível preparar a imagem para o PDF.');
        context.drawImage(image, 0, 0);
        pdf.addImage(canvas.toDataURL('image/jpeg', .94), 'JPEG', (pdf.internal.pageSize.getWidth() - width) / 2, margin, width, height);
        if (page.pt.trim()) {
          pdf.setFontSize(11);
          pdf.text(pdf.splitTextToSize(page.pt, pdf.internal.pageSize.getWidth() - 44), 22, margin + height + 15);
        }
      } finally { URL.revokeObjectURL(objectUrl); }
    }
    const title = $('comic-title').value.trim() || 'quadrinho';
    pdf.save(`${title.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'quadrinho'}.pdf`);
  }
  $('download-local').addEventListener('click', async () => {
    status('publish-status', 'Preparando seu PDF…');
    try { await buildPdf(); status('publish-status', 'PDF baixado no computador.'); }
    catch (error) { status('publish-status', `Não foi possível gerar o PDF: ${error.message}`, true); }
  });

  async function uploadPage(page, index) {
    const blob = await imageBlob(page);
    const extensionFromType = blob.type.split('/')[1]?.replace('jpeg', 'jpg') || 'jpg';
    const extensionFromName = page.file?.name.split('.').pop()?.toLowerCase();
    const extension = extensionFromName && /^[a-z0-9]{1,6}$/.test(extensionFromName) ? extensionFromName : extensionFromType;
    const path = `${crypto.randomUUID()}-${index + 1}.${extension}`;
    const { error } = await client.storage.from(config.tables.storageBucket).upload(path, blob, { contentType: blob.type || 'image/jpeg', upsert: false });
    if (error) throw error;
    return { path, url: client.storage.from(config.tables.storageBucket).getPublicUrl(path).data.publicUrl };
  }
  $('publish-comic').addEventListener('click', async () => {
    const title = $('comic-title').value.trim();
    if (!title) { status('publish-status', 'Informe o título do quadrinho.', true); return; }
    if (!state.pages.length) { status('publish-status', 'Adicione ao menos uma página.', true); return; }
    $('publish-comic').disabled = true;
    let comicId = null;
    const uploadedPaths = [];
    try {
      status('publish-status', 'Enviando imagens para o bucket…');
      const imageUrls = [];
      for (let i = 0; i < state.pages.length; i++) {
        const uploaded = await uploadPage(state.pages[i], i);
        uploadedPaths.push(uploaded.path);
        imageUrls.push(uploaded.url);
      }
      const coverInput = $('comic-cover').value.trim();
      const cover = coverInput || imageUrls[0];
      const payload = {
        [comicCols.title]: title,
        [comicCols.category]: $('comic-category').value.trim() || null,
        [comicCols.synopsis]: $('comic-synopsis').value.trim() || null,
        [comicCols.cover]: cover
      };
      status('publish-status', 'Salvando quadrinho e páginas no Supabase…');
      const { data: comic, error: comicError } = await client.from(config.tables.comics).insert(payload).select('id').single();
      if (comicError) throw comicError;
      comicId = comic.id;
      const rows = state.pages.map((page, index) => ({
        [pageCols.comicId]: comicId,
        [pageCols.number]: index + 1,
        [pageCols.image]: imageUrls[index],
        [pageCols.english]: page.en.trim() || null,
        [pageCols.portuguese]: page.pt.trim() || null
      }));
      const { error: pagesError } = await client.from(config.tables.pages).insert(rows);
      if (pagesError) {
        const rollback = await client.from(config.tables.comics).delete().eq('id', comicId);
        if (rollback.error) throw new Error(`${pagesError.message}; também falhou a remoção do registro parcial: ${rollback.error.message}`);
        throw pagesError;
      }
      status('publish-status', 'Publicado com sucesso. O quadrinho já está na vitrine.');
      toast('Quadrinho publicado!');
      await loadLibrary();
    } catch (error) {
      let message = error.message;
      if (uploadedPaths.length) {
        const { error: cleanupError } = await client.storage.from(config.tables.storageBucket).remove(uploadedPaths);
        if (cleanupError) message += `; falha ao limpar arquivos enviados: ${cleanupError.message}`;
      }
      status('publish-status', `Falha ao publicar${comicId ? ` (quadrinho ${comicId})` : ''}: ${message}`, true);
    } finally { $('publish-comic').disabled = false; }
  });
  async function loadLibrary() {
    status('library-status', 'Carregando…');
    const { data, error } = await client.from(config.tables.comics).select('*');
    if (error) throw error;
    state.comics = (data || []).sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    $('admin-library').innerHTML = state.comics.map((comic) => {
      const title = comic[comicCols.title] || comic.title || comic.nome || 'Sem título';
      const cover = comic[comicCols.cover] || comic.cover_url || comic.capa || '';
      return `<article class="admin-comic"><img src="${escapeHtml(cover)}" alt=""><div class="admin-comic-info"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(comic[comicCols.category] || comic.category || '')}</span></div><button data-read="${escapeHtml(comic.id)}">Abrir no leitor</button><button data-pdf="${escapeHtml(comic.id)}">Baixar PDF</button><button class="delete-comic" data-delete="${escapeHtml(comic.id)}">Excluir</button></article>`;
    }).join('') || '<p class="message">Ainda não há quadrinhos publicados.</p>';
    $('admin-library').querySelectorAll('[data-read]').forEach((button) => button.addEventListener('click', () => { window.location.href = `./#comic-${encodeURIComponent(button.dataset.read)}`; }));
    $('admin-library').querySelectorAll('[data-pdf]').forEach((button) => button.addEventListener('click', () => downloadComicPdf(button.dataset.pdf)));
    $('admin-library').querySelectorAll('[data-delete]').forEach((button) => button.addEventListener('click', () => deleteComic(button.dataset.delete)));
    status('library-status', '');
  }
  async function downloadComicPdf(id) {
    status('library-status', 'Carregando páginas para o PDF…');
    try {
      const { data, error } = await client.from(config.tables.pages).select('*').eq(pageCols.comicId, id).order(pageCols.number, { ascending: true });
      if (error) throw error;
      if (!data?.length) throw new Error('Este quadrinho não tem páginas.');
      state.pages = data.map((page) => ({
        src: page[pageCols.image],
        en: page[pageCols.english] || '',
        pt: page[pageCols.portuguese] || ''
      }));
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
