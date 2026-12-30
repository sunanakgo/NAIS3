import { cn } from '../lib/utils'
import { isAndroid } from '../lib/platform'
import { useWebSearchKeepAlive } from '../lib/websearch-keep-alive'
import { useLayoutStore } from '../stores/layout-store'
import { DirectorMode } from './director-mode'
import { LibraryMode } from './library-mode'
import { PreviewPane } from './preview-pane'
import { SceneMode } from './scene-mode'
import { LibraryDock } from './studio/library-dock'
import { StudioViewer } from './studio/studio-viewer'
import { WebSearchMode } from './web-search-mode'

/**
 * 가운데 영역 — 상단 탭에서 고른 페이지. 데스크톱에선 두 패널 사이, 휴대폰에선 아래 탭의 가운데 칸에 놓인다.
 * 중앙 모드 구독을 여기로 모아 페이지를 바꿀 때 App 전체가 다시 그려지지 않게 한다
 */
export function CenterView(): React.JSX.Element {
  const studio = useLayoutStore((s) => s.uiLayout === 'studio')
  const centerMode = useLayoutStore((s) => s.centerMode)
  const webHidden = useLayoutStore((s) => s.hiddenPages.includes('websearch'))
  // 숨긴 웹 탭은 <webview>를 내리므로, 어떤 경로로든 그 모드에 오면 빈 화면 대신 미리보기를 보여 준다.
  // 안드로이드 앱엔 <webview>가 없다
  const webActive = !isAndroid && centerMode === 'websearch' && !webHidden
  const webMounted = useWebSearchKeepAlive(webActive)
  const resizing = useLayoutStore((s) => s.sidebarResizing)
  return (
    <>
      {studio && <LibraryDock overlay={webActive} />}
      {centerMode === 'scene' ? (
        <SceneMode />
      ) : centerMode === 'director' ? (
        <DirectorMode />
      ) : centerMode === 'library' ? (
        <LibraryMode />
      ) : webActive ? null : studio ? (
        <StudioViewer />
      ) : (
        <PreviewPane />
      )}
      {webMounted && (
        // 떠나 있는 동안은 display:none(Electron webview의 기본 [hidden] 스타일과 같음) —
        // 게스트 프레임이 '안 보임'이 되어 그리기를 멈추고 백그라운드 타이머 제한을 받는다
        // 사이드바 폭을 끄는 동안은 포인터가 webview로 새지 않게 막는다
        <div
          className={cn(
            'absolute inset-0 flex',
            !webActive && 'hidden',
            resizing && 'pointer-events-none'
          )}
        >
          <WebSearchMode active={webActive} />
        </div>
      )}
    </>
  )
}
