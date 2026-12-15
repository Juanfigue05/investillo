import { Router, type IRouter } from "express";
import { db } from "@workspace/db";
import { cierreDiarioTable, eventosSincronizacionTable, operacionesSincronizadasTable, trabajadoresTable, pagosSeguroTable } from "@workspace/db/schema";
import { eq, sum } from "drizzle-orm";
import { operacionYaProcesada } from "./lib/operacion-sincronizada";
import { seguroPorTrabajador } from "../lib/seguro-trabajadores";

const router: IRouter = Router();

function toNum(v: unknown): number {
  const n = typeof v === "string" ? parseFloat(v) : Number(v);
  return isNaN(n) ? 0 : n;
}

async function mapTrabajador(
  t: typeof trabajadoresTable.$inferSelect,
  descontado = toNum(t.totalSeguroDescontado),
  pagadoCalculado?: number,
) {
  const [{ totalPagado }] = pagadoCalculado === undefined
    ? await db
        .select({ totalPagado: sum(pagosSeguroTable.monto) })
        .from(pagosSeguroTable)
        .where(eq(pagosSeguroTable.trabajadorId, t.id))
    : [{ totalPagado: String(pagadoCalculado) }];
  const pagado = toNum(totalPagado);

  return {
    id: t.id,
    nombre: t.nombre,
    descuentoSeguro: toNum(t.descuentoSeguro),
    descuentoOtros: toNum(t.descuentoOtros),
    totalGanado: toNum(t.totalGanado),
    totalDescuentos: toNum(t.totalDescuentos),
    activo: t.activo,
    incluyeNomina: t.incluyeNomina,
    aplicaDescuento30: t.aplicaDescuento30,
    obraElectronica: t.obraElectronica,
    numeroSeguro: t.numeroSeguro,
    telefono: t.telefono,
    correo: t.correo,
    eps: t.eps,
    aplicaSeguro: t.aplicaSeguro,
    fechaProximoPagoSeguro: t.fechaProximoPagoSeguro,
    seguroTotalDescontado: descontado,
    seguroTotalDescontadoRegistrado: toNum(t.totalSeguroDescontado),
    seguroDiferenciaConciliacion: descontado - toNum(t.totalSeguroDescontado),
    seguroTotalPagado: pagado,
    seguroSaldoPendiente: Math.max(0, descontado - pagado),
    creadoEn: t.creadoEn,
  };
}

router.get("/", async (_req, res) => {
  const [trabajadores, cierres, pagos] = await Promise.all([
    db.select().from(trabajadoresTable).orderBy(trabajadoresTable.id),
    db.select({ datos: cierreDiarioTable.datos }).from(cierreDiarioTable),
    db.select({ trabajadorId: pagosSeguroTable.trabajadorId, monto: pagosSeguroTable.monto }).from(pagosSeguroTable),
  ]);
  const descuentosPorTrabajador = new Map<number, number>();
  for (const cierre of cierres) {
    for (const [trabajadorId, valor] of seguroPorTrabajador(cierre.datos)) {
      descuentosPorTrabajador.set(
        trabajadorId,
        (descuentosPorTrabajador.get(trabajadorId) ?? 0) + valor,
      );
    }
  }
  const pagosPorTrabajador = new Map<number, number>();
  for (const pago of pagos) {
    pagosPorTrabajador.set(
      pago.trabajadorId,
      (pagosPorTrabajador.get(pago.trabajadorId) ?? 0) + toNum(pago.monto),
    );
  }
  res.json(await Promise.all(trabajadores.map((trabajador) =>
    mapTrabajador(
      trabajador,
      descuentosPorTrabajador.has(trabajador.id)
        ? descuentosPorTrabajador.get(trabajador.id)!
        : toNum(trabajador.totalSeguroDescontado),
      pagosPorTrabajador.get(trabajador.id) ?? 0,
    ),
  )));
});

