import { expandMaskBlocks, maskBlockGrid } from '@shared/inpaint-mask'
import { directorReferenceBucket, referenceCanvasSize } from '@shared/precise-reference'
import type { GatewayImageOps } from '../../../../gateway/routes'

/**
 * Canvas stand-ins for the sharp operations the gateway needs, for the Android WebView.
 * Canvas PNG output carries no text chunks, so metadata is dropped as with sharp.
 */

function decode(image: Buffer): Promise<ImageBitmap> {
  return createImageBitmap(new Blob([new Uint8Array(image)]))
}

function surface(
  width: number,
  height: number
): { canvas: OffscreenCanvas; context: OffscreenCanvasRenderingContext2D } {
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas 2D is not available')
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = 'high'
  return { canvas, context }
}

async function png(canvas: OffscreenCanvas): Promise<Buffer> {
  const blob = await canvas.convertToBlob({ type: 'image/png' })
  return Buffer.from(await blob.arrayBuffer())
}

/** Decodes the image, draws it on a new canvas and returns the canvas as PNG */
async function redraw(
  image: Buffer,
  size: (width: number, height: number) => { width: number; height: number },
  draw: (context: OffscreenCanvasRenderingContext2D, bitmap: ImageBitmap) => void
): Promise<Buffer> {
  const bitmap = await decode(image)
  try {
    const target = size(bitmap.width, bitmap.height)
    const { canvas, context } = surface(target.width, target.height)
    draw(context, bitmap)
    return await png(canvas)
  } finally {
    bitmap.close()
  }
}

async function prepareReference(image: Buffer, mode: 'canvas' | 'bucket'): Promise<string> {
  if (mode === 'bucket') {
    const output = await redraw(
      image,
      (width, height) => directorReferenceBucket(width, height),
      (context, bitmap) => {
        const bucket = directorReferenceBucket(bitmap.width, bitmap.height)
        if (bucket.unchanged) context.drawImage(bitmap, 0, 0)
        // Scale to cover the bucket, then crop the center
        else
          context.drawImage(
            bitmap,
            -bucket.left,
            -bucket.top,
            bucket.resizeWidth,
            bucket.resizeHeight
          )
      }
    )
    return output.toString('base64')
  }

  const output = await redraw(image, referenceCanvasSize, (context, bitmap) => {
    const { width, height } = context.canvas
    const scale = Math.min(width / bitmap.width, height / bitmap.height)
    const drawWidth = Math.round(bitmap.width * scale)
    const drawHeight = Math.round(bitmap.height * scale)
    const left = Math.floor((width - drawWidth) / 2)
    const top = Math.floor((height - drawHeight) / 2)
    // Black padding around the image; the image area keeps its own transparency
    context.fillStyle = '#000000'
    context.fillRect(0, 0, width, height)
    context.clearRect(left, top, drawWidth, drawHeight)
    context.drawImage(bitmap, left, top, drawWidth, drawHeight)
  })
  return output.toString('base64')
}

/** The desktop app's mask normalization (src/main/images/inpaint-mask.ts) on a canvas */
async function normalizeMask(maskBase64: string, width: number, height: number): Promise<string> {
  const bitmap = await decode(Buffer.from(maskBase64.replace(/^data:[^,]+,/, ''), 'base64'))
  const grid = maskBlockGrid(width, height)
  const small = surface(grid.width, grid.height)
  try {
    // On black, as sharp's flatten, then averaged down to one pixel per block
    small.context.fillStyle = '#000000'
    small.context.fillRect(0, 0, grid.width, grid.height)
    small.context.drawImage(bitmap, 0, 0, grid.width, grid.height)
  } finally {
    bitmap.close()
  }
  const pixels = small.context.getImageData(0, 0, grid.width, grid.height).data
  // One brightness per block, weighted as sharp's greyscale
  const grey = new Uint8Array(grid.width * grid.height)
  for (let i = 0; i < grey.length; i++) {
    const p = i * 4
    grey[i] = Math.round(0.2126 * pixels[p] + 0.7152 * pixels[p + 1] + 0.0722 * pixels[p + 2])
  }
  const full = surface(width, height)
  full.context.putImageData(
    new ImageData(
      new Uint8ClampedArray(expandMaskBlocks(grey, 1, width, height, 4)),
      width,
      height
    ),
    0,
    0
  )
  return (await png(full.canvas)).toString('base64')
}

export const canvasImageOps: GatewayImageOps = {
  size: async (image) => {
    const bitmap = await decode(image)
    const size = { width: bitmap.width, height: bitmap.height }
    bitmap.close()
    return size
  },
  prepareReference,
  resize: (image, width, height) =>
    redraw(
      image,
      () => ({ width, height }),
      (context, bitmap) => context.drawImage(bitmap, 0, 0, width, height)
    ),
  normalizeMask,
  freeBgCodec: {
    // Flatten on white before upload, as on desktop: no hidden RGB under transparent
    // pixels and no metadata reach the third-party Space
    prepare: (image) =>
      redraw(
        image,
        (width, height) => ({ width, height }),
        (context, bitmap) => {
          context.fillStyle = '#ffffff'
          context.fillRect(0, 0, bitmap.width, bitmap.height)
          context.drawImage(bitmap, 0, 0)
        }
      ),
    // Space output may be WebP; store a PNG with alpha. Throws if it is not an image.
    decode: (image) =>
      redraw(
        image,
        (width, height) => ({ width, height }),
        (context, bitmap) => context.drawImage(bitmap, 0, 0)
      )
  }
}
