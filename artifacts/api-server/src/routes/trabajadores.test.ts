import "../lib/solo-base-de-pruebas";
import { afterEach, describe, expect, it } from "vitest";
import request from "supertest";
import { db } from "@workspace/db";
import {
  cierreDiarioTable,
  pagosSeguroTable,
  trabajadoresTable,
} from "@workspace/db/schema";
import { eq, inArray } from "drizzle-orm";
import app from "../app";

const fechaCierre = "2099-10-01";
const trabajadorIds: number[] = [];

afterEach(async () => {
  if (trabajadorIds.length > 0) {
    await db.delete(pagosSeguroTable).where(
      inArray(pagosSeguroTable.trabajadorId, trabajadorIds),
    );
  }
  await db.delete(cierreDiarioTable).where(eq(cierreDiarioTable.fecha, fechaCierre));
  if (trabajadorIds.length > 0) {
    await db.delete(trabajadoresTable).where(
      inArray(trabajadoresTable.id, trabajadorIds.splice(0)),
    );
  }
});

describe("GET /api/trabajadores", () => {
  it("reconcilia el saldo desde cierres y pagos sin atribuir seguro a quien no aplica", async () => {
    const [asegurado, noAsegurado] = await db.insert(trabajadoresTable).values([
      {
        nombre: `Asegurado ${Date.now()}`,
        aplicaSeguro: true,
        totalSeguroDescontado: "99999",
      },
      {
        nombre: `Sin seguro ${Date.now()}`,
        aplicaSeguro: false,
        totalSeguroDescontado: "50000",
      },
    ]).returning({ id: trabajadoresTable.id });
    trabajadorIds.push(asegurado.id, noAsegurado.id);

    await db.insert(cierreDiarioTable).values({
      fecha: fechaCierre,
      datos: {
        trabajadores: [
          {
            trabajadorId: asegurado.id,
            seguro: "30",
            calc: { seguro: 30000, aplicaSeguro: true },
          },
          {
            trabajadorId: String(noAsegurado.id),
            seguro: "30",
            calc: { seguro: 0, aplicaSeguro: false },
          },
        ],
      },
      totalPagar: 0,
    });
    await db.insert(pagosSeguroTable).values({
      trabajadorId: asegurado.id,
      fecha: fechaCierre,
      monto: "5000",
    });

    const respuesta = await request(app).get("/api/trabajadores");

    expect(respuesta.status).toBe(200);
    expect(respuesta.body).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: asegurado.id,
        seguroTotalDescontado: 30000,
        seguroTotalPagado: 5000,
        seguroSaldoPendiente: 25000,
      }),
      expect.objectContaining({
        id: noAsegurado.id,
        seguroTotalDescontado: 0,
        seguroTotalPagado: 0,
        seguroSaldoPendiente: 0,
      }),
    ]));
  });
});
