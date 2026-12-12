const MAX_HTML_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_REDIRECTS = 4;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Gemini-Api-Key'
};

export class ProxyError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json; charset=utf-8'
    }
  });
}

export function optionsResponse() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

function isPublicIPv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b, c] = parts;
  return !(a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19 || b === 51)) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224);
}

function ipv6ToBigInt(address) {
  let value = address.toLowerCase();
  if (value.includes('.')) {
    const lastColon = value.lastIndexOf(':');
    const ipv4 = value.slice(lastColon + 1);
    if (!isPublicIPv4(ipv4) && !/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ipv4)) return null;
    const octets = ipv4.split('.').map(Number);
    if (octets.length !== 4 || octets.some((part) => part < 0 || part > 255)) return null;
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    value = `${value.slice(0, lastColon)}:${high}:${low}`;
  }

  const halves = value.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fillCount = 8 - left.length - right.length;
  if ((halves.length === 1 && fillCount !== 0) || (halves.length === 2 && fillCount < 1)) return null;
  const groups = [...left, ...Array(fillCount).fill('0'), ...right];
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  return groups.reduce((result, group) => (result << 16n) | BigInt(`0x${group}`), 0n);
}

function isPublicIPv6(address) {
  const value = ipv6ToBigInt(address);
  if (value === null) return false;

  const mappedIPv4Prefix = value >> 32n;
  if (mappedIPv4Prefix === 0xffffn) {
    const last = Number(value & 0xffffffffn);
    return isPublicIPv4(`${last >>> 24}.${(last >>> 16) & 255}.${(last >>> 8) & 255}.${last & 255}`);
  }

  const firstGroup = Number((value >> 112n) & 0xffffn);
  const secondGroup = Number((value >> 96n) & 0xffffn);
  const inGlobalUnicast = (value >> 125n) === 1n;
  if (!inGlobalUnicast || firstGroup === 0x2002) return false;
  if (firstGroup === 0x2001 && [0, 2, 0x10, 0x20, 0xdb8].includes(secondGroup)) return false;
  return true;
}

function validateTarget(input) {
  let target;
  try { target = new URL(input); }
  catch { throw new ProxyError('URL inválida.'); }

  if (!['http:', 'https:'].includes(target.protocol)) throw new ProxyError('Apenas URLs HTTP e HTTPS são aceitas.');
  if (target.username || target.password) throw new ProxyError('URLs com credenciais embutidas não são permitidas.');
  if ((target.port && target.port !== '80' && target.port !== '443') ||
      (target.protocol === 'https:' && target.port === '80') ||
      (target.protocol === 'http:' && target.port === '443')) {
    throw new ProxyError('Porta de destino não permitida.');
  }

  const hostname = target.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) {
    throw new ProxyError('Destino local não permitido.');
  }
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(hostname) && !isPublicIPv4(hostname)) {
    throw new ProxyError('Endereço de rede privada não permitido.');
  }
  if (hostname.includes(':') && !isPublicIPv6(hostname)) {
    throw new ProxyError('Endereço IPv6 privado ou reservado não permitido.');
  }
  return target;
}

async function fetchHtml(input) {
  const accept = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8';
  try { return await fetchRemote(input, accept); }
  catch (error) {
    if (error.status !== 403) throw error;
    const url = validateTarget(input);
    if (url.hostname.includes(':') || /^[0-9.]+$/.test(url.hostname)) throw error;
    url.hostname = url.hostname.startsWith('www.') ? url.hostname.slice(4) : 'www.' + url.hostname;
    try { return await fetchRemote(url.href, accept); }
    catch (retryError) { throw retryError.status === 502 ? error : retryError; }
  }
}

