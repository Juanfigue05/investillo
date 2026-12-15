import { Router, type IRouter } from "express";
import { db, pool } from "@workspace/db";
import { cierreDiarioTable, eventosSincronizacionTable, operacionesSincronizadasTable, trabajadoresTable, ventasDiariasTable } from "@workspace/db/schema";
import { eq, sql } from "drizzle-orm";
import { fechaColombia } from "../lib/fecha";
import { seguroPorTrabajador } from "../lib/seguro-trabajadores";

const router: IRouter = Router();

const FORMAS_PAGO = ["efectivo", "cuenta_ernesto", "cuenta_olga", "cuenta_juan"] as const;

function parseReportNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function registrosTrabajadoresCierre(datos: unknown): Record<string, unknown>[] {
  const registros = Array.isArray(datos)
    ? datos
    : typeof datos === "object" && datos !== null && "trabajadores" in datos
      ? datos.trabajadores
      : [];
  return Array.isArray(registros)
    ? registros.filter(
        (registro): registro is Record<string, unknown> =>
          typeof registro === "object" && registro !== null && !Array.isArray(registro),
      )
    : [];
}

router.get("/formas-pago", async (_req, res) => {
  const fechaLimite = new Date();
  fechaLimite.setMonth(fechaLimite.getMonth() - 12);
  const fechaLimiteStr = fechaColombia(fechaLimite);
  const fechaHoy = fechaColombia(new Date());

  const rows = await db
    .select({
      fecha: ventasDiariasTable.fecha,
      formaPago: ventasDiariasTable.formaPago,
      total: sql<string>`SUM(${ventasDiariasTable.precioVentaTotal})`,
    })
    .from(ventasDiariasTable)
    .where(sql`${ventasDiariasTable.fecha} >= ${fechaLimiteStr} AND ${ventasDiariasTable.fecha} <= ${fechaHoy}`)
    .groupBy(ventasDiariasTable.fecha, ventasDiariasTable.formaPago);

  const porDiaMap = new Map<string, Record<string, number>>();
  for (const r of rows) {
    const fp = r.formaPago || "efectivo";
    if (!porDiaMap.has(r.fecha)) porDiaMap.set(r.fecha, {});
    porDiaMap.get(r.fecha)![fp] = (porDiaMap.get(r.fecha)![fp] || 0) + parseFloat(r.total || "0");
  }

  const porDia = [...porDiaMap.entries()]
    .map(([fecha, montos]) => ({
      fecha,
      efectivo: montos.efectivo || 0,
      cuenta_ernesto: montos.cuenta_ernesto || 0,
      cuenta_olga: montos.cuenta_olga || 0,
      cuenta_juan: montos.cuenta_juan || 0,
      total: FORMAS_PAGO.reduce((s, f) => s + (montos[f] || 0), 0),
    }))
    .sort((a, b) => b.fecha.localeCompare(a.fecha));

  const porMesMap = new Map<string, { efectivo: number; cuenta_ernesto: number; cuenta_olga: number; cuenta_juan: number; total: number }>();
  for (const d of porDia) {
    const mes = d.fecha.slice(0, 7);
    if (!porMesMap.has(mes)) porMesMap.set(mes, { efectivo: 0, cuenta_ernesto: 0, cuenta_olga: 0, cuenta_juan: 0, total: 0 });
    const acc = porMesMap.get(mes)!;
    acc.efectivo += d.efectivo;
    acc.cuenta_ernesto += d.cuenta_ernesto;
    acc.cuenta_olga += d.cuenta_olga;
    acc.cuenta_juan += d.cuenta_juan;
    acc.total += d.total;
  }
  const porMes = [...porMesMap.entries()].map(([mes, montos]) => ({ mes, ...montos })).sort((a, b) => a.mes.localeCompare(b.mes));

  res.json({ porDia, porMes });
});

