const FALLBACK_CSS = [
  '.dsh-delete-session-row{display:flex;align-items:center;gap:8px;width:100%;padding:6px 10px;border:0;background:0 0;color:inherit;font:inherit;text-align:left;cursor:pointer;border-radius:6px}',
  '.dsh-delete-session-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.16))}',
  '.dsh-delete-session-overlay{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.4)}',
  '.dsh-delete-session-card{max-width:420px;padding:20px;border-radius:12px;background:var(--dsw-alias-bg-elevated,#fff);color:var(--dsw-alias-label-primary,#111);box-shadow:0 12px 40px rgba(0,0,0,.28)}',
  '.dsh-delete-session-card h2{margin:0 0 8px;font-size:15px}',
  '.dsh-delete-session-card p{margin:0;font-size:13px;line-height:1.5}',
  '.dsh-delete-session-error{margin-top:10px;font-size:12px;color:#d9503f;word-break:break-word}',
  '.dsh-delete-session-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:18px}',
  '.dsh-delete-session-actions button{padding:5px 12px;border-radius:8px;border:1px solid rgba(127,127,127,.4);background:0 0;color:inherit;font:inherit;cursor:pointer}',
].join('')

/** Insert the fallback stylesheet once for this plugin's lifetime. */
export function insertFallbackCss() {
  if (typeof document === 'undefined') return
  if (document.querySelector("style[data-plugin-css='dsh-plugin-delete-session']") !== null) return
  const tag = document.createElement('style')
  tag.dataset.pluginCss = 'dsh-plugin-delete-session'
  tag.textContent = FALLBACK_CSS
  document.head.appendChild(tag)
}
