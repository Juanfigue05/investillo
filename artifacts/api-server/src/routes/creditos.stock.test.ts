/**
 * Tests de integracion: Stock de productos en creditos
 *
 * Verifica que:
 * 1. Crear credito con productos → stock baja exactamente la cantidad indicada
 * 2. Pagar el credito completamente → stock NO baja de nuevo
 * 3. Abonar parcialmente → stock no cambia
 * 4. Eliminar el credito → stock se restaura
 * 5. Editar cantidad de una linea → solo se ajusta el delta
 * Extra: eliminar una fila de venta generada por un abono NO toca stock
 *
 * Aislamiento: cada test crea su propio producto con codigo unico, limpia el credito
 * primero (para que su FK no bloquee) y despues el producto. El afterEach actua como
 * red de seguridad para tests que fallen antes del cleanup normal.
 */

import "../lib/solo-base-de-pruebas";
import { describe, it, expect, afterEach } from "vitest";
import request from "supertest";
import app from "../app";
import { db } from "@workspace/db";
import {
  abonosCreditosTable,
  creditoLineasTable,
  eventosSincronizacionTable,
  productosTable,
  creditosTable,
  ventasDiariasTable,
} from "@workspace/db/schema";
import { eq } from "drizzle-orm";

// ── Helpers ──────────────────────────────────────────────────────────────────

