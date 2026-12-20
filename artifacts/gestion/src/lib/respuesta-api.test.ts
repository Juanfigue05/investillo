import assert from "node:assert/strict";
import test from "node:test";
import { shouldRetryQuery } from "./queryClient";
import { leerRespuestaApi } from "./respuesta-api";

test("devuelve el contenido de una respuesta exitosa", async () => {
  const result = await leerRespuestaApi<{ ok: boolean }>(
    new Response(JSON.stringify({ ok: true }), { status: 200 }),
  );
  assert.deepEqual(result, { ok: true });
});

test("usa el mensaje del servidor en conflictos 409", async () => {
  await assert.rejects(
    leerRespuestaApi(new Response(JSON.stringify({ error: "La llegada ya fue procesada." }), { status: 409 })),
    { message: "La llegada ya fue procesada." },
  );
});

test("ofrece un mensaje claro para una solicitud 400 sin error del servidor", async () => {
  await assert.rejects(
    leerRespuestaApi(new Response("{}", { status: 400 })),
    { message: "Los datos enviados no son válidos. Revísalos e inténtalo de nuevo." },
  );
});

test("ofrece un mensaje claro para un error 500 sin cuerpo JSON", async () => {
  await assert.rejects(
    leerRespuestaApi(new Response("error", { status: 500 })),
    { message: "El servidor tuvo un problema al guardar. Inténtalo más tarde." },
  );
});

test("conserva el estado HTTP para que las consultas no reintenten respuestas 429", async () => {
  await assert.rejects(
    leerRespuestaApi(new Response("demasiadas solicitudes", { status: 429 })),
    (error: unknown) =>
      error instanceof Error &&
      error.message === "El servidor respondió con un error (HTTP 429)." &&
      "status" in error &&
      error.status === 429,
  );
});

test("reintenta una sola vez errores de red o servidor, pero no errores HTTP del cliente", () => {
  const error429 = Object.assign(new Error("demasiadas solicitudes"), {
    status: 429,
  });
  const error502 = Object.assign(new Error("servicio no disponible"), {
    status: 502,
  });

  assert.equal(shouldRetryQuery(0, error429), false);
  assert.equal(shouldRetryQuery(0, error502), true);
  assert.equal(shouldRetryQuery(1, error502), false);
  assert.equal(shouldRetryQuery(0, new TypeError("fetch failed")), true);
});

test("traduce fallos de red", async () => {
  await assert.rejects(
    leerRespuestaApi(Promise.reject(new TypeError("fetch failed"))),
    { message: "No se pudo conectar con el servidor. Verifica tu conexión e inténtalo de nuevo." },
  );
});

test("relanza sin cambiar la operación que ya quedó en cola", async () => {
  const error = Object.assign(
    new TypeError("Guardado en este dispositivo."),
    {
      name: "OperacionEncoladaOfflineError",
      operationId: "orden18-operation",
    },
  );
  await assert.rejects(
    leerRespuestaApi(Promise.reject(error)),
    (recibido) => recibido === error,
  );
});

test("relanza sin cambiar la operación offline que no se pudo guardar", async () => {
  const error = Object.assign(new Error("No se pudo guardar localmente."), {
    name: "OperacionOfflineNoGuardadaError",
  });
  await assert.rejects(
    leerRespuestaApi(Promise.reject(error)),
    (recibido) => recibido === error,
  );
});
