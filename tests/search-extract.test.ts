import { describe, expect, it } from 'vitest'
import {
  canMatchSearchHistory,
  canonicalArtist,
  extractArtists,
  isDefiniteSearchModel,
  normalizeSearchModel,
  normalizeSearchText,
  searchDocumentFromMetadata,
  searchDocumentFromPayload,
  searchDocumentWithHistory
} from '../src/shared/search-extract'

describe('search text normalization', () => {
  it('drops weights and emphasis and treats underscores as spaces', () => {
    expect(normalizeSearchText('1.2::Blue_Eyes::, {long hair}, [smile], -0.5::bad::')).toBe(
      'blue eyes , long hair , smile , bad'
    )
  })

  it('canonicalizes artist names with underscores', () => {
    expect(canonicalArtist(' Mika Pikazo ')).toBe('mika_pikazo')
  })

  it('extracts artist tags from weighted, braced and repeated prompts', () => {
    expect(
      extractArtists([
        '1girl, artist:wlop, 1.3::artist:Mika Pikazo::, {artist:ask_(askzy)}',
        'artist:WLOP, solo'
      ])
    ).toEqual(['wlop', 'mika_pikazo', 'ask_askzy'])
  })
})

describe('search model normalization', () => {
  it('keeps V5 Full and V5 Full Medium apart and drops the inpainting suffix', () => {
    expect(normalizeSearchModel('nai-diffusion-5-full')).toBe('nai-diffusion-5-full')
    expect(normalizeSearchModel('nai-diffusion-5-full-medium')).toBe('nai-diffusion-5-full-medium')
    expect(normalizeSearchModel('nai-diffusion-5-full-medium-inpainting')).toBe(
      'nai-diffusion-5-full-medium'
    )
    expect(normalizeSearchModel('nai-diffusion-4-5-curated-inpainting')).toBe(
      'nai-diffusion-4-5-curated'
    )
  })

  it('maps NovelAI PNG Source hashes to their exact variants', () => {
    // 실제 NovelAI 출력 PNG에서 확인한 Source 값
    const sources: Record<string, string> = {
      'NovelAI Diffusion V5 DB276663': 'nai-diffusion-5-curated',
      'NovelAI Diffusion V5 0ADF9AB7': 'nai-diffusion-5-full',
      'NovelAI Diffusion V5 70AB5786': 'nai-diffusion-5-full-medium',
      'NovelAI Diffusion V4.5 C02D4F98': 'nai-diffusion-4-5-curated',
      'NovelAI Diffusion V4.5 4BDE2A90': 'nai-diffusion-4-5-full',
      'NovelAI Diffusion V4.5 1229B44F': 'nai-diffusion-4-5-full',
      'NovelAI Diffusion V4 7ABFFA2A': 'nai-diffusion-4-curated-preview',
      'NovelAI Diffusion V4 37442FCA': 'nai-diffusion-4-full',
      'Stable Diffusion XL 7BCCAA2C': 'nai-diffusion-3',
      'Stable Diffusion XL 37C2B166': 'nai-diffusion-furry-3'
    }
    for (const [source, model] of Object.entries(sources)) {
      expect(normalizeSearchModel(source)).toBe(model)
    }
  })

  it('falls back to the version when a Source hash is unknown', () => {
    expect(normalizeSearchModel('NovelAI Diffusion V5 FFFFFFFF')).toBe('nai-diffusion-5-unknown')
    expect(normalizeSearchModel('NovelAI Diffusion V4.5 FFFFFFFF')).toBe(
      'nai-diffusion-4-5-unknown'
    )
    expect(normalizeSearchModel('NovelAI Diffusion V4 FFFFFFFF')).toBe('nai-diffusion-4-unknown')
    expect(normalizeSearchModel('Stable Diffusion XL FFFFFFFF')).toBe('nai-diffusion-3-unknown')
    expect(normalizeSearchModel('NovelAI Diffusion V5')).toBe('nai-diffusion-5-unknown')
  })

  it('does not read a known hash under the wrong version', () => {
    // V4.5 Curated 해시라도 접두사가 다른 버전이면 그 해시를 믿지 않는다
    expect(normalizeSearchModel('NovelAI Diffusion V4 C02D4F98')).toBe('nai-diffusion-4-unknown')
  })

  it('returns null for unknown or empty sources', () => {
    expect(normalizeSearchModel('')).toBeNull()
    expect(normalizeSearchModel(null)).toBeNull()
    expect(normalizeSearchModel('Some Other Model')).toBeNull()
    expect(normalizeSearchModel('NovelAI Diffusion V40 FFFFFFFF')).toBeNull()
  })
})

