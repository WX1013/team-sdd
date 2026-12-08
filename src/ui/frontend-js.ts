export const UI_JS: string = `
(function () {
  'use strict';

  var snapshot = {
    generatedAt: '',
    workspace: { name: 'workspace', rootPath: '', checksPreset: '' },
    deliveries: [],
    invalid: [],
    updating: [],
  };
  var deliveryMap = {};
  var mdCache = {};

  var scope = 'workspace'; // 'workspace' | 'delivery'
  var deliveryTab = 'flow'; // 'flow' | 'docs' | 'events'
  var activeDeliveryId = null;

  var overviewQuery = '';
  var selectedItemId = null;
  var currentDrawerNode = null;
  var currentDrawerTab = 'overview'; // 'overview' | 'preview'
  var drawerMdMode = 'rendered';
  var activeDocPath = null;
  var docViewMode = 'rendered';
  var docSearchQuery = '';
  var focusBlockersOnly = false;

  var activeGraph = { width: 1808, height: 640, zones: [], nodes: [], edges: [] };
  var customNodeOffsets = {};
  var cam = { x: 24, y: 24, zoom: 0.9, rafId: 0 };
  var hasFittedDelivery = {};

  var els = {
    breadcrumb: document.getElementById('breadcrumb'),
    topNav: document.getElementById('top-nav'),
    btnFilterBlockers: document.getElementById('btn-filter-blockers'),
    livePill: document.getElementById('live-pill'),
    liveDot: document.getElementById('live-dot'),
    liveLabel: document.getElementById('live-label'),
    viewOverview: document.getElementById('view-overview'),
    viewCanvas: document.getElementById('view-canvas'),
    viewDocs: document.getElementById('view-docs'),
    viewEvents: document.getElementById('view-events'),
    overviewInvalid: document.getElementById('overview-invalid'),
    overviewUpdating: document.getElementById('overview-updating'),
    overviewKanban: document.getElementById('overview-kanban'),
    canvasViewport: document.getElementById('canvas-viewport'),
    canvasWorld: document.getElementById('canvas-world'),
    canvasZones: document.getElementById('canvas-zones'),
    canvasEdges: document.getElementById('canvas-edges'),
    edgeLayer: document.getElementById('edge-layer'),
    canvasNodes: document.getElementById('canvas-nodes'),
    canvasHudCard: document.getElementById('canvas-hud-card'),
    zoomReadout: document.getElementById('zoom-readout'),
    drawerBackdrop: document.getElementById('drawer-backdrop'),
    drawer: document.getElementById('inspector-drawer'),
    drawerBadge: document.getElementById('drawer-badge'),
    drawerStatusPill: document.getElementById('drawer-status-pill'),
    drawerTitle: document.getElementById('drawer-title'),
    drawerPath: document.getElementById('drawer-path'),
    drawerBody: document.getElementById('drawer-body'),
    drawerFooter: document.getElementById('drawer-footer'),
    btnDrawerFooterDrill: document.getElementById('btn-drawer-footer-drill'),
    btnDrawerOpenMd: document.getElementById('btn-drawer-open-md'),
    toast: document.getElementById('toast'),
  };

  var toastTimer = null;
  function confirmationLabel(value) {
    return value || '历史审批（未记录确认方式）';
  }

  function weakerConfirmation(value) {
    return value === 'host-permission' || value === 'cli-non-tty';
  }

  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      els.toast.classList.add('hidden');
    }, 2200);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function statusStyles(status) {
    switch (status) {
      case 'done':    return { pill: 'tint-success', dot: 'dot-success', card: 'status-done' };
      case 'blocked': return { pill: 'tint-warning', dot: 'dot-warning', card: 'status-blocked' };
      case 'stale':   return { pill: 'tint-warning', dot: 'dot-warning', card: 'status-stale' };
      case 'active':  return { pill: 'tint-primary', dot: 'dot-primary', card: 'status-active' };
      case 'skipped': return { pill: 'tint-muted',   dot: 'dot-muted',   card: 'status-skipped' };
      default:        return { pill: 'tint-muted',   dot: 'dot-muted',   card: '' };
    }
  }

  function deliveryTypeLabel(type) {
    if (type === 'FEATURE_CHANGE') return '功能变更';
    if (type === 'APPLICATION_INIT') return '应用初始化';
    if (type === 'BUGFIX') return '缺陷修复';
    return type || '';
  }

  function formatLocalTime(value) {
    if (!value || value === '—') return '—';
    var date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    var pad = function (n) { return String(n).padStart(2, '0'); };
    var offset = -date.getTimezoneOffset();
    var zone = offset === 0 ? 'GMT' : 'GMT' + (offset < 0 ? '-' : '+') +
      pad(Math.floor(Math.abs(offset) / 60)) + ':' + pad(Math.abs(offset) % 60);
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
      ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ' ' + zone;
  }

  function deliveryMetrics(d) {
    var totalSpecs = d.specs.length;
    var doneSpecs = d.specs.filter(function (s) { return s.state === 'DONE'; }).length;
    var totalTasks = d.specs.reduce(function (sum, s) { return sum + s.plan.tasks.length; }, 0);
    var doneTasks = d.specs.reduce(function (sum, s) {
      return sum + s.plan.tasks.filter(function (t) { return t.state === 'done'; }).length;
    }, 0);
    var trackedPlans = d.specs.filter(function (s) { return s.plan.tracksProgress; });
    var trackedTotal = trackedPlans.reduce(function (sum, s) { return sum + s.plan.tasks.length; }, 0);
    var trackedDone = trackedPlans.reduce(function (sum, s) {
      return sum + s.plan.tasks.filter(function (t) { return t.state === 'done'; }).length;
    }, 0);
    var untrackedActive = d.specs.reduce(function (sum, s) {
      return sum + (s.state === 'CODE' && !s.plan.tracksProgress ? s.plan.tasks.length : 0);
    }, 0);
    var progress = [];
    if (trackedTotal) progress.push(trackedDone + '/' + trackedTotal);
    if (untrackedActive) progress.push(untrackedActive + ' 个任务，进行中');
    var codeProgress = progress.join(' · ') || doneTasks + '/' + totalTasks;
    var passedChecks = d.specs.filter(function (s) { return s.check.status === 'done'; }).length;
    var blockers = []
      .concat(d.requirement.blockers || [])
      .concat(d.design.blockers || [])
      .concat(d.specs.reduce(function (acc, s) { return acc.concat(s.check.blockers || []); }, []))
      .concat(d.deliveryCheck.blockers || []);
    return {
      totalSpecs: totalSpecs,
      doneSpecs: doneSpecs,
      totalTasks: totalTasks,
      doneTasks: doneTasks,
      codeProgress: codeProgress,
      passedChecks: passedChecks,
      blockers: blockers,
    };
  }

  function deliveryStageSummary(d) {
    var m = deliveryMetrics(d);
    var hasSpecCheckBlock = d.specs.some(function (s) { return s.check.status === 'blocked'; });
    return [
      { label: '需求', detail: d.requirement.reqs.length + ' 项', status: d.requirement.status },
      { label: '设计', detail: d.design.status === 'skipped' ? '跳过' : d.design.reqCoverage, status: d.design.status },
      { label: 'Spec', detail: m.doneSpecs + '/' + m.totalSpecs, status: m.totalSpecs === 0 ? 'pending' : m.doneSpecs === m.totalSpecs ? 'done' : 'active' },
      { label: '编码', detail: m.totalTasks ? m.codeProgress : '0', status: m.totalTasks === 0 ? 'pending' : m.doneTasks === m.totalTasks ? 'done' : 'active' },
      { label: '检查', detail: m.totalSpecs ? (m.passedChecks + '/' + m.totalSpecs) : '0', status: hasSpecCheckBlock ? 'blocked' : (m.totalSpecs > 0 && m.passedChecks === m.totalSpecs ? 'done' : 'pending') },
      { label: '交付', detail: d.deliveryCheck.status === 'done' ? 'PASS' : d.deliveryCheck.status === 'blocked' ? '待处理' : '待验', status: d.deliveryCheck.status },
    ];
  }

  function isCanvasVisible() {
    return scope === 'delivery' && deliveryTab === 'flow';
  }

  function getActiveDelivery() {
    if (!activeDeliveryId || !deliveryMap[activeDeliveryId]) {
      activeDeliveryId = snapshot.deliveries[0] ? snapshot.deliveries[0].id : null;
    }
    return activeDeliveryId ? deliveryMap[activeDeliveryId] : null;
  }

  // =========================================================================
  // Markdown Renderer & TOC Extractor (Zero External Dependencies)
  // =========================================================================
  var BACKTICK = String.fromCharCode(96);
  var INLINE_CODE_RE = new RegExp(BACKTICK + '([^' + BACKTICK + ']+)' + BACKTICK, 'g');
  var FENCE_START_RE = new RegExp('^' + BACKTICK + BACKTICK + BACKTICK + '([a-zA-Z0-9_-]*)');
  var FENCE_ANY_RE = new RegExp('^' + BACKTICK + BACKTICK + BACKTICK);
  var STRIP_MD_RE = new RegExp('[' + BACKTICK + '*_]', 'g');

  function renderInlineMarkdown(text) {
    var fragments = [];
    var token = '\\u0000';
    function stash(html) {
      return token + (fragments.push(html) - 1) + token;
    }

    var s = escapeHtml(text).replace(/\\u0000/g, '\\uFFFD').replace(INLINE_CODE_RE, function (_, code) {
      return stash('<code class="md-inline-code">' + code + '</code>');
    });
    s = s.replace(/\\[([^\\]]+)\\]\\(([^)]+)\\)/g, function (_, label, url) {
      var clean = url.trim();
      var safeUrl = /^(?:https?:\\/\\/|#|\\/(?![\\/\\\\])|[a-zA-Z0-9._][a-zA-Z0-9._\\/-]*$)/i.test(clean) &&
        !/[\\u0000-\\u001f\\\\]/.test(clean) ? clean : '#';
      var targetAttr = /^https?:/i.test(safeUrl) ? ' target="_blank" rel="noopener noreferrer"' : '';
      var renderedLabel = label.replace(/\\u0000(\\d+)\\u0000/g, function (_, i) { return fragments[Number(i)]; });
      return stash('<a href="' + safeUrl + '"' + targetAttr + ' style="color:var(--link);">' + renderedLabel + '</a>');
    });

    s = s.replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\\*([^*]+)\\*(?!\\*)/g, '$1<em>$2</em>');

    s = s.replace(/\\b(PASS)\\b/g, '<span class="md-token-pass mono">$1</span>');
    s = s.replace(/\\b(FAIL)\\b/g, '<span class="md-token-fail mono">$1</span>');
    s = s.replace(/\\b((?:REQ|BR|AC|SP|DLV)-[A-Za-z0-9_-]+)\\b/g, '<span class="md-token-id mono">$1</span>');

    return s.replace(/\\u0000(\\d+)\\u0000/g, function (_, i) {
      return fragments[Number(i)];
    });
  }

  function extractMarkdownToc(md) {
    var toc = [];
    var inFence = false;
    var idx = 0;
    String(md || '').split('\\n').forEach(function (rawLine) {
      var line = rawLine.replace(/\\r$/, '');
      if (FENCE_ANY_RE.test(line.trim())) {
        inFence = !inFence;
        return;
      }
      if (inFence) return;
      var m = line.match(/^(#{1,3})\\s+(.+)$/);
      if (m) {
        toc.push({ level: m[1].length, text: m[2].replace(STRIP_MD_RE, '').trim(), id: 'md-h-' + (idx++) });
      }
    });
    return toc;
  }

  function renderMarkdownHtml(md) {
    var lines = String(md || '').replace(/\\r\\n/g, '\\n').split('\\n');
    var out = [];
    var i = 0;
    var headingIdx = 0;

    function isTableRow(l) { return /^\\s*\\|.+\\|\\s*$/.test(l); }
    function isTableSep(l) { return /^\\s*\\|[\\s:|-]+\\|\\s*$/.test(l); }
    function splitTableCells(l) {
      return l.trim().replace(/^\\|/, '').replace(/\\|$/, '').split('|').map(function (c) { return c.trim(); });
    }

    while (i < lines.length) {
      var line = lines[i];
      var trimmed = line.trim();
      if (!trimmed) { i++; continue; }

      var fenceMatch = trimmed.match(FENCE_START_RE);
      if (fenceMatch) {
        var lang = fenceMatch[1] || 'text';
        var buf = [];
        i++;
        while (i < lines.length && !FENCE_ANY_RE.test(lines[i].trim())) {
          buf.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        out.push('<div class="md-code-wrap"><div class="md-code-head mono"><span>' + escapeHtml(lang) + '</span><span>只读快照</span></div><pre class="mono"><code>' + escapeHtml(buf.join('\\n')) + '</code></pre></div>');
        continue;
      }

      var hMatch = line.match(/^(#{1,4})\\s+(.+)$/);
      if (hMatch) {
        var lvl = hMatch[1].length;
        var idAttr = lvl <= 3 ? (' id="md-h-' + (headingIdx++) + '"') : '';
        out.push('<h' + lvl + idAttr + '>' + renderInlineMarkdown(hMatch[2].trim()) + '</h' + lvl + '>');
        i++;
        continue;
      }

      if (/^(-{3,}|\\*{3,}|_{3,})$/.test(trimmed)) {
        out.push('<hr />');
        i++;
        continue;
      }

      if (trimmed.indexOf('>') === 0) {
        var bq = [];
        while (i < lines.length && lines[i].trim().indexOf('>') === 0) {
          bq.push(lines[i].trim().replace(/^>\\s?/, ''));
          i++;
        }
        out.push('<blockquote>' + bq.map(function (l) { return '<p>' + renderInlineMarkdown(l) + '</p>'; }).join('') + '</blockquote>');
        continue;
      }

      if (isTableRow(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        var headers = splitTableCells(line);
        i += 2;
        var rows = [];
        while (i < lines.length && isTableRow(lines[i])) {
          rows.push(splitTableCells(lines[i]));
          i++;
        }
        out.push(
          '<div class="md-table-wrap"><table><thead><tr>' +
          headers.map(function (h) { return '<th>' + renderInlineMarkdown(h) + '</th>'; }).join('') +
          '</tr></thead><tbody>' +
          rows.map(function (r) {
            return '<tr>' + headers.map(function (_, ci) { return '<td>' + renderInlineMarkdown(r[ci] || '') + '</td>'; }).join('') + '</tr>';
          }).join('') +
          '</tbody></table></div>'
        );
        continue;
      }

      if (/^[-*]\\s+\\[[ xX]\\]\\s+/.test(trimmed)) {
        var taskItems = [];
        while (i < lines.length && /^[-*]\\s+\\[[ xX]\\]\\s+/.test(lines[i].trim())) {
          var tm = lines[i].trim().match(/^[-*]\\s+\\[([ xX])\\]\\s+(.+)$/);
          var checked = tm[1].toLowerCase() === 'x';
          var mark = checked
            ? '<span style="color:var(--success);font-weight:700;flex-shrink:0;">☑</span>'
            : '<span style="color:var(--warning);font-weight:700;flex-shrink:0;">☐</span>';
          taskItems.push('<li class="md-task-item">' + mark + '<span>' + renderInlineMarkdown(tm[2]) + '</span></li>');
          i++;
        }
        out.push('<ul class="md-task-list">' + taskItems.join('') + '</ul>');
        continue;
      }

      if (/^[-*]\\s+/.test(trimmed)) {
        var ulItems = [];
        while (i < lines.length && /^[-*]\\s+/.test(lines[i].trim()) && !/^[-*]\\s+\\[[ xX]\\]\\s+/.test(lines[i].trim())) {
          ulItems.push('<li>' + renderInlineMarkdown(lines[i].trim().replace(/^[-*]\\s+/, '')) + '</li>');
          i++;
        }
        out.push('<ul>' + ulItems.join('') + '</ul>');
        continue;
      }

      if (/^\\d+\\.\\s+/.test(trimmed)) {
        var olItems = [];
        while (i < lines.length && /^\\d+\\.\\s+/.test(lines[i].trim())) {
          olItems.push('<li>' + renderInlineMarkdown(lines[i].trim().replace(/^\\d+\\.\\s+/, '')) + '</li>');
          i++;
        }
        out.push('<ol>' + olItems.join('') + '</ol>');
        continue;
      }

      var para = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(#{1,4}\\s+|>|[-*]\\s+|\\d+\\.\\s+|(-{3,}|\\*{3,}|_{3,})$)/.test(lines[i].trim()) &&
        !FENCE_ANY_RE.test(lines[i].trim()) &&
        !(isTableRow(lines[i]) && i + 1 < lines.length && isTableSep(lines[i + 1]))
      ) {
        para.push(lines[i].trim());
        i++;
      }
      out.push('<p>' + renderInlineMarkdown(para.join(' ')) + '</p>');
    }

    return out.join('');
  }

  // =========================================================================
  // Markdown Lazy Loader (Backed by Local Read-Only API)
  // =========================================================================
  function fetchMarkdown(deliveryId, relPath) {
    var key = deliveryId + '::' + relPath;
    if (mdCache[key]) return Promise.resolve(mdCache[key]);
    var url = '/api/deliveries/' + encodeURIComponent(deliveryId) + '/markdown?path=' + encodeURIComponent(relPath);
    return fetch(url)
      .then(function (r) { return r.json(); })
      .then(function (data) {
        var entry = {
          exists: Boolean(data && data.exists),
          content: data && data.exists ? String(data.content || '') : ('# ' + relPath + '\\n\\n> 该文档尚未创建。'),
        };
        mdCache[key] = entry;
        return entry;
      })
      .catch(function () {
        return { exists: false, content: '# 读取失败\\n\\n无法读取 ' + relPath };
      });
  }

  // =========================================================================
  // Top Chrome & Navigation
  // =========================================================================
  function renderTopChrome() {
    if (scope === 'workspace') {
      els.breadcrumb.innerHTML =
        '<span class="bc-sep">/</span>' +
        '<span class="mono truncate" style="font-weight:500;">' + escapeHtml(snapshot.workspace.name) + '</span>';
      els.topNav.innerHTML = '';
      els.topNav.classList.add('hidden');
    } else {
      var d = getActiveDelivery();
      if (!d) {
        scope = 'workspace';
        renderTopChrome();
        return;
      }
      var st = statusStyles(d.simpleStatus.status);
      var options = snapshot.deliveries.map(function (item) {
        return '<option value="' + escapeHtml(item.id) + '"' + (item.id === d.id ? ' selected' : '') + '>' + escapeHtml(item.id + ' · ' + item.title) + '</option>';
      }).join('');

      els.breadcrumb.innerHTML =
        '<span class="bc-sep">/</span>' +
        '<button id="bc-back" class="bc-link">Delivery列表</button>' +
        '<span class="bc-sep">/</span>' +
        '<select id="bc-delivery-select" class="bc-select" aria-label="切换交付">' + options + '</select>' +
        '<span class="pill ' + st.pill + '">' + escapeHtml(d.simpleStatus.label) + '</span>';

      document.getElementById('bc-back').addEventListener('click', exitToWorkspace);
      document.getElementById('bc-delivery-select').addEventListener('change', function (e) {
        activeDeliveryId = e.target.value;
        activeDocPath = null;
        closeInspector();
        renderAll();
        if (isCanvasVisible()) requestAnimationFrame(fitCanvasToViewport);
      });

      els.topNav.classList.remove('hidden');
      var tabs = [
        { id: 'flow', label: '流程画布' },
        { id: 'docs', label: '文档预览' },
        { id: 'events', label: '事件审计' },
      ];
      els.topNav.innerHTML = tabs.map(function (t) {
        return '<button data-dlv-tab="' + t.id + '" class="nav-tab' + (deliveryTab === t.id ? ' active' : '') + '">' + t.label + '</button>';
      }).join('');
      els.topNav.querySelectorAll('[data-dlv-tab]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          deliveryTab = btn.dataset.dlvTab;
          closeInspector();
          renderAll();
          if (isCanvasVisible()) requestAnimationFrame(fitCanvasToViewport);
        });
      });
    }

    var showCanvas = isCanvasVisible();
    els.btnFilterBlockers.classList.toggle('hidden', !showCanvas);
    els.viewOverview.classList.toggle('hidden', scope !== 'workspace');
    els.viewCanvas.classList.toggle('hidden', !showCanvas);
    els.viewDocs.classList.toggle('hidden', !(scope === 'delivery' && deliveryTab === 'docs'));
    els.viewEvents.classList.toggle('hidden', !(scope === 'delivery' && deliveryTab === 'events'));
  }

  // =========================================================================
  // LEVEL 1: 3-Column Delivery Kanban Board (未开始 / 进行中 / 已完成)
  // =========================================================================
  function renderOverviewKanban() {
    els.overviewUpdating.classList.toggle('hidden', !snapshot.updating.length);
    els.overviewUpdating.textContent = snapshot.updating.length ? '更新中 · ' + snapshot.updating.join('，') : '';
    if (snapshot.invalid && snapshot.invalid.length > 0) {
      els.overviewInvalid.classList.remove('hidden');
      els.overviewInvalid.textContent = '发现 ' + snapshot.invalid.length + ' 个元数据异常的 Delivery：' +
        snapshot.invalid.map(function (x) { return x.id + ' (' + x.code + ')'; }).join('，');
    } else {
      els.overviewInvalid.classList.add('hidden');
    }

    var q = overviewQuery.trim().toLowerCase();
    var filtered = snapshot.deliveries.filter(function (d) {
      if (!q) return true;
      var hay = (d.id + ' ' + d.title + ' ' + d.type + ' ' + deliveryTypeLabel(d.type) + ' ' + d.simpleStatus.label).toLowerCase();
      return hay.indexOf(q) >= 0;
    });

    var columns = [
      { key: 'not_started', label: '未开始', dot: 'dot-muted' },
      { key: 'in_progress', label: '进行中', dot: 'dot-primary' },
      { key: 'done',        label: '已完成', dot: 'dot-success' },
    ];

    els.overviewKanban.innerHTML = columns.map(function (col) {
      var items = filtered.filter(function (d) { return d.simpleStatus.key === col.key; });
      var cardsHtml = items.length
        ? items.map(function (d) {
            var isSel = selectedItemId === d.id;
            return '<article data-list-dlv="' + escapeHtml(d.id) + '" class="kanban-card' + (isSel ? ' selected' : '') + '">' +
              '<div class="kanban-card-top">' +
                '<span class="dlv-id mono">' + escapeHtml(d.id) + '</span>' +
                '<span class="type-chip">' + escapeHtml(deliveryTypeLabel(d.type)) + '</span>' +
              '</div>' +
              '<div class="kanban-card-title">' + escapeHtml(d.title) + '</div>' +
              '<div class="kanban-card-foot">' +
                '<span>最后更新</span>' +
                '<span class="mono">' + escapeHtml(formatLocalTime(d.updatedAt)) + '</span>' +
              '</div>' +
            '</article>';
          }).join('')
        : '<div class="empty-slot">' + (snapshot.deliveries.length === 0 ? '工作目录暂无 Delivery' : '暂无交付') + '</div>';

      return '<div class="kanban-col">' +
        '<div class="kanban-col-head">' +
          '<div class="kanban-col-title"><span class="dot ' + col.dot + '"></span><span>' + col.label + '</span></div>' +
          '<span class="kanban-count mono">' + items.length + '</span>' +
        '</div>' +
        '<div class="kanban-cards">' + cardsHtml + '</div>' +
      '</div>';
    }).join('');

    els.overviewKanban.querySelectorAll('[data-list-dlv]').forEach(function (card) {
      var id = card.dataset.listDlv;
      card.addEventListener('click', function () { openDeliverySummaryDrawer(id); });
      card.addEventListener('dblclick', function () { drillIntoDelivery(id); });
    });
  }

  function makeDeliveryOverviewNode(d) {
    var m = deliveryMetrics(d);
    return {
      id: d.id,
      kind: 'delivery-overview',
      deliveryId: d.id,
      code: d.id + ' · ' + deliveryTypeLabel(d.type),
      title: d.title,
      path: 'sdd/deliveries/' + d.id + '/delivery.yaml',
      status: d.simpleStatus.status,
      statusText: d.simpleStatus.label,
      summary: d.requirement.summary,
      blockers: m.blockers,
      stages: deliveryStageSummary(d),
      markdown: '# ' + d.id + ' · ' + d.title + '\\n\\n' +
        '- 类型：' + deliveryTypeLabel(d.type) + '\\n' +
        '- 状态：' + d.simpleStatus.label + '\\n' +
        '- 最后更新：' + formatLocalTime(d.updatedAt) + '\\n' +
        '- 需求：' + (d.requirement.reqs.join(', ') || '暂无') + '（' + d.requirement.statusText + '）\\n' +
        '- 设计方案：' + d.design.statusText + '（覆盖 ' + d.design.reqCoverage + '）\\n' +
        '- Spec 包：' + m.doneSpecs + ' / ' + m.totalSpecs + ' DONE\\n' +
        '- Plan 编码进度：' + m.codeProgress + '\\n' +
        '- Spec 检查通过：' + m.passedChecks + ' / ' + m.totalSpecs + '\\n' +
        '- Delivery 检查：' + d.deliveryCheck.statusText,
    };
  }

  function openDeliverySummaryDrawer(deliveryId) {
    var d = deliveryMap[deliveryId];
    if (!d) return;
    selectedItemId = deliveryId;
    renderOverviewKanban();
    setDrawerOpen(true);
    renderInspectorForNode(makeDeliveryOverviewNode(d));
  }

  // =========================================================================
  // LEVEL 2: Delivery 6-Column Spatial Flow Canvas
  // =========================================================================
  function buildDeliveryGraph(d) {
    var rowCount = Math.max(1, d.specs.length);
    var rowHeight = 160;
    var contentH = Math.max(460, 128 + rowCount * rowHeight);
    var midY = Math.max(140, Math.round(contentH / 2 - 70));

    var zones = [
      { id: 'z1', title: '01 · 需求基线',     subtitle: 'REQUIREMENT',    x: 24,   y: 76, w: 264, h: contentH },
      { id: 'z2', title: '02 · 设计方案',     subtitle: 'DESIGN',         x: 318,  y: 76, w: 256, h: contentH },
      { id: 'z3', title: '03 · Spec 包',      subtitle: 'SPEC PACKS',     x: 616,  y: 76, w: 266, h: contentH },
      { id: 'z4', title: '04 · Plan 与编码',  subtitle: 'PLAN & CODE',    x: 910,  y: 76, w: 288, h: contentH },
      { id: 'z5', title: '05 · Plan 检查',    subtitle: 'SPEC CHECK',     x: 1226, y: 76, w: 264, h: contentH },
      { id: 'z6', title: '06 · Delivery 检查', subtitle: 'DELIVERY CHECK', x: 1518, y: 76, w: 258, h: contentH },
    ];

    var nodes = [];
    var edges = [];

    nodes.push({
      id: 'req',
      kind: 'artifact',
      _col: 'left',
      deliveryId: d.id,
      code: 'REQUIREMENT',
      title: d.requirement.title,
      path: d.requirement.path,
      status: d.requirement.status,
      statusText: d.requirement.statusText,
      x: 42, y: 132, w: 230,
      cardMeta: d.requirement.reqs.length + ' 项需求',
      updatedAt: d.requirement.updatedAt,
      updatedBy: d.requirement.updatedBy,
      summary: d.requirement.summary,
      approval: d.requirement.approval,
      chips: d.requirement.reqs,
      blockers: d.requirement.blockers || [],
    });

    if (d.designDecision) {
      nodes.push({
        id: 'decision',
        kind: 'artifact',
        _col: 'left',
        deliveryId: d.id,
        code: '人工设计决定',
        title: d.designDecision.required ? '需要技术设计' : '跳过技术设计',
        path: 'sdd/deliveries/' + d.id + '/delivery.yaml',
        status: 'done',
        statusText: '已审计',
        x: 42, y: 310, w: 230,
        cardMeta: '决定人：' + d.designDecision.by,
        updatedAt: d.designDecision.at,
        updatedBy: d.designDecision.by,
        summary: d.designDecision.reason,
        decisionConfirmation: d.designDecision.confirmation,
        chips: [deliveryTypeLabel(d.type), 'required=' + d.designDecision.required],
        blockers: [],
        markdown: '# 人工设计决定\\n\\n- 是否需要设计：' + BACKTICK + d.designDecision.required + BACKTICK + '\\n- 决定人：' + d.designDecision.by + '（' + formatLocalTime(d.designDecision.at) + '）\\n- 理由：' + d.designDecision.reason,
      });
      edges.push({ from: 'req', to: 'decision', state: 'done' });
    }

    nodes.push({
      id: 'design',
      kind: 'artifact',
      _col: 'center-design',
      deliveryId: d.id,
      code: 'DESIGN',
      title: d.design.title,
      path: d.design.path,
      status: d.design.status,
      statusText: d.design.statusText,
      x: 336, y: midY, w: 220,
      cardMeta: d.design.status === 'skipped' ? '已豁免技术设计' : ('需求覆盖 ' + d.design.reqCoverage),
      updatedAt: d.design.updatedAt,
      updatedBy: d.design.updatedBy,
      summary: d.design.summary,
      approval: d.design.approval,
      chips: ['章节 ' + d.design.sections, '覆盖 ' + d.design.reqCoverage],
      blockers: d.design.blockers || [],
    });

    edges.push({
      from: 'req',
      to: 'design',
      state: d.requirement.status === 'blocked'
        ? 'blocked'
        : (d.design.status === 'skipped' || d.design.status === 'pending')
          ? 'pending'
          : d.design.status === 'stale'
            ? 'stale'
            : 'done',
      dashed: d.design.status === 'skipped',
      label: d.requirement.status === 'blocked' ? '待需求审批' : (d.design.status === 'skipped' ? '已跳过' : undefined),
    });
    if (d.designDecision && d.designDecision.required) {
      edges.push({ from: 'decision', to: 'design', state: 'done', label: '需要设计' });
    }

    if (d.specs.length === 0) {
      nodes.push(
        { id: 'spec-empty', kind: 'artifact', _row: 0, deliveryId: d.id, code: 'SPEC SPLIT', title: '尚未拆分 Spec Pack', path: 'sdd/deliveries/' + d.id + '/specs/', status: 'pending', statusText: '待解锁', x: 634, y: 132, w: 230, cardMeta: '0 个 Spec', updatedAt: d.updatedAt, updatedBy: d.updatedBy, summary: '需求与技术设计就绪后，自动进入 Spec Pack 拆解。', chips: ['0 个 Spec'], blockers: [], markdown: '# Spec Pack\\n\\n尚未拆解。' },
        { id: 'plan-empty', kind: 'artifact', _row: 0, deliveryId: d.id, code: 'PLAN & CODE', title: '暂无实施计划', path: 'sdd/deliveries/' + d.id + '/specs/', status: 'pending', statusText: '未开始', x: 928, y: 132, w: 252, cardMeta: '0 Tasks', updatedAt: d.updatedAt, updatedBy: d.updatedBy, summary: '进入 EXECUTION 后为每个 Spec 生成 plan.md 并跟踪编码任务。', chips: ['0 Tasks'], blockers: [], markdown: '# Plan & Code\\n\\n未开始。' },
        { id: 'chk-empty', kind: 'artifact', _row: 0, deliveryId: d.id, code: 'SPEC CHECK', title: '暂无 Spec 检查', path: 'sdd/deliveries/' + d.id + '/specs/', status: 'pending', statusText: '未开始', x: 1244, y: 132, w: 228, cardMeta: '待验证', updatedAt: d.updatedAt, updatedBy: d.updatedBy, summary: '编码完成后运行项目固定检查与独立审查。', chips: ['待验证'], blockers: [], markdown: '# Spec Check\\n\\n未开始。' }
      );
      edges.push(
        { from: 'design', to: 'spec-empty', state: (d.design.status === 'stale' || d.design.status === 'blocked') ? 'blocked' : 'pending', label: d.design.blockers && d.design.blockers.length ? ('待处理(' + d.design.blockers.length + ')') : undefined },
        { from: 'spec-empty', to: 'plan-empty', state: 'pending' },
        { from: 'plan-empty', to: 'chk-empty', state: 'pending' },
        { from: 'chk-empty', to: 'delivery-check', state: 'pending' }
      );
    } else {
      var depEdgeIndex = 0;
      d.specs.forEach(function (sp, idx) {
        var y = 132 + idx * rowHeight;
        var specId = 'spec-' + sp.id;
        var planId = 'plan-' + sp.id;
        var chkId = 'chk-' + sp.id;
        var spStatus = sp.state === 'DONE' ? 'done' : (sp.state === 'CODE' || sp.state === 'PLAN' || sp.state === 'CHECK') ? 'active' : 'pending';
        var doneTasks = sp.plan.tasks.filter(function (t) { return t.state === 'done'; }).length;

        nodes.push(
          {
            id: specId, kind: 'artifact', _row: idx, deliveryId: d.id, code: sp.id, title: sp.title, path: sp.specPath,
            status: spStatus, statusText: sp.state, x: 634, y: y, w: 230,
            cardMeta: (sp.reqs.join(', ') || sp.acs.join(', ') || '规格包') + (sp.deps.length ? (' · 依赖 ' + sp.deps.join(',')) : ''),
            updatedAt: sp.specUpdatedAt, updatedBy: d.updatedBy,
            summary: sp.specSummary,
            chips: sp.reqs.concat(sp.acs).concat(sp.deps.length ? ['依赖 ' + sp.deps.join(',')] : []),
            blockers: [],
          },
          {
            id: planId, kind: 'plan-code', _row: idx, deliveryId: d.id, code: sp.id + ' · PLAN',
            title: sp.plan.tracksProgress && sp.plan.tasks.length ? ('编码进度 ' + doneTasks + '/' + sp.plan.tasks.length) : '实施计划',
            path: sp.plan.path, status: sp.plan.status, statusText: sp.plan.statusText, x: 928, y: y, w: 252,
            updatedAt: sp.plan.updatedAt, updatedBy: d.updatedBy,
            summary: '关联改动文件 ' + sp.plan.changedFiles + ' 个',
            tasks: sp.plan.tasks,
            progress: sp.plan.tracksProgress ? { done: doneTasks, total: sp.plan.tasks.length } : null,
            blockers: [],
          },
          {
            id: chkId, kind: 'spec-check', _row: idx, deliveryId: d.id, code: sp.id + ' · CHECK',
            title: sp.check.acSummary, path: sp.check.path,
            status: sp.check.status, statusText: sp.check.statusText, x: 1244, y: y, w: 228,
            updatedAt: sp.check.updatedAt, updatedBy: sp.check.reviewer,
            summary: '独立审查：' + sp.check.reviewer,
            checkGrid: [
              { label: 'Tests', state: sp.check.tests },
              { label: 'Build', state: sp.check.build },
              { label: 'Static', state: sp.check.staticCheck },
              { label: '独立审查', state: sp.check.review },
            ],
            blockers: sp.check.blockers || [],
          }
        );

        var upstreamId = d.design.status === 'skipped' && d.designDecision ? 'decision' : 'design';
        edges.push({ from: upstreamId, to: specId, state: spStatus === 'done' ? 'done' : 'active', dashed: d.design.status === 'skipped' });

        sp.deps.forEach(function (depId) {
          var depSpec = d.specs.find(function (x) { return x.id === depId; });
          var depBlocked = depSpec && depSpec.state !== 'DONE';
          edges.push({
            from: 'spec-' + depId,
            to: specId,
            state: depBlocked ? 'blocked' : 'done',
            gutterLeft: 18 + depEdgeIndex * 10,
          });
          depEdgeIndex += 1;
        });

        edges.push(
          { from: specId, to: planId, state: sp.plan.status === 'done' ? 'done' : sp.plan.status === 'active' ? 'active' : 'pending' },
          { from: planId, to: chkId, state: sp.check.status === 'done' ? 'done' : sp.check.status === 'blocked' ? 'blocked' : 'pending' },
          { from: chkId, to: 'delivery-check', state: sp.check.status === 'done' ? 'done' : sp.check.status === 'blocked' ? 'blocked' : 'pending' }
        );
      });
    }

    nodes.push({
      id: 'delivery-check',
      kind: 'delivery-check',
      _col: 'center-delivery',
      deliveryId: d.id,
      code: d.state === 'DONE' ? 'DONE' : 'DELIVERY CHECK',
      title: d.state === 'DONE' ? '整体交付已完成' : '整体交付验收',
      path: d.deliveryCheck.path,
      status: d.deliveryCheck.status,
      statusText: d.deliveryCheck.statusText,
      x: 1536, y: midY, w: 222,
      updatedAt: d.deliveryCheck.updatedAt,
      updatedBy: d.deliveryCheck.updatedBy,
      summary: d.deliveryCheck.coverage === '未定义需求编号' ? d.deliveryCheck.coverage : '需求覆盖率：' + d.deliveryCheck.coverage,
      checkGrid: [
        { label: d.deliveryCheck.coverage === '未定义需求编号' ? d.deliveryCheck.coverage : '覆盖 ' + d.deliveryCheck.coverage, state: d.deliveryCheck.coverage === '100%' ? 'pass' : 'pending' },
        { label: '集成', state: d.deliveryCheck.integration },
        { label: '回归', state: d.deliveryCheck.regression },
        { label: '交付验收', state: d.deliveryCheck.acceptance },
      ],
      blockers: d.deliveryCheck.blockers || [],
    });

    return { width: 1808, height: contentH + 110, zones: zones, nodes: nodes, edges: edges };
  }

  function runMeasuredAutoLayout(graph) {
    var headerClearance = 52;
    var cardGap = 20;
    var zonePadBottom = 24;
    var rowIndices = [];
    graph.nodes.forEach(function (n) {
      if (typeof n._row === 'number' && rowIndices.indexOf(n._row) < 0) rowIndices.push(n._row);
    });
    rowIndices.sort(function (a, b) { return a - b; });

    var cursorY = 76 + headerClearance;
    rowIndices.forEach(function (rIdx, i) {
      if (i > 0) cursorY += cardGap;
      var rowNodes = graph.nodes.filter(function (n) { return n._row === rIdx; });
      var maxH = rowNodes.reduce(function (m, n) { return Math.max(m, n._h || 100); }, 100);
      rowNodes.forEach(function (n) {
        n.y = cursorY + Math.round((maxH - (n._h || maxH)) / 2);
      });
      cursorY += maxH;
    });

    var leftNodes = graph.nodes.filter(function (n) { return n._col === 'left'; });
    var leftY = 76 + headerClearance;
    leftNodes.forEach(function (n, i) {
      if (i > 0) leftY += cardGap;
      n.y = leftY;
      leftY += (n._h || 100);
    });

    var contentBottom = Math.max(cursorY, leftY, 340);
    var zoneH = contentBottom - 76 + zonePadBottom;
    graph.zones.forEach(function (z) { z.h = zoneH; });

    var designNode = graph.nodes.find(function (n) { return n._col === 'center-design'; });
    if (designNode) {
      designNode.y = Math.max(76 + headerClearance, Math.round(76 + headerClearance + (zoneH - headerClearance - zonePadBottom - (designNode._h || 100)) / 2));
    }
    var delNode = graph.nodes.find(function (n) { return n._col === 'center-delivery'; });
    if (delNode) {
      delNode.y = Math.max(76 + headerClearance, Math.round(76 + headerClearance + (zoneH - headerClearance - zonePadBottom - (delNode._h || 100)) / 2));
    }
    graph.height = 76 + zoneH + 36;
  }

  function applySavedOffsets(graph) {
    var saved = customNodeOffsets['delivery:' + activeDeliveryId] || {};
    graph.nodes.forEach(function (n) {
      if (saved[n.id]) {
        n.x = saved[n.id].x;
        n.y = saved[n.id].y;
      }
    });
  }

  function scheduleTransform() {
    if (cam.rafId) return;
    cam.rafId = requestAnimationFrame(function () {
      cam.rafId = 0;
      els.canvasWorld.style.transform = 'translate3d(' + cam.x + 'px, ' + cam.y + 'px, 0) scale(' + cam.zoom + ')';
      els.zoomReadout.textContent = Math.round(cam.zoom * 100) + '%';
    });
  }

  function zoomAroundPoint(nextZoom, clientX, clientY) {
    var rect = els.canvasViewport.getBoundingClientRect();
    var px = clientX - rect.left;
    var py = clientY - rect.top;
    var clamped = Math.max(0.35, Math.min(1.65, nextZoom));
    var wx = (px - cam.x) / cam.zoom;
    var wy = (py - cam.y) / cam.zoom;
    cam.x = px - wx * clamped;
    cam.y = py - wy * clamped;
    cam.zoom = clamped;
    scheduleTransform();
  }

  function fitCanvasToViewport() {
    var rect = els.canvasViewport.getBoundingClientRect();
    if (!rect.width || !rect.height || !activeGraph.zones.length) return;
    var minX = Math.min.apply(null, activeGraph.zones.map(function (z) { return z.x; }));
    var minY = Math.min.apply(null, activeGraph.zones.map(function (z) { return z.y; }));
    var maxX = Math.max.apply(null, activeGraph.zones.map(function (z) { return z.x + z.w; }));
    var maxY = Math.max.apply(null, activeGraph.zones.map(function (z) { return z.y + z.h; }));
    var contentW = Math.max(1, maxX - minX);
    var contentH = Math.max(1, maxY - minY);
    var padX = 28, padTop = 68, padBottom = 64;
    var scaleX = (rect.width - padX * 2) / contentW;
    var scaleY = (rect.height - padTop - padBottom) / contentH;
    cam.zoom = Math.max(0.38, Math.min(1.0, Math.min(scaleX, scaleY)));
    cam.x = Math.round((rect.width - contentW * cam.zoom) / 2 - minX * cam.zoom);
    cam.y = Math.round(padTop + (rect.height - padTop - padBottom - contentH * cam.zoom) / 2 - minY * cam.zoom);
    scheduleTransform();
  }

  function renderCanvasHud(d) {
    var m = deliveryMetrics(d);
    els.canvasHudCard.innerHTML =
      '<button id="hud-back" class="hud-back">← 返回列表</button>' +
      '<span class="hud-sep">|</span>' +
      (d.updating ? '<span class="pill tint-warning">更新中</span>' : '') +
      '<span class="hud-stat">需求 <strong class="mono">' + d.requirement.reqs.length + '</strong></span>' +
      '<span class="hud-stat">设计 <strong>' + escapeHtml(d.design.statusText) + '</strong></span>' +
      '<span class="hud-stat">Spec <strong class="mono">' + m.doneSpecs + '/' + m.totalSpecs + '</strong></span>' +
      (d.specApproval
        ? '<span class="pill ' + (!d.specApproval.valid || weakerConfirmation(d.specApproval.confirmation) ? 'tint-warning' : 'tint-success') + '">' +
          (d.specApproval.valid ? '整组 Spec 已审批' : '整组 Spec 审批失效，文件在审批后被修改') +
          ' · ' + escapeHtml(d.specApproval.by) +
          ' · ' + escapeHtml(d.specApproval.hash) +
          ' · ' + escapeHtml(confirmationLabel(d.specApproval.confirmation)) + '</span>'
        : '') +
      '<span class="hud-stat">编码 <strong class="mono">' + escapeHtml(m.codeProgress) + '</strong></span>' +
      '<span class="hud-stat">检查 <strong class="mono">' + m.passedChecks + '/' + m.totalSpecs + '</strong></span>' +
      '<span class="pill ' + (m.blockers.length ? 'tint-warning' : 'tint-success') + '">' +
        (m.blockers.length ? (m.blockers.length + ' 项阻塞') : '无门禁阻塞') +
      '</span>';
    document.getElementById('hud-back').addEventListener('click', exitToWorkspace);
  }

  function checkChip(label, state) {
    var cls = state === 'pass' ? 'tint-success' : state === 'fail' ? 'tint-warning' : 'tint-muted';
    var icon = state === 'pass' ? '✓' : state === 'fail' ? '⚠' : '○';
    return '<span class="check-chip ' + cls + '">' + icon + ' ' + escapeHtml(label) + '</span>';
  }

  function renderNodeInner(n) {
    var st = statusStyles(n.status);
    if (n.kind === 'plan-code') {
      var pct = n.progress && n.progress.total ? Math.round((n.progress.done / n.progress.total) * 100) : 0;
      var barBg = n.status === 'done' ? 'var(--success)' : n.status === 'active' ? 'var(--primary)' : 'var(--muted)';
      return '<div class="node-top">' +
        '<span class="node-code mono">' + escapeHtml(n.code) + '</span>' +
        '<span class="pill ' + st.pill + '">' + escapeHtml(n.statusText) + '</span>' +
      '</div>' +
      '<div class="node-meta" style="margin-top:8px;color:var(--fg);">' +
        '<span style="font-weight:600;">' + escapeHtml(n.title) + '</span>' +
        (n.progress ? '<span class="mono" style="color:var(--muted);">' + pct + '%</span>' : '') +
      '</div>' +
      (n.progress ? '<div class="progress-track"><div class="progress-fill" style="width:' + pct + '%;background:' + barBg + ';"></div></div>' : '') +
      '<div class="node-meta"><span class="truncate">' + escapeHtml(n.summary) + '</span></div>';
    }
    if (n.kind === 'spec-check' || n.kind === 'delivery-check') {
      var passed = n.checkGrid ? n.checkGrid.filter(function (c) { return c.state === 'pass'; }).length : 0;
      var total = n.checkGrid ? n.checkGrid.length : 0;
      return '<div class="node-top">' +
        '<span class="node-code mono">' + escapeHtml(n.code) + '</span>' +
        '<span class="pill ' + st.pill + '">' + escapeHtml(n.statusText) + '</span>' +
      '</div>' +
      '<div class="node-title">' + escapeHtml(n.title) + '</div>' +
      '<div class="node-meta">' +
        '<span class="truncate">' + escapeHtml(n.kind === 'delivery-check' ? n.summary : ('检查项 ' + passed + '/' + total + ' 通过')) + '</span>' +
        (n.blockers && n.blockers.length ? '<span style="color:var(--warning);font-weight:500;flex-shrink:0;">' + n.blockers.length + ' 项待处理</span>' : '') +
      '</div>';
    }
    return '<div class="node-top">' +
      '<span class="node-code mono">' + escapeHtml(n.code) + '</span>' +
      '<span class="pill ' + st.pill + '">' + escapeHtml(n.statusText) + '</span>' +
    '</div>' +
    '<div class="node-title">' + escapeHtml(n.title) + '</div>' +
    (n.cardMeta ? '<div class="node-meta"><span class="truncate">' + escapeHtml(n.cardMeta) + '</span></div>' : '');
  }

  function computeEdgeGeometry(edge, nodeMap) {
    var from = nodeMap[edge.from];
    var to = nodeMap[edge.to];
    if (!from || !to) return null;
    var fh = from._h || 108;
    var th = to._h || 108;

    if (edge.gutterLeft) {
      var gx1 = from.x;
      var gy1 = from.y + Math.round(fh * 0.65);
      var gx2 = to.x;
      var gy2 = to.y + Math.round(th * 0.35);
      var gx = Math.min(gx1, gx2) - edge.gutterLeft;
      return { d: 'M ' + gx1 + ' ' + gy1 + ' C ' + gx + ' ' + gy1 + ', ' + gx + ' ' + gy2 + ', ' + gx2 + ' ' + gy2, lx: gx - 8, ly: (gy1 + gy2) / 2 };
    }
    if (Math.abs(from.x - to.x) < 60) {
      var down = to.y > from.y;
      var vx1 = from.x + from.w / 2;
      var vy1 = down ? from.y + fh : from.y;
      var vx2 = to.x + to.w / 2;
      var vy2 = down ? to.y : to.y + th;
      var dy = Math.max(24, Math.abs(vy2 - vy1) * 0.45);
      return {
        d: 'M ' + vx1 + ' ' + vy1 + ' C ' + vx1 + ' ' + (down ? vy1 + dy : vy1 - dy) + ', ' + vx2 + ' ' + (down ? vy2 - dy : vy2 + dy) + ', ' + vx2 + ' ' + vy2,
        lx: (vx1 + vx2) / 2,
        ly: (vy1 + vy2) / 2,
      };
    }
    var x1 = from.x + from.w;
    var y1 = from.y + fh / 2;
    var x2 = to.x;
    var y2 = to.y + th / 2;
    var dx = Math.max(36, Math.abs(x2 - x1) * 0.45);
    return {
      d: 'M ' + x1 + ' ' + y1 + ' C ' + (x1 + dx) + ' ' + y1 + ', ' + (x2 - dx) + ' ' + y2 + ', ' + x2 + ' ' + y2,
      lx: (x1 + x2) / 2,
      ly: (y1 + y2) / 2 - 8,
    };
  }

  function renderEdgesFull() {
    var nodeMap = {};
    activeGraph.nodes.forEach(function (n) { nodeMap[n.id] = n; });
    var colorMap = {
      done:    { stroke: 'var(--success)', marker: 'url(#arrow-success)' },
      active:  { stroke: 'var(--primary)', marker: 'url(#arrow-primary)' },
      stale:   { stroke: 'var(--warning)', marker: 'url(#arrow-warning)' },
      blocked: { stroke: 'var(--warning)', marker: 'url(#arrow-warning)' },
      pending: { stroke: 'var(--muted)',   marker: 'url(#arrow-muted)' },
    };

    var svg = '';
    activeGraph.edges.forEach(function (edge, idx) {
      var geom = computeEdgeGeometry(edge, nodeMap);
      if (!geom) return;
      var st = colorMap[edge.state] || colorMap.pending;
      var dim = focusBlockersOnly && edge.state !== 'blocked' && edge.state !== 'stale';
      var op = dim ? 0.14 : edge.state === 'pending' ? 0.42 : 0.86;
      var sw = (edge.state === 'blocked' || edge.state === 'active') ? 2.2 : 1.7;
      var dash = (edge.dashed || edge.state === 'blocked') ? ' stroke-dasharray="6 4"' : '';

      svg += '<path data-edge-path="' + idx + '" d="' + geom.d + '" fill="none" stroke="' + st.stroke + '" stroke-width="' + sw + '" stroke-opacity="' + op + '" marker-end="' + st.marker + '"' + dash + ' />';
      if (edge.label) {
        var tw = edge.label.length * 10 + 18;
        svg += '<g data-edge-label="' + idx + '" transform="translate(' + geom.lx + ', ' + geom.ly + ')" opacity="' + op + '"><rect x="' + (-tw / 2) + '" y="-10" width="' + tw + '" height="20" rx="10" fill="var(--card)" stroke="' + st.stroke + '" stroke-opacity="0.45" stroke-width="1" /><text x="0" y="4" text-anchor="middle" font-size="12" fill="var(--fg)">' + escapeHtml(edge.label) + '</text></g>';
      }
    });
    els.edgeLayer.innerHTML = svg;
  }

  function updateEdgesForNode(nodeId) {
    var nodeMap = {};
    activeGraph.nodes.forEach(function (n) { nodeMap[n.id] = n; });
    activeGraph.edges.forEach(function (edge, idx) {
      if (edge.from !== nodeId && edge.to !== nodeId) return;
      var geom = computeEdgeGeometry(edge, nodeMap);
      if (!geom) return;
      var p = els.edgeLayer.querySelector('[data-edge-path="' + idx + '"]');
      if (p) p.setAttribute('d', geom.d);
      var l = els.edgeLayer.querySelector('[data-edge-label="' + idx + '"]');
      if (l) l.setAttribute('transform', 'translate(' + geom.lx + ', ' + geom.ly + ')');
    });
  }

  function renderCanvas() {
    var d = getActiveDelivery();
    if (!d) return;
    renderCanvasHud(d);
    activeGraph = buildDeliveryGraph(d);

    els.canvasNodes.innerHTML = activeGraph.nodes.map(function (n) {
      var st = statusStyles(n.status);
      var isSel = selectedItemId === n.id;
      var hasBlocker = (n.blockers && n.blockers.length > 0) || n.status === 'blocked' || n.status === 'stale';
      var dim = focusBlockersOnly && !hasBlocker;
      return '<div data-node-id="' + escapeHtml(n.id) + '" class="node-card ' + st.card + (isSel ? ' selected' : '') + (dim ? ' dimmed' : '') + '" style="left:' + n.x + 'px;top:' + n.y + 'px;width:' + n.w + 'px;">' + renderNodeInner(n) + '</div>';
    }).join('');

    activeGraph.nodes.forEach(function (n) {
      var el = els.canvasNodes.querySelector('[data-node-id="' + CSS.escape(n.id) + '"]');
      if (el) n._h = el.offsetHeight;
    });

    runMeasuredAutoLayout(activeGraph);
    applySavedOffsets(activeGraph);

    activeGraph.nodes.forEach(function (n) {
      var el = els.canvasNodes.querySelector('[data-node-id="' + CSS.escape(n.id) + '"]');
      if (el) {
        el.style.left = n.x + 'px';
        el.style.top = n.y + 'px';
      }
    });

    els.canvasWorld.style.width = activeGraph.width + 'px';
    els.canvasWorld.style.height = activeGraph.height + 'px';
    els.canvasEdges.setAttribute('width', String(activeGraph.width));
    els.canvasEdges.setAttribute('height', String(activeGraph.height));

    els.canvasZones.innerHTML = activeGraph.zones.map(function (z) {
      return '<div class="zone-surface" style="left:' + z.x + 'px;top:' + z.y + 'px;width:' + z.w + 'px;height:' + z.h + 'px;"><div class="zone-head"><span class="zone-title">' + escapeHtml(z.title) + '</span><span class="zone-sub mono">' + escapeHtml(z.subtitle) + '</span></div></div>';
    }).join('');

    renderEdgesFull();
    attachNodeListeners();
  }

  function attachNodeListeners() {
    els.canvasNodes.querySelectorAll('[data-node-id]').forEach(function (el) {
      var nodeId = el.dataset.nodeId;
      var node = activeGraph.nodes.find(function (n) { return n.id === nodeId; });
      if (!node) return;

      var sx = 0, sy = 0, ox = 0, oy = 0, dragging = false, moved = false;
      el.addEventListener('pointerdown', function (e) {
        if (e.button !== 0) return;
        e.stopPropagation();
        dragging = true;
        moved = false;
        sx = e.clientX;
        sy = e.clientY;
        ox = node.x;
        oy = node.y;
        el.setPointerCapture(e.pointerId);
      });
      el.addEventListener('pointermove', function (e) {
        if (!dragging) return;
        var dx = (e.clientX - sx) / cam.zoom;
        var dy = (e.clientY - sy) / cam.zoom;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
        if (!moved) return;
        node.x = Math.round(ox + dx);
        node.y = Math.round(oy + dy);
        el.style.left = node.x + 'px';
        el.style.top = node.y + 'px';
        updateEdgesForNode(node.id);
      });
      el.addEventListener('pointerup', function (e) {
        if (!dragging) return;
        dragging = false;
        try { el.releasePointerCapture(e.pointerId); } catch (_) {}
        if (moved) {
          var key = 'delivery:' + activeDeliveryId;
          if (!customNodeOffsets[key]) customNodeOffsets[key] = {};
          customNodeOffsets[key][node.id] = { x: node.x, y: node.y };
        } else {
          openCanvasNodeInspector(node.id);
        }
      });
    });
  }

  // Pan & Cursor-Anchored Wheel Zoom
  (function initViewportInteraction() {
    var panning = false, sx = 0, sy = 0, ox = 0, oy = 0;
    els.canvasViewport.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      if (e.target.closest('[data-node-id]')) return;
      panning = true;
      sx = e.clientX;
      sy = e.clientY;
      ox = cam.x;
      oy = cam.y;
      els.canvasViewport.setPointerCapture(e.pointerId);
    });
    els.canvasViewport.addEventListener('pointermove', function (e) {
      if (!panning) return;
      cam.x = ox + (e.clientX - sx);
      cam.y = oy + (e.clientY - sy);
      scheduleTransform();
    });
    els.canvasViewport.addEventListener('pointerup', function (e) {
      if (!panning) return;
      panning = false;
      try { els.canvasViewport.releasePointerCapture(e.pointerId); } catch (_) {}
    });
    els.canvasViewport.addEventListener('wheel', function (e) {
      e.preventDefault();
      var clampedDelta = Math.max(-100, Math.min(100, e.deltaY));
      var factor = Math.exp(-clampedDelta * (e.ctrlKey ? 0.006 : 0.0022));
      zoomAroundPoint(cam.zoom * factor, e.clientX, e.clientY);
    }, { passive: false });
  })();

  // =========================================================================
  // Scope Transitions
  // =========================================================================
  function drillIntoDelivery(deliveryId) {
    if (activeDeliveryId !== deliveryId) activeDocPath = null;
    activeDeliveryId = deliveryId;
    scope = 'delivery';
    deliveryTab = 'flow';
    closeInspector();
    renderAll();
    requestAnimationFrame(function () {
      fitCanvasToViewport();
      hasFittedDelivery[deliveryId] = true;
    });
  }

  function openMarkdownPreview(deliveryId, filePath) {
    var targetDlv = deliveryId || activeDeliveryId;
    if (activeDeliveryId !== targetDlv) activeDocPath = null;
    activeDeliveryId = targetDlv;
    if (filePath) activeDocPath = filePath;
    scope = 'delivery';
    deliveryTab = 'docs';
    closeInspector();
    renderAll();
  }

  function exitToWorkspace() {
    scope = 'workspace';
    closeInspector();
    renderAll();
  }

  // =========================================================================
  // Right Slide-Over Read-Only Inspector Drawer
  // =========================================================================
  function setDrawerOpen(open) {
    els.drawer.classList.toggle('open', open);
    els.drawerBackdrop.classList.toggle('hidden', !(open && scope === 'workspace'));
  }

  function openCanvasNodeInspector(nodeId) {
    var node = activeGraph.nodes.find(function (n) { return n.id === nodeId; });
    if (!node) return;
    selectedItemId = nodeId;
    els.canvasNodes.querySelectorAll('[data-node-id]').forEach(function (el) {
      el.classList.toggle('selected', el.dataset.nodeId === nodeId);
    });
    setDrawerOpen(true);
    renderInspectorForNode(node);
  }

  function closeInspector() {
    selectedItemId = null;
    currentDrawerNode = null;
    setDrawerOpen(false);
    els.canvasNodes.querySelectorAll('[data-node-id]').forEach(function (el) { el.classList.remove('selected'); });
    els.overviewKanban.querySelectorAll('[data-list-dlv]').forEach(function (el) { el.classList.remove('selected'); });
  }

  function renderInspectorForNode(node) {
    currentDrawerNode = node;
    var st = statusStyles(node.status);
    els.drawerBadge.textContent = node.code;
    els.drawerStatusPill.textContent = node.statusText;
    els.drawerStatusPill.className = 'pill ' + st.pill;
    els.drawerTitle.textContent = node.title;
    els.drawerPath.textContent = node.path;

    var isDeliveryOverview = node.kind === 'delivery-overview';
    var isMdArtifact = typeof node.path === 'string' && node.path.slice(-3) === '.md';
    var targetDlv = node.deliveryId || activeDeliveryId;

    els.drawerFooter.classList.toggle('hidden', !isDeliveryOverview);
    els.btnDrawerFooterDrill.onclick = isDeliveryOverview ? function () { drillIntoDelivery(node.deliveryId); } : null;

    els.btnDrawerOpenMd.classList.toggle('hidden', !isMdArtifact);
    els.btnDrawerOpenMd.onclick = isMdArtifact ? function () { openMarkdownPreview(targetDlv, node.path); } : null;

    document.querySelectorAll('.drawer-tab').forEach(function (btn) {
      if (btn.dataset.dtab === 'overview') {
        btn.textContent = (isDeliveryOverview || !(node.blockers && node.blockers.length)) ? '概览' : '概览与阻塞';
      }
      btn.classList.toggle('active', btn.dataset.dtab === currentDrawerTab);
    });

    if (currentDrawerTab === 'overview') {
      if (isDeliveryOverview) {
        var stagesHtml = node.stages
          ? '<div class="drawer-section"><div class="drawer-section-title">全阶段状态摘要</div><div class="stepper-list">' +
            node.stages.map(function (sg, idx) {
              var s = statusStyles(sg.status);
              var isLast = idx === node.stages.length - 1;
              var railCls = sg.status === 'done' ? 'done' : sg.status === 'active' ? 'active' : '';
              return '<div class="stepper-item">' +
                (isLast ? '' : '<span class="stepper-rail ' + railCls + '"></span>') +
                '<span class="stepper-dot ' + s.dot + '"></span>' +
                '<div class="stepper-box"><span style="font-weight:500;">' + escapeHtml(sg.label) + '</span><span class="pill mono ' + s.pill + '">' + escapeHtml(sg.detail) + '</span></div>' +
              '</div>';
            }).join('') +
            '</div></div>'
          : '';
        els.drawerBody.innerHTML =
          '<div class="drawer-section" style="line-height:1.6;">' + escapeHtml(node.summary) + '</div>' +
          stagesHtml;
        return;
      }

      var showApprovalFields = node.id === 'req' || node.id === 'design' || Boolean(node.approval);
      var approverHtml = node.approval
        ? '<span style="font-weight:500;color:' + (node.approval.valid ? 'var(--success)' : 'var(--warning)') + ';">' + (node.approval.valid ? '✓ ' : '⚠ ') + escapeHtml(node.approval.by) + (node.approval.valid ? '' : '（审批失效，文件在审批后被修改）') + '</span>'
        : '<span style="color:var(--muted);">未审批</span>';
      var approvalHashHtml = node.approval
        ? '<span class="mono">' + escapeHtml(node.approval.hash) + '</span>'
        : '<span class="mono" style="color:var(--muted);">—</span>';

      var confirmation = node.approval ? node.approval.confirmation : node.decisionConfirmation;
      var confirmationHtml = (node.approval || node.id === 'decision')
        ? '<div class="kv-row"><span class="kv-key">' + (node.id === 'decision' ? '确认方式' : '审批方式') + '</span><span class="kv-val"' +
          (weakerConfirmation(confirmation) ? ' style="color:var(--warning);"' : '') + '>' + escapeHtml(confirmationLabel(confirmation)) + '</span></div>'
        : '';

      var updateMetaHtml = (node.updatedAt || node.updatedBy || showApprovalFields || confirmationHtml)
        ? '<div class="drawer-section"><div class="drawer-section-title">' + (showApprovalFields ? '更新与审批信息' : '更新信息') + '</div><div class="kv-list">' +
          '<div class="kv-row"><span class="kv-key">更新时间</span><span class="kv-val mono">' + escapeHtml(formatLocalTime(node.updatedAt)) + '</span></div>' +
          '<div class="kv-row"><span class="kv-key">更新人</span><span class="kv-val">' + escapeHtml(node.updatedBy || '—') + '</span></div>' +
          (showApprovalFields
            ? '<div class="kv-row"><span class="kv-key">审批人</span><span class="kv-val">' + approverHtml + '</span></div>' +
              '<div class="kv-row"><span class="kv-key">审批 hash</span><span class="kv-val">' + approvalHashHtml + '</span></div>'
            : '') +
          confirmationHtml + '</div></div>'
        : '';

      var blockersHtml = (node.blockers && node.blockers.length)
        ? '<div style="display:flex;flex-direction:column;gap:8px;"><div style="font-weight:600;color:var(--warning);">当前阻塞 / 待处理（' + node.blockers.length + '）</div>' +
          node.blockers.map(function (b) {
            return '<div class="blocker-card"><div class="blocker-code mono">' + escapeHtml(b.code) + '</div><div>' + escapeHtml(b.message) + '</div><div style="color:var(--muted);">→ ' + escapeHtml(b.nextStep) + '</div></div>';
          }).join('') +
          '</div>'
        : '';

      var checkGridHtml = (node.checkGrid && node.checkGrid.length)
        ? '<div class="drawer-section"><div class="drawer-section-title">检查项明细</div><div class="check-grid">' +
          node.checkGrid.map(function (c) { return checkChip(c.label, c.state); }).join('') +
          '</div></div>'
        : '';

      var chipsTitle = node.id === 'req' ? '关联需求' : node.id === 'design' ? '设计覆盖' : node.id === 'decision' ? '决策属性' : '关联需求与验收';
      var chipsHtml = (node.chips && node.chips.length)
        ? '<div class="drawer-section"><div class="drawer-section-title">' + chipsTitle + '</div><div class="chips-wrap">' +
          node.chips.map(function (c) { return '<span class="chip-mono mono">' + escapeHtml(c) + '</span>'; }).join('') +
          '</div></div>'
        : '';

      var tasksHtml = (node.tasks && node.tasks.length)
        ? '<div class="drawer-section"><div class="drawer-section-title">Plan 任务与编码明细</div>' +
          node.tasks.map(function (t) {
            var icon = t.state === 'done' ? '✓' : t.state === 'active' ? '●' : '○';
            var color = t.state === 'done' ? 'var(--success)' : t.state === 'active' ? 'var(--primary)' : 'var(--muted)';
            return '<div style="color:' + color + ';' + (t.state === 'active' ? 'font-weight:500;' : '') + '">' + icon + ' ' + escapeHtml(t.name) + '</div>';
          }).join('') +
          '</div>'
        : '';

      els.drawerBody.innerHTML =
        '<div class="drawer-section" style="line-height:1.6;">' + escapeHtml(node.summary) + '</div>' +
        updateMetaHtml +
        blockersHtml +
        checkGridHtml +
        chipsHtml +
        tasksHtml;
      return;
    }

    // Preview tab inside drawer
    function renderDrawerMarkdown(mdSource) {
      if (currentDrawerNode !== node || currentDrawerTab !== 'preview') return;
      var toolbar =
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">' +
          '<div class="seg-group">' +
            '<button data-dmd-mode="rendered" class="seg-btn' + (drawerMdMode === 'rendered' ? ' active' : '') + '">渲染预览</button>' +
            '<button data-dmd-mode="raw" class="seg-btn' + (drawerMdMode === 'raw' ? ' active' : '') + '">原文</button>' +
          '</div>' +
          '<div style="display:flex;align-items:center;gap:10px;">' +
            '<button id="btn-drawer-copy-md" class="link-btn">复制原文</button>' +
            (isMdArtifact ? '<button id="btn-drawer-full-md" class="pill tint-primary" style="border:0;cursor:pointer;">全屏预览 ↗</button>' : '') +
          '</div>' +
        '</div>';

      var bodyHtml = drawerMdMode === 'rendered'
        ? '<div class="drawer-section md-prose md-compact">' + renderMarkdownHtml(mdSource) + '</div>'
        : '<pre class="drawer-section mono" style="margin:0;overflow-x:auto;white-space:pre-wrap;color:var(--code-fg);line-height:1.6;">' + escapeHtml(mdSource) + '</pre>';

      els.drawerBody.innerHTML = toolbar + bodyHtml;
      els.drawerBody.querySelectorAll('[data-dmd-mode]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          drawerMdMode = btn.dataset.dmdMode;
          renderDrawerMarkdown(mdSource);
        });
      });
      document.getElementById('btn-drawer-copy-md').addEventListener('click', function () {
        copyText(mdSource, '已复制 Markdown 原文');
      });
      var fullBtn = document.getElementById('btn-drawer-full-md');
      if (fullBtn) {
        fullBtn.addEventListener('click', function () { openMarkdownPreview(targetDlv, node.path); });
      }
    }

    if (isMdArtifact) {
      els.drawerBody.innerHTML = '<div class="drawer-section" style="color:var(--muted);">正在加载 ' + escapeHtml(node.path) + ' ...</div>';
      fetchMarkdown(targetDlv, node.path).then(function (res) {
        renderDrawerMarkdown(res.content);
      });
    } else {
      renderDrawerMarkdown(node.markdown || '# 暂无内容');
    }
  }

  // =========================================================================
  // LEVEL 2: Markdown Document Preview Reader
  // =========================================================================
  function renderDocsView() {
    var d = getActiveDelivery();
    if (!d) return;
    var files = d.markdownFiles || [];
    if (!activeDocPath || !files.some(function (f) { return f.path === activeDocPath; })) {
      activeDocPath = files[0] ? files[0].path : null;
    }
    var activeFile = files.find(function (f) { return f.path === activeDocPath; }) || files[0];
    document.getElementById('docs-count-badge').textContent = files.length + ' 个';
    if (!activeFile) {
      document.getElementById('docs-tree-list').innerHTML = '<div class="empty-slot">暂无 .md 文档</div>';
      document.getElementById('docs-reader-card').innerHTML = '<div style="color:var(--muted);">该交付下暂无可预览文档。</div>';
      return;
    }

    var q = docSearchQuery.trim().toLowerCase();
    var filtered = q
      ? files.filter(function (f) { return (f.group + ' ' + f.name + ' ' + f.title + ' ' + f.path + ' ' + f.code).toLowerCase().indexOf(q) >= 0; })
      : files;

    var groups = [];
    var groupMap = {};
    filtered.forEach(function (f) {
      if (!groupMap[f.group]) {
        groupMap[f.group] = [];
        groups.push(f.group);
      }
      groupMap[f.group].push(f);
    });

    var treeEl = document.getElementById('docs-tree-list');
    if (filtered.length === 0) {
      treeEl.innerHTML = '<div class="empty-slot">没有匹配的 .md 文档</div>';
    } else {
      treeEl.innerHTML = groups.map(function (groupName) {
        return '<div><div class="docs-group-label truncate" title="' + escapeHtml(groupName) + '">' + escapeHtml(groupName) + '</div><div class="docs-group-items">' +
          groupMap[groupName].map(function (f) {
            var st = statusStyles(f.status);
            var isAct = f.path === activeFile.path;
            return '<button data-doc-path="' + escapeHtml(f.path) + '" class="doc-tree-item' + (isAct ? ' active' : '') + '">' +
              '<span class="doc-tree-left"><span class="dot ' + st.dot + '"></span><span class="mono truncate" style="font-weight:500;">' + escapeHtml(f.name) + '</span></span>' +
              '<span class="doc-tree-status truncate">' + escapeHtml(f.exists || f.statusText === '路径不安全' ? f.statusText : '未创建') + '</span>' +
            '</button>';
          }).join('') +
        '</div></div>';
      }).join('');

      treeEl.querySelectorAll('[data-doc-path]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          activeDocPath = btn.dataset.docPath;
          renderDocsView();
          var sc = document.getElementById('docs-scroll-container');
          if (sc) sc.scrollTop = 0;
        });
      });
    }

    var mobileSel = document.getElementById('docs-mobile-select');
    mobileSel.innerHTML = files.map(function (f) {
      var shortPath = f.path.replace('sdd/deliveries/' + d.id + '/', '');
      return '<option value="' + escapeHtml(f.path) + '"' + (f.path === activeFile.path ? ' selected' : '') + '>' + escapeHtml(shortPath + ' (' + f.statusText + ')') + '</option>';
    }).join('');

    var st = statusStyles(activeFile.status);
    document.getElementById('docs-active-badge').textContent = activeFile.code;
    var statusEl = document.getElementById('docs-active-status');
    statusEl.textContent = activeFile.exists ? activeFile.statusText : '尚未创建';
    statusEl.className = 'pill ' + st.pill;
    document.getElementById('docs-active-path').textContent = activeFile.path;

    var apprEl = document.getElementById('docs-active-approval');
    if (activeFile.approval) {
      apprEl.textContent = (activeFile.approval.valid ? '✓ ' : '⚠ ') + activeFile.approval.by + (activeFile.approval.valid ? '' : ' · 审批失效，文件在审批后被修改') + ' · ' + activeFile.approval.hash +
        ' · ' + confirmationLabel(activeFile.approval.confirmation);
      apprEl.style.color = weakerConfirmation(activeFile.approval.confirmation) ? 'var(--warning)' : '';
      apprEl.classList.remove('hidden');
    } else {
      apprEl.classList.add('hidden');
    }

    document.getElementById('docs-mode-rendered').classList.toggle('active', docViewMode === 'rendered');
    document.getElementById('docs-mode-raw').classList.toggle('active', docViewMode === 'raw');

    var readerEl = document.getElementById('docs-reader-card');
    var tocEl = document.getElementById('docs-toc-list');
    var requestedPath = activeFile.path;
    readerEl.innerHTML = '<div style="color:var(--muted);font-size:12px;">正在加载文档内容...</div>';

    fetchMarkdown(d.id, activeFile.path).then(function (res) {
      if (activeDocPath !== requestedPath || scope !== 'delivery' || deliveryTab !== 'docs') return;
      var md = res.content;
      if (docViewMode === 'rendered') {
        readerEl.innerHTML = '<div class="md-prose">' + renderMarkdownHtml(md) + '</div>';
        var toc = extractMarkdownToc(md);
        tocEl.innerHTML = toc.length
          ? toc.map(function (h) {
              return '<button data-toc-id="' + h.id + '" class="toc-btn truncate toc-l' + h.level + '">' + escapeHtml(h.text) + '</button>';
            }).join('')
          : '<div style="padding:6px 8px;color:var(--muted);font-size:12px;">无章节大纲</div>';
        tocEl.querySelectorAll('[data-toc-id]').forEach(function (btn) {
          btn.addEventListener('click', function () {
            var target = document.getElementById(btn.dataset.tocId);
            if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
          });
        });
      } else {
        var rawLines = String(md || '').split('\\n');
        readerEl.innerHTML = '<div style="overflow-x:auto;"><table class="raw-table mono"><tbody>' +
          rawLines.map(function (ln, idx) {
            return '<tr><td class="raw-ln">' + (idx + 1) + '</td><td class="raw-code">' + (escapeHtml(ln) || ' ') + '</td></tr>';
          }).join('') +
          '</tbody></table></div>';
        tocEl.innerHTML = '<div style="padding:6px 8px;color:var(--muted);font-size:12px;line-height:1.6;">当前为原文模式（共 ' + rawLines.length + ' 行），切换「渲染预览」可查看交互大纲。</div>';
      }
    });
  }

  // =========================================================================
  // LEVEL 2: Delivery Event Audit Timeline
  // =========================================================================
  function renderEventsView() {
    var d = getActiveDelivery();
    if (!d) return;
    document.getElementById('events-heading').textContent = d.id + ' · ' + d.title + ' — 审计事件时间线';
    document.getElementById('audit-event-path').textContent = '.sdd/events/' + d.id + '.jsonl';
    var toneDot = { success: 'dot-success', primary: 'dot-primary', warning: 'dot-warning', muted: 'dot-muted' };

    var listEl = document.getElementById('audit-timeline-list');
    if (!d.events || d.events.length === 0) {
      listEl.innerHTML = '<div class="empty-slot">暂无事件记录</div>';
      return;
    }
    listEl.innerHTML = d.events.map(function (ev) {
      return '<div class="event-row">' +
        '<span class="event-dot ' + (toneDot[ev.tone] || 'dot-muted') + '"></span>' +
        '<div class="event-box">' +
          '<div class="event-box-top"><span class="mono" style="font-weight:600;">' + escapeHtml(ev.type) + '</span><span class="mono" style="color:var(--muted);">' + escapeHtml(formatLocalTime(ev.time)) + '</span></div>' +
          '<div>' + escapeHtml(ev.detail) + '</div>' +
          '<div style="color:var(--muted);">执行主体：' + escapeHtml(ev.actor) + '</div>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  // =========================================================================
  // Global Render, Live Sync & Controls
  // =========================================================================
  function renderAll() {
    var configBanner = document.getElementById('config-error');
    configBanner.classList.toggle('hidden', !snapshot.configError);
    configBanner.textContent = snapshot.configError ? '项目配置错误 · ' + snapshot.configError.message : '';

    renderTopChrome();
    if (scope === 'workspace') renderOverviewKanban();
    if (isCanvasVisible()) renderCanvas();
    if (scope === 'delivery' && deliveryTab === 'docs') renderDocsView();
    if (scope === 'delivery' && deliveryTab === 'events') renderEventsView();

    // Live-refresh open inspector drawer if active
    if (currentDrawerNode) {
      if (currentDrawerNode.kind === 'delivery-overview') {
        var dlv = deliveryMap[currentDrawerNode.deliveryId];
        if (dlv) renderInspectorForNode(makeDeliveryOverviewNode(dlv));
        else closeInspector();
      } else if (isCanvasVisible()) {
        var refreshed = activeGraph.nodes.find(function (n) { return n.id === currentDrawerNode.id; });
        if (refreshed) renderInspectorForNode(refreshed);
        else closeInspector();
      }
    }
  }

  function copyText(text, toastMsg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(function () {});
    }
    showToast(toastMsg);
  }

  function loadSnapshot(isLiveRefresh) {
    return fetch('/api/snapshot', { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('Snapshot request failed');
        return res.json();
      })
      .then(function (data) {
        snapshot = data;
        deliveryMap = {};
        (snapshot.deliveries || []).forEach(function (d) { deliveryMap[d.id] = d; });
        if (isLiveRefresh) mdCache = {};
        renderAll();
        if (isCanvasVisible() && activeDeliveryId && !hasFittedDelivery[activeDeliveryId]) {
          requestAnimationFrame(function () {
            fitCanvasToViewport();
            hasFittedDelivery[activeDeliveryId] = true;
          });
        }
      })
      .catch(function () {
        showToast('读取本地快照失败');
      });
  }

  function setLiveState(connected) {
    els.livePill.className = 'live-pill ' + (connected ? 'tint-success' : 'tint-warning');
    els.liveDot.className = 'dot ' + (connected ? 'dot-success' : 'dot-warning');
    els.liveLabel.textContent = connected ? '实时' : '重连中';
  }

  function connectSse() {
    if (typeof EventSource === 'undefined') return;
    var es = new EventSource('/api/events');
    es.addEventListener('connected', function () { setLiveState(true); });
    es.addEventListener('update', function () {
      setLiveState(true);
      loadSnapshot(true);
    });
    es.onerror = function () { setLiveState(false); };
  }

  // Event Listeners
  document.getElementById('btn-home').addEventListener('click', exitToWorkspace);
  document.getElementById('overview-search').addEventListener('input', function (e) {
    overviewQuery = e.target.value;
    renderOverviewKanban();
  });
  els.drawerBackdrop.addEventListener('click', closeInspector);
  document.getElementById('btn-close-drawer').addEventListener('click', closeInspector);
  document.getElementById('btn-copy-path').addEventListener('click', function () {
    var p = els.drawerPath.textContent;
    copyText(p, '已复制路径：' + p);
  });
  document.querySelectorAll('.drawer-tab').forEach(function (btn) {
    btn.addEventListener('click', function () {
      currentDrawerTab = btn.dataset.dtab;
      if (currentDrawerNode) renderInspectorForNode(currentDrawerNode);
    });
  });

  els.btnFilterBlockers.addEventListener('click', function () {
    focusBlockersOnly = !focusBlockersOnly;
    els.btnFilterBlockers.classList.toggle('active-warn', focusBlockersOnly);
    if (isCanvasVisible()) renderCanvas();
  });

  document.getElementById('zoom-in').addEventListener('click', function () {
    var r = els.canvasViewport.getBoundingClientRect();
    zoomAroundPoint(cam.zoom * 1.15, r.left + r.width / 2, r.top + r.height / 2);
  });
  document.getElementById('zoom-out').addEventListener('click', function () {
    var r = els.canvasViewport.getBoundingClientRect();
    zoomAroundPoint(cam.zoom / 1.15, r.left + r.width / 2, r.top + r.height / 2);
  });
  document.getElementById('zoom-fit').addEventListener('click', fitCanvasToViewport);
  document.getElementById('layout-reset').addEventListener('click', function () {
    delete customNodeOffsets['delivery:' + activeDeliveryId];
    renderCanvas();
    fitCanvasToViewport();
    showToast('已恢复自动布局');
  });

  document.getElementById('docs-search-input').addEventListener('input', function (e) {
    docSearchQuery = e.target.value;
    renderDocsView();
  });
  document.getElementById('docs-mobile-select').addEventListener('change', function (e) {
    activeDocPath = e.target.value;
    renderDocsView();
  });
  document.getElementById('docs-mode-rendered').addEventListener('click', function () {
    docViewMode = 'rendered';
    renderDocsView();
  });
  document.getElementById('docs-mode-raw').addEventListener('click', function () {
    docViewMode = 'raw';
    renderDocsView();
  });
  document.getElementById('docs-copy-path').addEventListener('click', function () {
    var p = document.getElementById('docs-active-path').textContent;
    copyText(p, '已复制路径：' + p);
  });
  document.getElementById('docs-copy-raw').addEventListener('click', function () {
    var d = getActiveDelivery();
    if (!d || !activeDocPath) return;
    fetchMarkdown(d.id, activeDocPath).then(function (res) {
      copyText(res.content, '已复制文档原文');
    });
  });

  window.addEventListener('keydown', function (e) {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
    if (e.key === 'Escape') {
      if (selectedItemId) closeInspector();
      else if (scope === 'delivery') exitToWorkspace();
    } else if ((e.key === '=' || e.key === '+') && isCanvasVisible()) {
      var r1 = els.canvasViewport.getBoundingClientRect();
      zoomAroundPoint(cam.zoom * 1.12, r1.left + r1.width / 2, r1.top + r1.height / 2);
    } else if (e.key === '-' && isCanvasVisible()) {
      var r2 = els.canvasViewport.getBoundingClientRect();
      zoomAroundPoint(cam.zoom / 1.12, r2.left + r2.width / 2, r2.top + r2.height / 2);
    } else if (e.key === '0' && isCanvasVisible()) {
      fitCanvasToViewport();
    }
  });

  // Boot
  loadSnapshot(false);
  connectSse();
})();
`;
