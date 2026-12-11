import { jsonResponse, optionsResponse, ProxyError, proxyImage } from '../_lib/proxy-utils.js';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_REQUEST_BYTES = 15 * 1024 * 1024;
const GEMINI_MODELS = ['gemini-flash-latest', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'];

function bytesToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function parseBalloons(responseText) {
  let value;
  try { value = JSON.parse(responseText); }
  catch { throw new ProxyError('A IA retornou conteúdo fora do formato JSON esperado.', 502); }
  if (!Array.isArray(value)) throw new ProxyError('A IA não retornou um array de balões.', 502);

  return value.map((item, index) => {
    if (!item || !Array.isArray(item.box_2d) || item.box_2d.length !== 4) {
      throw new ProxyError(`Coordenadas inválidas no balão ${index + 1}.`, 502);
    }
    const box = item.box_2d.map(Number);
    if (box.some((coordinate) => !Number.isFinite(coordinate))) {
      throw new ProxyError(`Coordenadas inválidas no balão ${index + 1}.`, 502);
    }
    const [ymin, xmin, ymax, xmax] = box.map((coordinate) => Math.max(0, Math.min(1000, coordinate)));
    if (ymax <= ymin || xmax <= xmin) throw new ProxyError(`A área do balão ${index + 1} é inválida.`, 502);
    return {
      box_2d: [ymin, xmin, ymax, xmax],
      original: String(item.original || ''),
      translated: String(item.translated || '')
    };
  });
}

export async function onRequestPost({ request, env }) {
  const contentLength = Number(request.headers.get('Content-Length') || 0);
  if (contentLength > MAX_REQUEST_BYTES) return jsonResponse({ error: 'A requisição excede o limite permitido.' }, 413);

  let body;
  try { body = await request.json(); }
  catch { return jsonResponse({ error: 'Envie um corpo JSON válido.' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ error: 'O corpo deve ser um objeto JSON.' }, 400);
  }

  const imageData = typeof body.imageData === 'string' ? body.imageData.trim() : '';
  const imageUrl = typeof body.imageUrl === 'string' ? body.imageUrl.trim() : '';
  const imageInput = imageData || imageUrl;
  const bodyApiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
  const headerApiKey = request.headers.get('x-gemini-api-key')?.trim() || '';
  const defaultApiKey = typeof env?.GEMINI_API_KEY === 'string' ? env.GEMINI_API_KEY.trim() : '';
  const apiKey = bodyApiKey || headerApiKey || defaultApiKey;
  const glossary = typeof body.glossary === 'string' ? body.glossary.trim().slice(0, 6000) : '';
  if (!imageInput) return jsonResponse({ error: 'Informe imageData (Base64) ou imageUrl.' }, 400);
  if (!apiKey) return jsonResponse({ error: 'Configure GEMINI_API_KEY no Cloudflare Pages ou envie uma chave personalizada.' }, 503);
  if (imageInput.length > 14 * 1024 * 1024) return jsonResponse({ error: 'A imagem excede o limite de envio.' }, 413);

  let imageBytes;
  let geminiRequestBody = '';
  try {
    let mimeType;
    const dataUrlMatch = imageInput.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/i);
    if (imageData && !dataUrlMatch) throw new ProxyError('A imagem Base64 enviada é inválida.', 400);
    if (dataUrlMatch) {
      mimeType = dataUrlMatch[1].toLowerCase();
      let binary;
      try { binary = atob(dataUrlMatch[2]); }
      catch { throw new ProxyError('A imagem em Base64 é inválida.', 400); }
      if (binary.length > MAX_IMAGE_BYTES) throw new ProxyError('A imagem excede o limite de 10 MB para análise.', 413);
      imageBytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    } else {
      if (imageInput.startsWith('data:') || imageInput.startsWith('blob:')) {
        throw new ProxyError('URL de imagem local inválida.', 400);
      }
      const imageResponse = await proxyImage(imageInput);
      mimeType = (imageResponse.headers.get('Content-Type') || '').split(';')[0].toLowerCase();
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(mimeType)) {
        throw new ProxyError('Formato de imagem não suportado para análise.', 415);
      }
      imageBytes = new Uint8Array(await imageResponse.arrayBuffer());
    }
    if (imageBytes.length > MAX_IMAGE_BYTES) throw new ProxyError('A imagem excede o limite de 10 MB para análise.', 413);

    const prompt = [
      'Analise a página inteira deste quadrinho e detecte ABSOLUTAMENTE TODOS os balões de fala, balões de pensamento e caixas de narração, sem pular nenhum, inclusive os pequenos ou parcialmente preenchidos.',
      'Leia fielmente cada texto original em inglês e traduza para pt-BR natural, coloquial e adequado ao tom de quadrinhos.',
      'Retorne ESTRITAMENTE um array JSON, sem markdown ou texto adicional.',
      'Cada objeto deve ter exatamente os campos "box_2d", "original" e "translated".',
      '"box_2d" deve ser [ymin, xmin, ymax, xmax] em coordenadas normalizadas de 0 a 1000, relativas à imagem inteira.',
      'Ajuste cada caixa bem rente ao texto dentro do respectivo balão/caixa de narração; não inclua área desnecessária nem invada o desenho ou painéis vizinhos.',
      'Preserve a ordem natural de leitura: de cima para baixo e, quando estiverem na mesma altura, da esquerda para a direita.',
      glossary ? `Glossário fixo da série; aplique as equivalências e preserve nomes próprios exatamente como indicado:\n${glossary}` : '',
      'Não invente texto. Se não houver balões nem caixas de texto, retorne [].'
    ].filter(Boolean).join(' ');
    geminiRequestBody = JSON.stringify({
        contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mimeType, data: bytesToBase64(imageBytes) } }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: {
                box_2d: { type: 'ARRAY', items: { type: 'NUMBER' } },
                original: { type: 'STRING' },
                translated: { type: 'STRING' }
              },
              required: ['box_2d', 'original', 'translated']
            }
          }
        }
      });
    let geminiResponse;
    for (let modelIndex = 0; modelIndex < GEMINI_MODELS.length; modelIndex++) {
      const model = GEMINI_MODELS[modelIndex];
      geminiResponse = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-goog-api-key': apiKey
        },
        body: geminiRequestBody,
        signal: AbortSignal.timeout(35000)
      });
      if (geminiResponse.ok || ![429, 503].includes(geminiResponse.status) || modelIndex === GEMINI_MODELS.length - 1) break;
      await geminiResponse.body?.cancel();
    }
    geminiRequestBody = '';

    if (!geminiResponse.ok) {
      const errorText = await geminiResponse.text();
      let errorDetails;
      try { errorDetails = JSON.parse(errorText); }
      catch { errorDetails = null; }
      const message = errorDetails?.error?.message || errorText.trim() || `Gemini respondeu HTTP ${geminiResponse.status}.`;
      return jsonResponse({ error: message, status: geminiResponse.status }, geminiResponse.status);
    }
    imageBytes.fill(0);
    imageBytes = null;
    const result = await geminiResponse.json();
    const text = result.candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('').trim();
    if (!text) throw new ProxyError('Gemini não retornou conteúdo para esta imagem.', 502);
    return jsonResponse({ balloons: parseBalloons(text) });
  } catch (error) {
    const status = error instanceof ProxyError ? error.status : 502;
    return jsonResponse({ error: error.message || 'Falha ao traduzir os balões.' }, status);
  } finally {
    imageBytes?.fill(0);
    geminiRequestBody = '';
  }
}

export async function onRequestOptions() {
  return optionsResponse();
}
