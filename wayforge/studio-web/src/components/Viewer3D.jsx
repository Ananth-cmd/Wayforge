/*!
 * \file Viewer3D.jsx
 * \brief 3D preview using Ananth's Unity WebGL viewer (wayforge/viewer)
 *
 * we don't render 3D ourselves, the viewer already does it (walls, windows,
 * doors, roofs...). it's loaded in an iframe from /viewer/index.html (vite
 * serves wayforge/viewer/Build/WebGL there, see vite.config.js). the iframe is
 * on the same site, so we grab its window.viewer and call the functions in
 * docs/viewer.md directly, e.g. viewer.loadBuilding(text), viewer.showRoof(false).
 *
 * the bar on top lets you look inside the building:
 *   Floors  - the whole building, or only the level picked on the left
 *   Roof    - roofs on / off (the viewer only draws them with all floors, no
 *             cut-away and no spread, so the box is greyed out otherwise)
 *   See inside - walls cut down to 1.2 m so you look into the rooms from above
 *   Spread  - pulls the floors apart so you can see between them
 *   Labels  - room names on / off
 * these are kept here and sent again after every reload of the building,
 * because loading a building puts the viewer back to its defaults. nothing
 * is sent before the first building, the viewer would only answer "no building loaded".
 *
 * if the build isn't there it shows a short message instead.
 *
 * camera: the viewer rotates on a left drag, moves on a right / middle drag and zooms on the wheel. that left a
 * trackpad with rotate and zoom only, so addViewerControls (below) adds moving with a two-finger swipe, Shift / Ctrl
 * + drag and W A S D / arrows, rotating with Q / E, tilting with R / F and zooming with + / -. it sends them to the
 * viewer's canvas as the mouse drags it already understands, so the Unity viewer needs no rebuild.
 *
 * \author Katie Lim
 */
import { useEffect, useRef, useState } from "react";

// "?t=" so the browser never reuses an old viewer page after the viewer is rebuilt
const VIEWER_URL = import.meta.env.BASE_URL + "viewer/index.html?t=" + Date.now();

