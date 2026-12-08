/*!
 * \file App.jsx
 * \brief top of the Studio website: header + which page to show
 *
 * pages are picked from the url hash (#/, #/new, #/help, #/b/<id>) so we don't
 * need a router library and it works from any static server
 *
 * \author Katie Lim
 * \author Ananthan Elangovan (ananthan.e@digipen.edu)
 *
 * Contribution: Katie Lim 95%, Ananthan Elangovan 5%
 *   - Ananthan: "Connect AI" page (#/connect)
 */
import { useEffect, useState } from "react";
import { api } from "./api/api.js";
import BuildingsPage from "./pages/BuildingsPage.jsx";
import UploadPage from "./pages/UploadPage.jsx";
import EditorPage from "./pages/EditorPage.jsx";
import ConnectPage from "./pages/ConnectPage.jsx";
import Guide from "./components/Guide.jsx";

const currentPath = () => window.location.hash.replace(/^#/, "") || "/";

export default function App() {
  const [path, setPath] = useState(currentPath());

  useEffect(() => {
    const onHash = () => setPath(currentPath());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const go = (to) => { window.location.hash = to; };

  // "How to use" plays the editor walkthrough again: it opens the last edited building and
  // the tour starts by itself there. no buildings yet (or no server) -> the written steps instead
  const startTour = async (e) => {
    e.preventDefault();
    try { sessionStorage.removeItem("wf.tour.done"); } catch { /* blocked, the tour shows anyway */ }
    let to = "/help";
    try {
      const list = await api.listBuildings();
      const last = [...list].sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")))[0];
      if (last) to = `/b/${encodeURIComponent(last.id)}`;
    } catch { /* can't list buildings, show the written steps */ }
    go(to);
  };

  let page;
  const m = /^\/b\/(.+)$/.exec(path);
  if (m) page = <EditorPage key={m[1]} id={decodeURIComponent(m[1])} go={go} />;
  else if (path === "/new") page = <UploadPage go={go} />;
  else if (path === "/help") page = <div className="page help-page"><Guide /></div>;
  else if (path === "/connect") page = <ConnectPage />;
  else page = <BuildingsPage go={go} />;

  // the editor has its own top bar (undo, save, publish), other pages share this one
  if (m) return <div className="app app-editor">{page}</div>;
  return (
    <div className="app">
      <header className="site-top">
        <a href="#/" className="wordmark">Wayforge <span>Studio</span></a>
        <nav>
          <a href="#/" className={path === "/" ? "on" : ""}>Buildings</a>
          <a href="#/new" className={path === "/new" ? "on" : ""}>New building</a>
          <a href="#/help" className={path === "/help" ? "on" : ""} onClick={startTour}>How to use</a>
          <a href="#/connect" className={path === "/connect" ? "on" : ""}>Connect AI</a>
        </nav>
        <span className={"backend " + api.mode} title={api.mode === "mock" ? "Data is kept in this browser" : "Connected to the server"}>
          {api.mode === "mock" ? "Offline demo data (no server running)" : "Connected to the Studio server"}
        </span>
      </header>
      {page}
    </div>
  );
}
