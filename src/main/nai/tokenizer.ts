import { app } from 'electron'
import { readFileSync } from 'fs'
import { join } from 'path'
import { buildT5Vocab, countT5Tokens, type T5TokenizerDef, type T5Vocab } from './t5-tokenizer-core'

/** T5 토큰 카운트 (V4/4.5) — 알고리즘은 t5-tokenizer-core, 여기서는 앱 리소스만 읽는다 */

let vocab: T5Vocab | null = null

function load(): T5Vocab {
  vocab ??= buildT5Vocab(
    JSON.parse(
      readFileSync(join(app.getAppPath(), 'resources', 't5_tokenizer.json'), 'utf-8')
    ) as T5TokenizerDef
  )
  return vocab
}

export function countTokens(text: string): number {
  return countT5Tokens(load(), text)
}