router.get("/nomina", async (req, res) => {
  const mes = String(req.query.mes || ""); // "2026-08"
  if (!/^\d{4}-\d{2}$/.test(mes)) { res.status(400).json({ error: "mes inválido, use YYYY-MM" }); return; }

  const desde = `${mes}-01`;
  const [anio, m] = mes.split("-").map(Number);
  const ultimoDia = new Date(anio, m, 0).getDate();
  const hasta = `${mes}-${String(ultimoDia).padStart(2, "0")}`;

  const todosLosTrabajadores = await db.select({
    id: trabajadoresTable.id,
    nombre: trabajadoresTable.nombre,
    activo: trabajadoresTable.activo,
    incluyeNomina: trabajadoresTable.incluyeNomina,
    aplicaDescuento30: trabajadoresTable.aplicaDescuento30,
    aplicaSeguro: trabajadoresTable.aplicaSeguro,
  }).from(trabajadoresTable);
  const cierres = await db.select({ id: cierreDiarioTable.id, fecha: cierreDiarioTable.fecha, datos: cierreDiarioTable.datos })
    .from(cierreDiarioTable)
    .where(sql`${cierreDiarioTable.fecha} >= ${desde} AND ${cierreDiarioTable.fecha} <= ${hasta}`);
  const trabajadoresConHistorial = new Set<number>();
  for (const cierre of cierres) {
    for (const registro of registrosTrabajadoresCierre(cierre.datos)) {
      const id = Number(registro.trabajadorId);
      if (Number.isSafeInteger(id) && id > 0) trabajadoresConHistorial.add(id);
    }
  }
  const seleccionados = todosLosTrabajadores.filter(
    (trabajador) => trabajador.activo || trabajadoresConHistorial.has(trabajador.id),
  );

  const porTrabajador = new Map<number, {
    trabajadorId: number;
    nombre: string;
    incluyeNomina: boolean;
    aplicaDescuento30: boolean;
    aplicaSeguro: boolean;
    dias: Map<string, any>;
  }>();
  for (const trabajador of seleccionados) {
    porTrabajador.set(trabajador.id, {
      trabajadorId: trabajador.id,
      nombre: trabajador.nombre,
      incluyeNomina: trabajador.incluyeNomina,
      aplicaDescuento30: trabajador.aplicaDescuento30,
      aplicaSeguro: trabajador.aplicaSeguro,
      dias: new Map(),
    });
  }
  for (const cierre of cierres) {
    for (const registro of registrosTrabajadoresCierre(cierre.datos)) {
      const trabajadorId = Number(registro.trabajadorId);
      const trabajador = porTrabajador.get(trabajadorId);
      if (!trabajador) continue;
      const calc = typeof registro.calc === "object" && registro.calc !== null
        ? registro.calc as Record<string, unknown>
        : {};
      const valor = Number(calc.mo || 0);
      const descuentoOtros = Number(calc.descuento || 0);
      const seguro = seguroPorTrabajador([registro]).get(trabajadorId) ?? 0;
      trabajador.dias.set(cierre.fecha, {
        cierreId: cierre.id,
        valor, descuentoOtros, seguro,
        total: Math.max(0, valor - descuentoOtros - seguro),
      });
    }
  }

  const fechasConCierre = new Set(cierres.map((cierre) => cierre.fecha));

  // Rellenar TODOS los días del mes, marcando los que no tienen registro
  const trabajadores = [...porTrabajador.values()].map((t) => {
    const dias = [];
    for (let d = 1; d <= ultimoDia; d++) {
      const fecha = `${mes}-${String(d).padStart(2, "0")}`;
      const diaSemana = new Date(`${fecha}T12:00:00`).getDay();
      if (diaSemana === 0) continue;
      const registro = t.dias.get(fecha);
      dias.push(registro
        ? { fecha, ...registro }
        : fechasConCierre.has(fecha)
          ? { fecha, noVino: true }
          : { fecha, sinRegistro: true });
    }
    return {
      trabajadorId: t.trabajadorId,
      nombre: t.nombre,
      incluyeNomina: t.incluyeNomina,
      aplicaDescuento30: t.aplicaDescuento30,
      aplicaSeguro: t.aplicaSeguro,
      dias,
    };
  });

  const tensionadas = await pool.query(
    `SELECT id, fecha, valor FROM tensionadas WHERE fecha BETWEEN $1 AND $2 ORDER BY fecha`,
    [desde, hasta],
  );
  const totalTensionadas = tensionadas.rows.reduce((s, t) => s + parseFloat(t.valor), 0);

  res.json({
    trabajadores,
    tensionadas: tensionadas.rows.map((t) => ({ id: t.id, fecha: t.fecha.toISOString().slice(0, 10), valor: parseFloat(t.valor) })),
    totalTensionadas,
  });
});