router.post("/", async (req, res) => {
  const operationId = req.header("x-operation-id") ?? crypto.randomUUID();
  const { nombre, descuentoSeguro, descuentoOtros, activo, incluyeNomina, aplicaDescuento30, obraElectronica, numeroSeguro, telefono, correo, eps, aplicaSeguro } = req.body;

  const resultado = await db.transaction(async (tx) => {
    const ya = await operacionYaProcesada(tx, operationId);
    if (ya) return { yaProcesado: ya } as const;
    const [created] = await tx.insert(trabajadoresTable).values({
      nombre,
      descuentoSeguro: String(parseFloat(descuentoSeguro || 0)),
      descuentoOtros: String(parseFloat(descuentoOtros || 0)),
      activo: activo !== undefined ? Boolean(activo) : true,
      incluyeNomina: incluyeNomina !== undefined ? Boolean(incluyeNomina) : true,
      aplicaDescuento30: aplicaDescuento30 !== undefined ? Boolean(aplicaDescuento30) : true,
      obraElectronica: Boolean(obraElectronica),
      numeroSeguro: numeroSeguro || null,
      telefono: telefono || null,
      correo: correo || null,
      eps: eps || null,
      aplicaSeguro: Boolean(aplicaSeguro),
    }).returning();
    if (!req.header("x-sync-apply")) await tx.insert(eventosSincronizacionTable).values({ operationId, entidad: "trabajador", entidadId: String(created.id), tipo: "crear", metodo: "POST", endpoint: "/trabajadores", payload: req.body, origen: "local" });
    await tx.insert(operacionesSincronizadasTable).values({ operationId, tipo: "trabajador", recursoId: created.id }).onConflictDoNothing();
    return { trabajador: created } as const;
  });

  if (resultado.yaProcesado) {
    res.status(200).json({ ok: true, yaProcesado: true, recursoId: resultado.yaProcesado.recursoId });
    return;
  }
  res.status(201).json(await mapTrabajador(resultado.trabajador));
});

router.put("/:id", async (req, res) => {
  const operationId = req.header("x-operation-id") ?? crypto.randomUUID();
  const id = parseInt(req.params.id);
  const { nombre, descuentoSeguro, descuentoOtros, activo, incluyeNomina, aplicaDescuento30, obraElectronica, numeroSeguro, telefono, correo, eps, aplicaSeguro, fechaProximoPagoSeguro } = req.body;

  const resultado = await db.transaction(async (tx) => {
    const ya = await operacionYaProcesada(tx, operationId);
    if (ya) return { yaProcesado: ya } as const;
    const [trabajador] = await tx
      .update(trabajadoresTable)
      .set({
        nombre,
        descuentoSeguro: descuentoSeguro !== undefined ? String(parseFloat(descuentoSeguro)) : undefined,
        descuentoOtros: descuentoOtros !== undefined ? String(parseFloat(descuentoOtros)) : undefined,
        activo: activo !== undefined ? Boolean(activo) : undefined,
        incluyeNomina: incluyeNomina !== undefined ? Boolean(incluyeNomina) : undefined,
        aplicaDescuento30: aplicaDescuento30 !== undefined ? Boolean(aplicaDescuento30) : undefined,
        obraElectronica: obraElectronica !== undefined ? Boolean(obraElectronica) : undefined,
        numeroSeguro: numeroSeguro !== undefined ? (numeroSeguro || null) : undefined,
        telefono: telefono !== undefined ? (telefono || null) : undefined,
        correo: correo !== undefined ? (correo || null) : undefined,
        eps: eps !== undefined ? (eps || null) : undefined,
        aplicaSeguro: aplicaSeguro !== undefined ? Boolean(aplicaSeguro) : undefined,
        fechaProximoPagoSeguro: fechaProximoPagoSeguro !== undefined ? (fechaProximoPagoSeguro || null) : undefined,
      })
      .where(eq(trabajadoresTable.id, id))
      .returning();
    if (!trabajador) return { noEncontrado: true } as const;
    if (!req.header("x-sync-apply")) await tx.insert(eventosSincronizacionTable).values({ operationId, entidad: "trabajador", entidadId: String(id), tipo: "actualizar", metodo: "PUT", endpoint: `/trabajadores/${id}`, payload: req.body, origen: "local" });
    await tx.insert(operacionesSincronizadasTable).values({ operationId, tipo: "trabajador", recursoId: id }).onConflictDoNothing();
    return { trabajador } as const;
  });
  if (resultado.yaProcesado) {
    res.status(200).json({ ok: true, yaProcesado: true, recursoId: resultado.yaProcesado.recursoId });
    return;
  }
  if ("noEncontrado" in resultado) { res.status(404).json({ error: "Trabajador no encontrado" }); return; }
  res.json(await mapTrabajador(resultado.trabajador));
});

