import { jsonResponse, optionsResponse, ProxyError, proxyImage } from '../_lib/proxy-utils.js';

export async function onRequestGet(context) {
  const { request } = context;
  const url = new URL(request.url);
  const target = url.searchParams.get('url');
  const referer = url.searchParams.get('referer');
  if (!target) return jsonResponse({ error: 'Informe o parâmetro url.' }, 400);

  try {
    return await proxyImage(target, referer);
  } catch (error) {
    const status = error instanceof ProxyError ? error.status : 502;
    return jsonResponse({ error: error.message || 'Falha ao buscar a imagem.' }, status);
  }
}

export async function onRequestOptions() {
  return optionsResponse();
}
