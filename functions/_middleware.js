const SUPABASE_URL = 'https://ptdghdduyuyswxgadfqa.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InB0ZGdoZGR1eXV5c3d4Z2FkZnFhIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTMyOTY3NjYsImV4cCI6MjEwODg3Mjc2Nn0.o8mUgeFluoFIGTOEx37DvCmLYPLm2Er9d7g7lbP-UFo';
const BOT_USER_AGENT = /WhatsApp|TelegramBot|Twitterbot|facebookexternalhit|Discordbot/i;

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[character]));
}

async function supabaseRows(table, filters, columns, env, orderBy = '') {
  const baseUrl = env?.SUPABASE_URL || SUPABASE_URL;
  const key = env?.SUPABASE_ANON_KEY || SUPABASE_ANON_KEY;
  const url = new URL(`/rest/v1/${table}`, baseUrl);
  url.searchParams.set('select', columns);
  url.searchParams.set('limit', '1');
  if (orderBy) url.searchParams.set('order', orderBy);
  for (const [column, value] of Object.entries(filters)) {
    url.searchParams.set(column, `eq.${JSON.stringify(value)}`);
  }
  const response = await fetch(url, {
    headers: { apikey: key, Authorization: `Bearer ${key}` }
  });
  if (!response.ok) throw new Error(`Supabase respondeu HTTP ${response.status}.`);
  return response.json();
}

async function shareMetadata(url, env) {
  const comicId = url.searchParams.get('comic');
  const seriesId = url.searchParams.get('serie');
  if (comicId) {
    const [comic] = await supabaseRows('qia_quadrinhos', { id: comicId }, 'titulo,sinopse,categoria,capa_url', env);
    if (!comic) return null;
    let cover = comic.capa_url;
    if (!cover) {
      const [page] = await supabaseRows('qia_paginas', { quadrinho_id: comicId }, 'imagem_url', env, 'numero.asc');
      cover = page?.imagem_url || '';
    }
    return { title: comic.titulo || 'Quadrinho', description: comic.sinopse || comic.categoria || '', cover };
  }

  if (seriesId) {
    let [series] = await supabaseRows('qia_series', { id: seriesId }, 'id,nome,sinopse,categoria,capa_url', env);
    if (!series) [series] = await supabaseRows('qia_series', { nome: seriesId }, 'id,nome,sinopse,categoria,capa_url', env);
    if (!series) return null;
    let cover = series.capa_url;
    if (!cover) {
      const [comic] = await supabaseRows('qia_quadrinhos', { serie_id: series.id }, 'id,capa_url', env, 'ordem_episodio.asc');
      cover = comic?.capa_url || '';
      if (!cover && comic?.id) {
        const [page] = await supabaseRows('qia_paginas', { quadrinho_id: comic.id }, 'imagem_url', env, 'numero.asc');
        cover = page?.imagem_url || '';
      }
    }
    return { title: series.nome || 'Série', description: series.sinopse || series.categoria || '', cover };
  }
  return null;
}

function socialResponse(request, metadata) {
  const title = escapeHtml(metadata.title);
  const description = escapeHtml(String(metadata.description || '').slice(0, 500));
  let coverUrl = '';
  if (metadata.cover) {
    try {
      const parsedCover = new URL(metadata.cover, request.url);
      if (['http:', 'https:'].includes(parsedCover.protocol)) coverUrl = parsedCover.href;
    } catch { /* Leave invalid cover metadata empty. */ }
  }
  const cover = escapeHtml(coverUrl);
  const canonicalUrl = escapeHtml(request.url);
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} — Quadrinhos IA</title><meta name="description" content="${description}"><meta property="og:type" content="article"><meta property="og:title" content="${title}"><meta property="og:description" content="${description}"><meta property="og:image" content="${cover}"><meta property="og:url" content="${canonicalUrl}"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${title}"><meta name="twitter:description" content="${description}"><meta name="twitter:image" content="${cover}"></head><body><h1>${title}</h1><p>${description}</p></body></html>`;
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const isShareLink = url.searchParams.has('serie') || url.searchParams.has('comic');
  if (!isShareLink || !BOT_USER_AGENT.test(request.headers.get('User-Agent') || '')) {
    return context.next();
  }

  try {
    const metadata = await shareMetadata(url, env);
    if (metadata) return socialResponse(request, metadata);
  } catch (error) {
    console.error('Falha ao carregar metadados para prévia social:', error);
  }
  return context.next();
}
