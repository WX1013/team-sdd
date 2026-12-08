import { watch, type FSWatcher } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { DomainError } from '../domain/errors.js';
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

const CSP_HEADER = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self' 'unsafe-inline'",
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

function sendHtml(res: ServerResponse, html: string): void {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': CSP_HEADER,
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(html);
}

function safeWatch(target: string, recursive: boolean, onChange: () => void): FSWatcher | null {
  try {
    const watcher = watch(target, { recursive }, () => {
      onChange();
    });
    watcher.on('error', () => {
      // Directory removed or platform watch limit; ignore safely so read-only UI stays alive.
    });
    return watcher;
  } catch {
    return null;
  }
}

export async function startUiServer(options: StartUiServerOptions): Promise<UiServerHandle> {
  const host = options.host ?? '127.0.0.1';
  const requestedPort = options.port ?? 4173;
  const root = options.root;

  const sseClients = new Set<ServerResponse>();
  const watchers = new Map<string, FSWatcher>();
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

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
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      syncWatchers();
      broadcastUpdate(reason);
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
      if (watchers.has(target.path)) continue;
      const w = safeWatch(target.path, target.recursive, () => scheduleUpdate('fs-change'));
      if (w) watchers.set(target.path, w);
    }
  };

  syncWatchers();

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

    const reqUrl = new URL(req.url ?? '/', `http://${host}`);
    const pathname = reqUrl.pathname;

    try {
      if (pathname === '/' || pathname === '/index.html') {
        sendHtml(res, renderUiHtml());
        return;
      }

      if (pathname === '/api/snapshot') {
        const snapshot = await buildWorkspaceSnapshot(root);
        sendJson(res, 200, snapshot);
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
        req.on('close', () => {
          sseClients.delete(res);
        });
        return;
      }

      const mdMatch = pathname.match(/^\/api\/deliveries\/([^/]+)\/markdown$/);
      if (mdMatch) {
        const deliveryId = decodeURIComponent(mdMatch[1]!);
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
      if (error instanceof DomainError) {
        sendJson(res, 400, { code: error.code, error: error.message });
        return;
      }
      if (error instanceof Error && error.message.startsWith('Invalid Delivery ID')) {
        sendJson(res, 400, { code: 'INVALID_DELIVERY_ID', error: error.message });
        return;
      }
      sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
    }
  };

  const server = createServer((req, res) => {
    void handleRequest(req, res);
  });

  await new Promise<void>((resolveListen, rejectListen) => {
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
    server.listen(requestedPort, host);
  });

  const addr = server.address() as AddressInfo;
  const actualPort = addr.port;
  const url = `http://${host}:${actualPort}`;

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    clearInterval(heartbeatTimer);
    for (const watcher of watchers.values()) {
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
    notifyChange: (reason = 'manual') => broadcastUpdate(reason),
    close,
  };
}
