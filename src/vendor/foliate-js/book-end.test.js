import { describe, expect, it, vi } from 'vitest'
import { isForwardSwipe, isScrollBottom, listenForPastBottom } from './book-end.js'

const fixture = () => {
    const target = new EventTarget()
    const notify = vi.fn()
    let atEnd = false
    listenForPastBottom(target, () => atEnd, notify)
    const send = (name, props = {}) => target.dispatchEvent(Object.assign(new Event(name), props))
    const point = (y, x = 0) => ({ identifier: 1, screenX: x, screenY: y })
    const start = () => send('touchstart', { touches: [point(250)] })
    const end = (y, x) => send('touchend', { touches: [], changedTouches: [point(y, x)] })
    const wheel = (time, deltaY, props = {}) => {
        const e = new Event('wheel')
        Object.defineProperty(e, 'timeStamp', { value: time })
        target.dispatchEvent(Object.assign(e, { deltaX: 0, deltaY, deltaMode: 0, ...props }))
    }
    return { start, end, wheel, send, notify, reachEnd: () => { atEnd = true } }
}

describe('the end of the book', () => {
    it('requires the actual bottom of a laid-out viewport', () => {
        expect(isScrollBottom({ clientHeight: 600, scrollHeight: 2000, scrollTop: 1350 })).toBe(false)
        expect(isScrollBottom({ clientHeight: 600, scrollHeight: 2000, scrollTop: 1399 })).toBe(true)
        expect(isScrollBottom({ clientHeight: 0, scrollHeight: 0, scrollTop: 0 })).toBe(false)
    })

    it('does not turn a tap, backwards swipe, or perpendicular gesture into a forward turn', () => {
        expect(isForwardSwipe(0, 0)).toBe(false)
        expect(isForwardSwipe(-60, 0)).toBe(false)
        expect(isForwardSwipe(44, 45)).toBe(false)
        expect(isForwardSwipe(60, 15)).toBe(true)
    })

    it('does not prompt on arrival; a fresh forward swipe from the bottom prompts', () => {
        const reader = fixture()
        reader.start()
        reader.reachEnd()
        reader.end(180)
        reader.send('scroll')
        expect(reader.notify).not.toHaveBeenCalled()
        reader.start()
        reader.end(180)
        expect(reader.notify).toHaveBeenCalledTimes(1)
    })

    it('ignores backward swipes and a cancelled touch', () => {
        const reader = fixture()
        reader.reachEnd()
        reader.start()
        reader.end(320)
        reader.start()
        reader.send('touchcancel')
        reader.end(170)
        expect(reader.notify).not.toHaveBeenCalled()
    })

    it('requires a fresh wheel gesture at the bottom, not the previous gesture’s momentum', () => {
        const reader = fixture()
        reader.wheel(0, 70)
        reader.reachEnd()
        reader.wheel(16, 60)
        reader.wheel(32, 45)
        expect(reader.notify).not.toHaveBeenCalled()
        reader.wheel(400, 50, { ctrlKey: true })
        expect(reader.notify).not.toHaveBeenCalled()
        reader.wheel(701, 21)
        reader.wheel(717, 21)
        reader.wheel(733, 60)
        expect(reader.notify).toHaveBeenCalledTimes(1)
    })
})
