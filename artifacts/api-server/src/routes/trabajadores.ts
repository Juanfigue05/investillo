import { Router, type IRouter } from "express";
import { db } from "@workspace/db";
import { eventosSincronizacionTable, operacionesSincronizadasTable, trabajadoresTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { operacionYaProcesada } from "./lib/operacion-sincronizada";

const router: IRouter = Router();

function toNum(v: unknown): number {
  const n = typeof v === "string" ? parseFloat(v) : Number(v);
  return isNaN(n) ? 0 : n;
}

function mapTrabajador(t: typeof trabajadoresTable.$inferSelect) {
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
    creadoEn: t.creadoEn,
  };
}

router.get("/", async (_req, res) => {
  const trabajadores = await db.select().from(trabajadoresTable).orderBy(trabajadoresTable.id);
  res.json(trabajadores.map(mapTrabajador));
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
  const { nombre, descuentoSeguro, descuentoOtros, activo, incluyeNomina, aplicaDescuento30, obraElectronica, numeroSeguro, telefono, correo, eps, aplicaSeguro } = req.body;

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

export default router;