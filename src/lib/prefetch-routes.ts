// Warm only the destination a reader is approaching. A failed speculative
// request should never interrupt the page that is currently open.
const destinations: Record<string, () => Promise<unknown>> = {
  "/desk": () => import("../pages/Desk"),
  "/notes": () => import("../pages/NotesWorkspace"),
  "/daily": () => Promise.all([import("../pages/ThoughtsRoutes"), import("../pages/Daily")]),
  "/thoughts": () => Promise.all([import("../pages/ThoughtsRoutes"), import("../pages/ThoughtsWorkspace")]),
  "/visuals": () => Promise.all([import("../pages/VisualsRoutes"), import("../pages/VisualsWorkspace")]),
  "/rhythm": () => import("../pages/Rhythm"),
  "/settings": () => import("../pages/Settings"),
};

export function prefetchRoute(event: { target: EventTarget }) {
  const link = event.target instanceof Element ? event.target.closest("a") : null;
  if (!link || link.origin !== location.origin || link.pathname === location.pathname) return;
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (connection?.saveData) return;
  const section = "/" + link.pathname.split("/")[1];
  void destinations[section]?.().catch(() => {});
}
