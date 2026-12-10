/** IPC 抛出的错误可能不是 Error 实例（跨进程只保留 message），统一转成可读文案 */
export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
