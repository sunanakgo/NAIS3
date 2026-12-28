import type { GenerationQueue } from '../queue/generation-queue'

export interface IpcContext {
  dbVersion: number
  queue: GenerationQueue
}
