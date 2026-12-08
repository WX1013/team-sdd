export function uiErrorMessage(code: string): string {
  switch (code) {
    case 'PROJECT_PATH_UNSAFE':
      return '路径不安全，请使用项目内的普通文件或目录。';
    case 'ARTIFACT_TOO_LARGE':
      return 'Markdown 预览限制为 2 MiB。';
    case 'INVALID_DELIVERY_ID':
      return 'Delivery ID 格式无效。';
    case 'PROJECT_CONFIG_INVALID':
      return '无法读取 .sdd/config.yaml，已使用默认设置。';
    case 'DELIVERY_ID_MISMATCH':
    case 'INVALID_DELIVERY_METADATA':
      return '无法读取有效的 Delivery 元数据。';
    case 'INVALID_EVENT_LOG':
      return '无法读取有效的 Delivery 事件日志。';
    default:
      return '无法读取该 Delivery。';
  }
}
