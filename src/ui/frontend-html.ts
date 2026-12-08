import { UI_CSS } from './frontend-css.js';
import { UI_JS } from './frontend-js.js';

export function renderUiHtml(nonce?: string): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Team SDD — 只读实时可视化</title>
  <style>${UI_CSS}</style>
</head>
<body>
  <div class="app-shell">
    <header class="app-header">
      <div class="header-left">
        <button id="btn-home" class="brand-btn" title="返回 Delivery 列表">
          <span class="brand-logo">SDD</span>
          <span class="brand-name">Team SDD</span>
        </button>
        <div id="breadcrumb" class="breadcrumb"></div>
      </div>

      <nav id="top-nav" class="top-nav hidden"></nav>

      <div class="header-right">
        <button id="btn-filter-blockers" class="btn-pill hidden" title="仅高亮存在阻塞或待处理的节点">
          <span class="dot dot-warning"></span>
          <span>聚焦阻塞</span>
        </button>
        <div id="live-pill" class="live-pill tint-success" title="本地 127.0.0.1 只读 SSE 实时同步">
          <span id="live-dot" class="dot dot-success"></span>
          <span id="live-label">实时</span>
        </div>
      </div>
    </header>

    <div id="config-error" class="invalid-banner hidden" role="status"></div>
    <div class="workspace-main">
      <!-- LEVEL 1: Delivery Kanban Board -->
      <section id="view-overview" class="overview-view">
        <div class="overview-inner">
          <div class="overview-toolbar">
            <h1 class="overview-heading">Delivery列表</h1>
            <input id="overview-search" class="search-input" type="text" placeholder="搜索 Delivery ID 或名称..." />
          </div>
          <div id="overview-updating" class="invalid-banner hidden" role="status"></div>
          <div id="overview-invalid" class="invalid-banner hidden"></div>
          <div id="overview-kanban" class="kanban-grid"></div>
        </div>
      </section>

      <!-- LEVEL 2: Delivery Flow Spatial Canvas -->
      <section id="view-canvas" class="canvas-view hidden">
        <div id="canvas-hud-card" class="canvas-hud floating-bar"></div>

        <div id="canvas-viewport" class="canvas-viewport">
          <div id="canvas-world" class="canvas-world">
            <div id="canvas-zones" class="canvas-layer"></div>
            <svg id="canvas-edges" class="canvas-edges">
              <defs>
                <marker id="arrow-muted" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--muted)" fill-opacity="0.65" />
                </marker>
                <marker id="arrow-primary" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--primary)" />
                </marker>
                <marker id="arrow-success" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--success)" />
                </marker>
                <marker id="arrow-warning" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--warning)" />
                </marker>
              </defs>
              <g id="edge-layer"></g>
            </svg>
            <div id="canvas-nodes" class="canvas-nodes"></div>
          </div>
        </div>

        <div class="canvas-legend floating-bar">
          <span class="legend-item"><span class="dot dot-success"></span>已完成</span>
          <span class="legend-item"><span class="dot dot-primary"></span>进行中</span>
          <span class="legend-item"><span class="dot dot-warning"></span>阻塞 / 待处理</span>
        </div>

        <div class="canvas-controls floating-bar">
          <button id="zoom-out" class="ctrl-btn" title="缩小 (-)">−</button>
          <span id="zoom-readout" class="zoom-readout mono">100%</span>
          <button id="zoom-in" class="ctrl-btn" title="放大 (+)">+</button>
          <span class="ctrl-sep"></span>
          <button id="zoom-fit" class="ctrl-btn" title="适应窗口 (0)">适应</button>
          <button id="layout-reset" class="ctrl-btn" title="恢复自动布局">整理</button>
        </div>
      </section>

      <!-- LEVEL 2: Delivery Markdown Document Preview -->
      <section id="view-docs" class="docs-view hidden">
        <aside class="docs-sidebar">
          <div class="docs-sidebar-head">
            <div class="docs-sidebar-title">
              <span>交付文档目录 (.md)</span>
              <span id="docs-count-badge" class="kanban-count mono">0 个</span>
            </div>
            <input id="docs-search-input" class="search-input" style="width:100%;" type="text" placeholder="筛选 requirement / design / SP..." />
          </div>
          <div id="docs-tree-list" class="docs-tree"></div>
        </aside>

        <div class="docs-mobile-bar">
          <span style="font-size:12px;font-weight:600;flex-shrink:0;">文档</span>
          <select id="docs-mobile-select" class="docs-mobile-select mono"></select>
        </div>

        <div class="docs-main">
          <div class="docs-toolbar">
            <div class="docs-meta">
              <div class="docs-badges">
                <span id="docs-active-badge" class="code-badge mono"></span>
                <span id="docs-active-status" class="pill"></span>
                <span id="docs-active-approval" class="code-badge mono hidden"></span>
              </div>
              <code id="docs-active-path" class="truncate" style="font-size:12px;color:var(--muted);"></code>
            </div>
            <div class="docs-actions">
              <div class="seg-group">
                <button id="docs-mode-rendered" class="seg-btn active">渲染预览</button>
                <button id="docs-mode-raw" class="seg-btn">原文</button>
              </div>
              <button id="docs-copy-path" class="btn-subtle">复制路径</button>
              <button id="docs-copy-raw" class="btn-subtle">复制原文</button>
            </div>
          </div>

          <div class="docs-body-wrap">
            <div id="docs-scroll-container" class="docs-scroll">
              <article id="docs-reader-card" class="docs-article"></article>
            </div>
            <aside class="docs-toc">
              <div class="docs-toc-head">本文大纲</div>
              <nav id="docs-toc-list" class="docs-toc-list"></nav>
            </aside>
          </div>
        </div>
      </section>

      <!-- LEVEL 2: Delivery Event Audit Timeline -->
      <section id="view-events" class="events-view hidden">
        <div class="events-card">
          <div class="events-head">
            <div>
              <div id="events-heading" style="font-size:14px;font-weight:600;"></div>
              <div id="audit-event-path" class="mono" style="font-size:12px;color:var(--muted);margin-top:2px;"></div>
            </div>
            <span class="pill tint-success">只追加 · 连续性已校验</span>
          </div>
          <div id="audit-timeline-list" class="events-timeline"></div>
        </div>
      </section>

      <!-- Right Slide-Over Read-Only Inspector Drawer -->
      <div id="drawer-backdrop" class="drawer-backdrop hidden"></div>
      <aside id="inspector-drawer" class="drawer">
        <div class="drawer-head">
          <div class="drawer-head-main">
            <div class="drawer-head-badges">
              <span id="drawer-badge" class="code-badge mono"></span>
              <span id="drawer-status-pill" class="pill"></span>
            </div>
            <h3 id="drawer-title" class="drawer-title"></h3>
            <div class="drawer-path-row">
              <code id="drawer-path" class="truncate"></code>
              <button id="btn-copy-path" class="link-btn">复制路径</button>
            </div>
          </div>
          <button id="btn-close-drawer" class="icon-close" title="关闭 (Esc)">✕</button>
        </div>

        <div class="drawer-tabs">
          <div class="drawer-tabs-left">
            <button data-dtab="overview" class="drawer-tab active">概览</button>
            <button data-dtab="preview" class="drawer-tab">产物内容</button>
          </div>
          <button id="btn-drawer-open-md" class="link-btn hidden" style="padding-bottom:8px;font-weight:500;">全屏预览 MD ↗</button>
        </div>

        <div id="drawer-body" class="drawer-body"></div>

        <div id="drawer-footer" class="drawer-footer hidden">
          <button id="btn-drawer-footer-drill" class="btn-primary-full">进入交付画布</button>
        </div>
      </aside>
    </div>
  </div>

  <div id="toast" class="toast floating-bar hidden"></div>
  <script${nonce ? ' nonce="' + nonce + '"' : ''}>${UI_JS}</script>
</body>
</html>`;
}
