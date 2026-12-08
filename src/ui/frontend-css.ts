export const UI_CSS: string = `
:root {
  --bg: #f6f7f9;
  --card: #ffffff;
  --border: #e5e7eb;
  --card-border: #dde1e7;
  --fg: #111827;
  --muted: #6b7280;
  --placeholder: #9ca3af;
  --code-fg: #1f2937;
  --primary: #2563eb;
  --primary-fg: #ffffff;
  --link: #2563eb;
  --success: #16a34a;
  --warning: #d97706;
  --error: #dc2626;
}

@media (prefers-color-scheme: dark) {
  :root {
    --bg: #111318;
    --card: #181b22;
    --border: #2a2f3a;
    --card-border: #313744;
    --fg: #f3f4f6;
    --muted: #9ca3af;
    --placeholder: #6b7280;
    --code-fg: #e5e7eb;
    --primary: #3b82f6;
    --primary-fg: #ffffff;
    --link: #60a5fa;
    --success: #22c55e;
    --warning: #f59e0b;
    --error: #ef4444;
  }
}

*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--bg);
  color: var(--fg);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  font-size: 13px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}
button, input, select { font: inherit; color: inherit; }
code, pre, .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
.hidden { display: none !important; }
.truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* App Shell */
.app-shell { display: flex; flex-direction: column; width: 100%; height: 100%; }
.app-header {
  flex-shrink: 0;
  height: 54px;
  padding: 0 16px;
  border-bottom: 1px solid var(--border);
  background: var(--card);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  z-index: 30;
}
.header-left { display: flex; align-items: center; gap: 8px; min-width: 0; }
.brand-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  border: 0;
  background: transparent;
  padding: 0;
  cursor: pointer;
  flex-shrink: 0;
}
.brand-logo {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: var(--primary);
  color: var(--primary-fg);
  font-weight: 700;
  font-size: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.brand-name { font-weight: 600; font-size: 14px; letter-spacing: -0.01em; }
.brand-btn:hover .brand-name { color: var(--primary); }
.breadcrumb { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 12px; }
.bc-sep { color: var(--border); }
.bc-link { border: 0; background: transparent; padding: 2px 4px; color: var(--muted); cursor: pointer; border-radius: 6px; }
.bc-link:hover { color: var(--fg); background: var(--bg); }
.bc-select {
  max-width: 260px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--fg);
  border-radius: 8px;
  padding: 4px 8px;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  outline: none;
}
.bc-select:focus { border-color: var(--primary); }

.top-nav {
  display: flex;
  align-items: center;
  gap: 2px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 3px;
  flex-shrink: 0;
}
.nav-tab {
  border: 1px solid transparent;
  background: transparent;
  color: var(--muted);
  font-size: 12px;
  font-weight: 500;
  padding: 4px 12px;
  border-radius: 7px;
  cursor: pointer;
  transition: color 120ms ease, background-color 120ms ease;
}
.nav-tab:hover { color: var(--fg); }
.nav-tab.active {
  background: var(--card);
  color: var(--fg);
  border-color: var(--border);
  box-shadow: 0 1px 2px color-mix(in srgb, var(--fg) 6%, transparent);
}

.header-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.btn-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--muted);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: color 120ms ease, border-color 120ms ease, background-color 120ms ease;
}
.btn-pill:hover { color: var(--fg); }
.btn-pill.active-warn {
  border-color: var(--warning);
  background: color-mix(in srgb, var(--warning) 15%, var(--card));
  color: var(--warning);
}
.live-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 9px;
  font-size: 12px;
  font-weight: 500;
}

/* Semantic Status Tints & Dots */
.dot { width: 8px; height: 8px; border-radius: 999px; flex-shrink: 0; display: inline-block; }
.dot-sm { width: 6px; height: 6px; border-radius: 999px; flex-shrink: 0; display: inline-block; }
.dot-success { background: var(--success); }
.dot-primary { background: var(--primary); }
.dot-warning { background: var(--warning); }
.dot-muted   { background: var(--muted); }

.tint-success { background: color-mix(in srgb, var(--success) 13%, var(--card)); color: var(--success); }
.tint-primary { background: color-mix(in srgb, var(--primary) 13%, var(--card)); color: var(--primary); }
.tint-warning { background: color-mix(in srgb, var(--warning) 15%, var(--card)); color: var(--warning); }
.tint-muted   { background: color-mix(in srgb, var(--muted) 10%, var(--card)); color: var(--muted); }

.pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}

/* Main Content Area */
.workspace-main { position: relative; flex: 1; display: flex; min-height: 0; overflow: hidden; }

/* Level 1: Delivery Kanban Board */
.overview-view {
  flex: 1;
  min-width: 0;
  height: 100%;
  overflow-y: auto;
  padding: 20px 24px;
}
.overview-inner { max-width: 1200px; margin: 0 auto; display: flex; flex-direction: column; gap: 14px; }
.overview-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.overview-heading { margin: 0; font-size: 15px; font-weight: 600; letter-spacing: -0.01em; }
.search-input {
  width: 260px;
  max-width: 100%;
  border: 1px solid var(--border);
  background: var(--card);
  color: var(--fg);
  border-radius: 9px;
  padding: 6px 11px;
  font-size: 12px;
  outline: none;
}
.search-input::placeholder { color: var(--placeholder); }
.search-input:focus { border-color: var(--primary); }

.invalid-banner {
  padding: 10px 14px;
  border-radius: 12px;
  border: 1px solid color-mix(in srgb, var(--warning) 35%, transparent);
  background: color-mix(in srgb, var(--warning) 12%, var(--card));
  color: var(--warning);
  font-size: 12px;
}

.kanban-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
  align-items: start;
}
@media (max-width: 820px) {
  .kanban-grid { grid-template-columns: 1fr; }
}
.kanban-col {
  background: color-mix(in srgb, var(--card) 58%, var(--bg));
  border: 1px solid var(--border);
  border-radius: 16px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.kanban-col-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border);
}
.kanban-col-title { display: flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 600; }
.kanban-count {
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  background: var(--card);
  border: 1px solid var(--border);
}
.kanban-cards { display: flex; flex-direction: column; gap: 10px; }
.kanban-card {
  background: var(--card);
  border: 1.5px solid var(--card-border);
  border-radius: 13px;
  padding: 14px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 10px;
  transition: border-color 120ms ease, box-shadow 120ms ease, transform 120ms ease;
}
.kanban-card:hover {
  border-color: color-mix(in srgb, var(--primary) 65%, var(--card-border));
  transform: translateY(-1px);
}
.kanban-card.selected {
  border-color: var(--primary);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--primary) 22%, transparent);
}
.kanban-card-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.dlv-id { font-size: 12px; font-weight: 700; color: var(--primary); }
.type-chip {
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--bg);
  border: 1px solid var(--border);
  color: var(--muted);
  font-size: 12px;
}
.kanban-card-title { font-size: 14px; font-weight: 600; line-height: 1.4; }
.kanban-card-foot {
  padding-top: 8px;
  border-top: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--muted);
}
.empty-slot {
  border: 1px dashed var(--border);
  border-radius: 12px;
  padding: 24px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--muted);
}

/* Level 2: Spatial Flow Canvas */
.canvas-view {
  position: relative;
  flex: 1;
  min-width: 0;
  height: 100%;
  overflow: hidden;
  background-color: var(--bg);
  background-image: radial-gradient(circle, color-mix(in srgb, var(--muted) 22%, transparent) 1px, transparent 1px);
  background-size: 24px 24px;
}
.floating-bar {
  background: var(--card);
  border: 1px solid var(--border);
  box-shadow: 0 6px 18px -6px color-mix(in srgb, var(--fg) 12%, transparent);
  border-radius: 12px;
}
.canvas-hud {
  position: absolute;
  top: 12px;
  left: 12px;
  z-index: 20;
  max-width: calc(100% - 24px);
  padding: 8px 14px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
  font-size: 12px;
}
.hud-back {
  border: 0;
  background: transparent;
  color: var(--primary);
  font-weight: 500;
  cursor: pointer;
  padding: 0;
}
.hud-back:hover { text-decoration: underline; }
.hud-sep { color: var(--border); }
.hud-stat { color: var(--muted); }
.hud-stat strong { color: var(--fg); font-weight: 600; }

.canvas-viewport {
  width: 100%;
  height: 100%;
  overflow: hidden;
  position: relative;
  cursor: grab;
}
.canvas-viewport:active { cursor: grabbing; }
.canvas-world { position: absolute; top: 0; left: 0; transform-origin: 0 0; will-change: transform; }
.canvas-layer { position: absolute; inset: 0; pointer-events: none; }
.canvas-nodes { position: absolute; inset: 0; }
.canvas-edges { position: absolute; inset: 0; pointer-events: none; overflow: visible; }

.zone-surface {
  position: absolute;
  border-radius: 16px;
  padding: 10px 16px;
  background: color-mix(in srgb, var(--card) 52%, transparent);
  border: 1px dashed color-mix(in srgb, var(--border) 95%, transparent);
}
.zone-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; }
.zone-title { font-weight: 600; }
.zone-sub { color: var(--muted); }

.node-card {
  position: absolute;
  border-radius: 14px;
  padding: 13px 14px;
  background: var(--card);
  border: 1.5px solid var(--card-border);
  box-shadow: 0 3px 12px -4px color-mix(in srgb, var(--fg) 8%, transparent);
  transition: border-color 120ms ease, box-shadow 120ms ease, opacity 120ms ease;
  user-select: none;
  cursor: pointer;
}
.node-card:hover {
  border-color: color-mix(in srgb, var(--primary) 70%, var(--card-border));
  box-shadow: 0 8px 20px -6px color-mix(in srgb, var(--primary) 18%, transparent);
}
.node-card.selected {
  border-color: var(--primary);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--primary) 22%, transparent);
}
.node-card.status-active { border-color: var(--primary); }
.node-card.status-blocked,
.node-card.status-stale {
  border-color: var(--warning);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--warning) 18%, transparent);
}
.node-card.status-done { border-color: color-mix(in srgb, var(--success) 55%, var(--card-border)); }
.node-card.status-skipped { opacity: 0.78; border-style: dashed; }
.node-card.dimmed { opacity: 0.24; }

.node-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.node-code { font-size: 12px; font-weight: 600; color: var(--muted); }
.node-title { font-size: 13.5px; font-weight: 600; line-height: 1.35; margin-top: 8px; }
.node-meta {
  font-size: 12px;
  color: var(--muted);
  margin-top: 6px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.progress-track {
  height: 6px;
  border-radius: 999px;
  background: var(--bg);
  overflow: hidden;
  margin-top: 6px;
}
.progress-fill { height: 100%; border-radius: 999px; }

.canvas-legend {
  position: absolute;
  bottom: 12px;
  left: 12px;
  z-index: 20;
  padding: 6px 12px;
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 12px;
  color: var(--muted);
}
.legend-item { display: inline-flex; align-items: center; gap: 6px; }
.canvas-controls {
  position: absolute;
  bottom: 12px;
  right: 12px;
  z-index: 20;
  padding: 4px;
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
}
.ctrl-btn {
  height: 28px;
  min-width: 28px;
  padding: 0 8px;
  border: 0;
  background: transparent;
  color: var(--muted);
  border-radius: 8px;
  cursor: pointer;
  font-weight: 500;
}
.ctrl-btn:hover { background: var(--bg); color: var(--fg); }
.zoom-readout { width: 44px; text-align: center; color: var(--muted); font-variant-numeric: tabular-nums; }
.ctrl-sep { width: 1px; height: 16px; background: var(--border); margin: 0 2px; }

/* Level 2: Markdown Document Preview */
.docs-view {
  flex: 1;
  min-width: 0;
  height: 100%;
  display: flex;
  overflow: hidden;
  background: var(--bg);
}
.docs-sidebar {
  width: 280px;
  flex-shrink: 0;
  border-right: 1px solid var(--border);
  background: var(--card);
  display: flex;
  flex-direction: column;
  height: 100%;
}
@media (max-width: 960px) {
  .docs-view { flex-direction: column; }
  .docs-sidebar { display: none; }
}
.docs-sidebar-head {
  flex-shrink: 0;
  padding: 12px;
  border-bottom: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.docs-sidebar-title { display: flex; align-items: center; justify-content: space-between; font-size: 12px; font-weight: 600; }
.docs-tree { flex: 1; overflow-y: auto; padding: 10px; display: flex; flex-direction: column; gap: 14px; font-size: 12px; }
.docs-group-label { padding: 0 8px; font-size: 12px; font-weight: 600; color: var(--muted); }
.docs-group-items { display: flex; flex-direction: column; gap: 3px; margin-top: 4px; }
.doc-tree-item {
  width: 100%;
  text-align: left;
  padding: 7px 10px;
  border-radius: 10px;
  border: 1px solid transparent;
  background: transparent;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: pointer;
}
.doc-tree-item:hover { background: color-mix(in srgb, var(--fg) 4%, var(--bg)); }
.doc-tree-item.active {
  background: color-mix(in srgb, var(--primary) 11%, var(--card));
  border-color: color-mix(in srgb, var(--primary) 35%, transparent);
}
.doc-tree-left { display: flex; align-items: center; gap: 8px; min-width: 0; }
.doc-tree-status { font-size: 12px; color: var(--muted); max-width: 92px; flex-shrink: 0; }

.docs-mobile-bar {
  display: none;
  flex-shrink: 0;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  background: var(--card);
  align-items: center;
  gap: 8px;
}
@media (max-width: 960px) {
  .docs-mobile-bar { display: flex; }
}
.docs-mobile-select {
  flex: 1;
  min-width: 0;
  border: 1px solid var(--border);
  background: var(--bg);
  border-radius: 8px;
  padding: 6px 8px;
  font-size: 12px;
}

.docs-main { flex: 1; min-width: 0; display: flex; flex-direction: column; height: 100%; overflow: hidden; }
.docs-toolbar {
  flex-shrink: 0;
  padding: 12px 20px;
  border-bottom: 1px solid var(--border);
  background: var(--card);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.docs-meta { min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.docs-badges { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.code-badge {
  padding: 2px 8px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 600;
  background: var(--bg);
  border: 1px solid var(--border);
}
.docs-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.seg-group {
  display: inline-flex;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 2px;
  font-size: 12px;
}
.seg-btn {
  border: 1px solid transparent;
  background: transparent;
  color: var(--muted);
  padding: 3px 10px;
  border-radius: 6px;
  cursor: pointer;
  font-weight: 500;
}
.seg-btn.active {
  background: var(--card);
  color: var(--fg);
  border-color: var(--border);
}
.btn-subtle {
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--muted);
  border-radius: 8px;
  padding: 5px 10px;
  font-size: 12px;
  cursor: pointer;
}
.btn-subtle:hover { color: var(--fg); }

.docs-body-wrap { flex: 1; min-height: 0; display: flex; overflow: hidden; }
.docs-scroll { flex: 1; min-width: 0; overflow-y: auto; padding: 20px 24px; }
.docs-article {
  max-width: 820px;
  margin: 0 auto;
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 16px;
  padding: 24px 30px;
}
.docs-toc {
  width: 230px;
  flex-shrink: 0;
  border-left: 1px solid var(--border);
  background: color-mix(in srgb, var(--card) 60%, var(--bg));
  display: flex;
  flex-direction: column;
  height: 100%;
}
@media (max-width: 1200px) {
  .docs-toc { display: none; }
}
.docs-toc-head {
  flex-shrink: 0;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
  font-size: 12px;
  font-weight: 600;
  color: var(--muted);
}
.docs-toc-list { flex: 1; overflow-y: auto; padding: 10px; display: flex; flex-direction: column; gap: 2px; }
.toc-btn {
  width: 100%;
  text-align: left;
  border: 0;
  background: transparent;
  color: var(--muted);
  padding: 5px 8px;
  border-radius: 7px;
  font-size: 12px;
  cursor: pointer;
}
.toc-btn:hover { background: var(--bg); color: var(--fg); }
.toc-l1 { font-weight: 600; color: var(--fg); padding-left: 6px; }
.toc-l2 { padding-left: 14px; }
.toc-l3 { padding-left: 24px; }

/* Level 2: Events Audit View */
.events-view { flex: 1; min-width: 0; height: 100%; overflow-y: auto; padding: 20px 24px; }
.events-card {
  max-width: 920px;
  margin: 0 auto;
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 16px;
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.events-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border);
}
.events-timeline { display: flex; flex-direction: column; }
.event-row {
  position: relative;
  padding-left: 22px;
  padding-bottom: 12px;
  border-left: 1px solid var(--border);
}
.event-row:last-child { border-left-color: transparent; padding-bottom: 0; }
.event-dot {
  position: absolute;
  left: -5px;
  top: 8px;
  width: 9px;
  height: 9px;
  border-radius: 999px;
}
.event-box {
  padding: 10px 12px;
  border-radius: 12px;
  background: var(--bg);
  border: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
}
.event-box-top { display: flex; justify-content: space-between; gap: 8px; }

/* Slide-Over Inspector Drawer (Never Squeezes Content) */
.drawer-backdrop {
  position: absolute;
  inset: 0;
  z-index: 30;
  background: color-mix(in srgb, var(--fg) 10%, transparent);
}
.drawer {
  position: absolute;
  top: 0;
  bottom: 0;
  right: 0;
  width: 440px;
  max-width: 100%;
  background: var(--card);
  border-left: 1px solid var(--border);
  box-shadow: -10px 0 28px -10px color-mix(in srgb, var(--fg) 16%, transparent);
  z-index: 40;
  display: flex;
  flex-direction: column;
  transform: translateX(100%);
  pointer-events: none;
  transition: transform 200ms ease-out;
}
.drawer.open { transform: translateX(0); pointer-events: auto; }
.drawer-head {
  flex-shrink: 0;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.drawer-head-main { min-width: 0; flex: 1; }
.drawer-head-badges { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.drawer-title { margin: 6px 0 0; font-size: 14px; font-weight: 600; line-height: 1.35; }
.drawer-path-row { display: flex; align-items: center; gap: 8px; margin-top: 4px; font-size: 12px; color: var(--muted); }
.link-btn { border: 0; background: transparent; color: var(--link); font-size: 12px; cursor: pointer; padding: 0; flex-shrink: 0; }
.link-btn:hover { text-decoration: underline; }
.icon-close {
  width: 28px;
  height: 28px;
  border: 0;
  background: transparent;
  color: var(--muted);
  border-radius: 8px;
  cursor: pointer;
  flex-shrink: 0;
}
.icon-close:hover { background: var(--bg); color: var(--fg); }

.drawer-tabs {
  flex-shrink: 0;
  padding: 8px 16px 0;
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
}
.drawer-tabs-left { display: flex; align-items: center; gap: 16px; }
.drawer-tab {
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--muted);
  padding: 0 0 8px;
  font-weight: 500;
  cursor: pointer;
}
.drawer-tab:hover { color: var(--fg); }
.drawer-tab.active { border-bottom-color: var(--primary); color: var(--primary); }

.drawer-body {
  flex: 1;
  overflow-y: auto;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  font-size: 12px;
}
.drawer-section {
  padding: 12px;
  border-radius: 12px;
  background: var(--bg);
  border: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.drawer-section-title { font-weight: 600; color: var(--fg); }
.kv-list { display: flex; flex-direction: column; gap: 6px; }
.kv-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.kv-key { color: var(--muted); flex-shrink: 0; }
.kv-val { text-align: right; min-width: 0; word-break: break-all; }

.stepper-list { position: relative; padding-left: 4px; display: flex; flex-direction: column; }
.stepper-item { position: relative; display: flex; align-items: center; gap: 12px; padding-bottom: 12px; }
.stepper-item:last-child { padding-bottom: 0; }
.stepper-rail { position: absolute; left: 5px; top: 18px; bottom: 0; width: 2px; background: var(--border); }
.stepper-rail.done { background: color-mix(in srgb, var(--success) 45%, transparent); }
.stepper-rail.active { background: color-mix(in srgb, var(--primary) 40%, transparent); }
.stepper-dot {
  position: relative;
  z-index: 2;
  width: 12px;
  height: 12px;
  border-radius: 999px;
  flex-shrink: 0;
  box-shadow: 0 0 0 4px var(--bg);
}
.stepper-box {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-radius: 10px;
  background: var(--card);
  border: 1px solid var(--border);
}

.chips-wrap { display: flex; flex-wrap: wrap; gap: 6px; }
.chip-mono {
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--card);
  border: 1px solid var(--border);
  color: var(--muted);
  font-size: 12px;
}
.check-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
.check-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 500;
}
.blocker-card {
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid color-mix(in srgb, var(--warning) 35%, transparent);
  background: color-mix(in srgb, var(--warning) 13%, var(--card));
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.blocker-code { font-weight: 600; color: var(--warning); }

.drawer-footer {
  flex-shrink: 0;
  padding: 12px 16px;
  border-top: 1px solid var(--border);
  background: var(--card);
}
.btn-primary-full {
  width: 100%;
  border: 0;
  border-radius: 11px;
  padding: 9px 16px;
  background: var(--primary);
  color: var(--primary-fg);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.btn-primary-full:hover { opacity: 0.92; }

/* Rich Markdown Typography */
.md-prose { color: var(--fg); font-size: 13px; line-height: 1.7; word-break: break-word; }
.md-prose > :first-child { margin-top: 0 !important; }
.md-prose h1 { font-size: 18px; font-weight: 700; line-height: 1.35; padding-bottom: 10px; margin: 0 0 14px; border-bottom: 1px solid var(--border); }
.md-prose h2 { font-size: 15px; font-weight: 600; line-height: 1.4; margin: 20px 0 10px; padding-bottom: 6px; border-bottom: 1px dashed var(--border); }
.md-prose h3 { font-size: 13.5px; font-weight: 600; margin: 14px 0 6px; color: var(--primary); }
.md-prose h4 { font-size: 13px; font-weight: 600; margin: 12px 0 4px; }
.md-prose p { margin: 8px 0; }
.md-prose ul, .md-prose ol { margin: 8px 0; padding-left: 20px; }
.md-prose li { margin: 4px 0; }
.md-prose ul.md-task-list { list-style: none; padding-left: 2px; }
.md-prose li.md-task-item { display: flex; align-items: flex-start; gap: 8px; margin: 5px 0; }
.md-prose blockquote {
  margin: 12px 0;
  padding: 10px 14px;
  border-left: 3px solid var(--primary);
  background: color-mix(in srgb, var(--primary) 7%, var(--bg));
  border-radius: 0 10px 10px 0;
  color: var(--muted);
}
.md-prose blockquote p { margin: 2px 0; }
.md-prose hr { border: 0; border-top: 1px solid var(--border); margin: 16px 0; }
.md-prose code.md-inline-code {
  font-size: 12px;
  padding: 1px 5px;
  border-radius: 5px;
  background: color-mix(in srgb, var(--fg) 6%, var(--bg));
  border: 1px solid var(--border);
  color: var(--code-fg);
}
.md-code-wrap { margin: 12px 0; border-radius: 12px; border: 1px solid var(--border); background: var(--bg); overflow: hidden; }
.md-code-head {
  display: flex;
  justify-content: space-between;
  padding: 6px 12px;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--fg) 3%, var(--card));
  font-size: 12px;
  color: var(--muted);
}
.md-code-wrap pre { margin: 0; padding: 12px 14px; overflow-x: auto; font-size: 12px; line-height: 1.6; color: var(--code-fg); }
.md-table-wrap { margin: 12px 0; overflow-x: auto; border-radius: 12px; border: 1px solid var(--border); }
.md-prose table { width: 100%; border-collapse: collapse; font-size: 12px; line-height: 1.55; }
.md-prose th { text-align: left; font-weight: 600; padding: 8px 12px; background: color-mix(in srgb, var(--fg) 4%, var(--bg)); border-bottom: 1px solid var(--border); white-space: nowrap; }
.md-prose td { padding: 8px 12px; border-bottom: 1px solid color-mix(in srgb, var(--border) 70%, transparent); vertical-align: top; }
.md-prose tr:last-child td { border-bottom: 0; }
.md-token-pass { display: inline-block; padding: 0 6px; border-radius: 999px; font-size: 12px; font-weight: 600; background: color-mix(in srgb, var(--success) 14%, transparent); color: var(--success); }
.md-token-fail { display: inline-block; padding: 0 6px; border-radius: 999px; font-size: 12px; font-weight: 600; background: color-mix(in srgb, var(--warning) 16%, transparent); color: var(--warning); }
.md-token-id   { display: inline-block; padding: 0 5px; border-radius: 5px; font-size: 12px; font-weight: 600; background: color-mix(in srgb, var(--primary) 12%, transparent); color: var(--primary); }
.md-prose.md-compact { font-size: 12px; line-height: 1.6; }
.md-prose.md-compact h1 { font-size: 15px; padding-bottom: 6px; margin-bottom: 10px; }
.md-prose.md-compact h2 { font-size: 13px; margin: 14px 0 6px; }
.md-prose.md-compact h3 { font-size: 12.5px; margin: 10px 0 4px; }
.raw-table { width: 100%; font-size: 12px; line-height: 1.65; border-collapse: collapse; }
.raw-ln { user-select: none; padding-right: 14px; text-align: right; color: var(--placeholder); vertical-align: top; width: 38px; }
.raw-code { white-space: pre; color: var(--code-fg); }

.toast {
  position: fixed;
  bottom: 24px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 60;
  padding: 8px 14px;
  font-size: 12px;
  font-weight: 500;
}

::-webkit-scrollbar { width: 6px; height: 6px; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb { background: color-mix(in srgb, var(--muted) 30%, transparent); border-radius: 999px; }
`;
