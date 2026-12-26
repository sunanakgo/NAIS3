import { useState } from 'react'
import { useMetadataStore } from '../stores/metadata-store'
import { toast } from '../stores/toast-store'
import { isLeavingDropZone, useDragEndCleanup } from './drop-zone'
import { useT } from './i18n'

interface MetadataDrop {
  dragOver: boolean
  dropProps: {
    onDragOver: (e: React.DragEvent) => void
    onDragLeave: (e: React.DragEvent) => void
    onDrop: (e: React.DragEvent) => void
  }
}

/** 외부 이미지 파일이나 히스토리 썸네일을 미리보기에 떨어뜨리면 메타데이터를 연다 */
export function useMetadataDrop(): MetadataDrop {
  const t = useT()
  const showMeta = useMetadataStore((s) => s.show)
  const [dragOver, setDragOver] = useState(false)
  useDragEndCleanup(() => setDragOver(false))
  return {
    dragOver,
    dropProps: {
      onDragOver: (e) => {
        // 외부 파일 또는 히스토리 썸네일(내부 드래그) 둘 다 허용
        if (
          e.dataTransfer.types.includes('Files') ||
          e.dataTransfer.types.includes('nais/file-path')
        ) {
          e.preventDefault()
          setDragOver(true)
        }
      },
      onDragLeave: (e) => {
        if (isLeavingDropZone(e)) setDragOver(false)
      },
      onDrop: (e) => {
        e.preventDefault()
        setDragOver(false)
        // 히스토리 썸네일 드래그 → 해당 이미지 메타데이터
        const internalPath = e.dataTransfer.getData('nais/file-path')
        if (internalPath) {
          void showMeta({ filePath: internalPath })
          return
        }
        const file = e.dataTransfer.files?.[0]
        if (!file?.type.startsWith('image/')) {
          toast(t('ui.imageFilesOnly'), 'info')
          return
        }
        const reader = new FileReader()
        reader.onload = (ev) => {
          const base64 = (ev.target?.result as string) ?? ''
          void showMeta({ base64 })
        }
        reader.onerror = () => toast(t('ui.fileReadFailed'), 'error')
        reader.readAsDataURL(file)
      }
    }
  }
}
