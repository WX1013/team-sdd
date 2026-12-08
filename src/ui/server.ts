import { randomBytes } from 'node:crypto';
import { lstatSync, watch, type FSWatcher } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { DomainError } from '../domain/errors.js';
import { uiErrorMessage } from './errors.js';
import { renderUiHtml } from './frontend-html.js';
import { buildWorkspaceSnapshot, readDeliveryMarkdownFile } from './read-model.js';

export type StartUiServerOptions = {
  root: string;
  port?: number;
  host?: string;
};

export type UiServerHandle = {
  url: string;
  host: string;
  port: number;
  server: Server;
  notifyChange(reason?: string): void;
  close(): Promise<void>;
};

const contentSecurityPolicy = (nonce: string) => [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  `script-src 'nonce-${nonce}'`,
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
].join('; ');

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function sendHtml(res: ServerResponse): void {
  const nonce = randomBytes(18).toString('base64');
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': contentSecurityPolicy(nonce),
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(renderUiHtml(nonce));
}

const snapshotMaxAgeMs = 5_000;

export async function startUiServer(options: StartUiServerOptions): Promise<UiServerHandle> {
  const host = options.host ?? '127.0.0.1';
  const requestedPort = options.port ?? 4173;
  const root = options.root;
  const authority = (name: string) => name.includes(':') ? '[' + name + ']' : name;
  let allowedHosts = new Set<string>();

  const sseClients = new Set<ServerResponse>();
  const watchers = new Map<string, { identity: string; watcher: FSWatcher }>();
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  let pendingReason = 'fs-change';
  let snapshot: Awaited<ReturnType<typeof buildWorkspaceSnapshot>> | undefined;
  let building: Promise<void> | undefined;
  let revision = 0;
  let snapshotExpiresAt = 0;

  const getSnapshot = async () => {
    while (!snapshot || Date.now() >= snapshotExpiresAt) {
      if (!building) {
        syncWatchers();
        const started = revision;
        building = buildWorkspaceSnapshot(root).then((value) => {
          if (started === revision) {
            snapshot = value;
            snapshotExpiresAt = Date.now() + snapshotMaxAgeMs;
          }
        }).finally(() => { building = undefined; });
      }
      await building;
    }
    return snapshot;
  };

  const broadcastUpdate = (reason = 'fs-change') => {
    if (closed) return;
    const payload = `event: update\ndata: ${JSON.stringify({ reason, at: new Date().toISOString() })}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  const scheduleUpdate = (reason = 'fs-change') => {
    if (closed) return;
    if (reason !== 'fs-change') pendingReason = reason;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      revision++;
      snapshot = undefined;
      syncWatchers();
      broadcastUpdate(pendingReason);
      pendingReason = 'fs-change';
    }, 180);
  };

  const syncWatchers = () => {
    if (closed) return;
    const targets: Array<{ path: string; recursive: boolean }> = [
      { path: root, recursive: false },
      { path: join(root, '.sdd'), recursive: true },
      { path: join(root, 'sdd'), recursive: false },
      { path: join(root, 'sdd', 'deliveries'), recursive: true },
    ];
    for (const target of targets) {
      const current = watchers.get(target.path);
      let identity: string | undefined;
      try {
        const info = lstatSync(target.path, { bigint: true });
        if (info.isDirectory()) identity = `${info.dev}:${info.ino}`;
      } catch {
        // The directory may be absent until the next checkout or write.
      }
      if (current && current.identity !== identity) {
        watchers.delete(target.path);
        current.watcher.close();
      }
      if (!identity || watchers.has(target.path)) continue;
      try {
        const watcher = watch(target.path, { recursive: target.recursive }, () => scheduleUpdate());
        watchers.set(target.path, { identity, watcher });
        watcher.on('close', () => {
          if (watchers.get(target.path)?.watcher === watcher) watchers.delete(target.path);
        });
        watcher.on('error', () => {
          if (watchers.get(target.path)?.watcher === watcher) watchers.delete(target.path);
          watcher.close();
        });
      } catch {
        // The next snapshot rebuild will retry unavailable watchers.
      }
    }
  };

  const heartbeatTimer = setInterval(() => {
    for (const client of sseClients) {
      try {
        client.write(': keepalive\n\n');
      } catch {
        sseClients.delete(client);
      }
    }
  }, 25_000);
  heartbeatTimer.unref();

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const requestHost = req.headers.host?.toLowerCase();
    if (!requestHost || !allowedHosts.has(requestHost)) {
      sendJson(res, 421, { code: 'UI_HOST_NOT_ALLOWED', error: 'Host not allowed.' });
      return;
    }
    if (req.headers['sec-fetch-site'] === 'cross-site' ||
        (req.headers.origin !== undefined && req.headers.origin !== 'http://' + requestHost)) {
      sendJson(res, 403, { code: 'UI_ORIGIN_NOT_ALLOWED', error: 'Origin not allowed.' });
      return;
    }
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, {
        Allow: 'GET, HEAD',
        'Content-Type': 'application/json; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(JSON.stringify({ error: 'Read-only UI server only allows GET requests.' }));
      return;
    }

    try {
      const reqUrl = new URL(req.url ?? '/', 'http://' + requestHost);
      const pathname = reqUrl.pathname;
      if (pathname === '/' || pathname === '/index.html') {
        sendHtml(res);
        return;
      }

      if (pathname === '/api/snapshot') {
        sendJson(res, 200, await getSnapshot());
        return;
      }

      if (pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Content-Type-Options': 'nosniff',
        });
        res.write(`event: connected\ndata: ${JSON.stringify({ at: new Date().toISOString() })}\n\n`);
        sseClients.add(res);
        res.on('close', () => {
          sseClients.delete(res);
        });
        return;
      }

      const mdMatch = pathname.match(/^\/api\/deliveries\/([^/]+)\/markdown$/);
      if (mdMatch) {
        const deliveryId = decodeURIComponent(mdMatch[1]!);
        decodeURIComponent(reqUrl.search);
        const relPath = reqUrl.searchParams.get('path') ?? '';
        if (!relPath) {
          sendJson(res, 400, { error: 'Missing required query parameter: path' });
          return;
        }
        const file = await readDeliveryMarkdownFile(root, deliveryId, relPath);
        sendJson(res, 200, file);
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (error: unknown) {
      if (error instanceof URIError) {
        sendJson(res, 400, { code: 'UI_INVALID_ENCODING', error: 'Invalid URL encoding.' });
        return;
      }
      if (error instanceof DomainError) {
        sendJson(res, error.code === 'ARTIFACT_TOO_LARGE' ? 413 : 400, { code: error.code, error: uiErrorMessage(error.code) });
        return;
      }
      if (error instanceof Error && error.message.startsWith('Invalid Delivery ID')) {
        sendJson(res, 400, { code: 'INVALID_DELIVERY_ID', error: uiErrorMessage('INVALID_DELIVERY_ID') });
        return;
      }
      console.error('Team SDD UI request failed:', error);
      sendJson(res, 500, { code: 'UI_INTERNAL_ERROR', error: 'Unable to process the request.' });
    }
  };

  const server = createServer((req, res) => {
    void handleRequest(req, res);
  });

  const listen = (port: number) => new Promise<void>((resolveListen, rejectListen) => {
    const onError = (err: Error) => {
      server.off('listening', onListening);
      rejectListen(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolveListen();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });

  try {
    try {
      await listen(requestedPort);
    } catch (error) {
      if (options.port !== undefined || (error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
      await listen(0);
    }
  } catch (error) {
    clearInterval(heartbeatTimer);
    throw error;
  }

  const addr = server.address() as AddressInfo;
  const actualPort = addr.port;
  const hostNames = ['127.0.0.1', 'localhost', '::1', ...(options.host ? [options.host] : [])];
  allowedHosts = new Set(hostNames.map((name) => authority(name.toLowerCase()) + ':' + actualPort));
  const urlHost = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host;
  const url = `http://${authority(urlHost)}:${actualPort}`;
  syncWatchers();

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    clearInterval(heartbeatTimer);
    for (const { watcher } of watchers.values()) {
      try {
        watcher.close();
      } catch {
        // Ignore watcher close errors during shutdown.
      }
    }
    watchers.clear();
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // Ignore already-closed clients.
      }
    }
    sseClients.clear();
    await new Promise<void>((resolveClose) => {
      server.close(() => resolveClose());
    });
  };

  return {
    url,
    host,
    port: actualPort,
    server,
    notifyChange: (reason = 'manual') => scheduleUpdate(reason),
    close,
  };
}
