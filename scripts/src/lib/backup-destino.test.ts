import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluarResultadoBackup,
  mismoDestinoPostgres,
  validarDestinoBackup,
} from "./backup-destino";

test("considera válido el respaldo cuando R2 termina y la réplica falla", () => {
  assert.equal(
    evaluarResultadoBackup({ local: "completo", replica: "fallido", r2: "completo" }),
    "parcial",
  );
});

test("considera válido el respaldo cuando la réplica termina y R2 falla", () => {
  assert.equal(
    evaluarResultadoBackup({ local: "completo", replica: "completo", r2: "fallido" }),
    "parcial",
  );
});

test("falla si ningún destino remoto completa la copia", () => {
  assert.equal(
    evaluarResultadoBackup({ local: "completo", replica: "fallido", r2: "omitido" }),
    "fallido",
  );
});

test("falla si el dump local no se completa", () => {
  assert.equal(
    evaluarResultadoBackup({ local: "fallido", replica: "completo", r2: "completo" }),
    "fallido",
  );
});

test("completa sin advertencia cuando los destinos configurados terminan", () => {
  assert.equal(
    evaluarResultadoBackup({ local: "completo", replica: "omitido", r2: "completo" }),
    "completo",
  );
});

test("reconoce como iguales URLs con credenciales distintas", () => {
  assert.equal(
    mismoDestinoPostgres(
      "postgres://origen:secreto@db.example:5432/investillo?sslmode=require",
      "postgresql://destino:otro@DB.EXAMPLE/investillo",
    ),
    true,
  );
});

test("no considera iguales bases distintas del mismo servidor", () => {
  assert.equal(
    mismoDestinoPostgres(
      "postgres://usuario:secreto@db.example/investillo",
      "postgres://usuario:secreto@db.example/investillo_copia",
    ),
    false,
  );
});

test("reconoce aliases loopback y el puerto PostgreSQL predeterminado", () => {
  assert.equal(
    mismoDestinoPostgres(
      "postgres://usuario:secreto@localhost/investillo",
      "postgres://otro:clave@127.0.0.1:5432/investillo",
    ),
    true,
  );
});

test("rechaza un destino que coincide con el origen sin exponer URLs", () => {
  const origen = "postgres://usuario:secreto@db.example/investillo";
  assert.throws(
    () => validarDestinoBackup(origen, "postgres://otro:clave@db.example/investillo"),
    (error: unknown) =>
      error instanceof Error &&
      error.message.includes("coincide") &&
      !error.message.includes("secreto") &&
      !error.message.includes("clave") &&
      !error.message.includes("db.example"),
  );
});
