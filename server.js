'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const dns = require('dns');
const net = require('net');

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 3000;
const MAX_HTML_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15000;
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.ico': 'image/x-icon'
};

function isPrivateIPv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b] = parts;
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0) ||
    (a === 192 && b === 0 && parts[2] === 2) ||
    (a === 198 && (b === 18 || b === 19 || b === 51)) ||
    (a === 203 && b === 0 && parts[2] === 113) || a >= 224;
}
function isPublicIp(ip) {
  const family = net.isIP(ip);
  if (family === 4) return !isPrivateIPv4(ip);
  if (family !== 6) return false;
  const normalized = ip.toLowerCase();
  if (normalized.startsWith('::ffff:')) return isPublicIp(normalized.slice(7));
  if (!/^[23]/.test(normalized) || normalized.startsWith('2001:db8:') ||
      normalized.startsWith('2001:0:') || normalized.startsWith('2001:20:') ||
      normalized.startsWith('2002:') ||
      normalized === '::' || normalized === '::1' || normalized.startsWith('fc') ||
      normalized.startsWith('fd') || normalized.startsWith('fe8') ||
      normalized.startsWith('fe9') || normalized.startsWith('fea') ||
      normalized.startsWith('feb') || normalized.startsWith('ff')) return false;
  return true;
}
async function validateRemoteUrl(input) {
  let url;
  try { url = new URL(input); } catch { throw new Error('URL inválida.'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Apenas URLs HTTP e HTTPS são aceitas.');
  if (url.username || url.password) throw new Error('URLs com credenciais embutidas não são permitidas.');
  if ((url.port && url.port !== '80' && url.port !== '443') || (url.protocol === 'https:' && url.port === '80') || (url.protocol === 'http:' && url.port === '443')) {
    throw new Error('Porta de destino não permitida.');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) throw new Error('Destino local não permitido.');
  let addresses;
  if (net.isIP(host)) {
    if (!isPublicIp(host)) throw new Error('Endereço de rede privada não permitido.');
    addresses = [{ address: host, family: net.isIP(host) }];
  } else {
    addresses = await dns.promises.lookup(host, { all: true, verbatim: true });
    if (!addresses.length || addresses.some((entry) => !isPublicIp(entry.address))) throw new Error('O domínio resolve para um endereço de rede não público.');
  }
  return { url, addresses };
}
function requestRemote(url, maxBytes, redirectsLeft = 4) {
  return new Promise((resolve, reject) => {
    validateRemoteUrl(url).then(({ url: validUrl, addresses }) => {
      const transport = validUrl.protocol === 'https:' ? require('https') : require('http');
      const request = transport.get(validUrl, {
        headers: maxBytes === MAX_HTML_BYTES ? {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
          'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
          Referer: validUrl.origin + '/'
        } : { 'User-Agent': 'QuadrinhosIA/1.0', Accept: 'text/html,image/avif,image/webp,image/apng,image/*,*/*;q=0.8' },
        timeout: REQUEST_TIMEOUT_MS,
        lookup: (_hostname, options, callback) => {
          const address = addresses[0];
          if (options && options.all) callback(null, [address]);
          else callback(null, address.address, address.family);
        }
      }, async (response) => {
        const status = response.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
          response.resume();
          if (redirectsLeft <= 0) { reject(new Error('Limite de redirecionamentos excedido.')); return; }
          try { resolve(await requestRemote(new URL(response.headers.location, validUrl).href, maxBytes, redirectsLeft - 1)); }
          catch (error) { reject(error); }
          return;
        }
        if (status < 200 || status >= 300) {
          response.resume();
          if (status === 403 && maxBytes === MAX_HTML_BYTES) {
            reject(Object.assign(new Error('A origem bloqueou a varredura (HTTP 403). Use o campo “Adicionar URLs de imagens (uma por linha)”.'), { status }));
            return;
          }
          reject(new Error(`O servidor de origem respondeu HTTP ${status}.`));
          return;
        }
        const declaredLength = Number(response.headers['content-length'] || 0);
        if (declaredLength > maxBytes) { response.destroy(); reject(new Error('O arquivo remoto excede o limite permitido.')); return; }
        const chunks = [];
        let total = 0;
        response.on('data', (chunk) => {
          total += chunk.length;
          if (total > maxBytes) { response.destroy(new Error('O arquivo remoto excede o limite permitido.')); return; }
          chunks.push(chunk);
        });
        response.on('end', () => resolve({ buffer: Buffer.concat(chunks), headers: response.headers, url: validUrl }));
        response.on('error', reject);
      });
      request.on('timeout', () => request.destroy(new Error('Tempo limite ao buscar o endereço remoto.')));
      request.on('error', reject);
    }).catch(reject);
  });
}
function sendJson(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}
function decodeHtml(value) {
  return value.replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_all, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_all, code) => String.fromCodePoint(parseInt(code, 10)));
}
function attr(tag, name) {
  const expression = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const found = tag.match(expression);
  return found ? decodeHtml(found[1] ?? found[2] ?? found[3] ?? '') : '';
}
function parsePage(html, baseUrl) {
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
  const ogTitle = html.match(/<meta\b(?=[^>]*\bproperty\s*=\s*["']og:title["'])(?=[^>]*\bcontent\s*=\s*["']([^"']*)["'])[^>]*>/i);
  let title = ogTitle?.[1] || titleMatch?.[1] || '';
  title = decodeHtml(title.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
  const images = [];
  const add = (value) => {
    if (!value || /^(?:data:|blob:|javascript:)/i.test(value)) return;
    try {
      const absolute = new URL(value.trim(), baseUrl);
      if (!['http:', 'https:'].includes(absolute.protocol)) return;
      const normalized = absolute.href;
      if (!images.includes(normalized)) images.push(normalized);
    } catch { /* Skip malformed image attributes. */ }
  };
  const tags = html.match(/<(?:img|source)\b[^>]*>/gi) || [];
  for (const tag of tags) {
    for (const key of ['src', 'data-src', 'data-lazy-src', 'data-original', 'data-url', 'srcset', 'data-srcset']) {
      const value = attr(tag, key);
      if (!value) continue;
      if (key.includes('srcset')) value.split(',').forEach((candidate) => add(candidate.trim().split(/\s+/)[0]));
      else add(value);
    }
  }
  return { title, images };
}
async function handleApi(req, res, url) {
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'Método não permitido.' });
  if (url.pathname === '/api/scrape') {
    const target = url.searchParams.get('url');
    if (!target) return sendJson(res, 400, { error: 'Informe o parâmetro url.' });
    try {
      const result = await requestRemote(target, MAX_HTML_BYTES).catch(async error => {
        if (error.status !== 403) throw error;
        const alternate = new URL(target);
        if (net.isIP(alternate.hostname) || alternate.hostname.includes(':')) throw error;
        alternate.hostname = alternate.hostname.startsWith('www.') ? alternate.hostname.slice(4) : 'www.' + alternate.hostname;
        return requestRemote(alternate.href, MAX_HTML_BYTES).catch(() => { throw error; });
      });
      const contentType = String(result.headers['content-type'] || '');
      if (contentType && !contentType.toLowerCase().includes('text/html') && !contentType.toLowerCase().includes('application/xhtml+xml')) {
        return sendJson(res, 415, { error: 'O endereço não retornou uma página HTML.' });
      }
      const parsed = parsePage(result.buffer.toString('utf8'), result.url.href);
      return sendJson(res, 200, parsed);
    } catch (error) {
      return sendJson(res, error.status || 400, { error: error.message });
    }
  }
  if (url.pathname === '/api/image-proxy') {
    const target = url.searchParams.get('url');
    if (!target) return sendJson(res, 400, { error: 'Informe o parâmetro url.' });
    try {
      const result = await requestRemote(target, MAX_IMAGE_BYTES);
      const contentType = String(result.headers['content-type'] || 'application/octet-stream').split(';')[0];
      if (!contentType.startsWith('image/')) return sendJson(res, 415, { error: 'O endereço não retornou um arquivo de imagem.' });
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': result.buffer.length,
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=3600',
        'X-Content-Type-Options': 'nosniff'
      });
      return res.end(result.buffer);
    } catch (error) {
      return sendJson(res, 400, { error: error.message });
    }
  }
  return sendJson(res, 404, { error: 'Rota não encontrada.' });
}
function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }); res.end(); return;
  }
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); }
  catch { res.writeHead(400); res.end('Bad request'); return; }
  if (pathname === '/admin') pathname = '/admin.html';
  if (pathname === '/') pathname = '/index.html';
  const filename = path.resolve(ROOT, `.${pathname}`);
  if (!filename.startsWith(ROOT + path.sep) && filename !== path.join(ROOT, 'index.html')) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  fs.stat(filename, (statError, info) => {
    if (statError || !info.isFile()) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME_TYPES[path.extname(filename).toLowerCase()] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(filename).pipe(res);
  });
}
http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) { handleApi(req, res, url); return; }
  serveStatic(req, res, url);
}).listen(PORT, process.env.HOST || '127.0.0.1', () => console.log(`Quadrinhos IA disponível em http://localhost:${PORT}`));
