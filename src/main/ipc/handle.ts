import { ipcMain } from 'electron'
import type { IpcMainInvokeEvent } from 'electron'
import type { IpcInvokeMap } from '../../shared/types'

/** IpcInvokeMap 계약을 강제하는 handle 등록 헬퍼 */
export function handle<C extends keyof IpcInvokeMap>(
  channel: C,
  handler: (
    req: IpcInvokeMap[C]['req'],
    event: IpcMainInvokeEvent
  ) => Promise<IpcInvokeMap[C]['res']> | IpcInvokeMap[C]['res']
): void {
  ipcMain.handle(channel, (event, req) => handler(req, event))
}
