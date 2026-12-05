import type { Tokenizer } from '@huggingface/tokenizers'

/** Qwen 3.5 토큰 수 — 파일을 읽지 않는 순수 부분 (안드로이드 앱의 브라우저 번들도 쓴다) */
export function countWithQwenTokenizer(tokenizer: Tokenizer, texts: string[]): number[] {
  return texts.map((text) => tokenizer.encode(text, { add_special_tokens: false }).ids.length)
}
