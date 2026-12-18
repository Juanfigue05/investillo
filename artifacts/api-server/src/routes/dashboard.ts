import { Router, type IRouter } from "express";
import { db } from "@workspace/db";
import { ventasDiariasTable, creditosTable, productosTable, comprasTable } from "@workspace/db/schema";
import { eq, lte, sql, and, gte } from "drizzle-orm";
import { fechaHoyColombia } from "../lib/fecha";
import {
  granularidadesReporte,
  listarPeriodosReporte,
  obtenerRangoMesCreditos,
  resumirCreditosMes,
  resumirReporte,
  validarRangoReporte,
} from "../lib/dashboard-analisis";
const router: IRouter = Router();

function toNum(v: unknown): number {
  return typeof v === "string" ? parseFloat(v) : Number(v);
}

function sumarDinero(a: number, b: number) {
  return Math.round((a + b) * 100) / 100;
}

router.get("/reportes", async (req, res) => {
  const desde = String(req.query.desde ?? "");
  const hasta = String(req.query.hasta ?? "");
  const granularidad = granularidadesReporte.find((valor) => valor === req.query.granularidad);
  if (!validarRangoReporte(desde, hasta) || !granularidad) {
    res.status(400).json({ error: "Indica fechas válidas y una agrupación de período válida." });
    return;
  }

  let periodos: ReturnType<typeof listarPeriodosReporte>;
  try {
    periodos = listarPeriodosReporte(desde, hasta, granularidad);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "El rango del informe no es válido." });
    return;
  }

  const [ventas, compras, creditos] = await Promise.all([
    db.select({
      fecha: ventasDiariasTable.fecha,
      tipoLinea: ventasDiariasTable.tipoLinea,
      precioVentaTotal: ventasDiariasTable.precioVentaTotal,
    }).from(ventasDiariasTable).where(and(
      gte(ventasDiariasTable.fecha, desde),
      lte(ventasDiariasTable.fecha, hasta),
    )),
    db.select({
      fechaLlegada: comprasTable.fechaLlegada,
      cantidadRecibida: comprasTable.cantidadRecibida,
      precioCompraRegistrado: comprasTable.precioCompraRegistrado,
    }).from(comprasTable).where(and(
      eq(comprasTable.estado, "llegado"),
      gte(comprasTable.fechaLlegada, desde),
      lte(comprasTable.fechaLlegada, hasta),
    )),
    db.select({
      fechaFactura: creditosTable.fechaFactura,
      valorCredito: creditosTable.valorCredito,
      valorAbonado: creditosTable.valorAbonado,
    }).from(creditosTable).where(and(
      eq(creditosTable.tipo, "credito"),
      gte(creditosTable.fechaFactura, desde),
      lte(creditosTable.fechaFactura, hasta),
    )),
  ]);
  const resumenPeriodos = resumirReporte(periodos, granularidad, ventas, compras, creditos);
  const resumen = resumenPeriodos.reduce((total, periodo) => ({
    ventasRegistradas: sumarDinero(total.ventasRegistradas, periodo.ventasRegistradas),
    comprasRecibidas: sumarDinero(total.comprasRecibidas, periodo.comprasRecibidas),
    creditosFacturados: sumarDinero(total.creditosFacturados, periodo.creditosFacturados),
    saldoPendienteActual: sumarDinero(total.saldoPendienteActual, periodo.saldoPendienteActual),
    cantidadVentas: total.cantidadVentas + periodo.cantidadVentas,
    cantidadCompras: total.cantidadCompras + periodo.cantidadCompras,
    cantidadCreditos: total.cantidadCreditos + periodo.cantidadCreditos,
    creditosPendientes: total.creditosPendientes + periodo.creditosPendientes,
  }), {
    ventasRegistradas: 0,
    comprasRecibidas: 0,
    creditosFacturados: 0,
    saldoPendienteActual: 0,
    cantidadVentas: 0,
    cantidadCompras: 0,
    cantidadCreditos: 0,
    creditosPendientes: 0,
  });

  res.json({
    desde,
    hasta,
    granularidad,
    periodos: resumenPeriodos,
    resumen: {
      ...resumen,
      diferenciaVentasCompras: Math.round((resumen.ventasRegistradas - resumen.comprasRecibidas) * 100) / 100,
    },
  });
});

router.get("/analisis", async (req, res) => {
  const mes = String(req.query.mes || "");
  const rango = obtenerRangoMesCreditos(mes);
  if (!rango) {
    res.status(400).json({ error: "El mes debe tener formato YYYY-MM válido" });
    return;
  }

  const creditos = await db.select({
    valorCredito: creditosTable.valorCredito,
    valorAbonado: creditosTable.valorAbonado,
  }).from(creditosTable).where(and(
    eq(creditosTable.tipo, "credito"),
    gte(creditosTable.fechaFactura, rango.desde),
    lte(creditosTable.fechaFactura, rango.hasta),
  ));

  res.json(resumirCreditosMes(creditos));
});

router.get("/", async (req, res) => {
  const hoy = fechaHoyColombia();

  const [ventasHoy, creditosRows, noDebeRows, productosAlerta, productosAgotados, comprasLlegadas] = await Promise.all([
    db.select().from(ventasDiariasTable).where(eq(ventasDiariasTable.fecha, hoy)),
    db.select().from(creditosTable).where(eq(creditosTable.tipo, "credito")),
    db.select().from(creditosTable).where(eq(creditosTable.tipo, "nosdebe")),
    db.select().from(productosTable).where(lte(productosTable.stockActual, sql`${productosTable.stockMinimo} + 1`)),
    db.select().from(productosTable).where(lte(productosTable.stockActual, productosTable.stockMinimo)),
    db.select().from(comprasTable).where(eq(comprasTable.estado, "llegado")),
  ]);

  const totalVentasHoy = ventasHoy
    .filter(v => v.tipoLinea === "venta")
    .reduce((acc, v) => acc + toNum(v.precioVentaTotal), 0);

  let noDeben = 0;
  let cantidadCreditos = 0;
  for (const c of creditosRows) {
    const restante = toNum(c.valorCredito) - toNum(c.valorAbonado);
    if (restante > 0) { noDeben += restante; cantidadCreditos++; }
  }

  let totalNosDebe = 0;
  let cantidadNosDebe = 0;
  for (const c of noDebeRows) {
    const restante = toNum(c.valorCredito) - toNum(c.valorAbonado);
    if (restante > 0) { totalNosDebe += restante; cantidadNosDebe++; }
  }

  const totalComprasRecibidas = comprasLlegadas.reduce((acc, c) => {
    const cant = toNum(c.cantidadRecibida ?? "0");
    const precio = toNum(c.precioCompraRegistrado ?? "0");
    return acc + cant * precio;
  }, 0);

  res.json({
    totalVentasHoy,
    noDeben,
    cantidadCreditos,
    totalNosDebe,
    cantidadNosDebe,
    totalComprasRecibidas,
    productosAlerta: productosAlerta.length,
    productosAgotados: productosAgotados.length,
    ventasHoy: ventasHoy.filter(v => v.tipoLinea === "venta").length,
  });
});

export default router;
