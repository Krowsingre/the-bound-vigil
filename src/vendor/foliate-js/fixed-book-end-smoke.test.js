import { expect, it, vi } from 'vitest'
it('opens the completion event only after a forward turn on the final fixed page', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('matchMedia', () => new EventTarget())
    vi.stubGlobal('CSSStyleSheet', class { replaceSync() {} })
    try {
        await import('./fixed-layout.js')
        const fixed = document.createElement('foliate-fxl')
        fixed.setAttribute('spread', 'none')
        document.body.append(fixed)
        fixed.open({ dir: 'ltr', sections: [{}, {}], rendition: { spread: 'none' } })
        const end = vi.fn()
        fixed.addEventListener('past-end', end)
        await fixed.goTo({ index: 0 })
        expect(end).not.toHaveBeenCalled()
        await fixed.next()
        expect(fixed.index).toBe(1)
        expect(end).not.toHaveBeenCalled()
        await fixed.next()
        expect(end).toHaveBeenCalledTimes(1)
        await fixed.prev()
        await fixed.goTo({ index: 1 })
        expect(end).toHaveBeenCalledTimes(1)
        fixed.remove()
    } finally {
        vi.unstubAllGlobals()
    }
})
