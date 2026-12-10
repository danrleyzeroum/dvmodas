import { jsonResponse, optionsResponse, ProxyError, scrapePage } from '../_lib/proxy-utils.js';

export async function onRequestGet(context) {
  const { request } = context;
  const url = new URL(request.url);
  const target = url.searchParams.get('url');
  const mode = url.searchParams.get('mode') || 'chapter';
  if (!target) return jsonResponse({ error: 'Informe o parâmetro url.' }, 400);
  if (!['chapter', 'series'].includes(mode)) {
    return jsonResponse({ error: 'O modo deve ser chapter ou series.' }, 400);
  }

  try {
    const result = await scrapePage(target, mode);
    return jsonResponse(result);
  } catch (error) {
    const status = error instanceof ProxyError ? error.status : 502;
    return jsonResponse({ error: error.message || 'Falha ao buscar a página.' }, status);
  }
}

export async function onRequestOptions() {
  return optionsResponse();
}
