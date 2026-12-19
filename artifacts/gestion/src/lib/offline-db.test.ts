import assert from "node:assert/strict";
import test from "node:test";
import {
  encolarOperacion,
  esFalloDeRed,
  OperacionOfflineNoGuardadaError,
} from "./offline-db";

test("la app web no trata fallos de red como operaciones encolables", () => {
  assert.equal(esFalloDeRed(new TypeError("fetch failed")), false);
  assert.equal(esFalloDeRed(new Error("server error")), false);
});

test("la cola del navegador rechaza escrituras sin conexión sin almacenarlas", async () => {
  await assert.rejects(
    encolarOperacion({
      tipo: "venta",
      metodo: "POST",
      endpoint: "/ventas",
      payload: { referencia: "PRUEBA" },
    }),
    (error: unknown) =>
      error instanceof OperacionOfflineNoGuardadaError &&
      error.message.includes("sincronización local del navegador está pausada"),
  );
});