async function crearProductoTest(stockInicial: number): Promise<number> {
  const codigo = `TEST-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const [p] = await db
    .insert(productosTable)
    .values({
      nombre: "Producto Test Stock",
      codigo,
      precioCompra: "10.00",
      precioVentaSinIva: "20.00",
      precioVentaConIva: "23.80",
      stockActual: String(stockInicial),
      stockMinimo: "0",
    })
    .returning();
  return p.id;
}

async function leerStock(productoId: number): Promise<number> {
  const [p] = await db
    .select({ stock: productosTable.stockActual })
    .from(productosTable)
    .where(eq(productosTable.id, productoId));
  return parseFloat(p?.stock ?? "0");
}

/** Elimina el credito via API (restaura stock) y luego borra el producto de prueba. */
async function cleanupTest(creditoId: number | null, productoId: number) {
  if (creditoId !== null) {
    await request(app).delete(`/api/creditos/${creditoId}`);
  }
  await db.delete(productosTable).where(eq(productosTable.id, productoId));
}

// Red de seguridad: si un test falla antes de su propio cleanup, lo hacemos aqui.
// Guardamos pares { creditoId, productoId } para garantizar el orden correcto.
const pendingCleanups: Array<{ creditoId: number | null; productoId: number }> = [];

afterEach(async () => {
  const items = pendingCleanups.splice(0);
  for (const { creditoId, productoId } of items) {
    try {
      await cleanupTest(creditoId, productoId);
    } catch {
      // ignorar — el producto o credito ya no existe
    }
  }
});

// ── Escenario 1: Crear credito con productos → stock baja exactamente ─────────

describe("Escenario 1: Crear credito con productos", () => {
  it("descuenta el stock exactamente la cantidad indicada al crear el credito", async () => {
    const STOCK_INICIAL = 50;
    const CANTIDAD = 3;

    const productoId = await crearProductoTest(STOCK_INICIAL);
    let creditoId: number | null = null;
    pendingCleanups.push({ creditoId, productoId });

    const stockAntes = await leerStock(productoId);
    expect(stockAntes).toBe(STOCK_INICIAL);

    const res = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto: "TEST-001",
        fechaFactura: new Date().toISOString().split("T")[0],
        nombreCliente: "Cliente Test",
        valorCredito: 20 * CANTIDAD,
        lineas: [
          {
            productoId,
            productoNombre: "Producto Test Stock",
            cantidad: CANTIDAD,
            precioVenta: 20,
            precioCompra: 10,
          },
        ],
      });

    expect(res.status).toBe(201);
    creditoId = res.body.id as number;
    // Actualizar cleanup con el creditoId real
    pendingCleanups[pendingCleanups.length - 1]!.creditoId = creditoId;

    const stockDespues = await leerStock(productoId);
    expect(stockDespues).toBe(STOCK_INICIAL - CANTIDAD);

    // Cleanup: credito primero, luego producto
    await cleanupTest(creditoId, productoId);
    pendingCleanups.pop();
  });
});

describe("Inventario según la fecha de factura del crédito", () => {
  it("no descuenta ni repone inventario al crear, editar o eliminar un crédito del 4 de septiembre", async () => {
    const STOCK_INICIAL = 12;
    const productoId = await crearProductoTest(STOCK_INICIAL);
    let creditoId: number | null = null;
    pendingCleanups.push({ creditoId, productoId });

    const creado = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto: "TEST-CORTE-HISTORICO",
        fechaFactura: "2026-09-04",
        nombreCliente: "Cliente Test Histórico",
        valorCredito: 40,
        lineas: [{
          productoId,
          productoNombre: "Producto Test Stock",
          cantidad: 2,
          precioVenta: 20,
          precioCompra: 10,
        }],
      });

    expect(creado.status).toBe(201);
    creditoId = creado.body.id as number;
    pendingCleanups[pendingCleanups.length - 1]!.creditoId = creditoId;
    expect(await leerStock(productoId)).toBe(STOCK_INICIAL);

    const linea = creado.body.lineas[0] as {
      id: number;
      productoNombre: string;
      cantidad: number;
      precioVenta: number;
      precioCompra: number;
    };
    const editado = await request(app)
      .put(`/api/creditos/${creditoId}`)
      .send({
        valorCredito: 60,
        lineas: [{
          id: linea.id,
          productoId,
          productoNombre: linea.productoNombre,
          cantidad: 3,
          precioVenta: 20,
          precioCompra: 10,
          valorAbonado: 0,
        }],
      });

    expect(editado.status).toBe(200);
    expect(await leerStock(productoId)).toBe(STOCK_INICIAL);

    const eliminado = await request(app).delete(`/api/creditos/${creditoId}`);
    expect(eliminado.status).toBe(200);
    creditoId = null;
    expect(await leerStock(productoId)).toBe(STOCK_INICIAL);

    await cleanupTest(null, productoId);
    pendingCleanups.pop();
  });

  it("descuenta desde el 5 de septiembre y revierte una fecha cambiada al 4 sin doble reposición", async () => {
    const STOCK_INICIAL = 12;
    const CANTIDAD = 2;
    const productoId = await crearProductoTest(STOCK_INICIAL);
    let creditoId: number | null = null;
    pendingCleanups.push({ creditoId, productoId });

    const creado = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto: "TEST-CORTE-INICIO",
        fechaFactura: "2026-09-05",
        nombreCliente: "Cliente Test Corte",
        valorCredito: 40,
        lineas: [{
          productoId,
          productoNombre: "Producto Test Stock",
          cantidad: CANTIDAD,
          precioVenta: 20,
          precioCompra: 10,
        }],
      });

    expect(creado.status).toBe(201);
    creditoId = creado.body.id as number;
    pendingCleanups[pendingCleanups.length - 1]!.creditoId = creditoId;
    expect(await leerStock(productoId)).toBe(STOCK_INICIAL - CANTIDAD);

    const fechaActualizada = await request(app)
      .put(`/api/creditos/${creditoId}`)
      .send({ fechaFactura: "2026-09-04" });

    expect(fechaActualizada.status).toBe(200);
    expect(await leerStock(productoId)).toBe(STOCK_INICIAL);

    const eliminado = await request(app).delete(`/api/creditos/${creditoId}`);
    expect(eliminado.status).toBe(200);
    creditoId = null;
    expect(await leerStock(productoId)).toBe(STOCK_INICIAL);

    await cleanupTest(null, productoId);
    pendingCleanups.pop();
  });

  it("aplica el mismo corte de inventario a Nos Debe", async () => {
    const STOCK_INICIAL = 5;
    const productoId = await crearProductoTest(STOCK_INICIAL);
    let creditoId: number | null = null;
    pendingCleanups.push({ creditoId, productoId });

    const creado = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "nosdebe",
        fechaFactura: "2026-09-04",
        nombreCliente: "Cliente Test Nos Debe Histórico",
        valorCredito: 20,
        lineas: [{
          productoId,
          productoNombre: "Producto Test Stock",
          cantidad: 1,
          precioVenta: 20,
          precioCompra: 10,
        }],
      });

    expect(creado.status).toBe(201);
    creditoId = creado.body.id as number;
    pendingCleanups[pendingCleanups.length - 1]!.creditoId = creditoId;
    expect(await leerStock(productoId)).toBe(STOCK_INICIAL);

    const eliminado = await request(app).delete(`/api/creditos/${creditoId}`);
    expect(eliminado.status).toBe(200);
    creditoId = null;
    expect(await leerStock(productoId)).toBe(STOCK_INICIAL);

    await cleanupTest(null, productoId);
    pendingCleanups.pop();
  });
});

describe("Abono inicial en crédito histórico", () => {
  it("requiere que el abono inicial y su fila diaria usen la fecha de factura", async () => {
    const requestBody = {
      tipo: "credito",
      concepto: "TEST-FECHA-ABONO-INICIAL",
      fechaFactura: "2026-09-04",
      nombreCliente: "Cliente Test Fecha Abono Inicial",
      valorCredito: 100,
      valorAbonado: 25,
      lineas: [{
        productoNombre: "Producto Test",
        cantidad: 2,
        precioVenta: 50,
        precioCompra: 10,
        valorAbonado: 25,
      }],
    };

    const fechaPagoDistinta = await request(app)
      .post("/api/creditos")
      .send({
        ...requestBody,
        abonoInicialFecha: "2026-09-03",
        abonoInicialVentaFecha: "2026-09-03",
      });
    expect(fechaPagoDistinta.status).toBe(400);

    const fechaVentaDistinta = await request(app)
      .post("/api/creditos")
      .send({
        ...requestBody,
        abonoInicialFecha: "2026-09-04",
        abonoInicialVentaFecha: "2026-09-03",
      });
    expect(fechaVentaDistinta.status).toBe(400);

    const creditosCreados = await db
      .select()
      .from(creditosTable)
      .where(eq(creditosTable.nombreCliente, "Cliente Test Fecha Abono Inicial"));
    expect(creditosCreados).toHaveLength(0);
  });

  it("preserva el saldo histórico sin historial y registra pagos nuevos normalmente", async () => {
    const STOCK_INICIAL = 8;
    const VALOR_HISTORICO = 40;
    const VALOR_PAGO_NUEVO = 30;
    const productoId = await crearProductoTest(STOCK_INICIAL);
    let creditoId: number | null = null;
    pendingCleanups.push({ creditoId, productoId });

    const creado = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto: "TEST-SALDO-HISTORICO",
        fechaFactura: "2026-09-04",
        nombreCliente: "Cliente Test Saldo Histórico",
        valorCredito: 100,
        lineas: [{
          productoId,
          productoNombre: "Producto Test Stock",
          cantidad: 2,
          precioVenta: 50,
          precioCompra: 10,
        }],
      });

    expect(creado.status).toBe(201);
    creditoId = creado.body.id as number;
    pendingCleanups[pendingCleanups.length - 1]!.creditoId = creditoId;
    const [lineaCreada] = creado.body.lineas as Array<{
      id: number;
      productoNombre: string;
      cantidad: number;
      precioVenta: number;
      precioCompra: number;
    }>;
    await db
      .update(creditosTable)
      .set({ valorAbonado: String(VALOR_HISTORICO) })
      .where(eq(creditosTable.id, creditoId));
    await db
      .update(creditoLineasTable)
      .set({ valorAbonado: String(VALOR_HISTORICO) })
      .where(eq(creditoLineasTable.id, lineaCreada.id));

    const abonosPrevios = await db
      .select()
      .from(abonosCreditosTable)
      .where(eq(abonosCreditosTable.creditoId, creditoId));
    expect(abonosPrevios).toHaveLength(0);

    const fechaActualizada = await request(app)
      .put(`/api/creditos/${creditoId}`)
      .send({ fechaFactura: "2026-09-05" });
    expect(fechaActualizada.status).toBe(409);

    const editado = await request(app)
      .put(`/api/creditos/${creditoId}`)
      .send({
        valorCredito: 100,
        lineas: [{
          id: lineaCreada.id,
          productoId,
          productoNombre: lineaCreada.productoNombre,
          cantidad: lineaCreada.cantidad,
          precioVenta: lineaCreada.precioVenta,
          precioCompra: lineaCreada.precioCompra,
          valorAbonado: VALOR_HISTORICO,
        }],
      });
    expect(editado.status).toBe(200);

    const pago = await request(app)
      .post(`/api/creditos/${creditoId}/abono`)
      .send({
        valor: VALOR_PAGO_NUEVO,
        fechaAbono: "2026-09-10",
        fechaVentaDiaria: "2026-09-10",
        lineas: [{ lineaId: lineaCreada.id, valor: VALOR_PAGO_NUEVO }],
      });

    expect(pago.status).toBe(200);
    expect(Number(pago.body.valorAbonado)).toBe(VALOR_HISTORICO + VALOR_PAGO_NUEVO);
    const abonosFinales = await db
      .select()
      .from(abonosCreditosTable)
      .where(eq(abonosCreditosTable.creditoId, creditoId));
    expect(abonosFinales).toHaveLength(1);
    expect(Number(abonosFinales[0].valorTotal)).toBe(VALOR_PAGO_NUEVO);
    expect(abonosFinales[0].fecha).toBe("2026-09-10");

    const ventasPago = await db
      .select()
      .from(ventasDiariasTable)
      .where(eq(ventasDiariasTable.creditoAbonoId, abonosFinales[0].id));
    expect(ventasPago).toHaveLength(1);
    expect(ventasPago[0].fecha).toBe("2026-09-10");
    expect(ventasPago[0].tipoLinea).toBe("credito");
    expect(Number(ventasPago[0].precioVentaTotal)).toBe(VALOR_PAGO_NUEVO);
    expect(ventasPago[0].afectaInventario).toBe(false);
    expect(await leerStock(productoId)).toBe(STOCK_INICIAL);

    await cleanupTest(creditoId, productoId);
    pendingCleanups.pop();
  });

  it("rechaza un saldo sin historial para facturas desde la fecha de corte", async () => {
    const productoId = await crearProductoTest(5);
    let creditoId: number | null = null;
    let lineaId: number | null = null;
    pendingCleanups.push({ creditoId, productoId });

    try {
      const creado = await request(app)
        .post("/api/creditos")
        .send({
          tipo: "credito",
          concepto: "TEST-SALDO-SIN-HISTORIAL-RECIENTE",
          fechaFactura: "2026-09-05",
          nombreCliente: "Cliente Test Saldo Reciente",
          valorCredito: 100,
          lineas: [{
            productoNombre: "Producto Test sin inventario",
            cantidad: 2,
            precioVenta: 50,
            precioCompra: 10,
          }],
        });

      expect(creado.status).toBe(201);
      creditoId = creado.body.id as number;
      pendingCleanups[pendingCleanups.length - 1]!.creditoId = creditoId;
      lineaId = creado.body.lineas[0].id as number;
      await db
        .update(creditosTable)
        .set({ valorAbonado: "40" })
        .where(eq(creditosTable.id, creditoId));
      await db
        .update(creditoLineasTable)
        .set({ valorAbonado: "40" })
        .where(eq(creditoLineasTable.id, lineaId));

      const rechazo = await request(app)
        .post(`/api/creditos/${creditoId}/abono`)
        .send({
          valor: 10,
          lineas: [{ lineaId, valor: 10 }],
        });

      expect(rechazo.status).toBe(409);
      const [credito] = await db
        .select({ valorAbonado: creditosTable.valorAbonado })
        .from(creditosTable)
        .where(eq(creditosTable.id, creditoId));
      expect(Number(credito.valorAbonado)).toBe(40);
      const abonos = await db
        .select()
        .from(abonosCreditosTable)
        .where(eq(abonosCreditosTable.creditoId, creditoId));
      expect(abonos).toHaveLength(0);
    } finally {
      if (creditoId !== null && lineaId !== null) {
        await db
          .update(creditosTable)
          .set({ valorAbonado: "0" })
          .where(eq(creditosTable.id, creditoId));
        await db
          .update(creditoLineasTable)
          .set({ valorAbonado: "0" })
          .where(eq(creditoLineasTable.id, lineaId));
        await cleanupTest(creditoId, productoId);
        pendingCleanups.pop();
      }
    }
  });

  it("registra el abono inicial y sus filas de Ventas Diarias sin descontar inventario", async () => {
    const STOCK_INICIAL = 10;
    const CANTIDAD = 2;
    const PRECIO = 50;
    const VALOR_INICIAL = 25;
    const productoId = await crearProductoTest(STOCK_INICIAL);
    let creditoId: number | null = null;
    pendingCleanups.push({ creditoId, productoId });

    const creado = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto: "TEST-ABONO-INICIAL",
        fechaFactura: "2026-09-04",
        nombreCliente: "Cliente Test Abono Inicial",
        valorCredito: PRECIO * CANTIDAD,
        valorAbonado: VALOR_INICIAL,
        abonoInicialFecha: "2026-09-04",
        abonoInicialVentaFecha: "2026-09-04",
        lineas: [{
          productoId,
          productoNombre: "Producto Test Stock",
          cantidad: CANTIDAD,
          precioVenta: PRECIO,
          precioCompra: 10,
          valorAbonado: VALOR_INICIAL,
        }],
      });

    expect(creado.status).toBe(201);
    creditoId = creado.body.id as number;
    pendingCleanups[pendingCleanups.length - 1]!.creditoId = creditoId;
    expect(await leerStock(productoId)).toBe(STOCK_INICIAL);

    const abonosIniciales = await db
      .select()
      .from(abonosCreditosTable)
      .where(eq(abonosCreditosTable.creditoId, creditoId));
    expect(abonosIniciales).toHaveLength(1);
    expect(Number(abonosIniciales[0].valorTotal)).toBe(VALOR_INICIAL);

    const detalleInicial = JSON.parse(abonosIniciales[0].lineaDetalle ?? "null") as {
      lineas: Array<{ lineaId: number; valor: number }>;
    };
    expect(detalleInicial.lineas).toEqual([
      { lineaId: creado.body.lineas[0].id, valor: VALOR_INICIAL },
    ]);

    const ventasIniciales = await db
      .select()
      .from(ventasDiariasTable)
      .where(eq(ventasDiariasTable.creditoAbonoId, abonosIniciales[0].id));
    expect(ventasIniciales).toHaveLength(1);
    expect(ventasIniciales[0].fecha).toBe("2026-09-04");
    expect(ventasIniciales[0].afectaInventario).toBe(false);

    const pagoRestante = await request(app)
      .post(`/api/creditos/${creditoId}/abono`)
      .send({
        valor: PRECIO * CANTIDAD - VALOR_INICIAL,
        fechaAbono: "2026-09-05",
        fechaVentaDiaria: "2026-09-05",
        lineas: [{
          lineaId: creado.body.lineas[0].id,
          valor: PRECIO * CANTIDAD - VALOR_INICIAL,
        }],
      });

    expect(pagoRestante.status).toBe(200);
    expect(Number(pagoRestante.body.valorAbonado)).toBe(PRECIO * CANTIDAD);
    expect(pagoRestante.body.abonos).toHaveLength(2);
    expect(await leerStock(productoId)).toBe(STOCK_INICIAL);

    await cleanupTest(creditoId, productoId);
    pendingCleanups.pop();
  });

  it("rechaza nuevos pagos si el abono inicial dejó de coincidir con la cabecera", async () => {
    const STOCK_INICIAL = 8;
    const VALOR_INICIAL = 25;
    const productoId = await crearProductoTest(STOCK_INICIAL);
    let creditoId: number | null = null;
    pendingCleanups.push({ creditoId, productoId });

    const creado = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto: "TEST-ABONO-INICIAL-VALIDACION",
        fechaFactura: "2026-09-05",
        nombreCliente: "Cliente Test Abono Inicial",
        valorCredito: 100,
        valorAbonado: VALOR_INICIAL,
        abonoInicialFecha: "2026-09-05",
        lineas: [{
          productoId,
          productoNombre: "Producto Test Stock",
          cantidad: 2,
          precioVenta: 50,
          precioCompra: 10,
          valorAbonado: VALOR_INICIAL,
        }],
      });

    expect(creado.status).toBe(201);
    creditoId = creado.body.id as number;
    pendingCleanups[pendingCleanups.length - 1]!.creditoId = creditoId;
    await db
      .update(creditosTable)
      .set({ valorAbonado: "0" })
      .where(eq(creditosTable.id, creditoId));

    try {
      const rechazo = await request(app)
        .post(`/api/creditos/${creditoId}/abono`)
        .send({
          valor: 10,
          lineas: [{ lineaId: creado.body.lineas[0].id, valor: 10 }],
        });

      expect(rechazo.status).toBe(409);
      expect(rechazo.body.error).toContain("no coinciden");
      const [credito] = await db
        .select({ valorAbonado: creditosTable.valorAbonado })
        .from(creditosTable)
        .where(eq(creditosTable.id, creditoId));
      expect(Number(credito.valorAbonado)).toBe(0);
    } finally {
      await db
        .update(creditosTable)
        .set({ valorAbonado: String(VALOR_INICIAL) })
        .where(eq(creditosTable.id, creditoId));
    }

    await cleanupTest(creditoId, productoId);
    creditoId = null;
    pendingCleanups.pop();
  });
});

describe("Sincronización de líneas nuevas de crédito", () => {
  it("registra la ruta de respuesta de una línea agregada mediante PUT", async () => {
    let creditoId: number | null = null;
    try {
      const creado = await request(app)
        .post("/api/creditos")
        .send({
          tipo: "credito",
          concepto: "TEST-SYNC-LINEA",
          fechaFactura: new Date().toISOString().slice(0, 10),
          nombreCliente: "Cliente Test Sync",
          valorCredito: 100,
          lineas: [{
            productoNombre: "Línea inicial",
            cantidad: 1,
            precioVenta: 100,
            precioCompra: 0,
          }],
        });

      expect(creado.status).toBe(201);
      creditoId = creado.body.id as number;
      const lineaInicial = creado.body.lineas[0] as {
        id: number;
        productoNombre: string;
        cantidad: number;
        precioVenta: number;
        precioCompra: number;
      };
      const operationId = crypto.randomUUID();

      const editado = await request(app)
        .put(`/api/creditos/${creditoId}`)
        .set("X-Operation-Id", operationId)
        .send({
          valorCredito: 300,
          lineas: [
            {
              id: lineaInicial.id,
              productoNombre: lineaInicial.productoNombre,
              cantidad: lineaInicial.cantidad,
              precioVenta: lineaInicial.precioVenta,
              precioCompra: lineaInicial.precioCompra,
            },
            {
              productoNombre: "Línea agregada",
              cantidad: 1,
              precioVenta: 200,
              precioCompra: 0,
            },
          ],
        });

      expect(editado.status).toBe(200);
      const lineaNueva = editado.body.lineas[1] as { id: number };
      const [evento] = await db
        .select({ referencias: eventosSincronizacionTable.referenciasRespuesta })
        .from(eventosSincronizacionTable)
        .where(eq(eventosSincronizacionTable.operationId, operationId));

      expect(evento?.referencias).toEqual([
        {
          campo: "lineas.1.id",
          entidad: "credito_linea",
          valorLocal: String(lineaNueva.id),
        },
      ]);
    } finally {
      if (creditoId !== null) {
        const eliminado = await request(app).delete(`/api/creditos/${creditoId}`);
        expect(eliminado.status).toBeLessThan(500);
      }
    }
  });
});

// ── Escenario 2: Pagar el credito completamente → stock NO baja de nuevo ──────

describe("Escenario 2: Pagar credito completamente", () => {
  it("el stock no baja al registrar el pago completo", async () => {
    const STOCK_INICIAL = 100;
    const CANTIDAD = 5;
    const PRECIO = 20;

    const productoId = await crearProductoTest(STOCK_INICIAL);
    let creditoId: number | null = null;
    pendingCleanups.push({ creditoId, productoId });

    const resCr = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto: "TEST-002",
        fechaFactura: new Date().toISOString().split("T")[0],
        nombreCliente: "Cliente Test",
        valorCredito: PRECIO * CANTIDAD,
        lineas: [
          {
            productoId,
            productoNombre: "Producto Test Stock",
            cantidad: CANTIDAD,
            precioVenta: PRECIO,
            precioCompra: 10,
          },
        ],
      });

    expect(resCr.status).toBe(201);
    creditoId = resCr.body.id as number;
    pendingCleanups[pendingCleanups.length - 1]!.creditoId = creditoId;
    const lineaId: number = resCr.body.lineas[0].id;

    const stockTrasCrear = await leerStock(productoId);
    expect(stockTrasCrear).toBe(STOCK_INICIAL - CANTIDAD);

    const resPago = await request(app)
      .post(`/api/creditos/${creditoId}/abono`)
      .send({
        valor: PRECIO * CANTIDAD,
        lineas: [{ lineaId, valor: PRECIO * CANTIDAD }],
      });

    expect(resPago.status).toBe(200);

    const stockTrasPago = await leerStock(productoId);
    // El pago no debe modificar el stock — ya se descontó al crear el crédito
    expect(stockTrasPago).toBe(STOCK_INICIAL - CANTIDAD);

    await cleanupTest(creditoId, productoId);
    pendingCleanups.pop();
  });
});

// ── Escenario 3: Abonar parcialmente → stock no cambia ─────────────────────────

describe("Escenario 3: Abono parcial", () => {
  it("el stock no cambia al registrar un pago parcial", async () => {
    const STOCK_INICIAL = 40;
    const CANTIDAD = 4;
    const PRECIO = 25;

    const productoId = await crearProductoTest(STOCK_INICIAL);
    let creditoId: number | null = null;
    pendingCleanups.push({ creditoId, productoId });

    const resCr = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto: "TEST-003",
        fechaFactura: new Date().toISOString().split("T")[0],
        nombreCliente: "Cliente Test",
        valorCredito: PRECIO * CANTIDAD,
        lineas: [
          {
            productoId,
            productoNombre: "Producto Test Stock",
            cantidad: CANTIDAD,
            precioVenta: PRECIO,
            precioCompra: 10,
          },
        ],
      });

    expect(resCr.status).toBe(201);
    creditoId = resCr.body.id as number;
    pendingCleanups[pendingCleanups.length - 1]!.creditoId = creditoId;
    const lineaId: number = resCr.body.lineas[0].id;

    const stockTrasCrear = await leerStock(productoId);
    expect(stockTrasCrear).toBe(STOCK_INICIAL - CANTIDAD);

    const ABONO_PARCIAL = (PRECIO * CANTIDAD) / 2;
    const resAbono = await request(app)
      .post(`/api/creditos/${creditoId}/abono`)
      .send({
        valor: ABONO_PARCIAL,
        lineas: [{ lineaId, valor: ABONO_PARCIAL }],
      });

    expect(resAbono.status).toBe(200);

    const stockTrasAbono = await leerStock(productoId);
    // Stock igual que tras crear el crédito — el abono no toca inventario
    expect(stockTrasAbono).toBe(STOCK_INICIAL - CANTIDAD);

    await cleanupTest(creditoId, productoId);
    pendingCleanups.pop();
  });
});

// ── Escenario 4: Eliminar el crédito → stock se restaura ────────────────────────

describe("Escenario 4: Eliminar credito", () => {
  it("restaura el stock al eliminar el credito sin pagos", async () => {
    const STOCK_INICIAL = 20;
    const CANTIDAD = 7;

    const productoId = await crearProductoTest(STOCK_INICIAL);
    let creditoId: number | null = null;
    pendingCleanups.push({ creditoId, productoId });

    const resCr = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto: "TEST-004",
        fechaFactura: new Date().toISOString().split("T")[0],
        nombreCliente: "Cliente Test",
        valorCredito: 20 * CANTIDAD,
        lineas: [
          {
            productoId,
            productoNombre: "Producto Test Stock",
            cantidad: CANTIDAD,
            precioVenta: 20,
            precioCompra: 10,
          },
        ],
      });

    expect(resCr.status).toBe(201);
    creditoId = resCr.body.id as number;
    pendingCleanups[pendingCleanups.length - 1]!.creditoId = creditoId;

    expect(await leerStock(productoId)).toBe(STOCK_INICIAL - CANTIDAD);

    const resDel = await request(app).delete(`/api/creditos/${creditoId}`);
    expect(resDel.status).toBe(200);
    creditoId = null; // ya eliminado

    expect(await leerStock(productoId)).toBe(STOCK_INICIAL);

    await cleanupTest(null, productoId);
    pendingCleanups.pop();
  });

  it("restaura el stock al eliminar un credito con abonos parciales previos", async () => {
    const STOCK_INICIAL = 30;
    const CANTIDAD = 6;
    const PRECIO = 50;

    const productoId = await crearProductoTest(STOCK_INICIAL);
    let creditoId: number | null = null;
    pendingCleanups.push({ creditoId, productoId });

    const resCr = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto: "TEST-004B",
        fechaFactura: new Date().toISOString().split("T")[0],
        nombreCliente: "Cliente Test",
        valorCredito: PRECIO * CANTIDAD,
        lineas: [
          {
            productoId,
            productoNombre: "Producto Test Stock",
            cantidad: CANTIDAD,
            precioVenta: PRECIO,
            precioCompra: 10,
          },
        ],
      });

    expect(resCr.status).toBe(201);
    creditoId = resCr.body.id as number;
    pendingCleanups[pendingCleanups.length - 1]!.creditoId = creditoId;
    const lineaId: number = resCr.body.lineas[0].id;

    // Abono parcial
    await request(app)
      .post(`/api/creditos/${creditoId}/abono`)
      .send({ valor: PRECIO, lineas: [{ lineaId, valor: PRECIO }] });

    expect(await leerStock(productoId)).toBe(STOCK_INICIAL - CANTIDAD);

    const resDel = await request(app).delete(`/api/creditos/${creditoId}`);
    expect(resDel.status).toBe(200);
    creditoId = null;

    // Debe regresar al inicial — la eliminación restaura las líneas, no los abonos
    expect(await leerStock(productoId)).toBe(STOCK_INICIAL);

    await cleanupTest(null, productoId);
    pendingCleanups.pop();
  });
});

// ── Escenario 5: Editar cantidad de línea → solo se ajusta el delta ───────────

describe("Escenario 5: Editar cantidad de linea", () => {
  it("aumentar la cantidad descuenta solo la diferencia adicional", async () => {
    const STOCK_INICIAL = 60;
    const CANTIDAD_INICIAL = 4;
    const CANTIDAD_NUEVA = 7;
    const PRECIO = 20;

    const productoId = await crearProductoTest(STOCK_INICIAL);
    let creditoId: number | null = null;
    pendingCleanups.push({ creditoId, productoId });

    const resCr = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto: "TEST-005A",
        fechaFactura: new Date().toISOString().split("T")[0],
        nombreCliente: "Cliente Test",
        valorCredito: PRECIO * CANTIDAD_INICIAL,
        lineas: [
          {
            productoId,
            productoNombre: "Producto Test Stock",
            cantidad: CANTIDAD_INICIAL,
            precioVenta: PRECIO,
            precioCompra: 10,
          },
        ],
      });

    expect(resCr.status).toBe(201);
    creditoId = resCr.body.id as number;
    pendingCleanups[pendingCleanups.length - 1]!.creditoId = creditoId;
    const lineaId: number = resCr.body.lineas[0].id;

    expect(await leerStock(productoId)).toBe(STOCK_INICIAL - CANTIDAD_INICIAL);

    const resPut = await request(app)
      .put(`/api/creditos/${creditoId}`)
      .send({
        valorCredito: PRECIO * CANTIDAD_NUEVA,
        lineas: [
          {
            id: lineaId,
            productoId,
            productoNombre: "Producto Test Stock",
            cantidad: CANTIDAD_NUEVA,
            precioVenta: PRECIO,
            precioCompra: 10,
          },
        ],
      });

    expect(resPut.status).toBe(200);

    // Solo debe haberse descontado el delta adicional
    expect(await leerStock(productoId)).toBe(STOCK_INICIAL - CANTIDAD_NUEVA);

    await cleanupTest(creditoId, productoId);
    pendingCleanups.pop();
  });

  it("reducir la cantidad restaura la diferencia en stock", async () => {
    const STOCK_INICIAL = 50;
    const CANTIDAD_INICIAL = 8;
    const CANTIDAD_NUEVA = 3;
    const PRECIO = 20;

    const productoId = await crearProductoTest(STOCK_INICIAL);
    let creditoId: number | null = null;
    pendingCleanups.push({ creditoId, productoId });

    const resCr = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto: "TEST-005B",
        fechaFactura: new Date().toISOString().split("T")[0],
        nombreCliente: "Cliente Test",
        valorCredito: PRECIO * CANTIDAD_INICIAL,
        lineas: [
          {
            productoId,
            productoNombre: "Producto Test Stock",
            cantidad: CANTIDAD_INICIAL,
            precioVenta: PRECIO,
            precioCompra: 10,
          },
        ],
      });

    expect(resCr.status).toBe(201);
    creditoId = resCr.body.id as number;
    pendingCleanups[pendingCleanups.length - 1]!.creditoId = creditoId;
    const lineaId: number = resCr.body.lineas[0].id;

    expect(await leerStock(productoId)).toBe(STOCK_INICIAL - CANTIDAD_INICIAL);

    const resPut = await request(app)
      .put(`/api/creditos/${creditoId}`)
      .send({
        valorCredito: PRECIO * CANTIDAD_NUEVA,
        lineas: [
          {
            id: lineaId,
            productoId,
            productoNombre: "Producto Test Stock",
            cantidad: CANTIDAD_NUEVA,
            precioVenta: PRECIO,
            precioCompra: 10,
          },
        ],
      });

    expect(resPut.status).toBe(200);

    // El delta negativo debe devolver stock
    expect(await leerStock(productoId)).toBe(STOCK_INICIAL - CANTIDAD_NUEVA);

    await cleanupTest(creditoId, productoId);
    pendingCleanups.pop();
  });

  it("eliminar todas las lineas restaura el stock completo", async () => {
    const STOCK_INICIAL = 30;
    const CANTIDAD = 5;
    const PRECIO = 20;

    const productoId = await crearProductoTest(STOCK_INICIAL);
    let creditoId: number | null = null;
    pendingCleanups.push({ creditoId, productoId });

    const resCr = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto: "TEST-005C",
        fechaFactura: new Date().toISOString().split("T")[0],
        nombreCliente: "Cliente Test",
        valorCredito: PRECIO * CANTIDAD,
        lineas: [
          {
            productoId,
            productoNombre: "Producto Test Stock",
            cantidad: CANTIDAD,
            precioVenta: PRECIO,
            precioCompra: 10,
          },
        ],
      });

    expect(resCr.status).toBe(201);
    creditoId = resCr.body.id as number;
    pendingCleanups[pendingCleanups.length - 1]!.creditoId = creditoId;

    expect(await leerStock(productoId)).toBe(STOCK_INICIAL - CANTIDAD);

    // Enviar lineas vacías elimina todas las lineas → debe restaurar todo el stock
    const resPut = await request(app)
      .put(`/api/creditos/${creditoId}`)
      .send({ valorCredito: 0, lineas: [] });

    expect(resPut.status).toBe(200);
    expect(await leerStock(productoId)).toBe(STOCK_INICIAL);

    await cleanupTest(creditoId, productoId);
    pendingCleanups.pop();
  });
});

// ── Escenario extra: filas de ventas generadas por abono no tocan stock ───────

describe("Escenario extra: DELETE ventas con creditoAbonoId no restaura stock", () => {
  it("eliminar la fila de venta de un abono NO modifica el stock del producto", async () => {
    const STOCK_INICIAL = 25;
    const CANTIDAD = 2;
    const PRECIO = 30;

    const productoId = await crearProductoTest(STOCK_INICIAL);
    let creditoId: number | null = null;
    pendingCleanups.push({ creditoId, productoId });

    const resCr = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto: "TEST-EXT",
        fechaFactura: new Date().toISOString().split("T")[0],
        nombreCliente: "Cliente Test",
        valorCredito: PRECIO * CANTIDAD,
        lineas: [
          {
            productoId,
            productoNombre: "Producto Test Stock",
            cantidad: CANTIDAD,
            precioVenta: PRECIO,
            precioCompra: 10,
          },
        ],
      });

    expect(resCr.status).toBe(201);
    creditoId = resCr.body.id as number;
    pendingCleanups[pendingCleanups.length - 1]!.creditoId = creditoId;
    const lineaId: number = resCr.body.lineas[0].id;

    // Pagar completamente → crea una o mas filas en ventas_diarias con creditoAbonoId
    const resAbono = await request(app)
      .post(`/api/creditos/${creditoId}/abono`)
      .send({
        valor: PRECIO * CANTIDAD,
        lineas: [{ lineaId, valor: PRECIO * CANTIDAD }],
      });

    expect(resAbono.status).toBe(200);

    // Obtener el ID del abono registrado desde la respuesta del crédito actualizado
    const abonoId: number = resAbono.body.abonos[0].id;
    expect(abonoId).toBeGreaterThan(0);

    // Buscar directamente en BD las filas vinculadas al abono por su ID exacto
    const ventasAbono = await db
      .select({ id: ventasDiariasTable.id })
      .from(ventasDiariasTable)
      .where(eq(ventasDiariasTable.creditoAbonoId, abonoId));

    expect(ventasAbono.length).toBeGreaterThan(0);

    const stockAntesDel = await leerStock(productoId);
    expect(stockAntesDel).toBe(STOCK_INICIAL - CANTIDAD);

    // Eliminar solo las filas de venta de ESTE abono (identificadas por ID exacto)
    for (const { id } of ventasAbono) {
      await request(app).delete(`/api/ventas/${id}`);
    }

    // El stock NO debe haber cambiado: las filas tienen creditoAbonoId != null,
    // por lo que DELETE /ventas/:id omite la restauracion de stock en ese caso
    const stockDespuesDel = await leerStock(productoId);
    expect(stockDespuesDel).toBe(STOCK_INICIAL - CANTIDAD);

    // Cleanup (el crédito aún existe porque solo se borraron las filas de ventas)
    await cleanupTest(creditoId, productoId);
    pendingCleanups.pop();
  });
});
