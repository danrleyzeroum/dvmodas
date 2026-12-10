(() => {
  const config = window.QIA_CONFIG;
  const client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
  const state = { pages: [], comics: [], sourceUrl: '' };
  const $ = (id) => document.getElementById(id);
  const comicCols = config.columns.comic;
  const pageCols = config.columns.page;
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
    if (event.key === 'Escape') closePreview();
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
      state.sourceUrl = url;
      if (!$('comic-title').value.trim() && result.title) $('comic-title').value = result.title;
      if (result.pageUrls?.length) {
        const extracted = [];
        for (let offset = 0; offset < result.pageUrls.length; offset += 3) {
          const batch = result.pageUrls.slice(offset, offset + 3);
          status('scan-status', `Extraindo páginas individuais ${offset + 1}–${offset + batch.length} de ${result.pageUrls.length}…`);
          const results = await Promise.all(batch.map(async (pageUrl) => {
            const response = await fetch(`/api/scrape-page?url=${encodeURIComponent(pageUrl)}`);
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || `Resposta ${response.status}`);
            if (!data.image) throw new Error(`Nenhuma imagem principal em ${pageUrl}`);
            return { src: data.image, referer: pageUrl };
          }));
          extracted.push(...results);
        }
        state.pages = extracted.map(({ src, referer }) => ({ src, referer, en: '', pt: '', balloons: [], balloonMode: false }));
      } else {
        state.pages = (result.images || []).map((src) => ({ src, referer: url, en: '', pt: '', balloons: [], balloonMode: false }));
      }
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
        </div>
        <div class="page-controls">
          <button type="button" data-action="up" data-index="${index}" aria-label="Mover para cima" ${index === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" data-action="down" data-index="${index}" aria-label="Mover para baixo" ${index === state.pages.length - 1 ? 'disabled' : ''}>↓</button>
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
    $('import-pages').querySelectorAll('[data-field]').forEach((input) => input.addEventListener('input', () => {
      state.pages[Number(input.dataset.index)][input.dataset.field] = input.value;
    }));
    $('import-pages').querySelectorAll('[data-balloon-field]').forEach((input) => input.addEventListener('input', () => {
      const page = state.pages[Number(input.dataset.index)];
      const balloon = page.balloons[Number(input.dataset.balloonIndex)];
      balloon[input.dataset.balloonField] = input.value;
      page.pt = JSON.stringify(page.balloons);
    }));
    $('import-pages').querySelectorAll('[data-action]').forEach((button) => button.addEventListener('click', () => {
      const index = Number(button.dataset.index);
      if (button.dataset.action === 'remove') {
        state.pages.splice(index, 1);
      } else {
        const target = button.dataset.action === 'up' ? index - 1 : index + 1;
        [state.pages[index], state.pages[target]] = [state.pages[target], state.pages[index]];
      }
      renderPages();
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
  async function translateBalloonsWithGemini(page, apiKey) {
    const response = await fetch('/api/translate-page', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageUrl: page.src, apiKey })
    });
    let result;
    try { result = await response.json(); }
    catch { throw new Error(`Resposta inválida do Gemini (HTTP ${response.status}).`); }
    if (!response.ok) throw new Error(result.error || `Gemini respondeu HTTP ${response.status}.`);
    if (!Array.isArray(result.balloons)) throw new Error('Resposta da IA sem lista de balões.');
    return result.balloons;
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

  $('gemini-key').addEventListener('input', () => {
    try {
      if ($('gemini-key').value.trim()) localStorage.setItem(GEMINI_KEY_STORAGE, $('gemini-key').value.trim());
      else localStorage.removeItem(GEMINI_KEY_STORAGE);
    } catch (error) {
      status('publish-status', `Não foi possível salvar a chave no navegador: ${error.message}`, true);
    }
  });
  $('translate-balloons').addEventListener('click', async () => {
    const apiKey = $('gemini-key').value.trim();
    if (!state.pages.length) { status('publish-status', 'Adicione ao menos uma página antes de traduzir.', true); return; }
    $('translate-balloons').disabled = true;
    const failures = [];
    let geminiPages = 0;
    let ocrPages = 0;
    try {
      for (let index = 0; index < state.pages.length; index++) {
        const page = state.pages[index];
        let balloons;
        let engine;
        let geminiFailure = '';
        try {
          if (apiKey) {
            status('publish-status', `Traduzindo balões com Gemini — página ${index + 1} de ${state.pages.length}…`);
            try {
              balloons = await translateBalloonsWithGemini(page, apiKey);
              engine = 'Gemini';
            } catch (geminiError) {
              geminiFailure = geminiError.message;
              status('publish-status', `Gemini falhou na página ${index + 1} (${geminiError.message}); iniciando OCR gratuito…`);
              balloons = await translateBalloonsWithOcr(page, index + 1, state.pages.length);
              engine = 'OCR gratuito';
            }
          } else {
            status('publish-status', `Sem chave Gemini: iniciando OCR gratuito na página ${index + 1} de ${state.pages.length}…`);
            balloons = await translateBalloonsWithOcr(page, index + 1, state.pages.length);
            engine = 'OCR gratuito';
          }
          page.balloons = balloons;
          page.balloonMode = true;
          page.pt = JSON.stringify(balloons);
          if (engine === 'Gemini') geminiPages++;
          else ocrPages++;
        } catch (error) {
          const detail = geminiFailure ? `Gemini: ${geminiFailure}; OCR: ${error.message}` : error.message;
          failures.push(`Página ${index + 1}: ${detail}`);
        }
      }
      renderPages();
      const engines = [geminiPages && `${geminiPages} com Gemini`, ocrPages && `${ocrPages} com OCR gratuito`].filter(Boolean).join(', ');
      status('publish-status', `${engines ? `Concluído: ${engines}. ` : ''}${failures.length ? `Falhas: ${failures.join(' | ')}` : 'Revise e edite os textos antes de publicar.'}`, failures.length > 0);
      if (ocrPages && apiKey) toast(`Gemini falhou — ${ocrPages} página(s) traduzida(s) com OCR gratuito.`);
      else if (ocrPages) toast(`Traduzido com OCR gratuito em ${ocrPages} página(s).`);
      else if (geminiPages) toast(`Traduzido com Gemini em ${geminiPages} página(s).`);
    } finally {
      $('translate-balloons').disabled = false;
    }
  });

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
  $('download-local').addEventListener('click', async () => {
    status('publish-status', 'Preparando seu PDF…');
    try { await buildPdf(); status('publish-status', 'PDF baixado no computador.'); }
    catch (error) { status('publish-status', `Não foi possível gerar o PDF: ${error.message}`, true); }
  });

  $('publish-comic').addEventListener('click', async () => {
    const title = $('comic-title').value.trim();
    if (!title) { status('publish-status', 'Informe o título do quadrinho.', true); return; }
    if (!state.pages.length) { status('publish-status', 'Adicione ao menos uma página.', true); return; }
    $('publish-comic').disabled = true;
    let comicId = null;
    try {
      status('publish-status', 'Salvando URLs originais e dados no Supabase…');
      const imageUrls = state.pages.map((page, index) => {
        try {
          const imageUrl = new URL(page.src);
          if (!['http:', 'https:'].includes(imageUrl.protocol)) throw new Error();
          return imageUrl.href;
        } catch { throw new Error(`A URL da página ${index + 1} não é válida.`); }
      });
      const coverInput = $('comic-cover').value.trim();
      const cover = coverInput || imageUrls[0];
      if (cover) {
        let coverUrl;
        try { coverUrl = new URL(cover); }
        catch { throw new Error('A URL da capa não é válida.'); }
        if (!['http:', 'https:'].includes(coverUrl.protocol)) throw new Error('A URL da capa deve usar HTTP ou HTTPS.');
      }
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
        [pageCols.english]: page.en.trim() || (page.balloonMode ? page.balloons.map((balloon) => balloon.original).filter(Boolean).join('\n') : null),
        [pageCols.portuguese]: page.balloonMode ? JSON.stringify(page.balloons) : page.pt.trim() || null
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
      status('publish-status', `Falha ao publicar${comicId ? ` (quadrinho ${comicId})` : ''}: ${error.message}`, true);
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
      return `<article class="admin-comic"><img loading="lazy" src="${escapeHtml(imageProxyUrl(cover))}" alt="" onerror="this.remove()"><div class="admin-comic-info"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(comic[comicCols.category] || comic.category || '')}</span></div><button data-read="${escapeHtml(comic.id)}">Abrir no leitor</button><button data-pdf="${escapeHtml(comic.id)}">Baixar PDF</button><button class="delete-comic" data-delete="${escapeHtml(comic.id)}">Excluir</button></article>`;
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