// ── Pagos de seguro ──────────────────────────────────────────────────────

router.get("/:id/pagos-seguro", async (req, res) => {
  const trabajadorId = parseInt(req.params.id);
  const pagos = await db
    .select()
    .from(pagosSeguroTable)
    .where(eq(pagosSeguroTable.trabajadorId, trabajadorId))
    .orderBy(pagosSeguroTable.fecha);
  res.json(pagos.map((p) => ({ id: p.id, fecha: p.fecha, monto: toNum(p.monto), creadoEn: p.creadoEn })));
});

router.post("/:id/pagos-seguro", async (req, res) => {
  const operationId = req.header("x-operation-id") ?? crypto.randomUUID();
  const trabajadorId = parseInt(req.params.id);
  const { fecha, monto } = req.body;

  const resultado = await db.transaction(async (tx) => {
    const ya = await operacionYaProcesada(tx, operationId);
    if (ya) return { yaProcesado: ya } as const;
    if (!fecha || !monto || toNum(monto) <= 0) return { invalido: true } as const;
    const [pago] = await tx
      .insert(pagosSeguroTable)
      .values({ trabajadorId, fecha, monto: String(toNum(monto)) })
      .returning();
    if (!req.header("x-sync-apply")) await tx.insert(eventosSincronizacionTable).values({ operationId, entidad: "pago_seguro", entidadId: String(pago.id), tipo: "crear", metodo: "POST", endpoint: "/trabajadores/{trabajadorId}/pagos-seguro", referenciasEndpoint: [{ marcador: "{trabajadorId}", entidad: "trabajador", valorLocal: String(trabajadorId) }], payload: req.body, origen: "local" });
    await tx.insert(operacionesSincronizadasTable).values({ operationId, tipo: "pago_seguro", recursoId: pago.id }).onConflictDoNothing();
    return { pago } as const;
  });
  if (resultado.yaProcesado) {
    res.status(200).json({ ok: true, yaProcesado: true, recursoId: resultado.yaProcesado.recursoId });
    return;
  }
  if ("invalido" in resultado) { res.status(400).json({ error: "fecha y monto son requeridos" }); return; }
  res.status(201).json({
    id: resultado.pago.id,
    fecha: resultado.pago.fecha,
    monto: toNum(resultado.pago.monto),
  });
});

router.delete("/:id/pagos-seguro/:pagoId", async (req, res) => {
  const operationId = req.header("x-operation-id") ?? crypto.randomUUID();
  const pagoId = parseInt(req.params.pagoId);
  const resultado = await db.transaction(async (tx) => {
    const ya = await operacionYaProcesada(tx, operationId);
    if (ya) return { yaProcesado: ya } as const;
    await tx.delete(pagosSeguroTable).where(eq(pagosSeguroTable.id, pagoId));
    if (!req.header("x-sync-apply")) await tx.insert(eventosSincronizacionTable).values({ operationId, entidad: "pago_seguro", entidadId: String(pagoId), tipo: "eliminar", metodo: "DELETE", endpoint: "/trabajadores/{trabajadorId}/pagos-seguro/{id}", referenciasEndpoint: [{ marcador: "{trabajadorId}", entidad: "trabajador", valorLocal: String(req.params.id) }], payload: {}, origen: "local" });
    await tx.insert(operacionesSincronizadasTable).values({ operationId, tipo: "pago_seguro", recursoId: pagoId }).onConflictDoNothing();
    return { eliminado: true } as const;
  });
  if (resultado.yaProcesado) {
    res.status(200).json({ ok: true, yaProcesado: true, recursoId: resultado.yaProcesado.recursoId });
    return;
  }
  res.json({ ok: true });
});

export default router;