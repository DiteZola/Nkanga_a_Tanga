import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';

const FIREBASE_WEB_API_KEY =
  process.env.FIREBASE_API_KEY || 'AIzaSyAn1gIqLidDNK3GsVUU30KtCGdDoin_USI';

const PORT = 3000;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB
const UPLOAD_DIR = path.resolve(process.cwd(), 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const ALLOWED_MIMES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
};

const SAFE_MEDIA_NAME_REGEX = /^media_[0-9]+_[a-f0-9]{12}\.(jpg|jpeg|png|webp|gif|pdf)$/;

// In-memory sliding-window rate limiter to mitigate upload abuse
const uploadRateMap = new Map<string, number[]>();
const UPLOAD_WINDOW_MS = 10 * 60 * 1000; // 10 min
const UPLOAD_MAX_REQUESTS = 40;

function checkUploadRateLimit(key: string): boolean {
  const now = Date.now();
  const timestamps = (uploadRateMap.get(key) || []).filter((t) => now - t < UPLOAD_WINDOW_MS);
  if (timestamps.length >= UPLOAD_MAX_REQUESTS) {
    uploadRateMap.set(key, timestamps);
    return false;
  }
  timestamps.push(now);
  uploadRateMap.set(key, timestamps);
  if (uploadRateMap.size > 2000) {
    for (const [k, list] of uploadRateMap.entries()) {
      const fresh = list.filter((t) => now - t < UPLOAD_WINDOW_MS);
      if (fresh.length === 0) uploadRateMap.delete(k);
    }
  }
  return true;
}

// General sliding-window rate limiter for /api routes against automated flooding
const apiRateMap = new Map<string, number[]>();
const API_WINDOW_MS = 5 * 60 * 1000; // 5 min
const API_MAX_REQUESTS = 150;

function checkGeneralApiRateLimit(ip: string): boolean {
  const now = Date.now();
  const timestamps = (apiRateMap.get(ip) || []).filter((t) => now - t < API_WINDOW_MS);
  if (timestamps.length >= API_MAX_REQUESTS) {
    apiRateMap.set(ip, timestamps);
    return false;
  }
  timestamps.push(now);
  apiRateMap.set(ip, timestamps);
  if (apiRateMap.size > 3000) {
    for (const [k, list] of apiRateMap.entries()) {
      const fresh = list.filter((t) => now - t < API_WINDOW_MS);
      if (fresh.length === 0) apiRateMap.delete(k);
    }
  }
  return true;
}