describe('search documents', () => {
  it('reads prompt, characters, names and model from a generation payload', () => {
    const payload = JSON.stringify({
      action: 'generate',
      input: '1girl, artist:wlop, Blue_Eyes',
      model: 'nai-diffusion-4-5-full-inpainting',
      parameters: {
        seed: 123,
        v4_prompt: {
          caption: {
            base_caption: 'ignored when input exists',
            char_captions: [{ char_caption: 'girl, red hair, artist:foo' }]
          }
        },
        characterPrompts: [{ prompt: 'girl, red hair, artist:foo' }]
      },
      nais3: { characterNames: ['아리스'] }
    })
    const doc = searchDocumentFromPayload(payload, { kind: 'inpaint', seed: null })
    expect(doc).toEqual({
      kind: 'inpaint',
      modelId: 'nai-diffusion-4-5-full',
      seed: 123,
      promptText: '1girl, artist:wlop, blue eyes',
      artistText: 'wlop foo',
      characterText: '아리스, girl, red hair, artist:foo',
      nameText: ''
    })
  })

  it('prefers the row seed and survives broken or empty payloads', () => {
    expect(searchDocumentFromPayload('{not json', { kind: 'upscale', seed: 7 })).toEqual({
      kind: 'upscale',
      modelId: null,
      seed: 7,
      promptText: '',
      artistText: '',
      characterText: '',
      nameText: ''
    })
    const doc = searchDocumentFromPayload(JSON.stringify({ parameters: { seed: 5 } }), {
      kind: 't2i',
      seed: 9,
      name: 'Cover_Final.png'
    })
    expect(doc.seed).toBe(9)
    expect(doc.nameText).toBe('cover final.png')
  })

  it('falls back to the base caption when there is no input', () => {
    const payload = JSON.stringify({
      parameters: { v4_prompt: { caption: { base_caption: 'scenery, artist:bar' } } }
    })
    const doc = searchDocumentFromPayload(payload, { kind: 'scene', seed: null })
    expect(doc.promptText).toBe('scenery, artist:bar')
    expect(doc.artistText).toBe('bar')
  })

  it('builds a document from PNG metadata, or the name alone without it', () => {
    const doc = searchDocumentFromMetadata(
      {
        prompt: 'artist:wlop, night sky',
        seed: 42,
        model: 'nai-diffusion-5-curated',
        characterPrompts: [{ prompt: 'boy, black hair' }]
      } as never,
      { name: 'sky.png' }
    )
    expect(doc).toMatchObject({
      kind: null,
      modelId: 'nai-diffusion-5-curated',
      seed: 42,
      promptText: 'artist:wlop, night sky',
      artistText: 'wlop',
      characterText: 'boy, black hair',
      nameText: 'sky.png'
    })
    expect(searchDocumentFromMetadata(null, { name: 'a.png' })).toMatchObject({
      modelId: null,
      seed: null,
      promptText: '',
      nameText: 'a.png'
    })
  })

  describe('history details for library PNGs', () => {
    const meta = (model: string, character = 'girl, red hair'): never =>
      ({
        prompt: '1girl, artist:wlop',
        seed: 42,
        model,
        characterPrompts: [{ prompt: character }]
      }) as never
    const history = (model: string): { kind: string; payloadJson: string } => ({
      kind: 'inpaint',
      payloadJson: JSON.stringify({
        input: '1girl, artist:wlop',
        model,
        parameters: {
          v4_prompt: { caption: { char_captions: [{ char_caption: 'girl, red hair' }] } }
        },
        nais3: { characterNames: ['아리스'] }
      })
    })

    it('borrows the kind and character names but keeps the PNG prompt and model', () => {
      expect(
        searchDocumentWithHistory(
          meta('NovelAI Diffusion V4.5 4BDE2A90'),
          { name: 'a.png' },
          history('nai-diffusion-4-5-full-inpainting')
        )
      ).toEqual({
        kind: 'inpaint',
        modelId: 'nai-diffusion-4-5-full',
        seed: 42,
        promptText: '1girl, artist:wlop',
        artistText: 'wlop',
        characterText: '아리스, girl, red hair',
        nameText: 'a.png'
      })
    })

    it('takes the variant from history when the PNG knows only the version', () => {
      expect(
        searchDocumentWithHistory(
          meta('NovelAI Diffusion V4.5 FFFFFFFF'),
          {},
          history('nai-diffusion-4-5-curated')
        )?.modelId
      ).toBe('nai-diffusion-4-5-curated')
    })

    it('refuses records of another model, version or character set', () => {
      expect(
        searchDocumentWithHistory(
          meta('NovelAI Diffusion V4.5 4BDE2A90'),
          {},
          history('nai-diffusion-4-5-curated')
        )
      ).toBeNull()
      expect(
        searchDocumentWithHistory(
          meta('NovelAI Diffusion V4.5 FFFFFFFF'),
          {},
          history('nai-diffusion-4-full')
        )
      ).toBeNull()
      expect(
        searchDocumentWithHistory(
          meta('NovelAI Diffusion V4.5 4BDE2A90', 'boy'),
          {},
          history('nai-diffusion-4-5-full')
        )
      ).toBeNull()
    })

    it('only matches documents with a real seed and prompt', () => {
      const doc = searchDocumentFromMetadata(meta('NovelAI Diffusion V4.5 4BDE2A90'), {})
      expect(canMatchSearchHistory(doc)).toBe(true)
      expect(canMatchSearchHistory({ ...doc, seed: 0 })).toBe(false)
      expect(canMatchSearchHistory({ ...doc, seed: null })).toBe(false)
      expect(canMatchSearchHistory({ ...doc, promptText: '' })).toBe(false)
      expect(isDefiniteSearchModel('nai-diffusion-4-5-full')).toBe(true)
      expect(isDefiniteSearchModel('nai-diffusion-4-5-unknown')).toBe(false)
      expect(isDefiniteSearchModel(null)).toBe(false)
    })
  })
})
