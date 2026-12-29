import "../lib/solo-base-de-pruebas";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import request from "supertest";
import { db } from "@workspace/db";
import {
  distribucionesTable,
  eventosSincronizacionTable,
  manoObraTable,
  operacionesSincronizadasTable,
  trabajadoresTable,
  ventasDiariasTable,
} from "@workspace/db/schema";
import { eq, inArray } from "drizzle-orm";
import app from "../app";

const operationIds = new Set<string>();
const referencias = new Set<string>();
const trabajadorIds = new Set<number>();

function operationId(): string {
  const id = randomUUID();
  operationIds.add(id);
  return id;
}

async function crearTrabajador(nombre: string): Promise<number> {
  const [trabajador] = await db.insert(trabajadoresTable)
    .values({ nombre })
    .returning({ id: trabajadoresTable.id });
  trabajadorIds.add(trabajador.id);
  return trabajador.id;
}

afterEach(async () => {
  const operations = [...operationIds];
  const refs = [...referencias];
  const workers = [...trabajadorIds];
  operationIds.clear();
  referencias.clear();
  trabajadorIds.clear();

  if (operations.length > 0) {
    await db.delete(eventosSincronizacionTable)
      .where(inArray(eventosSincronizacionTable.operationId, operations));
    await db.delete(operacionesSincronizadasTable)
      .where(inArray(operacionesSincronizadasTable.operationId, operations));
  }
  if (refs.length > 0) {
    const ventas = await db.select({
      id: ventasDiariasTable.id,
      manoObraId: ventasDiariasTable.manoObraId,
    }).from(ventasDiariasTable)
      .where(inArray(ventasDiariasTable.referencia, refs));
    const ventaIds = ventas.map((venta) => venta.id);
    const manoObraIds = ventas
      .map((venta) => venta.manoObraId)
      .filter((id): id is number => id !== null);
    if (manoObraIds.length > 0) {
      await db.delete(distribucionesTable)
        .where(inArray(distribucionesTable.manoObraId, manoObraIds));
    }
    if (ventaIds.length > 0) {
      await db.delete(ventasDiariasTable)
        .where(inArray(ventasDiariasTable.id, ventaIds));
    }
    if (manoObraIds.length > 0) {
      await db.delete(manoObraTable)
        .where(inArray(manoObraTable.id, manoObraIds));
    }
  }
  if (workers.length > 0) {
    await db.delete(distribucionesTable)
      .where(inArray(distribucionesTable.trabajadorId, workers));
    await db.delete(trabajadoresTable)
      .where(inArray(trabajadoresTable.id, workers));
  }
});

describe("pagos antiguos en ventas diarias", () => {
  it("busca ventas diarias por nombre o código de producto", async () => {
    const referencia = `BUSQUEDA-PRODUCTO-${randomUUID()}`;
    referencias.add(referencia);
    await db.insert(ventasDiariasTable).values({
      fecha: "2026-12-20",
      referencia,
      tipoLinea: "venta",
      productoNombre: "Retén de motor",
      productoCodigo: "FA-20",
      cantidad: "2",
      precioCompraUnidad: "8000",
      precioVentaUnidad: "12000",
      precioVentaTotal: "24000",
    });

    const response = await request(app).get("/api/ventas?producto=reten");

    expect(response.status).toBe(200);
    expect(response.body).toHaveLength(1);
    expect(response.body[0]).toMatchObject({
      fecha: "2026-12-20",
      productoNombre: "Retén de motor",
      cantidad: 2,
      precioVentaUnidad: 12000,
      referencia,
    });
  });

  it("guarda abonos como crédito y registra la distribución de mano de obra", async () => {
    const operation = operationId();
    const referencia = `PAGO-ANTIGUO-${randomUUID()}`;
    referencias.add(referencia);
    const trabajadorUno = await crearTrabajador(`Empleado 1 ${randomUUID()}`);
    const trabajadorDos = await crearTrabajador(`Empleado 2 ${randomUUID()}`);

    const response = await request(app)
      .post("/api/ventas/lote-pago-antiguo")
      .set("X-Operation-Id", operation)
      .send({
        items: [
          {
            fecha: "2026-12-23",
            referencia,
            tipoLinea: "manoobra",
            productoNombre: "Mano de Obra",
            cantidad: 1,
            precioCompraUnidad: 0,
            precioVentaUnidad: 100,
            precioVentaTotal: 100,
            beneficio: 100,
            distribuciones: [
              { trabajadorId: trabajadorUno, trabajadorNombre: "Empleado 1", valor: 60 },
              { trabajadorId: trabajadorDos, trabajadorNombre: "Empleado 2", valor: 40 },
            ],
          },
          {
            fecha: "2026-12-23",
            referencia,
            tipoLinea: "credito",
            productoNombre: "Abono A: Producto",
            cantidad: 1,
            precioCompraUnidad: 0,
            precioVentaUnidad: 25,
            precioVentaTotal: 25,
            beneficio: 0,
            descripcion: "Abono parcial a Producto",
          },
        ],
      });

    expect(response.status).toBe(201);
    expect(response.body.map((venta: { tipoLinea: string }) => venta.tipoLinea).sort())
      .toEqual(["credito", "manoobra"]);
    const ventaManoObra = response.body.find(
      (venta: { tipoLinea: string }) => venta.tipoLinea === "manoobra",
    );
    expect(ventaManoObra.distribuciones).toEqual(expect.arrayContaining([
      { trabajadorId: trabajadorUno, trabajadorNombre: "Empleado 1", valor: 60 },
      { trabajadorId: trabajadorDos, trabajadorNombre: "Empleado 2", valor: 40 },
    ]));

    const ganados = await db.select({
      id: trabajadoresTable.id,
      totalGanado: trabajadoresTable.totalGanado,
    }).from(trabajadoresTable)
      .where(inArray(trabajadoresTable.id, [trabajadorUno, trabajadorDos]));
    expect(ganados.sort((a, b) => a.id - b.id)).toEqual([
      { id: trabajadorUno, totalGanado: "60.00" },
      { id: trabajadorDos, totalGanado: "40.00" },
    ]);

    const deleteResponse = await request(app)
      .delete(`/api/ventas/${ventaManoObra.id}`)
      .set("X-Operation-Id", operationId());
    expect(deleteResponse.status).toBe(200);
    const ganadosTrasEliminar = await db.select({
      id: trabajadoresTable.id,
      totalGanado: trabajadoresTable.totalGanado,
    }).from(trabajadoresTable)
      .where(inArray(trabajadoresTable.id, [trabajadorUno, trabajadorDos]));
    expect(ganadosTrasEliminar.sort((a, b) => a.id - b.id)).toEqual([
      { id: trabajadorUno, totalGanado: "0.00" },
      { id: trabajadorDos, totalGanado: "0.00" },
    ]);
  });
});
