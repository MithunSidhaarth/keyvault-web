// Fronts the keyvault Axum server, which binds 127.0.0.1 on a random port and
// rejects any request whose Host/Origin is not that loopback address. This
// proxy listens on the platform's public port, starts the server, and rewrites
// Host and Origin to the loopback values it expects. The Rust code is unmodified.
//
// Optional gate: set GATE_TOKEN and every request needs that shared secret
// (HTTP basic auth, user "keyvault", password = the token). Unset, the site is open.
// Optional banner: set BANNER=1 to inject a hosted-demo notice above the page.
import http from 'node:http';
import { spawn } from 'node:child_process';

const PUBLIC_PORT = Number(process.env.PORT || 8080);
const MAX_BODY_MB = Number(process.env.MAX_BODY_MB || 25);
const GATE_TOKEN = process.env.GATE_TOKEN || '';
const BANNER = process.env.BANNER === '1';
const BIN = process.env.KEYVAULT_BIN || './keyvault';

const GATE_HEADER = GATE_TOKEN ? `Basic ${Buffer.from(`keyvault:${GATE_TOKEN}`).toString('base64')}` : '';

const BANNER_HTML = `<div class="kv-hosted-banner" role="note"><p><strong>Hosted demo.</strong> Files are uploaded to this server and processed here, not on your own machine. They are deleted when the request finishes. Use sample files only.</p></div>`;

const BANNER_CSS = `.kv-hosted-banner{background:#2a1f0c;color:#ffe6bd;border-bottom:1px solid #6b5320;padding:.7rem 1rem;font:600 .82rem/1.5 'Avenir Next',Avenir,'Segoe UI',system-ui,sans-serif;text-align:center;letter-spacing:.005em}
.kv-hosted-banner p{margin:0 auto;max-width:56rem}
.kv-hosted-banner strong{color:#fff3d6;font-weight:800}
@media (max-width:35rem){.kv-hosted-banner{padding:.6rem .75rem;font-size:.76rem;text-align:left}}
`;

let appPort = Number(process.env.APP_PORT || 0);

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(BIN, ['web'], { stdio: ['ignore', 'pipe', 'inherit'] });
    child.on('error', reject);
    let buffered = '';
    const timer = setTimeout(() => reject(new Error('server did not print its address')), 20000);
    child.stdout.on('data', (chunk) => {
      buffered += chunk.toString();
      process.stdout.write(chunk);
      const match = buffered.match(/127\.0\.0\.1:(\d+)/);
      if (match && !appPort) {
        appPort = Number(match[1]);
        clearTimeout(timer);
        resolve(child);
      }
    });
    for (const signal of ['SIGTERM', 'SIGINT']) {
      process.on(signal, () => {
        child.kill('SIGTERM');
        process.exit(0);
      });
    }
  });
}

function injectBanner(html) {
  const linked = html.includes('</head>')
    ? html.replace('</head>', '<link rel="stylesheet" href="/banner.css"></head>')
    : html;
  return linked.replace(/<body([^>]*)>/i, (match, attributes) => `<body${attributes}>${BANNER_HTML}`);
}

function proxy(request, response) {
  const headers = { ...request.headers };
  const publicHost = headers.host;
  headers.host = `127.0.0.1:${appPort}`;
  // Only the deployment's own origin is mapped to the loopback origin the server
  // expects. A foreign Origin is passed through untouched so the server's own
  // cross-origin check still rejects it.
  if (headers.origin !== undefined) {
    let originHost = null;
    try {
      originHost = new URL(headers.origin).host;
    } catch {}
    headers.origin = originHost === publicHost ? `http://127.0.0.1:${appPort}` : headers.origin;
  }
  for (const name of [
    'authorization',
    'x-forwarded-for',
    'x-forwarded-proto',
    'x-forwarded-host',
    'cf-connecting-ip',
    'cf-ray',
    'cf-visitor',
    'cf-ipcountry',
    'cdn-loop',
  ]) {
    delete headers[name];
  }

  const upstream = http.request(
    { host: '127.0.0.1', port: appPort, method: request.method, path: request.url, headers },
    (reply) => {
      const type = String(reply.headers['content-type'] || '');
      if (BANNER && type.includes('text/html') && !reply.headers['content-encoding']) {
        const chunks = [];
        reply.on('data', (chunk) => chunks.push(chunk));
        reply.on('end', () => {
          const body = Buffer.from(injectBanner(Buffer.concat(chunks).toString('utf8')), 'utf8');
          const out = { ...reply.headers };
          delete out['transfer-encoding'];
          out['content-length'] = String(body.length);
          response.writeHead(reply.statusCode || 200, out);
          response.end(body);
        });
        reply.on('error', () => {
          if (!response.headersSent) response.writeHead(502, { 'content-type': 'text/plain' });
          response.end();
        });
        return;
      }
      response.writeHead(reply.statusCode || 502, reply.headers);
      reply.pipe(response);
    },
  );
  upstream.on('error', () => {
    if (!response.headersSent) response.writeHead(502, { 'content-type': 'text/plain' });
    response.end('keyvault server unavailable\n');
  });
  request.pipe(upstream);
}

const server = http.createServer((request, response) => {
  if (GATE_HEADER && request.headers.authorization !== GATE_HEADER) {
    response.writeHead(401, {
      'www-authenticate': 'Basic realm="keyvault", charset="UTF-8"',
      'content-type': 'text/plain',
      'cache-control': 'no-store',
    });
    response.end('This keyvault deployment is password protected.\n');
    return;
  }

  if (BANNER && request.url === '/banner.css') {
    response.writeHead(200, {
      'content-type': 'text/css; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': String(Buffer.byteLength(BANNER_CSS)),
    });
    response.end(BANNER_CSS);
    return;
  }

  const declared = Number(request.headers['content-length'] || 0);
  if (declared > MAX_BODY_MB * 1024 * 1024) {
    response.writeHead(413, { 'content-type': 'text/plain', connection: 'close' });
    response.end(`Files larger than ${MAX_BODY_MB} MB are rejected by this deployment.\n`);
    return;
  }
  let received = 0;
  request.on('data', (chunk) => {
    received += chunk.length;
    if (received > MAX_BODY_MB * 1024 * 1024) {
      request.destroy();
      if (!response.headersSent) response.writeHead(413, { 'content-type': 'text/plain' });
      response.end();
    }
  });
  proxy(request, response);
});

server.requestTimeout = 0;
server.headersTimeout = 60000;

if (!appPort) await startServer();
server.listen(PUBLIC_PORT, '0.0.0.0', () => {
  console.log(
    `proxy listening on 0.0.0.0:${PUBLIC_PORT} -> http://127.0.0.1:${appPort}` +
      ` (body limit ${MAX_BODY_MB} MB, gate ${GATE_TOKEN ? 'on' : 'off'}, banner ${BANNER ? 'on' : 'off'})`,
  );
});