export default function Viewer3D({ wfbText, levelId, onRoomClicked, highlight }) {
  const frameRef = useRef(null);
  const viewerRef = useRef(null);
  const wrapRef = useRef(null);
  const controlsRef = useRef(null); // removes the extra camera controls
  const [state, setState] = useState("checking"); // checking | missing | loading | ready | error
  const [loaded, setLoaded] = useState(false);     // a building has been sent, so the settings can follow
  const [message, setMessage] = useState("");
  const clickRef = useRef(onRoomClicked);
  clickRef.current = onRoomClicked;

  // what the bar is set to
  const [allFloors, setAllFloors] = useState(true);
  const [roof, setRoof] = useState(true);
  const [inside, setInside] = useState(false); // the cut-away
  const [spread, setSpread] = useState(0);     // metres between floors
  const [labels, setLabels] = useState(true);
  const roofPossible = allFloors && !inside && spread === 0;

  // is the WebGL build actually there? vite sends back our own index.html for
  // missing files, so check for the viewer's canvas instead of just res.ok
  useEffect(() => {
    let stop = false;
    fetch(VIEWER_URL, { cache: "no-store" })
      .then((r) => (r.ok ? r.text() : ""))
      .then((t) => { if (!stop) setState(t.includes("viewer-canvas") ? "loading" : "missing"); })
      .catch(() => !stop && setState("missing"));
    return () => { stop = true; };
  }, []);

  // after the iframe loads, wait for the viewer inside it to be ready
  function onFrameLoad() {
    const started = Date.now();
    const timer = setInterval(() => {
      let v = null;
      try { v = frameRef.current?.contentWindow?.viewer; } catch { /* other site, can't reach it */ }
      if (v) {
        clearInterval(timer);
        viewerRef.current = v;
        try {
          const win = frameRef.current.contentWindow, canvas = win.document.getElementById("viewer-canvas");
          controlsRef.current?.();
          if (canvas) controlsRef.current = addViewerControls(win, canvas, wrapRef.current);
        } catch { /* other site: the viewer's own controls still work */ }
        v.on("roomClicked", (room) => clickRef.current && clickRef.current(room));
        v.on("error", (err) => setMessage(`3D: ${err.message}`));
        setState("ready");
      } else if (Date.now() - started > 90000) {
        clearInterval(timer);
        setState("error");
        setMessage("The 3D view took too long to start. Try reloading the page.");
      }
    }, 300);
  }

  useEffect(() => () => controlsRef.current?.(), []);

  // send everything the bar is set to (after a reload of the building, or when one setting changes)
  function apply() {
    const v = viewerRef.current;
    if (!v) return;
    if (allFloors) v.showAllFloors(); else if (levelId) v.showFloor(levelId);
    v.setCutaway(inside);
    v.setFloorSpacing(allFloors ? spread : 0);
    v.showRoof(roof);
    v.showLabels(labels);
  }

  // send the building again whenever it changes (small wait so typing a
  // room name doesn't reload the 3D on every key press)
  useEffect(() => {
    if (state !== "ready" || !wfbText) return;
    const t = setTimeout(() => {
      try {
        viewerRef.current.loadBuilding(wfbText);
        if (loaded) apply(); // first time: setLoaded below makes the effects send everything
        else setLoaded(true);
      } catch (e) { setMessage(String(e.message || e)); }
    }, 600);
    return () => clearTimeout(t);
  }, [state, wfbText]); // the bar's settings are sent by the effect below, no reload needed

  useEffect(() => {
    if (loaded) apply();
  }, [loaded, allFloors, levelId, inside, spread, roof, labels]);

  // the room picked on the 2D plan goes yellow in 3D too ("" clears it)
  useEffect(() => {
    if (loaded) viewerRef.current.highlightRoom(highlight || "");
  }, [loaded, highlight]);

  const call = (method, ...args) => viewerRef.current && viewerRef.current[method](...args);

  if (state === "checking") return <div className="viewer-msg">Loading the 3D view...</div>;
  if (state === "missing") {
    // (developers: build it in Unity with Wayforge > Build WebGL Viewer, then build the Studio again)
    return (
      <div className="viewer-msg">
        <h3>3D view not available</h3>
        <p>The 3D view isn't included in this copy of the Studio. The 2D plan and everything else still work.</p>
      </div>
    );
  }

  return (
    <div className="viewer-wrap" ref={wrapRef}>
      {state === "ready" && (
        <div className="viewer-bar" role="toolbar" aria-label="3D view">
          <div className="seg">
            <button className={allFloors ? "on" : ""} onClick={() => setAllFloors(true)}>Whole building</button>
            <button className={!allFloors ? "on" : ""} onClick={() => setAllFloors(false)}>This floor ({levelId})</button>
          </div>
          <label className="check" title={roofPossible ? "" : "Roofs only show with the whole building, no See inside and no spread"}>
            <input type="checkbox" checked={roof} disabled={!roofPossible} onChange={(e) => setRoof(e.target.checked)} /> Roof
          </label>
          <label className="check" title="Cut the walls down so you can look into the rooms">
            <input type="checkbox" checked={inside} onChange={(e) => setInside(e.target.checked)} /> See inside
          </label>
          <label className="check" title="Pull the floors apart">
            Spread
            <input type="range" min="0" max="10" step="0.5" value={spread} disabled={!allFloors}
              onChange={(e) => setSpread(Number(e.target.value))} aria-label="Space between floors" />
          </label>
          <label className="check">
            <input type="checkbox" checked={labels} onChange={(e) => setLabels(e.target.checked)} /> Labels
          </label>
          <span className="sep" />
          <button className="small" onClick={() => call("setView", "3d")}>3D</button>
          <button className="small" onClick={() => call("setView", "2d")}>Top down</button>
          <button className="small" onClick={() => call("resetView")}>Reset</button>
          <span className="small" style={{ cursor: "help", opacity: 0.75, padding: "0 6px" }}
            title={"Rotate: drag, or Q / E (R / F to tilt)\nMove: right-drag, Shift + drag, two-finger swipe, or W A S D / arrows\nZoom: mouse wheel, pinch, or + / -"}>
            Controls ⓘ
          </span>
        </div>
      )}
      {state === "loading" && <div className="viewer-msg overlay">Loading the 3D view...</div>}
      {message && <div className="viewer-error">{message}</div>}
      <iframe ref={frameRef} src={VIEWER_URL} title="3D view of the building" onLoad={onFrameLoad} />
    </div>
  );
}

