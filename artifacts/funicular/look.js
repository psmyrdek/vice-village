(async () => {
    const v = __vv, line = v.funicular;
    const touch = document.documentElement.classList.contains('touch-ui');
    line(0);
    await v.frames(4);
    if (touch)
        document.querySelector('#mobile-interact').click();
    else
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyF' }));
    await v.frames(5);
    if (!line().trip)
        throw Error('Missing ride');
    line(75 + 0.7 * line().duration);
    await v.frames(8);
    const canvas = document.querySelector('canvas:not([id])');
    const drag = (type, x) => canvas.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: touch ? 'touch' : 'mouse', button: 2, buttons: 2, clientX: x, clientY: 180, bubbles: true }));
    drag('pointerdown', 100);
    drag('pointermove', 100 + Math.min(innerWidth, innerHeight) * 1.95 / (touch ? 2.9 : 3.6));
    drag('pointerup', 100);
    await new Promise(r => setTimeout(r, 3700));
    return { state: v.state().camera, trip: line().trip, render: v.state().render };
})();
