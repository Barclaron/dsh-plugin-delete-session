export const MENU_SLOT = 'sidebar.workspaces.session.menu.item'
export const OVERLAY_SLOT = 'shell.overlay'
/** Host route, resolved against the page base URI. */
export const DELETE_ROUTE = 'api/session.delete'
export const CONFIRM_TITLE = '删除对话'

export function confirmBody(title) {
  return `将永久删除「${title}」的完整会话日志（含其子代理与侧边对话）与投影缓存；全文索引条目会随平台索引维护移除，且无法恢复。`
    + '若它还有正在运行的工作，会先自动停止，不再单独询问。'
}