async function fetchRemote(input, accept, referer, fetchOptions = {}) {
  let target = validateTarget(input);
  let validReferer = referer;
  if (validReferer) {
    try {
      const parsedReferer = new URL(validReferer);
      if (!['http:', 'https:'].includes(parsedReferer.protocol)) validReferer = undefined;
      else validReferer = parsedReferer.href;
    } catch { validReferer = undefined; }
  }

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    let response;
    try {
      // Follow redirects manually so each destination is checked before fetching it.
      response = await fetch(target.href, {
        headers: {
          Accept: accept,
          'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
          'User-Agent': USER_AGENT,
          Referer: validReferer || `${target.origin}/`
        },
        redirect: 'manual',
        ...fetchOptions
      });
    } catch (error) {
      throw new ProxyError(`Falha ao buscar o endereço remoto: ${error.message}`, 502);
    }

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('Location');
      if (!location) throw new ProxyError('Redirecionamento sem destino.', 502);
      if (redirects === MAX_REDIRECTS) {
        await response.body?.cancel();
        throw new ProxyError('Limite de redirecionamentos excedido.', 502);
      }
      try { target = validateTarget(new URL(location, target).href); }
      catch (error) {
        await response.body?.cancel();
        if (error instanceof ProxyError) throw error;
        throw new ProxyError('Destino de redirecionamento inválido.', 502);
      }
      await response.body?.cancel();
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 403 && accept.startsWith('text/html')) throw new ProxyError('A origem bloqueou a varredura (HTTP 403). Use o campo “Adicionar URLs de imagens (uma por linha)”.', 403);
      throw new ProxyError(`O servidor de origem respondeu HTTP ${response.status}.`, 502);
    }
    return { response, url: target };
  }
  throw new ProxyError('Limite de redirecionamentos excedido.', 502);
}

async function readLimitedText(response, maximumBytes) {
  const declaredLength = Number(response.headers.get('Content-Length') || 0);
  if (declaredLength > maximumBytes) {
    await response.body?.cancel();
    throw new ProxyError('A página remota excede o limite permitido.', 413);
  }

  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > maximumBytes) {
      await reader.cancel();
      throw new ProxyError('A página remota excede o limite permitido.', 413);
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function decodeHtml(value) {
  return value
    .replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&nbsp;/gi, ' ')
    .replace(/&#x([0-9a-f]+);|&#(\d+);/gi, (_all, hex, decimal) => {
      const codePoint = parseInt(hex || decimal, hex ? 16 : 10);
      return codePoint > 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : '';
    });
}

function attribute(tag, name) {
  const match = tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return match ? decodeHtml(match[1] ?? match[2] ?? match[3] ?? '') : '';
}

function largestSrcset(value) {
  const candidates = value.split(',').map((item, index) => {
    const [source, descriptor] = item.trim().split(/\s+/);
    const numericDescriptor = descriptor ? Number.parseFloat(descriptor) : NaN;
    return source ? { source, size: Number.isFinite(numericDescriptor) ? numericDescriptor : -1, index } : null;
  }).filter(Boolean);
  candidates.sort((a, b) => a.size - b.size || a.index - b.index);
  return candidates[candidates.length - 1]?.source || '';
}