function isAllowedUploadOrigin(req: Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // Non-browser or same-origin stripped header (still requires Bearer token)
  try {
    const parsed = new URL(origin);
    const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
    const hostHeader = forwardedHost || String(req.headers.host || '').trim();
    if (hostHeader && parsed.host === hostHeader) return true;
    const hostname = parsed.hostname.toLowerCase();
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname.endsWith('.run.app') ||
      hostname.endsWith('.github.io')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

// Inspect file magic bytes to reject spoofed MIME uploads
function matchesMediaMagicBytes(buffer: Buffer, mimetype: string): boolean {
  if (buffer.length < 5) return false;
  if (mimetype === 'application/pdf') {
    return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  if (buffer.length < 12) return false;
  if (mimetype === 'image/jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimetype === 'image/png') {
    return (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    );
  }
  if (mimetype === 'image/gif') {
    const header = buffer.subarray(0, 6).toString('ascii');
    return header === 'GIF87a' || header === 'GIF89a';
  }
  if (mimetype === 'image/webp') {
    return (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_IMAGE_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MIMES[file.mimetype]) {
      cb(null, true);
    } else {
      cb(new Error('Formato inválido. Utilize JPG, PNG, WEBP, GIF ou PDF.'));
    }
  },
});

async function verifyFirebaseBearerToken(req: Request): Promise<{ uid: string } | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const idToken = authHeader.slice(7).trim();
  if (!idToken || idToken.length > 4096) return null;

  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(
        FIREBASE_WEB_API_KEY
      )}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      users?: Array<{ localId?: string; emailVerified?: boolean; disabled?: boolean }>;
    };
    const user = data.users?.[0];
    if (!user?.localId || !user.emailVerified || user.disabled) return null;
    return { uid: user.localId };
  } catch {
    return null;
  }
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');

  // Hardened HTTP security headers compatible with iframe preview & GitHub Pages
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (req.headers['x-forwarded-proto'] === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    const reqPath = (req.path || '').toLowerCase();
    if (
      reqPath.endsWith('/version.json') ||
      reqPath.endsWith('/sw.js') ||
      reqPath === '/' ||
      reqPath === '/docs/' ||
      reqPath.endsWith('/index.html')
    ) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
    next();
  });

  // Rate limit all /api requests and verify Origin on state-changing requests
  app.use('/api', (req, res, next) => {
    const clientIp =
      String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
      req.ip ||
      'unknown';
    if (!checkGeneralApiRateLimit(clientIp)) {
      res.status(429).json({
        error: 'Demasiados pedidos seguidos. Aguarde alguns minutos e tente novamente.',
      });
      return;
    }
    if (
      (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH' || req.method === 'DELETE') &&
      !isAllowedUploadOrigin(req)
    ) {
      res.status(403).json({
        error: 'Origem do pedido não autorizada.',
      });
      return;
    }
    next();
  });

  const saveValidatedMediaBuffer = (
    buffer: Buffer,
    mimetype: string,
    res: Response
  ) => {
    const ext = ALLOWED_MIMES[mimetype];
    if (!ext || !matchesMediaMagicBytes(buffer, mimetype)) {
      res.status(400).json({
        error: 'Assinatura do ficheiro inválida. Envie uma imagem real (JPG, PNG, WEBP, GIF) ou documento PDF válido.',
      });
      return;
    }

    const filename = `media_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.${ext}`;
    const targetPath = path.resolve(UPLOAD_DIR, filename);
    if (!targetPath.startsWith(UPLOAD_DIR + path.sep)) {
      res.status(400).json({ error: 'Caminho de ficheiro inválido.' });
      return;
    }

    fs.writeFileSync(targetPath, buffer);
    res.status(201).json({
      url: `/api/media/${filename}`,
      sizeBytes: buffer.length,
      mimeType: mimetype,
    });
  };

  // Authenticated multipart media/document upload endpoint (up to 15 MB)
  app.post('/api/media/upload', (req: Request, res: Response) => {
    if (!req.headers.authorization?.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Sessão não autenticada ou e-mail não verificado.' });
      return;
    }

    upload.fields([
      { name: 'image', maxCount: 1 },
      { name: 'file', maxCount: 1 },
    ])(req, res, (err: unknown) => {
      if (err) {
        if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
          res.status(413).json({ error: 'O ficheiro excede o limite máximo de 15 MB.' });
          return;
        }
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Falha ao processar o ficheiro.',
        });
        return;
      }

      void (async () => {
        try {
          const verified = await verifyFirebaseBearerToken(req);
          if (!verified) {
            res.status(401).json({ error: 'Sessão não autenticada ou e-mail não verificado.' });
            return;
          }

          const rateKey = `${verified.uid}:${req.ip || 'unknown'}`;
          if (!checkUploadRateLimit(rateKey)) {
            res.status(429).json({
              error: 'Limite temporário de carregamentos excedido. Aguarde alguns minutos.',
            });
            return;
          }

          const filesMap = req.files as Record<string, Express.Multer.File[]> | undefined;
          const uploadedFile = filesMap?.image?.[0] || filesMap?.file?.[0];
          if (!uploadedFile) {
            res.status(400).json({ error: 'Nenhum ficheiro enviado.' });
            return;
          }

          saveValidatedMediaBuffer(uploadedFile.buffer, uploadedFile.mimetype, res);
        } catch (asyncErr) {
          res.status(500).json({
            error:
              asyncErr instanceof Error
                ? asyncErr.message
                : 'Erro interno ao guardar o ficheiro.',
          });
        }
      })();
    });
  });

  // Fallback authenticated JSON base64 upload endpoint for proxies that interfere with multipart
  app.post(
    '/api/media/upload-base64',
    express.json({ limit: '22mb' }),
    async (req: Request, res: Response) => {
      const verified = await verifyFirebaseBearerToken(req);
      if (!verified) {
        res.status(401).json({ error: 'Sessão não autenticada ou e-mail não verificado.' });
        return;
      }

      const rateKey = `${verified.uid}:${req.ip || 'unknown'}`;
      if (!checkUploadRateLimit(rateKey)) {
        res.status(429).json({
          error: 'Limite temporário de carregamentos excedido. Aguarde alguns minutos.',
        });
        return;
      }

      const body = req.body as { dataUrl?: unknown };
      if (typeof body?.dataUrl !== 'string') {
        res.status(400).json({ error: 'Dados do ficheiro em falta.' });
        return;
      }

      const match = body.dataUrl.match(
        /^data:(image\/(?:jpeg|png|webp|gif)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/
      );
      if (!match) {
        res.status(400).json({
          error: 'Formato inválido. Utilize JPG, PNG, WEBP, GIF ou PDF.',
        });
        return;
      }

      const mimetype = match[1];
      const buffer = Buffer.from(match[2], 'base64');
      if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
        res.status(413).json({ error: 'O ficheiro excede o limite máximo de 15 MB.' });
        return;
      }

      saveValidatedMediaBuffer(buffer, mimetype, res);
    }
  );

  // Safe static media serving
  app.get('/api/media/:filename', (req: Request, res: Response) => {
    const filename = String(req.params.filename || '');
    if (!SAFE_MEDIA_NAME_REGEX.test(filename)) {
      res.status(400).json({ error: 'Nome de ficheiro inválido.' });
      return;
    }

    const filePath = path.resolve(UPLOAD_DIR, filename);
    if (!filePath.startsWith(UPLOAD_DIR + path.sep) || !fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Imagem não encontrada.' });
      return;
    }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.sendFile(filePath);
  });

  // Error handler for unexpected upload/API failures
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Erro interno do servidor.',
    });
  });

  const distDir = path.resolve(process.cwd(), 'dist');
  const docsDir = path.resolve(process.cwd(), 'docs');

  const mountDocsStaticRoutes = (staticDir: string) => {
    app.use('/docs', (req, res, next) => {
      if (!req.originalUrl.startsWith('/docs/')) {
        res.redirect(302, '/docs/');
        return;
      }
      next();
    });
    app.use(
      '/docs',
      express.static(staticDir, {
        index: 'index.html',
      })
    );
    app.get('/docs/*', (req, res) => {
      // Do not mask missing asset/module files with index.html
      if (/\.[a-zA-Z0-9]{1,8}$/.test(req.path)) {
        res.status(404).end();
        return;
      }
      res.sendFile(path.resolve(staticDir, 'index.html'));
    });
  };

  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const hasDist = fs.existsSync(distDir) && fs.existsSync(path.resolve(distDir, 'index.html'));
    const hasDocs = fs.existsSync(docsDir) && fs.existsSync(path.resolve(docsDir, 'index.html'));
    if (hasDist) {
      mountDocsStaticRoutes(distDir);
    } else if (hasDocs) {
      mountDocsStaticRoutes(docsDir);
    }
    if (!process.env.DISABLE_HMR) {
      process.env.DISABLE_HMR = 'true';
    }
    if (process.env.DISABLE_HMR === 'true') {
      const noWsViteClientShim = `
const sheetsMap = new Map();
const linkSheetsMap = new Map();
if ("document" in globalThis) {
  document.querySelectorAll("style[data-vite-dev-id]").forEach((el) => {
    sheetsMap.set(el.getAttribute("data-vite-dev-id"), el);
  });
  document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id]').forEach((el) => {
    linkSheetsMap.set(el.getAttribute("data-vite-dev-id"), el);
  });
}
let lastInsertedStyle;
function updateStyle(id, content) {
  if (linkSheetsMap.has(id)) return;
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement("style");
    style.setAttribute("type", "text/css");
    style.setAttribute("data-vite-dev-id", id);
    style.textContent = content;
    if (!lastInsertedStyle) {
      document.head.appendChild(style);
      setTimeout(() => { lastInsertedStyle = void 0; }, 0);
    } else {
      lastInsertedStyle.insertAdjacentElement("afterend", style);
    }
    lastInsertedStyle = style;
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
function removeStyle(id) {
  if (linkSheetsMap.has(id)) {
    document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id="' + CSS.escape(id) + '"]').forEach((el) => el.remove());
    linkSheetsMap.delete(id);
  }
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
function createHotContext() {
  return {
    data: {},
    accept() {},
    dispose() {},
    prune() {},
    invalidate() {},
    decline() {},
    on() {},
    off() {},
    send() {},
  };
}
function injectQuery(url, queryToInject) {
  if (url[0] !== "." && url[0] !== "/") return url;
  const pathname = url.replace(/[?#].*$/, "");
  const { search, hash } = new URL(url, "http://vite.dev");
  return pathname + "?" + queryToInject + (search ? "&" + search.slice(1) : "") + (hash || "");
}
class ErrorOverlay {}
export { ErrorOverlay, createHotContext, injectQuery, removeStyle, updateStyle };
`;
      app.get('/@vite/client', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.send(noWsViteClientShim);
      });
    }
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        forwardConsole: false,
        allowedHosts: true,
      },
      appType: 'spa',
    });
    if (!hasDist && !hasDocs) {
      app.use('/docs', (req, res, next) => {
        if (!req.originalUrl.startsWith('/docs/')) {
          res.redirect(302, '/docs/');
          return;
        }
        vite.middlewares(req, res, next);
      });
    }
    app.use(vite.middlewares);
  } else {
    const docsStaticDir =
      fs.existsSync(distDir) && fs.existsSync(path.resolve(distDir, 'index.html'))
        ? distDir
        : docsDir;
    mountDocsStaticRoutes(docsStaticDir);

    app.use(express.static(distDir));
    app.get('*', (req, res) => {
      if (/\.[a-zA-Z0-9]{1,8}$/.test(req.path)) {
        res.status(404).end();
        return;
      }
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Família Ne Nkanga server listening on port ${PORT}`);
  });
}

void startServer();
