// A few unmarked fixed-size EPUBs put each page in a zero-width absolute
// wrapper. Foliate's responsive image clamp then makes the image zero-width
// too. Repair only this single-image page shape, without changing its DOM
// structure, source file, or EPUB reading positions.
export function repairImagePage(doc) {
    const outer = doc.body?.firstElementChild
    const wrapper = outer?.firstElementChild
    const image = wrapper?.firstElementChild
    if (outer?.localName !== 'div' || wrapper?.localName !== 'div' || image?.localName !== 'img'
        || [doc.body, outer, wrapper].some(el => el.children.length !== 1)
        || doc.body.textContent.trim() || !image.getAttribute('src')) return

    const viewport = doc.querySelector('meta[name="viewport"]')?.getAttribute('content')
    const dimension = name => Number(viewport?.match(new RegExp(`(?:^|[,;])\\s*${name}\\s*=\\s*(\\d+)\\s*(?=[,;]|$)`, 'i'))?.[1])
    const width = dimension('width')
    const height = dimension('height')
    if (!(width > 0 && height > 0)
        || Number(image.getAttribute('width')) !== width || Number(image.getAttribute('height')) !== height) return

    const view = doc.defaultView
    if (!view) return
    const pageStyle = view.getComputedStyle(outer)
    if (pageStyle.position !== 'relative' || pageStyle.width !== `${width}px` || pageStyle.height !== `${height}px`
        || wrapper.offsetWidth !== 0) return

    const wrapperStyle = view.getComputedStyle(wrapper)
    const imageStyle = view.getComputedStyle(image)
    if (wrapperStyle.position !== 'absolute' || imageStyle.position !== 'absolute'
        || [pageStyle, wrapperStyle, imageStyle].some(style => style.display === 'none' || style.visibility === 'hidden')) return

    const override = (element, styles) => {
        for (const [name, value] of Object.entries(styles))
            element.style.setProperty(name, value, 'important')
    }
    override(outer, { width: 'auto', height: 'auto', 'break-inside': 'avoid' })
    override(wrapper, { position: 'static' })
    override(image, { position: 'static', display: 'block', width: 'auto', height: 'auto', margin: '0 auto' })
}
