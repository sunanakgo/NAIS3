// @vitest-environment happy-dom
import type { SyntheticEvent } from 'react'
import { describe, expect, it } from 'vitest'
import { pressedOnControl } from '../src/renderer/src/lib/drag-sensors'

function press(item: Element, target: Element): SyntheticEvent {
  return { currentTarget: item, target } as unknown as SyntheticEvent
}

function card(): HTMLElement {
  const item = document.createElement('div')
  item.innerHTML = `
    <img class="thumb">
    <input class="name">
    <div class="reserve" data-no-drag><button class="plus">+</button></div>
    <button class="plain">x</button>`
  document.body.append(item)
  return item
}

describe('pressedOnControl', () => {
  it('lets a press on the item or its plain children pick it up', () => {
    const item = card()
    expect(pressedOnControl(press(item, item))).toBe(false)
    expect(pressedOnControl(press(item, item.querySelector('.thumb')!))).toBe(false)
    expect(pressedOnControl(press(item, item.querySelector('.plain')!))).toBe(false)
  })

  it('skips text fields and anything inside a data-no-drag element', () => {
    const item = card()
    expect(pressedOnControl(press(item, item.querySelector('.name')!))).toBe(true)
    expect(pressedOnControl(press(item, item.querySelector('.plus')!))).toBe(true)
  })

  it('skips a press that reached the item from a portal', () => {
    const item = card()
    const popover = document.createElement('div')
    document.body.append(popover)
    expect(pressedOnControl(press(item, popover))).toBe(true)
  })

  it('ignores a data-no-drag ancestor outside the item', () => {
    const outer = document.createElement('section')
    outer.setAttribute('data-no-drag', '')
    const item = card()
    outer.append(item)
    expect(pressedOnControl(press(item, item.querySelector('.thumb')!))).toBe(false)
  })
})
