import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";
import { instalarSeguimientoGetApi } from "./lib/api-request-tracker";
import { instalarIdentificadorOperacionApi } from "./lib/offline-fetch";

const PRELOAD_RECOVERY_KEY = "investillo:vite-preload-recovery";
const PRELOAD_RECOVERY_WINDOW_MS = 30_000;

window.addEventListener("vite:preloadError", (event) => {
  const now = Date.now();
  let lastReloadAt: number;

  try {
    lastReloadAt = Number(sessionStorage.getItem(PRELOAD_RECOVERY_KEY));
  } catch (error) {
    console.error("No se pudo comprobar la recuperación de carga:", error);
    return;
  }

  if (
    Number.isFinite(lastReloadAt) &&
    now - lastReloadAt < PRELOAD_RECOVERY_WINDOW_MS
  ) {
    return;
  }

  try {
    sessionStorage.setItem(PRELOAD_RECOVERY_KEY, String(now));
  } catch (error) {
    console.error("No se pudo guardar la recuperación de carga:", error);
    return;
  }

  event.preventDefault();
  window.location.reload();
});

instalarSeguimientoGetApi();
instalarIdentificadorOperacionApi();

window.addEventListener("error", (event) => {
  document.body.innerHTML = `
    <div style="background:#1a0000;color:#ff6b6b;padding:24px;font-family:monospace;white-space:pre-wrap;min-height:100vh;">
      <h2 style="color:#ff9999;">Error al cargar la aplicación</h2>
      <p><strong>Mensaje:</strong> ${event.message}</p>
      <p><strong>Archivo:</strong> ${event.filename}:${event.lineno}:${event.colno}</p>
      <p><strong>Stack:</strong></p>
      <pre>${event.error?.stack || "(sin stack disponible)"}</pre>
    </div>
  `;
});

window.addEventListener("unhandledrejection", (event) => {
  const reason = event.reason;
  if (
    reason?.name === "AbortError" &&
    /Failed to register a ServiceWorker/i.test(String(reason.message))
  ) {
    console.warn(
      "Se canceló el registro del service worker; algunas funciones sin conexión podrían no estar disponibles.",
      reason,
    );
    event.preventDefault();
    return;
  }

  document.body.innerHTML = `
    <div style="background:#1a0000;color:#ff6b6b;padding:24px;font-family:monospace;white-space:pre-wrap;min-height:100vh;">
      <h2 style="color:#ff9999;">Promesa rechazada sin capturar</h2>
      <pre>${reason?.stack || reason || "(sin detalle)"}</pre>
    </div>
  `;
});

createRoot(document.getElementById("root")!).render(<App />);