function parsePage(html, baseUrl) {
  const titleTag = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
  const metaTags = html.match(/<meta\b[^>]*>/gi) || [];
  const openGraph = metaTags.find((tag) => attribute(tag, 'property').toLowerCase() === 'og:title');
  const title = (openGraph && attribute(openGraph, 'content')) || titleTag?.[1] || '';
  const normalizedTitle = title
    .replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const images = [];
  const pageUrls = [];
  const addImage = (source) => {
    if (!source || /^(?:data:|blob:|javascript:)/i.test(source)) return;
    try {
      const absolute = new URL(source.trim(), baseUrl);
      if (!['http:', 'https:'].includes(absolute.protocol)) return;
      if (!images.includes(absolute.href)) images.push(absolute.href);
    } catch { /* Ignore malformed image URLs. */ }
  };

  const addPageUrl = (source) => {
    if (!source || source.trim().startsWith('#')) return;
    try {
      const absolute = new URL(source.trim(), baseUrl);
      const base = new URL(baseUrl);
      absolute.hash = '';
      base.hash = '';
      if (['http:', 'https:'].includes(absolute.protocol) && absolute.href !== base.href && !pageUrls.includes(absolute.href)) {
        pageUrls.push(absolute.href);
      }
    } catch { /* Ignore malformed page URLs. */ }
  };
  const imageExtension = (source) => /\.(?:avif|bmp|gif|jpe?g|png|svg|webp)(?:$|[?#])/i.test(source);
  const isThumbnail = (source) => /(?:\/(?:th|thumb|thumbnail|small)(?:\/|[-_.])|(?:^|[_-])thumb(?:[-_.]|$)|(?:^|[_-])small(?:[-_.]|$))/i.test(source);

  const tokens = html.match(/<\/?a\b[^>]*>|<(?:img|source)\b[^>]*>/gi) || [];
  const anchorStack = [];
  for (const tag of tokens) {
    if (/^<\/a\b/i.test(tag)) {
      anchorStack.pop();
      continue;
    }
    if (/^<a\b/i.test(tag)) {
      anchorStack.push(attribute(tag, 'href'));
      continue;
    }
    const sources = ['data-src', 'data-original', 'data-lazy-src', 'data-original-src', 'data-url', 'src', 'data-srcset', 'srcset']
      .map((name) => ({ name, value: attribute(tag, name) })).filter((item) => item.value);
    if (!sources.length) continue;
    const href = anchorStack.length ? anchorStack[anchorStack.length - 1] : '';
    if (href && imageExtension(href)) {
      addImage(href);
      continue;
    }
    if (href) {
      addPageUrl(href);
      continue;
    }
    const lazySource = sources.find((item) => ['data-src', 'data-original', 'data-lazy-src', 'data-original-src', 'data-url'].includes(item.name));
    if (lazySource) {
      addImage(lazySource.value);
      continue;
    }
    const largestSource = sources.find((item) => item.name.includes('srcset'));
    if (largestSource) {
      addImage(largestSrcset(largestSource.value));
      continue;
    }
    const bestSource = sources.find((item) => !isThumbnail(item.value)) || sources[0];
    addImage(bestSource.value);
  }
  return { title: decodeHtml(normalizedTitle), images, pageUrls };
}

function extractSeriesChapters(html, baseUrl) {
  const base = new URL(baseUrl);
  base.hash = '';
  const anchors = html.match(/<a\b[^>]*>[\s\S]*?<\/a\s*>/gi) || [];
  const chapters = [];
  const seen = new Set();
  for (const anchor of anchors) {
    const openingTag = anchor.match(/^<a\b[^>]*>/i)?.[0];
    if (!openingTag) continue;
    const href = attribute(openingTag, 'href');
    const imageTag = (anchor.match(/<(?:img|source)\b[^>]*>/i) || [])[0];
    if (!href || !imageTag) continue;

    let chapterUrl;
    try { chapterUrl = new URL(href, base.href); }
    catch { continue; }
    chapterUrl.hash = '';
    if (chapterUrl.protocol !== 'http:' && chapterUrl.protocol !== 'https:') continue;
    if (chapterUrl.origin !== base.origin || chapterUrl.href === base.href ||
        /\.(?:avif|bmp|gif|jpe?g|png|svg|webp)(?:$|[?#])/i.test(chapterUrl.href) || seen.has(chapterUrl.href)) continue;

    const imageAttributes = ['data-src', 'data-original', 'data-lazy-src', 'data-original-src', 'data-url', 'src', 'data-srcset', 'srcset'];
    let coverSource = '';
    for (const name of imageAttributes) {
      const value = attribute(imageTag, name);
      if (!value) continue;
      coverSource = name.includes('srcset') ? largestSrcset(value) : value;
      if (coverSource) break;
    }
    if (!coverSource) continue;

    let coverUrl;
    try { coverUrl = new URL(coverSource.trim(), base.href); }
    catch { continue; }
    if (!['http:', 'https:'].includes(coverUrl.protocol)) continue;

    const visibleText = decodeHtml(anchor
      .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ').trim());
    const title = visibleText || attribute(openingTag, 'title') || attribute(openingTag, 'aria-label') ||
      attribute(imageTag, 'alt') || attribute(imageTag, 'title');
    if (!title || /^(?:cover|image|thumbnail|thumb|read more|ler mais)$/i.test(title)) continue;

    seen.add(chapterUrl.href);
    chapters.push({ title, url: chapterUrl.href, coverUrl: coverUrl.href });
  }
  return chapters;
}

export async function scrapePage(input, mode = 'chapter') {
  const { response, url } = await fetchHtml(input);
  const contentType = (response.headers.get('Content-Type') || '').toLowerCase();
  if (contentType && !contentType.includes('text/html') && !contentType.includes('application/xhtml+xml')) {
    await response.body?.cancel();
    throw new ProxyError('O endereço não retornou uma página HTML.', 415);
  }
  const html = await readLimitedText(response, MAX_HTML_BYTES);
  const parsed = parsePage(html, url.href);
  if (mode === 'chapter') return { ...parsed, type: 'chapter' };

  const chapters = extractSeriesChapters(html, url.href);
  return { ...parsed, type: 'series', seriesTitle: parsed.title, chapters };
}

export async function scrapeIndividualPage(input) {
  const { response, url } = await fetchHtml(input);
  const contentType = (response.headers.get('Content-Type') || '').toLowerCase();
  if (contentType && !contentType.includes('text/html') && !contentType.includes('application/xhtml+xml')) {
    await response.body?.cancel();
    throw new ProxyError('O endereço não retornou uma página HTML.', 415);
  }
  const html = await readLimitedText(response, MAX_HTML_BYTES);
  const parsed = parsePage(html, url.href);
  const metaTags = html.match(/<meta\b[^>]*>/gi) || [];
  const imageTags = html.match(/<(?:img|source)\b[^>]*>/gi) || [];
  const mainContent = html.match(/<(?:main|article)\b[^>]*>[\s\S]*?<\/(?:main|article)\s*>/gi) || [];
  const preferredContent = mainContent.length ? mainContent.join('\n') : html;
  const candidates = [];
  const addCandidate = (source, priority, width = 0, height = 0) => {
    if (!source || /^(?:data:|blob:|javascript:)/i.test(source)) return;
    try {
      const absolute = new URL(source.trim(), url.href);
      if (!['http:', 'https:'].includes(absolute.protocol)) return;
      const thumbnail = /(?:\/(?:th|thumb|thumbnail|small)(?:\/|[-_.])|(?:^|[_-])thumb(?:[-_.]|$)|(?:^|[_-])small(?:[-_.]|$))/i.test(absolute.pathname);
      const adjustedPriority = priority + (thumbnail ? -2 : 0);
      const existing = candidates.find((candidate) => candidate.url === absolute.href);
      if (existing) {
        existing.priority = Math.max(existing.priority, adjustedPriority);
        existing.area = Math.max(existing.area, width * height);
      } else {
        candidates.push({ url: absolute.href, priority: adjustedPriority, area: width * height });
      }
    } catch { /* Ignore malformed image URLs. */ }
  };

  for (const tag of metaTags) {
    const property = attribute(tag, 'property').toLowerCase();
    const name = attribute(tag, 'name').toLowerCase();
    if (property === 'og:image' || property === 'og:image:url' || name === 'twitter:image') {
      addCandidate(attribute(tag, 'content'), 4);
    }
  }
  for (const tag of imageTags) {
    const inMainContent = preferredContent.includes(tag);
    const priority = inMainContent ? 3 : 1;
    const width = Number(attribute(tag, 'width')) || 0;
    const height = Number(attribute(tag, 'height')) || 0;
    for (const name of ['data-src', 'data-original', 'data-lazy-src', 'data-original-src', 'data-url', 'src']) {
      const value = attribute(tag, name);
      if (value) {
        const lazyPriority = name === 'src' ? 0 : 0.2;
        addCandidate(value, priority + lazyPriority, width, height);
      }
    }
    for (const name of ['srcset', 'data-srcset']) {
      const value = attribute(tag, name);
      if (value) {
        const largest = largestSrcset(value);
        if (largest) addCandidate(largest, priority + 0.1, width, height);
      }
    }
  }
  candidates.sort((a, b) => b.priority - a.priority || b.area - a.area);
  return { title: parsed.title, image: candidates[0]?.url || '', images: candidates.map((candidate) => candidate.url) };
}

function hasValidImageEnd(buffer, contentType) {
  const bytes = new Uint8Array(buffer);
  const mimeType = contentType.split(';', 1)[0].trim().toLowerCase();
  const endsWith = (ending) => ending.every((byte, index) => bytes[bytes.length - ending.length + index] === byte);
  if (mimeType === 'image/jpeg' || mimeType === 'image/jpg' || mimeType === 'image/pjpeg') {
    return bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && endsWith([0xff, 0xd9]);
  }
  if (mimeType === 'image/png') {
    return bytes.length >= 20 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      endsWith([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  }
  if (mimeType === 'image/gif') {
    return bytes.length >= 14 &&
      String.fromCharCode(...bytes.slice(0, 3)) === 'GIF' && bytes[bytes.length - 1] === 0x3b;
  }
  if (mimeType === 'image/webp') {
    if (bytes.length < 12 ||
        String.fromCharCode(...bytes.slice(0, 4)) !== 'RIFF' ||
        String.fromCharCode(...bytes.slice(8, 12)) !== 'WEBP') return false;
    return new DataView(buffer).getUint32(4, true) + 8 === bytes.length;
  }
  if (mimeType === 'image/bmp') {
    return bytes.length >= 14 && bytes[0] === 0x42 && bytes[1] === 0x4d &&
      new DataView(buffer).getUint32(2, true) === bytes.length;
  }
  return bytes.length > 0;
}

export async function proxyImage(input, referer) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const { response } = await fetchRemote(input, 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8', referer, {
        cf: { cacheTtl: 0, cacheEverything: true }
      });
      const contentType = response.headers.get('Content-Type') || 'application/octet-stream';
      if (!contentType.toLowerCase().startsWith('image/')) {
        await response.body?.cancel();
        throw new ProxyError('O endereço não retornou um arquivo de imagem.', 415);
      }

      const declaredLengthHeader = response.headers.get('Content-Length');
      const declaredLength = declaredLengthHeader == null ? null : Number(declaredLengthHeader);
      if (declaredLength != null && declaredLength > MAX_IMAGE_BYTES) {
        await response.body?.cancel();
        throw new ProxyError('A imagem remota excede o limite permitido.', 413);
      }

      let buffer;
      try { buffer = await response.arrayBuffer(); }
      catch (error) { throw new ProxyError(`Download incompleto da imagem: ${error.message}`, 502); }
      if (buffer.byteLength > MAX_IMAGE_BYTES) {
        throw new ProxyError('A imagem remota excede o limite permitido.', 413);
      }
      if (declaredLength != null && Number.isFinite(declaredLength) && buffer.byteLength !== declaredLength) {
        throw new ProxyError(`Imagem incompleta: recebidos ${buffer.byteLength} de ${declaredLength} bytes.`, 502);
      }
      if (!hasValidImageEnd(buffer, contentType)) {
        throw new ProxyError('A imagem recebida está truncada ou incompleta.', 502);
      }

      const headers = new Headers(CORS_HEADERS);
      headers.set('Content-Type', contentType);
      headers.set('Cache-Control', 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800');
      headers.set('X-Content-Type-Options', 'nosniff');
      return new Response(buffer, { status: 200, headers });
    } catch (error) {
      lastError = error instanceof ProxyError ? error : new ProxyError(`Falha ao validar a imagem: ${error.message}`, 502);
      if (attempt === 3 || lastError.status !== 502) throw lastError;
    }
  }
  throw lastError || new ProxyError('Falha ao buscar uma imagem íntegra.', 502);
}
