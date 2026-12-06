// TBV: only a new forward gesture begun at the bottom asks to finish.
// Reflow, auto-scroll, a jump, and the momentum of a gesture which reached
// the bottom are not requests to turn beyond it.
export const isScrollBottom = ({ clientHeight, scrollHeight, scrollTop }) =>
    clientHeight > 0 && scrollHeight - clientHeight - scrollTop <= 2

export const isForwardSwipe = (forward, sideways) =>
    forward >= 40 && forward >= Math.abs(sideways) * 1.5

export function listenForPastBottom(target, atEnd, notify) {
    const opts = { passive: true }
    let touch = null
    target.addEventListener('touchstart', event => {
        const point = event.touches.length === 1 ? event.touches[0] : null
        touch = point && atEnd() ? point : null
    }, opts)
    target.addEventListener('touchmove', event => {
        if (event.touches.length !== 1) touch = null
    }, opts)
    target.addEventListener('touchcancel', () => touch = null, opts)
    target.addEventListener('touchend', event => {
        const start = touch
        touch = null
        const point = event.changedTouches[0]
        if (!start || !point || event.touches.length || point.identifier !== start.identifier) return
        if (point.target?.ownerDocument?.getSelection?.()?.isCollapsed === false) return
        if (atEnd() && isForwardSwipe(start.screenY - point.screenY, start.screenX - point.screenX))
            notify()
    }, opts)

    let lastWheel = -Infinity
    let push = null
    target.addEventListener('wheel', event => {
        const fresh = event.timeStamp - lastWheel > 200
        lastWheel = event.timeStamp
        if (fresh) push = atEnd() ? 0 : null
        if (push == null) return
        if (event.ctrlKey || event.metaKey || event.deltaY <= 0 || Math.abs(event.deltaX) > event.deltaY || !atEnd()) {
            push = null
            return
        }
        push += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 48 : 1)
        if (push >= 40) {
            push = null
            notify()
        }
    }, opts)
}
