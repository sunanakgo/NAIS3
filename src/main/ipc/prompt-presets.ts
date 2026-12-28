import {
  listPromptPresets,
  createPromptPreset,
  updatePromptPreset,
  deletePromptPreset,
  duplicatePromptPreset,
  reorderPromptPresets
} from '../prompts/repo'
import { handle } from './handle'

export function registerPromptPresetHandlers(): void {
  handle('promptPresets:list', () => ({ items: listPromptPresets() }))
  handle('promptPresets:create', ({ name, prompt, negativePrompt, params }) => ({
    id: createPromptPreset(name, prompt, negativePrompt, params)
  }))
  handle('promptPresets:update', ({ id, patch }) => {
    updatePromptPreset(id, patch)
  })
  handle('promptPresets:delete', ({ id }) => {
    deletePromptPreset(id)
  })
  handle('promptPresets:duplicate', ({ id }) => ({ id: duplicatePromptPreset(id) }))
  handle('promptPresets:reorder', ({ ids }) => {
    reorderPromptPresets(ids)
  })
}