router.patch("/nomina/dia", async (req, res) => {
  const operationId = req.header("x-operation-id") ?? crypto.randomUUID();
  const [ya] = await db.select().from(operacionesSincronizadasTable).where(eq(operacionesSincronizadasTable.operationId, operationId));
  if (ya) { res.status(200).json({ ok: true, yaProcesado: true, recursoId: ya.recursoId }); return; }
  const {
    fechaOriginal,
    fecha,
    trabajadorId,
    valor,
    descuentoOtros,
    seguro,
    total,
  } = req.body as {
    fechaOriginal?: string;
    fecha?: string;
    trabajadorId?: number;
    valor?: number;
    descuentoOtros?: number;
    seguro?: number;
    total?: number;
  };
  if (!fechaOriginal || !fecha || !trabajadorId) {
    res.status(400).json({ error: "fechaOriginal, fecha y trabajadorId son obligatorios" });
    return;
  }
  if (new Date(`${fecha}T12:00:00`).getDay() === 0) {
    res.status(400).json({ error: "Los domingos no se incluyen en nómina" });
    return;
  }
  const [cierre] = await db.select().from(cierreDiarioTable).where(eq(cierreDiarioTable.fecha, fechaOriginal)).limit(1);
  if (!cierre) { res.status(404).json({ error: "Cierre diario no encontrado" }); return; }
  const datos = Array.isArray(cierre.datos) ? cierre.datos : (cierre.datos as any)?.trabajadores;
  if (!Array.isArray(datos)) { res.status(400).json({ error: "Formato del cierre no reconocido" }); return; }
  const registro = datos.find((item: any) => Number(item?.trabajadorId) === Number(trabajadorId));
  if (!registro) { res.status(404).json({ error: "Trabajador no encontrado en ese cierre" }); return; }
  const seguroAnterior =
    seguroPorTrabajador([registro]).get(Number(trabajadorId)) ?? 0;
  const nuevoValor = parseReportNumber(valor);
  const nuevoDescuento = parseReportNumber(descuentoOtros);
  const nuevoSeguro = parseReportNumber(seguro);
  registro.calc = {
    ...(registro.calc || {}),
    mo: nuevoValor,
    descuento: nuevoDescuento,
    seguro: nuevoSeguro,
    total: total === undefined ? Math.max(0, nuevoValor - nuevoDescuento - nuevoSeguro) : Math.max(0, parseReportNumber(total)),
  };
  const nuevoTotalPagar = datos.reduce((sum: number, item: any) => sum + parseReportNumber(item?.calc?.total), 0);
  try {
    const actualizado = await db.transaction(async (tx) => {
      const deltaSeguro = nuevoSeguro - seguroAnterior;
      if (deltaSeguro !== 0) {
        await tx.update(trabajadoresTable)
          .set({ totalSeguroDescontado: sql`${trabajadoresTable.totalSeguroDescontado} + ${deltaSeguro}` })
          .where(eq(trabajadoresTable.id, trabajadorId));
      }
      const [fila] = await tx.update(cierreDiarioTable)
        .set({ fecha, datos: Array.isArray(cierre.datos) ? datos : { ...(cierre.datos as any), trabajadores: datos }, totalPagar: Math.round(nuevoTotalPagar) })
        .where(eq(cierreDiarioTable.id, cierre.id))
        .returning({ id: cierreDiarioTable.id, fecha: cierreDiarioTable.fecha });
      return fila;
    });
    if (!req.header("x-sync-apply")) await db.insert(eventosSincronizacionTable).values({ operationId, entidad: "cierre_diario", entidadId: String(actualizado.id), tipo: "editar_nomina", metodo: "PATCH", endpoint: "/reportes/nomina/dia", payload: req.body, origen: "local" });
    await db.insert(operacionesSincronizadasTable).values({ operationId, tipo: "cierre_diario", recursoId: actualizado.id }).onConflictDoNothing();
    res.json(actualizado);
  } catch (error) {
    res.status(409).json({ error: `No se pudo actualizar el cierre: ${String(error)}` });
  }
});

export default router;