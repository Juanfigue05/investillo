import "../lib/solo-base-de-pruebas";
import { afterEach, describe, expect, it } from "vitest";
import request from "supertest";
import { db } from "@workspace/db";
import {
  cierreDiarioTable,
  eventosSincronizacionTable,
  operacionesSincronizadasTable,
  trabajadoresTable,
} from "@workspace/db/schema";
import { eq, inArray } from "drizzle-orm";
import app from "../app";

const cierresDePrueba: string[] = [];
const trabajadoresDePrueba: number[] = [];
const operacionesDePrueba: string[] = [];

afterEach(async () => {
  if (operacionesDePrueba.length > 0) {
    const ids = operacionesDePrueba.splice(0);
    await db.delete(eventosSincronizacionTable).where(
      inArray(eventosSincronizacionTable.operationId, ids),
    );
    await db.delete(operacionesSincronizadasTable).where(
      inArray(operacionesSincronizadasTable.operationId, ids),
    );
  }
  for (const fecha of cierresDePrueba.splice(0)) {
    await db.delete(cierreDiarioTable).where(eq(cierreDiarioTable.fecha, fecha));
  }
  for (const id of trabajadoresDePrueba.splice(0)) {
    await db.delete(trabajadoresTable).where(eq(trabajadoresTable.id, id));
  }
});

describe("GET /api/reportes/nomina", () => {
  it("incluye trabajadores inactivos con cierres históricos del mes", async () => {
    const mes = "2099-12";
    const fecha = `${mes}-01`;
    const [trabajador] = await db.insert(trabajadoresTable).values({
      nombre: `Trabajador inactivo ${Date.now()}`,
      activo: false,
      aplicaSeguro: true,
    }).returning({ id: trabajadoresTable.id });
    trabajadoresDePrueba.push(trabajador.id);

    await db.insert(cierreDiarioTable).values({
      fecha,
      datos: {
        trabajadores: [{
          trabajadorId: trabajador.id,
          calc: { mo: 100, descuento: 0, seguro: 10 },
        }],
      },
      totalPagar: 90,
    });
    cierresDePrueba.push(fecha);

    const respuesta = await request(app).get(`/api/reportes/nomina?mes=${mes}`);

    expect(respuesta.status).toBe(200);
    const registro = respuesta.body.trabajadores.find(
      (item: { trabajadorId: number }) => item.trabajadorId === trabajador.id,
    );
    expect(registro).toMatchObject({
      trabajadorId: trabajador.id,
      aplicaSeguro: true,
    });
    expect(registro.dias).toContainEqual(
      expect.objectContaining({ fecha, valor: 100, seguro: 10, total: 90 }),
    );
  });

  it("usa los descuentos guardados aunque los ajustes actuales del trabajador hayan cambiado", async () => {
    const mes = "2099-11";
    const fecha = `${mes}-02`;
    const [trabajador] = await db.insert(trabajadoresTable).values({
      nombre: `Trabajador con ajustes cambiados ${Date.now()}`,
      activo: false,
      aplicaSeguro: false,
      aplicaDescuento30: false,
    }).returning({ id: trabajadoresTable.id });
    trabajadoresDePrueba.push(trabajador.id);

    await db.insert(cierreDiarioTable).values({
      fecha,
      datos: {
        trabajadores: [{
          trabajadorId: trabajador.id,
          calc: { mo: 100, descuento: 30, seguro: 10 },
        }],
      },
      totalPagar: 60,
    });
    cierresDePrueba.push(fecha);

    const respuesta = await request(app).get(`/api/reportes/nomina?mes=${mes}`);

    expect(respuesta.status).toBe(200);
    const registro = respuesta.body.trabajadores.find(
      (item: { trabajadorId: number }) => item.trabajadorId === trabajador.id,
    );
    expect(registro.dias).toContainEqual(
      expect.objectContaining({ fecha, valor: 100, descuentoOtros: 30, seguro: 10, total: 60 }),
    );
  });

  it("lee el seguro de snapshots históricos que no guardaban calc.seguro", async () => {
    const mes = "2099-09";
    const fecha = `${mes}-02`;
    const [trabajador] = await db.insert(trabajadoresTable).values({
      nombre: `Trabajador seguro legado ${Date.now()}`,
      activo: false,
      aplicaSeguro: false,
    }).returning({ id: trabajadoresTable.id });
    trabajadoresDePrueba.push(trabajador.id);

    await db.insert(cierreDiarioTable).values({
      fecha,
      datos: {
        trabajadores: [{
          trabajadorId: trabajador.id,
          seguro: "15",
          calc: { mo: 100000, descuento: 30000 },
        }],
      },
      totalPagar: 55000,
    });
    cierresDePrueba.push(fecha);

    const respuesta = await request(app).get(`/api/reportes/nomina?mes=${mes}`);

    expect(respuesta.status).toBe(200);
    const registro = respuesta.body.trabajadores.find(
      (item: { trabajadorId: number }) => item.trabajadorId === trabajador.id,
    );
    expect(registro.dias).toContainEqual(
      expect.objectContaining({
        fecha,
        valor: 100000,
        descuentoOtros: 30000,
        seguro: 15000,
        total: 55000,
      }),
    );
  });

  it("conserva el descuento de seguro al editar un cierre histórico", async () => {
    const fecha = "2099-10-01";
    const [trabajador] = await db.insert(trabajadoresTable).values({
      nombre: `Trabajador seguro histórico ${Date.now()}`,
    }).returning({ id: trabajadoresTable.id });
    trabajadoresDePrueba.push(trabajador.id);
    await db.insert(cierreDiarioTable).values({
      fecha,
      datos: {
        trabajadores: [{
          trabajadorId: String(trabajador.id),
          seguro: "30",
          calc: { mo: 100000, descuento: 0, total: 70000 },
        }],
      },
      totalPagar: 70000,
    });
    cierresDePrueba.push(fecha);

    const operationId = `test-nomina-${Date.now()}-${trabajador.id}`;
    operacionesDePrueba.push(operationId);
    const respuesta = await request(app)
      .patch("/api/reportes/nomina/dia")
      .set("X-Operation-Id", operationId)
      .send({
        fechaOriginal: fecha,
        fecha,
        trabajadorId: trabajador.id,
        valor: 100000,
        descuentoOtros: 0,
        seguro: 40000,
      });

    expect(respuesta.status).toBe(200);
    const [actualizado] = await db.select({
      datos: cierreDiarioTable.datos,
      totalPagar: cierreDiarioTable.totalPagar,
    }).from(cierreDiarioTable).where(eq(cierreDiarioTable.fecha, fecha));
    const registros = (actualizado.datos as { trabajadores: Array<{ trabajadorId: number; calc: { seguro: number } }> }).trabajadores;
    expect(registros[0]?.calc.seguro).toBe(40000);
    expect(actualizado.totalPagar).toBe(60000);
  });
});
