import { spawn } from 'node:child_process';

export { buildWorkspaceSnapshot, readDeliveryMarkdownFile } from './read-model.js';
export type {
  UiApprovalView,
  UiBlockerView,
  UiCheckItemState,
  UiDeliveryView,
  UiEventView,
  UiMarkdownFileEntry,
  UiNodeStatus,
  UiPlanTaskView,
  UiSimpleStatusKey,
  UiSpecView,
  UiWorkspaceSnapshot,
} from './read-model.js';
export { renderUiHtml } from './frontend-html.js';
export { startUiServer } from './server.js';
export type { StartUiServerOptions, UiServerHandle } from './server.js';

export function openUrlInBrowser(url: string): void {
  const platform = process.platform;
  let command: string;
  let args: string[];
  if (platform === 'darwin') {
    command = 'open';
    args = [url];
  } else if (platform === 'win32') {
    command = 'cmd';
    args = ['/c', 'start', '', url];
  } else {
    command = 'xdg-open';
    args = [url];
  }

  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.on('error', () => {
      // Ignore browser launch failures on headless machines; URL is printed to stdout.
    });
    child.unref();
  } catch {
    // Ignore browser launch failures on headless machines.
  }
}