// Extra camera controls for the Unity viewer, added from the Studio side so the viewer itself does not need a
// rebuild. The viewer already rotates on a left drag, moves on a right / middle drag and zooms on the wheel; on a
// trackpad that left only rotate and zoom (a two-finger swipe arrives as a wheel, and right-dragging is awkward).
// Here the gestures are turned into the drags the viewer understands, sent to its canvas as mouse events:
//   two-finger swipe (trackpad)        move        (a mouse wheel and a pinch still zoom)
//   Shift / Ctrl + left drag           move
//   W A S D / arrow keys               move
//   Q / E                              rotate left / right
//   R / F                              tilt up / down
//   + / -                              zoom
// Returns a function that removes it all again.
function addViewerControls(win, canvas, host) {
  let s = null; // the drag being sent: { button, x, y, x0, y0, t0, moved, timer, frames }
  const fire = (type, x, y, button, buttons) =>
    (type === "mousedown" ? canvas : win).dispatchEvent(new win.MouseEvent(type, { bubbles: true, cancelable: true, view: win, clientX: x, clientY: y, button, buttons }));
  const end = () => {
    if (!s) return;
    const d = s; s = null;
    clearTimeout(d.timer);
    // the viewer reads the mouse once per frame: a drag let go within a frame or two would never be seen as held
    const up = () => { if (d.frames < 3) { win.requestAnimationFrame(up); return; } d.done = true; fire("mouseup", d.x, d.y, d.button, 0); };
    // a short left drag would count as a click on a room: let it out-last the viewer's 0.6 s click time instead
    if (d.button === 0 && d.moved < 9) setTimeout(up, Math.max(0, 650 - (performance.now() - d.t0))); else up();
  };
  // move the camera as if dragging with button 2 (move) or 0 (rotate) by dx, dy pixels
  const drag = (button, dx, dy) => {
    const r = canvas.getBoundingClientRect();
    if (s && s.button !== button) end();
    if (s && Math.hypot(s.x - s.x0, s.y - s.y0) > Math.min(r.width, r.height) * 0.4) end(); // start again from the middle before leaving the canvas
    if (!s) {
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const d = s = { button, x, y, x0: x, y0: y, t0: performance.now(), moved: 0, timer: 0, frames: 0, done: false };
      const count = () => { if (!d.done) { d.frames++; win.requestAnimationFrame(count); } };
      win.requestAnimationFrame(count);
      fire("mousedown", x, y, button, button === 2 ? 2 : 1);
    }
    s.x += dx; s.y += dy;
    s.moved = Math.max(s.moved, Math.hypot(s.x - s.x0, s.y - s.y0));
    fire("mousemove", s.x, s.y, button, button === 2 ? 2 : 1);
    clearTimeout(s.timer);
    s.timer = setTimeout(end, 250);
  };

  // trackpad swipe: small, often sideways or fractional wheel steps; a mouse wheel moves in whole notches (100+)
  // straight up and down. A pinch arrives as a wheel with ctrlKey and is left to the viewer (zoom).
  const onWheel = (e) => {
    if (e.ctrlKey || e.deltaMode !== 0) return;
    const pad = e.deltaX !== 0 || e.deltaY % 1 !== 0 || Math.abs(e.deltaY) < 50;
    if (!pad) return;
    e.preventDefault(); e.stopImmediatePropagation();
    drag(2, -e.deltaX, -e.deltaY);
  };

  // Shift / Ctrl + left drag: sent on as a right drag
  let held = false;
  const onDown = (e) => {
    if (!e.isTrusted) return;
    end();
    if (e.button === 0 && (e.shiftKey || e.ctrlKey || e.metaKey)) {
      e.preventDefault(); e.stopImmediatePropagation();
      held = true;
      fire("mousedown", e.clientX, e.clientY, 2, 2);
    }
  };
  const onMove = (e) => {
    if (!e.isTrusted) return;
    if (held) { e.stopImmediatePropagation(); fire("mousemove", e.clientX, e.clientY, 2, 2); }
    else if (s) e.stopImmediatePropagation(); // the real pointer would make the sent drag jump
  };
  const onUp = (e) => {
    if (!e.isTrusted || !held) return;
    e.stopImmediatePropagation();
    held = false;
    fire("mouseup", e.clientX, e.clientY, 2, 0);
  };

  // keys: held keys move the camera every frame while down
  const keys = new Set();
  let raf = 0;
  const MOVE = { w: [0, 1], arrowup: [0, 1], s: [0, -1], arrowdown: [0, -1], a: [1, 0], arrowleft: [1, 0], d: [-1, 0], arrowright: [-1, 0] };
  const TURN = { q: [-1, 0], e: [1, 0], r: [0, -1], f: [0, 1] };
  const tick = () => {
    raf = 0;
    let mx = 0, my = 0, tx = 0, ty = 0;
    for (const k of keys) { if (MOVE[k]) { mx += MOVE[k][0]; my += MOVE[k][1]; } if (TURN[k]) { tx += TURN[k][0]; ty += TURN[k][1]; } }
    if (tx || ty) drag(0, tx * 5, ty * 4);
    else if (mx || my) drag(2, mx * 9, my * 9);
    if (keys.size) raf = win.requestAnimationFrame(tick);
  };
  const typing = (e) => /^(input|textarea|select)$/i.test(e.target?.tagName || "") || e.target?.isContentEditable;
  const onKey = (e) => {
    if (typing(e) || e.altKey || e.ctrlKey || e.metaKey) return;
    const k = e.key.toLowerCase();
    if (k === "+" || k === "=" || k === "-" || k === "_") {
      if (e.type === "keydown") {
        const r = canvas.getBoundingClientRect();
        canvas.dispatchEvent(new win.WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, deltaY: k === "-" || k === "_" ? 120 : -120, deltaMode: 0 }));
        e.preventDefault();
      }
      return;
    }
    if (!MOVE[k] && !TURN[k]) return;
    e.preventDefault();
    if (e.type === "keydown") { keys.add(k); if (!raf) raf = win.requestAnimationFrame(tick); } else keys.delete(k);
  };
  const clear = () => { keys.clear(); end(); };

  canvas.addEventListener("wheel", onWheel, { capture: true, passive: false });
  canvas.addEventListener("mousedown", onDown, true);
  win.addEventListener("mousemove", onMove, true);
  win.addEventListener("mouseup", onUp, true);
  win.addEventListener("keydown", onKey, true);
  win.addEventListener("keyup", onKey, true);
  win.addEventListener("blur", clear);
  // keys also work while the pointer is over the 3D view but focus is still on the Studio page
  const hostKey = (e) => { if (host && host.matches(":hover")) onKey(e); };
  if (host) { host.ownerDocument.addEventListener("keydown", hostKey, true); host.ownerDocument.addEventListener("keyup", hostKey, true); }
  return () => {
    clear();
    if (raf) win.cancelAnimationFrame(raf);
    canvas.removeEventListener("wheel", onWheel, { capture: true });
    canvas.removeEventListener("mousedown", onDown, true);
    win.removeEventListener("mousemove", onMove, true);
    win.removeEventListener("mouseup", onUp, true);
    win.removeEventListener("keydown", onKey, true);
    win.removeEventListener("keyup", onKey, true);
    win.removeEventListener("blur", clear);
    if (host) { host.ownerDocument.removeEventListener("keydown", hostKey, true); host.ownerDocument.removeEventListener("keyup", hostKey, true); }
  };
}
