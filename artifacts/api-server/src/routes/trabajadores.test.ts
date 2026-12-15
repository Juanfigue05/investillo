import "../lib/solo-base-de-pruebas";
import { afterEach, describe, expect, it } from "vitest";
import request from "supertest";
import { db } from "@workspace/db";
import { trabajadoresTable } from "@workspace/db/schema";
import { inArray } from "drizzle-orm";
import app from "../app";

const trabajadorIds: number[] = [];

afterEach(async () => {
  if (trabajadorIds.length > 0) {
    await db.delete(trabajadoresTable).where(
      inArray(trabajadoresTable.id, trabajadorIds.splice(0)),
    );
  }
});

describe("GET /api/trabajadores", () => {
  it("conserva la configuración de descuento de seguro para Cierre Diario sin exponer seguimiento", async () => {
    const [asegurado, noAsegurado] = await db.insert(trabajadoresTable).values([
      {
        nombre: `Asegurado ${Date.now()}`,
        aplicaSeguro: true,
      },
      {
        nombre: `Sin seguro ${Date.now()}`,
        aplicaSeguro: false,
      },
    ]).returning({ id: trabajadoresTable.id });
    trabajadorIds.push(asegurado.id, noAsegurado.id);

    const respuesta = await request(app).get("/api/trabajadores");

    expect(respuesta.status).toBe(200);
    expect(respuesta.body).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: asegurado.id,
        aplicaSeguro: true,
      }),
      expect.objectContaining({
        id: noAsegurado.id,
        aplicaSeguro: false,
      }),
    ]));
    for (const trabajador of respuesta.body) {
      expect(trabajador).not.toHaveProperty("seguroTotalDescontado");
      expect(trabajador).not.toHaveProperty("seguroTotalPagado");
      expect(trabajador).not.toHaveProperty("seguroSaldoPendiente");
      expect(trabajador).not.toHaveProperty("fechaProximoPagoSeguro");
    }
  });
});

describe("rutas de seguimiento del seguro", () => {
  it("ya no expone operaciones de pagos del seguro", async () => {
    const trabajadorId = 1;
    const lectura = await request(app).get(
      `/api/trabajadores/${trabajadorId}/pagos-seguro`,
    );
    const creacion = await request(app)
      .post(`/api/trabajadores/${trabajadorId}/pagos-seguro`)
      .send({ fecha: "2099-10-01", monto: 1 });
    const eliminacion = await request(app).delete(
      `/api/trabajadores/${trabajadorId}/pagos-seguro/1`,
    );

    expect(lectura.status).toBe(404);
    expect(creacion.status).toBe(404);
    expect(eliminacion.status).toBe(404);
  });
});
