/*
 * Лист снизу, который тянется и смахивается пальцем (SheetDrag): лист «Ещё», выбор озвучки, чат серии и окна
 * на телефоне.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

// A bottom sheet follows the finger: drag it down from anywhere, or from its list when that list is at the top.
// Released below a third of its height or flicked down, it closes; otherwise it springs back. While a finger
// is on the sheet or the scrim the page underneath neither scrolls nor overscrolls (iPhone ignores
// body { overflow: hidden } for touches). Port of SheetDrag from AnimeSocial core.js.
export const SheetDrag = {
  SLOP: 6,
  /** Лист panel идёт за пальцем. o: close() — закрыть лист; scrim — подложка; scroll — селектор списка в листе;
   *  skip — откуда не тянуть; active() — можно ли тянуть сейчас. Второй вызов на тот же лист ничего не делает. */
  bind(panel, o) {
    if (!panel || panel._sheetDrag) return;
    panel._sheetDrag = true;
    let s = null, closing = false, timer = 0, pending = null;
    const scrim = o.scrim || null;
    const ease = "var(--duration-base) var(--ease-out)";
    const put = (y, animate) => {
      panel.style.transition = animate ? `transform ${ease}` : "none";
      panel.style.transform = y > 0 ? `translateY(${Math.round(y)}px)` : "";
      if (!scrim) return;
      scrim.style.transition = animate ? `opacity ${ease}` : "none";
      scrim.style.opacity = y > 0 ? String(Math.max(0, 1 - y / (panel.offsetHeight || 1))) : "";
    };
    const clear = () => {
      panel.style.transition = panel.style.transform = "";
      if (scrim) scrim.style.transition = scrim.style.opacity = "";
    };
    const stopPending = () => {
      if (!pending) return;
      panel.removeEventListener("transitionend", pending);
      clearTimeout(timer);
      pending = null;
    };
    const settle = (close) => {
      stopPending();
      closing = close;
      put(close ? panel.offsetHeight : 0, true);
      pending = (e) => {
        if (e && (e.target !== panel || e.propertyName !== "transform")) return;
        stopPending();
        if (closing) {
          closing = false;
          o.close();
        }
        clear();
      };
      panel.addEventListener("transitionend", pending);
      timer = setTimeout(pending, 450);
    };
    panel.addEventListener("touchstart", (e) => {
      s = null;
      if (closing || e.touches.length !== 1 || (o.active && !o.active())) return;
      if (o.skip && e.target.closest?.(o.skip)) return;
      stopPending();
      const t = e.touches[0];
      const sc = o.scroll ? e.target.closest?.(o.scroll) : null;
      s = { x: t.clientX, y: t.clientY, ly: t.clientY, pts: [[e.timeStamp, t.clientY]], dy: 0, mode: "", sc: sc && panel.contains(sc) ? sc : null };
    }, { passive: true });
    panel.addEventListener("touchmove", (e) => {
      if (!s) return;
      const t = e.touches[0], dx = t.clientX - s.x, dy = t.clientY - s.y;
      if (e.touches.length !== 1) {
        if (s.mode === "drag") settle(false);
        s = null;
        return;
      }
      if (!s.mode) {
        if (Math.abs(dx) < SheetDrag.SLOP && Math.abs(dy) < SheetDrag.SLOP) return;
        if (dy > 0 && Math.abs(dy) > Math.abs(dx) && (!s.sc || s.sc.scrollTop <= 0)) s.mode = "drag";
        else s.mode = s.sc ? "scroll" : "hold";
      }
      if (s.mode === "drag") {
        if (e.cancelable) e.preventDefault();
        // Speed over the last 100 ms: a finger often slows down right before it lifts.
        s.pts.push([e.timeStamp, t.clientY]);
        while (s.pts.length > 2 && e.timeStamp - s.pts[0][0] > 100) s.pts.shift();
        s.dy = Math.max(0, dy);
        put(s.dy, false);
        return;
      }
      if (s.mode === "scroll") {
        // The sheet's list reached its edge: neither it nor the page moves further.
        const sc = s.sc, up = t.clientY < s.ly;
        s.ly = t.clientY;
        if (!(up ? sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 1 : sc.scrollTop <= 0)) return;
      }
      if (e.cancelable) e.preventDefault();
    }, { passive: false });
    const end = (e) => {
      const st = s;
      s = null;
      if (!st || st.mode !== "drag") return;
      const h = panel.offsetHeight, a = st.pts[0], z = st.pts[st.pts.length - 1];
      // The finger stopped before lifting: that is not a flick.
      const v = (z[0] > a[0] && e.timeStamp - z[0] < 80) ? (z[1] - a[1]) / (z[0] - a[0]) : 0;
      settle(e.type === "touchend" && st.dy > 0 && (st.dy > Math.min(h / 3, 160) || (v > 0.45 && st.dy > 20)));
    };
    panel.addEventListener("touchend", end);
    panel.addEventListener("touchcancel", end);
    if (scrim) {
      let sx = 0, sy = 0;
      scrim.addEventListener("touchstart", (e) => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
      scrim.addEventListener("touchmove", (e) => {
        const t = e.touches[0];
        if (e.cancelable && (Math.abs(t.clientX - sx) >= SheetDrag.SLOP || Math.abs(t.clientY - sy) >= SheetDrag.SLOP)) e.preventDefault();
      }, { passive: false });
    }
  },
};
