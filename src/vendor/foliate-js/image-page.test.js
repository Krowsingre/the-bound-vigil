import { afterEach, describe, expect, it } from 'vitest'
import { repairImagePage } from './image-page.js'

let frame
afterEach(() => frame?.remove())

function comic({ viewport = 'width=1500, height=2250', inner = '', displayWidth = 0 } = {}) {
    frame = document.createElement('iframe')
    document.body.append(frame)
    const doc = frame.contentDocument
    doc.head.innerHTML = `<meta name="viewport" content="${viewport}"><style>
        .page { display: block; position: relative; width: 1500px; height: 2250px; margin: 0; padding: 0 }
        .wrapper { display: block; position: absolute; margin: 0; padding: 0 }
        .picture { position: absolute; width: 1500px; height: auto }
    </style>`
    doc.body.innerHTML = `<div id="page" class="page"><div id="wrapper" class="wrapper">
        <img id="picture" class="picture" src="synthetic-page.png" width="1500" height="2250" alt="Synthetic comic page">
        ${inner}</div></div>`
    const page = doc.getElementById('page')
    const wrapper = doc.getElementById('wrapper')
    const image = doc.getElementById('picture')
    Object.defineProperty(wrapper, 'offsetWidth', { value: displayWidth })
    return { doc, page, wrapper, image }
}

describe('zero-width comic EPUB image repair', () => {
    it('unblocks the page image in normal flow without moving or replacing anything', () => {
        const { doc, page, wrapper, image } = comic()
        repairImagePage(doc)
        expect(page.style.width).toBe('auto')
        expect(page.style.height).toBe('auto')
        expect(wrapper.style.getPropertyValue('position')).toBe('static')
        expect(image.style.getPropertyValue('position')).toBe('static')
        expect(image.style.getPropertyPriority('position')).toBe('important')
        expect(image.style.width).toBe('auto')
        expect(image.getAttribute('width')).toBe('1500')
        expect(image.getAttribute('height')).toBe('2250')
        expect(image.getAttribute('src')).toBe('synthetic-page.png')
        expect(image.getAttribute('alt')).toBe('Synthetic comic page')
        expect(doc.getElementById('picture')).toBe(image)
        expect(image.parentElement).toBe(wrapper)
        expect(wrapper.parentElement).toBe(page)
        const restored = doc.body.innerHTML
        repairImagePage(doc)
        expect(doc.body.innerHTML).toBe(restored)
    })

    it.each([
        { viewport: 'width=device-width, initial-scale=1' },
        { inner: 'A text caption' },
        { inner: '<img src="another.png">' },
        { displayWidth: 1500 },
    ])('does not repair a normal or already visible EPUB page (%o)', options => {
        const { doc } = comic(options)
        const before = doc.body.innerHTML
        repairImagePage(doc)
        expect(doc.body.innerHTML).toBe(before)
    })

    it('does not reveal an intentionally hidden picture', () => {
        const { doc, image } = comic()
        image.style.display = 'none'
        const before = doc.body.innerHTML
        repairImagePage(doc)
        expect(doc.body.innerHTML).toBe(before)
    })

    it('leaves a deliberate blank page unchanged', () => {
        const { doc, image } = comic()
        image.remove()
        const before = doc.body.innerHTML
        repairImagePage(doc)
        expect(doc.body.innerHTML).toBe(before)
    })
})
