import type { MouseEvent, PointerEvent, SyntheticEvent, TouchEvent } from 'react'
import {
  MouseSensor,
  type MouseSensorOptions,
  PointerSensor,
  type PointerSensorOptions,
  TouchSensor,
  type TouchSensorOptions,
  useSensor,
  useSensors
} from '@dnd-kit/core'
import { isAndroid } from './platform'

/**
 * Touch action for drag-to-reorder items. On Android a finger swipe over the items has to scroll
 * the list, so they keep panning; the desktop app lets a finger drag them right away instead
 */
export const DRAGGABLE_TOUCH = isAndroid ? 'touch-manipulation' : 'touch-none'

/** Controls inside a draggable item that a press must not pick the item up from */
const NO_DRAG = 'input, textarea, select, [contenteditable="true"], [data-no-drag]'

/**
 * Whether a press began on a control rather than on the item itself. Stopping `pointerdown`
 * does not stop the `mousedown` and `touchstart` the Android sensors listen to, so text fields
 * and elements marked `data-no-drag` are skipped here. A press in a portal (a popover opened
 * from the item) reaches the item through React only, never through the DOM, and is skipped too
 */
export function pressedOnControl(event: SyntheticEvent): boolean {
  const item = event.currentTarget
  const target = event.target
  if (!(target instanceof Element) || !item.contains(target)) return true
  const control = target.closest(NO_DRAG)
  return control !== null && control !== item && item.contains(control)
}

/** PointerSensor that leaves presses on controls alone */
class ItemPointerSensor extends PointerSensor {
  static activators = [
    {
      eventName: 'onPointerDown' as const,
      handler: (event: PointerEvent, options: PointerSensorOptions): boolean =>
        !pressedOnControl(event) && PointerSensor.activators[0].handler(event, options)
    }
  ]
}

/** MouseSensor that leaves presses on controls alone */
class ItemMouseSensor extends MouseSensor {
  static activators = [
    {
      eventName: 'onMouseDown' as const,
      handler: (event: MouseEvent, options: MouseSensorOptions): boolean =>
        !pressedOnControl(event) && MouseSensor.activators[0].handler(event, options)
    }
  ]
}

interface FingerSensorOptions extends TouchSensorOptions {
  /** When false, a finger never picks an item up and every touch is left to the browser */
  enabled?: boolean
}

/**
 * TouchSensor that can be switched off and leaves presses on controls alone. DndContext needs
 * the same sensors on every render, so a list whose finger drag comes and goes (edit mode) keeps
 * this sensor and turns it off instead
 */
class FingerSensor extends TouchSensor {
  static activators = [
    {
      eventName: 'onTouchStart' as const,
      handler: (event: TouchEvent, options: FingerSensorOptions): boolean =>
        options.enabled !== false &&
        !pressedOnControl(event) &&
        TouchSensor.activators[0].handler(event, options)
    }
  ]

  // TouchSensor puts a blocking touchmove listener on the window for iOS Safari. This sensor
  // only runs on Android, where that listener would just hold up every scroll
  static setup(): () => void {
    return () => {}
  }
}

/**
 * Sensors for drag-to-reorder lists and grids. A mouse or pen picks an item up once it moves
 * `distance` px, so a click still clicks. On Android a finger only picks an item up when
 * `touchDrag` is on, after holding still for a moment: a quick swipe scrolls the list. Where
 * `touchDrag` is on, a long press must not also open a context menu on the same item
 */
export function useDragSensors(distance: number, touchDrag = true): ReturnType<typeof useSensors> {
  const pointer = useSensor(ItemPointerSensor, { activationConstraint: { distance } })
  const mouse = useSensor(ItemMouseSensor, { activationConstraint: { distance } })
  const finger = useSensor<FingerSensorOptions>(FingerSensor, {
    activationConstraint: { delay: 250, tolerance: 8 },
    enabled: touchDrag
  })
  // isAndroid is fixed at build time, so the list keeps its length on every render
  return useSensors(isAndroid ? mouse : pointer, isAndroid ? finger : null)
}
