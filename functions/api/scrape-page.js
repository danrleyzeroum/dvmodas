import { jsonResponse, optionsResponse, ProxyError, scrapeIndividualPage } from '../_lib/proxy-utils.js';

export async function onRequestGet(context) {
  const { request } = context;
  const target = new URL(request.url).searchParams.get('url');
  if (!target) return jsonResponse({ error: 'Informe o parâmetro url.' }, 400);

  try {
    return jsonResponse(await scrapeIndividualPage(target));
  } catch (error) {
    const status = error instanceof ProxyError ? error.status : 502;
    return jsonResponse({ error: error.message || 'Falha ao extrair a imagem da página.' }, status);
  }
}

export async function onRequestOptions() {
  return optionsResponse();
}
