import { Router, type IRouter } from "express";
import { db } from "@workspace/db";
import { eventosSincronizacionTable, movimientosInventarioTable, ventasDiariasTable, productosTable } from "@workspace/db/schema";
import { eq, sql, and, inArray, like, or, desc, isNull } from "drizzle-orm";
import { manoObraTable, distribucionesTable, trabajadoresTable, operacionesSincronizadasTable } from "@workspace/db/schema";
import { esLineaManoObra } from "../lib/conceptos-mano-obra";
import {
  actualizarVentaRequest,
  crearLotePagoAntiguoRequest,
  crearManoObraRequest,
  crearVentaRequest,
  reordenarVentasRequest,
  trasladarInventarioRequest,
} from "@workspace/api-zod/write-requests";
import { validarBody } from "../lib/validar-body";
import {
  bloquearProducto,
  guardarExistencias,
  leerExistencias,
  validarExistenciasNoNegativas,
} from "../lib/inventario-stock";
import { debeAjustarInventarioVenta } from "./ventas-inventario.logic";
import {
  claveBloqueoGlobalOrdenVentas,
  claveBloqueoOrdenVentas,
  compararVentasPorOrden,
} from "../lib/orden-ventas-diarias";

const router: IRouter = Router();

function toNum(v: unknown): number {
  return typeof v === "string" ? parseFloat(v) : Number(v);
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function ajustarStockVenta(tx: Tx, productoId: number, delta: number) {
  if (!Number.isFinite(delta) || delta === 0) return;
  const producto = await bloquearProducto(tx, productoId);
  if (!producto) throw new Error("Producto no encontrado");
  const existencias = leerExistencias(producto);
  validarExistenciasNoNegativas(existencias);
  if (delta > 0 && existencias.local + existencias.bodega + 0.0001 < delta) {
    throw new Error(`No hay existencias suficientes para ${producto.nombre}`);
  }
  let local = existencias.local;
  let bodega = existencias.bodega;
  if (delta > 0) {
    const desdeLocal = Math.min(local, delta);
    const desdeBodega = delta - desdeLocal;
    local -= desdeLocal;
    bodega -= desdeBodega;
  } else {
    local += -delta;
  }
  await guardarExistencias(tx, productoId, local, bodega);
}

type VentaDiariaRow = typeof ventasDiariasTable.$inferSelect;
type DistribucionVenta = Pick<
  typeof distribucionesTable.$inferSelect,
  "manoObraId" | "trabajadorId" | "trabajadorNombre" | "valor"
>;

function serializarVenta(
  v: VentaDiariaRow,
  manoObraId: number | null,
  distribuciones: DistribucionVenta[],
) {
  return {
    id: v.id,
    fecha: v.fecha,
    referencia: v.referencia,
    tipoLinea: v.tipoLinea,
    productoId: v.productoId,
    productoNombre: v.productoNombre,
    productoCodigo: v.productoCodigo,
    productoMarca: v.productoMarca,
    cantidad: toNum(v.cantidad),
    precioCompraUnidad: toNum(v.precioCompraUnidad),
    precioVentaUnidad: toNum(v.precioVentaUnidad),
    precioVentaTotal: toNum(v.precioVentaTotal),
    beneficio: toNum(v.beneficio),
    origen: v.origen,
    afectaInventario: v.afectaInventario,
    descripcion: v.descripcion,
    formaPago: v.formaPago,
    creadoEn: v.creadoEn,
    manoObraId,
    distribuciones: distribuciones.map((d) => ({
      trabajadorId: d.trabajadorId,
      trabajadorNombre: d.trabajadorNombre,
      valor: toNum(d.valor),
    })),
  };
}

async function mapVenta(v: VentaDiariaRow) {
  let manoObraId = v.manoObraId;
  if (!manoObraId && v.tipoLinea === "manoobra") {
    const [legacy] = await db.select({ id: manoObraTable.id }).from(manoObraTable)
      .where(and(eq(manoObraTable.fecha, v.fecha), eq(manoObraTable.descripcion, v.referencia)));
    manoObraId = legacy?.id ?? null;
  }
  const distribuciones = manoObraId
    ? await db.select({
        manoObraId: distribucionesTable.manoObraId,
        trabajadorId: distribucionesTable.trabajadorId,
        trabajadorNombre: distribucionesTable.trabajadorNombre,
        valor: distribucionesTable.valor,
      }).from(distribucionesTable).where(eq(distribucionesTable.manoObraId, manoObraId))
    : [];
  return serializarVenta(v, manoObraId, distribuciones);
}

async function mapVentasDeFecha(ventas: VentaDiariaRow[], fecha: string) {
  const ventasManoObraLegacy = ventas.filter(
    (venta) => !venta.manoObraId && venta.tipoLinea === "manoobra",
  );
  const referenciasLegacy = [
    ...new Set(ventasManoObraLegacy.map((venta) => venta.referencia)),
  ];
  const manoObraIdPorReferencia = new Map<string, number>();

  if (referenciasLegacy.length > 0) {
    const manoObraLegacy = await db
      .select({
        id: manoObraTable.id,
        descripcion: manoObraTable.descripcion,
      })
      .from(manoObraTable)
      .where(
        and(
          eq(manoObraTable.fecha, fecha),
          inArray(manoObraTable.descripcion, referenciasLegacy),
        ),
      );
    for (const manoObra of manoObraLegacy) {
      if (!manoObraIdPorReferencia.has(manoObra.descripcion)) {
        manoObraIdPorReferencia.set(manoObra.descripcion, manoObra.id);
      }
    }
  }

  const manoObraIdPorVenta = new Map<number, number | null>();
  for (const venta of ventas) {
    manoObraIdPorVenta.set(
      venta.id,
      venta.manoObraId ??
        (venta.tipoLinea === "manoobra"
          ? manoObraIdPorReferencia.get(venta.referencia) ?? null
          : null),
    );
  }
  const manoObraIds = [
    ...new Set(
      [...manoObraIdPorVenta.values()].filter(
        (id): id is number => id !== null,
      ),
    ),
  ];
  const distribucionesPorManoObra = new Map<number, DistribucionVenta[]>();

  if (manoObraIds.length > 0) {
    const distribuciones = await db
      .select({
        manoObraId: distribucionesTable.manoObraId,
        trabajadorId: distribucionesTable.trabajadorId,
        trabajadorNombre: distribucionesTable.trabajadorNombre,
        valor: distribucionesTable.valor,
      })
      .from(distribucionesTable)
      .where(inArray(distribucionesTable.manoObraId, manoObraIds));

    for (const distribucion of distribuciones) {
      const agrupadas =
        distribucionesPorManoObra.get(distribucion.manoObraId) ?? [];
      agrupadas.push(distribucion);
      distribucionesPorManoObra.set(distribucion.manoObraId, agrupadas);
    }
  }

  return ventas.map((venta) => {
    const manoObraId = manoObraIdPorVenta.get(venta.id) ?? null;
    return serializarVenta(
      venta,
      manoObraId,
      manoObraId === null
        ? []
        : distribucionesPorManoObra.get(manoObraId) ?? [],
    );
  });
}

router.get("/resumen", async (req, res) => {
  const { desde, hasta } = req.query;
  if (!desde || !hasta) {
    res.status(400).json({ error: "Parámetros desde y hasta requeridos" });
    return;
  }

  const ventas = await db.select().from(ventasDiariasTable)
    .where(sql`${ventasDiariasTable.fecha} >= ${String(desde)} AND ${ventasDiariasTable.fecha} <= ${String(hasta)}`);

  // Aggregate by date
  const byDate = new Map<string, { totalVentas: number; totalManoObra: number; cantidadVentas: number }>();

  for (const v of ventas) {
    const fecha = String(v.fecha);
    if (!byDate.has(fecha)) {
      byDate.set(fecha, { totalVentas: 0, totalManoObra: 0, cantidadVentas: 0 });
    }
    const day = byDate.get(fecha)!;
    if (v.tipoLinea === "venta") {
      day.totalVentas += toNum(v.precioVentaTotal);
      day.cantidadVentas += 1;
    } else if (v.tipoLinea === "manoobra") {
      day.totalManoObra += toNum(v.precioVentaTotal);
    }
  }

  const result = Array.from(byDate.entries())
    .map(([fecha, data]) => ({ fecha, ...data }))
    .sort((a, b) => a.fecha.localeCompare(b.fecha));

  res.json(result);
});

router.get("/", async (req, res) => {
  const { fecha } = req.query;
  const producto = typeof req.query.producto === "string"
    ? req.query.producto.trim()
    : "";
  if (producto) {
    if (producto.length < 2) {
      res.status(400).json({ error: "La búsqueda de producto debe tener al menos 2 caracteres." });
      return;
    }
    const terminoNormalizado = producto.normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLocaleLowerCase();
    const nombreNormalizado = sql`translate(lower(coalesce(${ventasDiariasTable.productoNombre}, '')), 'áéíóúüñ', 'aeiouun')`;
    const codigoNormalizado = sql`translate(lower(coalesce(${ventasDiariasTable.productoCodigo}, '')), 'áéíóúüñ', 'aeiouun')`;
    const coincidencias = await db.select().from(ventasDiariasTable)
      .where(and(
        or(
          like(nombreNormalizado, `%${terminoNormalizado}%`),
          like(codigoNormalizado, `%${terminoNormalizado}%`),
        ),
        or(
          eq(ventasDiariasTable.tipoLinea, "venta"),
          isNull(ventasDiariasTable.tipoLinea),
        ),
      ))
      .orderBy(desc(ventasDiariasTable.fecha), desc(ventasDiariasTable.id))
      .limit(100);
    res.json(await Promise.all(coincidencias.map(mapVenta)));
    return;
  }
  if (fecha) {
    const ventas = await db.select().from(ventasDiariasTable).where(eq(ventasDiariasTable.fecha, String(fecha)));
    const ordenadas = [...ventas].sort(compararVentasPorOrden);
    res.json(await mapVentasDeFecha(ordenadas, String(fecha)));
    return;
  }
  const ventas = await db.select().from(ventasDiariasTable);
  const ordenadas = [...ventas].sort(compararVentasPorOrden);
  res.json(await Promise.all(ordenadas.map(mapVenta)));
});

router.post("/", async (req, res) => {
  if (!validarBody(crearVentaRequest, req.body, res)) return;
  const operationId = req.header("x-operation-id") ?? crypto.randomUUID();

  if (operationId) {
    const [ya] = await db.select().from(operacionesSincronizadasTable).where(eq(operacionesSincronizadasTable.operationId, operationId));
    if (ya) { res.status(200).json({ ok: true, yaProcesado: true, recursoId: ya.recursoId }); return; }
  }

  const {
    fecha, referencia, tipoLinea, productoId,
    productoNombre, productoCodigo, productoMarca,
    cantidad, precioCompraUnidad, precioVentaUnidad,
    precioVentaTotal, beneficio, descripcion, formaPago, origen, afectaInventario,
  } = req.body;
  const afectaInventarioReal = debeAjustarInventarioVenta({ origen, afectaInventario });
  const cantidadNum = parseFloat(String(cantidad));
  if (!Number.isFinite(cantidadNum) || cantidadNum <= 0) {
    res.status(400).json({ error: "La cantidad debe ser mayor que cero" });
    return;
  }
  const esLineaVentaProducto = (tipoLinea === "venta" || !tipoLinea)
    && !esLineaManoObra(productoNombre, productoId);
  const precioCompraNum = parseFloat(String(precioCompraUnidad ?? ""));
  if (esLineaVentaProducto && (!Number.isFinite(precioCompraNum) || precioCompraNum <= 0)) {
    res.status(400).json({ error: "El precio de compra del producto debe ser mayor que cero" });
    return;
  }

  try {
    const venta = await db.transaction(async (tx) => {
      const [creada] = await tx.insert(ventasDiariasTable).values({
        fecha,
        referencia,
        tipoLinea: esLineaManoObra(productoNombre, productoId) && (!tipoLinea || tipoLinea === "venta")
          ? "manoobra"
          : tipoLinea || "venta",
        productoId: productoId || null,
        productoNombre: productoNombre || null,
        productoCodigo: productoCodigo || null,
        productoMarca: productoMarca || null,
        cantidad: String(parseFloat(cantidad)),
        precioCompraUnidad: String(parseFloat(precioCompraUnidad || 0)),
        precioVentaUnidad: String(parseFloat(precioVentaUnidad)),
        precioVentaTotal: String(parseFloat(precioVentaTotal)),
        beneficio: String(parseFloat(beneficio || 0)),
        descripcion: descripcion || null,
        formaPago: formaPago || null,
        origen: origen || "venta_normal",
        afectaInventario: afectaInventarioReal,
      }).returning();

      const esVentaConProducto = (tipoLinea === "venta" || !tipoLinea) && productoId && afectaInventarioReal;
      if (esVentaConProducto) {
        await ajustarStockVenta(tx, Number(productoId), cantidadNum);
      }

      if (!req.header("x-sync-apply")) {
        await tx.insert(eventosSincronizacionTable).values({ operationId, entidad: "venta", entidadId: String(creada.id), tipo: "crear", metodo: "POST", endpoint: "/ventas", payload: req.body, origen: "local" });
      }
      await tx.insert(operacionesSincronizadasTable).values({ operationId, tipo: "venta", recursoId: creada.id }).onConflictDoNothing();

      return creada;
    });

    res.status(201).json(await mapVenta(venta));
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

router.post("/lote-pago-antiguo", async (req, res) => {
  if (!validarBody(crearLotePagoAntiguoRequest, req.body, res)) return;
  const operationId = req.header("x-operation-id") ?? crypto.randomUUID();
  const { items } = req.body as { items?: Array<Record<string, unknown>> };
  if (!Array.isArray(items) || items.length === 0) {
    res.status(400).json({ error: "El lote debe contener al menos una fila" });
    return;
  }
  try {
    const [yaProcesada] = await db.select().from(operacionesSincronizadasTable)
      .where(eq(operacionesSincronizadasTable.operationId, operationId));
    if (yaProcesada) {
      res.status(200).json({ ok: true, yaProcesado: true, recursoId: yaProcesada.recursoId });
      return;
    }

    const creadas = await db.transaction(async (tx) => {
      const [procesadaDuranteLaTransaccion] = await tx.select().from(operacionesSincronizadasTable)
        .where(eq(operacionesSincronizadasTable.operationId, operationId));
      if (procesadaDuranteLaTransaccion) return [];

      const valores = items.map((item) => {
        const productoId = item.productoId ? Number(item.productoId) : null;
        const productoNombre = String(item.productoNombre || "");
        return {
          fecha: String(item.fecha),
          referencia: String(item.referencia || ""),
          tipoLinea: item.tipoLinea === "credito"
            ? "credito"
            : item.tipoLinea === "manoobra" || esLineaManoObra(productoNombre, productoId)
              ? "manoobra"
              : "venta",
          productoId,
          productoNombre,
          productoCodigo: item.productoCodigo ? String(item.productoCodigo) : null,
          productoMarca: item.productoMarca ? String(item.productoMarca) : null,
          cantidad: String(parseFloat(String(item.cantidad))),
          precioCompraUnidad: String(parseFloat(String(item.precioCompraUnidad || 0))),
          precioVentaUnidad: String(parseFloat(String(item.precioVentaUnidad))),
          precioVentaTotal: String(parseFloat(String(item.precioVentaTotal))),
          beneficio: String(parseFloat(String(item.beneficio || 0))),
          descripcion: item.descripcion ? String(item.descripcion) : "Pago de crédito antiguo",
          formaPago: item.formaPago ? String(item.formaPago) : null,
          origen: "pago_credito_antiguo",
          afectaInventario: false,
        };
      });
      if (valores.some((item) => !item.fecha || !item.referencia || !item.productoNombre || !Number.isFinite(Number(item.precioVentaUnidad)))) throw new Error("Todas las filas deben tener fecha, referencia, concepto y precio de venta válidos");
      const insertadas = await tx.insert(ventasDiariasTable).values(valores).returning();
      const ventasFinales: VentaDiariaRow[] = [];
      for (const [index, venta] of insertadas.entries()) {
        const item = items[index];
        if (venta.tipoLinea !== "manoobra") {
          ventasFinales.push(venta);
          continue;
        }

        const distribuciones = Array.isArray(item?.distribuciones)
          ? item.distribuciones as Array<{
              trabajadorId: number | string;
              trabajadorNombre?: string;
              valor: number | string;
            }>
          : [];
        const [manoObra] = await tx.insert(manoObraTable).values({
          fecha: venta.fecha,
          descripcion: venta.referencia,
          valorTotal: venta.precioVentaTotal,
        }).returning();

        for (const distribucion of distribuciones) {
          const trabajadorId = Number(distribucion.trabajadorId);
          const valor = parseFloat(String(distribucion.valor));
          await tx.insert(distribucionesTable).values({
            manoObraId: manoObra.id,
            trabajadorId,
            trabajadorNombre: distribucion.trabajadorNombre || `Trabajador ${trabajadorId}`,
            valor: String(valor),
            descuentoSeguro: "0",
            descuentoOtros: "0",
          });
          const [trabajador] = await tx.select().from(trabajadoresTable)
            .where(eq(trabajadoresTable.id, trabajadorId));
          if (trabajador) {
            await tx.update(trabajadoresTable)
              .set({ totalGanado: String(toNum(trabajador.totalGanado) + valor) })
              .where(eq(trabajadoresTable.id, trabajadorId));
          }
        }

        const [ventaActualizada] = await tx.update(ventasDiariasTable)
          .set({ manoObraId: manoObra.id })
          .where(eq(ventasDiariasTable.id, venta.id))
          .returning();
        if (!ventaActualizada) {
          throw new Error("No se pudo vincular la mano de obra con su venta.");
        }
        await tx.update(manoObraTable)
          .set({ ventaId: venta.id })
          .where(eq(manoObraTable.id, manoObra.id));
        ventasFinales.push(ventaActualizada);
      }
      if (!req.header("x-sync-apply")) {
        await tx.insert(eventosSincronizacionTable).values({
          operationId,
          entidad: "venta",
          entidadId: operationId,
          tipo: "crear_lote_pago_antiguo",
          metodo: "POST",
          endpoint: "/ventas/lote-pago-antiguo",
          payload: req.body,
          referenciasRespuesta: insertadas.map((venta, index) => ({
            campo: `${index}.id`,
            entidad: "venta",
            valorLocal: String(venta.id),
          })),
          origen: "local",
        });
      }
      await tx.insert(operacionesSincronizadasTable).values({ operationId, tipo: "venta_lote_pago_antiguo", recursoId: insertadas[0].id }).onConflictDoNothing();
      return ventasFinales;
    });
    res.status(201).json(await Promise.all(creadas.map(mapVenta)));
  } catch (error) { res.status(400).json({ error: error instanceof Error ? error.message : String(error) }); }
});

router.post("/manoobra", async (req, res) => {
  if (!validarBody(crearManoObraRequest, req.body, res)) return;
  const operationId = req.header("x-operation-id") ?? crypto.randomUUID();

  if (operationId) {
    const [ya] = await db.select().from(operacionesSincronizadasTable).where(eq(operacionesSincronizadasTable.operationId, operationId));
    if (ya) { res.status(200).json({ ok: true, yaProcesado: true, recursoId: ya.recursoId }); return; }
  }

  const { fecha, referencia, valorTotal, distribuciones, productoNombre, productoMarca, descripcion, formaPago } = req.body;

  try {
    const resultado = await db.transaction(async (tx) => {
      const [mo] = await tx.insert(manoObraTable).values({
        fecha, descripcion: referencia, valorTotal: String(parseFloat(valorTotal)),
      }).returning();

      for (const dist of distribuciones || []) {
        await tx.insert(distribucionesTable).values({
          manoObraId: mo.id,
          trabajadorId: dist.trabajadorId,
          trabajadorNombre: dist.trabajadorNombre || `Trabajador ${dist.trabajadorId}`,
          valor: String(parseFloat(dist.valor)),
          descuentoSeguro: "0",
          descuentoOtros: "0",
        });

        const [trab] = await tx.select().from(trabajadoresTable).where(eq(trabajadoresTable.id, dist.trabajadorId));
        if (trab) {
          await tx.update(trabajadoresTable)
            .set({ totalGanado: String(toNum(trab.totalGanado) + parseFloat(dist.valor || 0)) })
            .where(eq(trabajadoresTable.id, dist.trabajadorId));
        }
      }

      const [venta] = await tx.insert(ventasDiariasTable).values({
        fecha, referencia, tipoLinea: "manoobra",
        productoNombre: productoNombre || "Mano de Obra",
        productoMarca: productoMarca || null,
        cantidad: "1", precioCompraUnidad: "0",
        precioVentaUnidad: String(parseFloat(valorTotal)), precioVentaTotal: String(parseFloat(valorTotal)),
        beneficio: String(parseFloat(valorTotal)),
        descripcion: descripcion || null,
        formaPago: formaPago || null,
      }).returning();
      await tx.update(manoObraTable).set({ ventaId: venta.id }).where(eq(manoObraTable.id, mo.id));

      if (!req.header("x-sync-apply")) {
        await tx.insert(eventosSincronizacionTable).values({
          operationId,
          entidad: "venta",
          entidadId: String(venta.id),
          tipo: "crear_manoobra",
          metodo: "POST",
          endpoint: "/ventas/manoobra",
          payload: req.body,
          referenciasRespuesta: [{
            campo: "_syncManoObraId",
            entidad: "mano_obra",
            valorLocal: String(mo.id),
          }],
          origen: "local",
        });
      }
      await tx.insert(operacionesSincronizadasTable).values({ operationId, tipo: "manoobra_venta", recursoId: venta.id }).onConflictDoNothing();

      return { venta, manoObraId: mo.id };
    });

    res.status(201).json({
      ...resultado.venta,
      _syncManoObraId: resultado.manoObraId,
    });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

// ─── PUT /reordenar — guarda el nuevo orden después de arrastrar filas ──
// Debe declararse antes de PUT /:id para que "reordenar" no se interprete como un ID.
router.put("/reordenar", async (req, res) => {
  if (!validarBody(reordenarVentasRequest, req.body, res)) return;
  const operationId = req.header("x-operation-id") ?? crypto.randomUUID();
  const [ya] = await db.select().from(operacionesSincronizadasTable).where(eq(operacionesSincronizadasTable.operationId, operationId));
  if (ya) { res.status(200).json({ ok: true, yaProcesado: true, recursoId: ya.recursoId }); return; }
  const { ids, fecha } = req.body as { ids: number[]; fecha?: string };
  if (!Array.isArray(ids) || !ids.length || ids.some((id) => !Number.isInteger(id) || id <= 0)) {
    res.status(400).json({ error: "ids requerido" });
    return;
  }
  if (fecha !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
    res.status(400).json({ error: "fecha inválida" });
    return;
  }

  const resultado = await db.transaction(async (tx) => {
    const claveOperacion = `ventas-reordenar-operacion:${operationId}`;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${claveOperacion}))`);

    const [operacionProcesada] = await tx
      .select()
      .from(operacionesSincronizadasTable)
      .where(eq(operacionesSincronizadasTable.operationId, operationId));
    if (operacionProcesada) {
      return {
        yaProcesado: true as const,
        recursoId: operacionProcesada.recursoId,
      };
    }

    if (fecha) {
      await tx.execute(sql`
        SELECT pg_advisory_xact_lock_shared(hashtext(${claveBloqueoGlobalOrdenVentas()}))
      `);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${claveBloqueoOrdenVentas(fecha)}))`);
    } else {
      // Without a date, exclude all date-scoped writers before touching any rows.
      await tx.execute(sql`
        SELECT pg_advisory_xact_lock(hashtext(${claveBloqueoGlobalOrdenVentas()}))
      `);
    }

    const posiciones = ids.map((_, i) => i + 1);
    const idsArray = sql`ARRAY[${sql.join(ids.map((id) => sql`${id}`), sql`, `)}]::int[]`;
    const posicionesArray = sql`ARRAY[${sql.join(posiciones.map((posicion) => sql`${posicion}`), sql`, `)}]::int[]`;
    const filtroFecha = fecha ? sql`AND v.fecha = ${fecha}::date` : sql``;
    await tx.execute(sql`
      UPDATE ventas_diarias AS v SET orden = u.orden
       FROM UNNEST(${idsArray}, ${posicionesArray}) AS u(id, orden)
        WHERE v.id = u.id
        ${filtroFecha}
    `);
    if (!req.header("x-sync-apply")) {
      await tx.insert(eventosSincronizacionTable).values({
        operationId,
        entidad: "ventas_orden",
        entidadId: operationId,
        tipo: "reordenar",
        metodo: "PUT",
        endpoint: "/ventas/reordenar",
        payload: req.body,
        origen: "local",
      });
    }
    await tx.insert(operacionesSincronizadasTable)
      .values({ operationId, tipo: "ventas_orden", recursoId: null })
      .onConflictDoNothing();
    return { yaProcesado: false as const, recursoId: null };
  });
  if (resultado.yaProcesado) {
    res.json({
      ok: true,
      yaProcesado: true,
      recursoId: resultado.recursoId,
    });
    return;
  }
  res.json({ ok: true });
});

router.put("/:id", async (req, res) => {
  if (!validarBody(actualizarVentaRequest, req.body, res)) return;
  const operationId = req.header("x-operation-id") ?? crypto.randomUUID();
  const id = parseInt(req.params.id);
  const [ya] = await db.select().from(operacionesSincronizadasTable).where(eq(operacionesSincronizadasTable.operationId, operationId));
  if (ya) { res.status(200).json({ ok: true, yaProcesado: true, recursoId: ya.recursoId }); return; }
  const {
    fecha, referencia, tipoLinea, productoId,
    productoNombre, productoCodigo, productoMarca,
    cantidad, precioCompraUnidad, precioVentaUnidad,
    precioVentaTotal, beneficio, descripcion, formaPago, origen, afectaInventario
  } = req.body;
  const tipoLineaActualizada = esLineaManoObra(productoNombre, productoId) && (!tipoLinea || tipoLinea === "venta")
    ? "manoobra"
    : tipoLinea || "venta";

  // Leer fila actual antes de modificar — necesario para el delta de stock y preservar descripción
  const [existing] = await db.select().from(ventasDiariasTable).where(eq(ventasDiariasTable.id, id));
  if (!existing) {
    res.status(404).json({ error: "Venta no encontrada" });
    return;
  }
  const origenActualizado = existing.origen === "pago_credito_antiguo"
    ? existing.origen
    : origen || existing.origen;
  const nuevaAfectaInventario = debeAjustarInventarioVenta({
    origen: origenActualizado,
    afectaInventario: afectaInventario !== undefined
      ? Boolean(afectaInventario)
      : existing.afectaInventario,
  });

  const setData: Partial<typeof ventasDiariasTable.$inferInsert> = {
    fecha,
    referencia,
    tipoLinea: tipoLineaActualizada,
    productoId: productoId || null,
    productoNombre: productoNombre || null,
    productoCodigo: productoCodigo || null,
    productoMarca: productoMarca || null,
    cantidad: String(parseFloat(cantidad)),
    precioCompraUnidad: String(parseFloat(precioCompraUnidad || 0)),
    precioVentaUnidad: String(parseFloat(precioVentaUnidad)),
    precioVentaTotal: String(parseFloat(precioVentaTotal)),
    beneficio: String(parseFloat(beneficio || 0)),
    formaPago: formaPago || null,
    origen: origenActualizado,
    afectaInventario: nuevaAfectaInventario,
  };
  // Solo sobreescribir descripción si viene explícitamente en el payload;
  // si el frontend no la envía (undefined), se preserva la existente.
  if (descripcion !== undefined) setData.descripcion = descripcion || null;

  try {
    const venta = await db.transaction(async (tx) => {
      const [actualizada] = await tx
        .update(ventasDiariasTable)
        .set(setData)
        .where(eq(ventasDiariasTable.id, id))
        .returning();

      if (existing.tipoLinea === "manoobra") {
        const manoObraId = existing.manoObraId ?? (await tx.select({ id: manoObraTable.id }).from(manoObraTable)
          .where(and(eq(manoObraTable.fecha, existing.fecha), eq(manoObraTable.descripcion, existing.referencia))))[0]?.id;
        if (manoObraId) {
          const anteriores = await tx.select().from(distribucionesTable).where(eq(distribucionesTable.manoObraId, manoObraId));
          for (const dist of anteriores) {
            const [trabajador] = await tx.select().from(trabajadoresTable).where(eq(trabajadoresTable.id, dist.trabajadorId));
            if (trabajador) await tx.update(trabajadoresTable).set({ totalGanado: String(toNum(trabajador.totalGanado) - toNum(dist.valor)) }).where(eq(trabajadoresTable.id, dist.trabajadorId));
          }
          await tx.delete(distribucionesTable).where(eq(distribucionesTable.manoObraId, manoObraId));
          const distribuciones = Array.isArray((req.body as any).distribuciones) ? (req.body as any).distribuciones : [];
          for (const dist of distribuciones) {
            await tx.insert(distribucionesTable).values({ manoObraId, trabajadorId: Number(dist.trabajadorId), trabajadorNombre: String(dist.trabajadorNombre || `Trabajador ${dist.trabajadorId}`), valor: String(parseFloat(dist.valor)), descuentoSeguro: "0", descuentoOtros: "0" });
            const [trabajador] = await tx.select().from(trabajadoresTable).where(eq(trabajadoresTable.id, Number(dist.trabajadorId)));
            if (trabajador) await tx.update(trabajadoresTable).set({ totalGanado: String(toNum(trabajador.totalGanado) + parseFloat(dist.valor)) }).where(eq(trabajadoresTable.id, Number(dist.trabajadorId)));
          }
          await tx.update(manoObraTable).set({ fecha, descripcion: referencia, valorTotal: String(parseFloat(precioVentaTotal)) }).where(eq(manoObraTable.id, manoObraId));
          await tx.update(ventasDiariasTable).set({ manoObraId }).where(eq(ventasDiariasTable.id, id));
        }
      }

      const oldEsVenta = existing.tipoLinea === "venta" || !existing.tipoLinea;
      const newEsVenta = tipoLineaActualizada === "venta";
      const oldProdId = existing.productoId;
      const newProdId = productoId ? parseInt(String(productoId)) : null;
      const esFilaManual = !existing.creditoAbonoId;

      if (esFilaManual && oldEsVenta && debeAjustarInventarioVenta(existing) && oldProdId) {
        await ajustarStockVenta(tx, oldProdId, -toNum(existing.cantidad));
      }
      if (esFilaManual && newEsVenta && newProdId && nuevaAfectaInventario) {
        await ajustarStockVenta(tx, newProdId, parseFloat(String(cantidad)));
      }

      if (!req.header("x-sync-apply")) await tx.insert(eventosSincronizacionTable).values({ operationId, entidad: "venta", entidadId: String(id), tipo: "actualizar", metodo: "PUT", endpoint: `/ventas/${id}`, payload: req.body, origen: "local" });
      await tx.insert(operacionesSincronizadasTable).values({ operationId, tipo: "venta", recursoId: id }).onConflictDoNothing();
      return actualizada;
    });
    res.json(await mapVenta(venta));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.delete("/:id", async (req, res) => {
  const operationId = req.header("x-operation-id") ?? crypto.randomUUID();
  const id = parseInt(req.params.id);
  const [ya] = await db.select().from(operacionesSincronizadasTable).where(eq(operacionesSincronizadasTable.operationId, operationId));
  if (ya) { res.status(200).json({ ok: true, yaProcesado: true, recursoId: ya.recursoId }); return; }

  try {
    await db.transaction(async (tx) => {
      const [venta] = await tx.select().from(ventasDiariasTable).where(eq(ventasDiariasTable.id, id));
      if (venta && (venta.tipoLinea === "venta" || !venta.tipoLinea) && venta.productoId && !venta.creditoAbonoId && venta.afectaInventario === true && debeAjustarInventarioVenta(venta)) {
        await ajustarStockVenta(tx, venta.productoId, -toNum(venta.cantidad));
      }
      if (venta?.manoObraId) {
        const distribuciones = await tx.select().from(distribucionesTable)
          .where(eq(distribucionesTable.manoObraId, venta.manoObraId));
        for (const distribucion of distribuciones) {
          const [trabajador] = await tx.select().from(trabajadoresTable)
            .where(eq(trabajadoresTable.id, distribucion.trabajadorId));
          if (trabajador) {
            await tx.update(trabajadoresTable)
              .set({ totalGanado: String(toNum(trabajador.totalGanado) - toNum(distribucion.valor)) })
              .where(eq(trabajadoresTable.id, distribucion.trabajadorId));
          }
        }
        await tx.delete(distribucionesTable)
          .where(eq(distribucionesTable.manoObraId, venta.manoObraId));
        await tx.delete(manoObraTable)
          .where(eq(manoObraTable.id, venta.manoObraId));
      }

      await tx.delete(ventasDiariasTable).where(eq(ventasDiariasTable.id, id));
      if (!req.header("x-sync-apply")) await tx.insert(eventosSincronizacionTable).values({ operationId, entidad: "venta", entidadId: String(id), tipo: "eliminar", metodo: "DELETE", endpoint: `/ventas/${id}`, payload: {}, origen: "local" });
      await tx.insert(operacionesSincronizadasTable).values({ operationId, tipo: "venta", recursoId: id }).onConflictDoNothing();
    });
    res.json({ mensaje: "Venta eliminada" });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.post("/:id/trasladar", async (req, res) => {
  if (!validarBody(trasladarInventarioRequest, req.body, res)) return;
  const operationId = req.header("x-operation-id") ?? crypto.randomUUID();
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) { res.status(400).json({ error: "ID de producto no válido" }); return; }
  const { cantidad, direccion } = req.body as {
    cantidad: number;
    direccion: "bodega-local" | "local-bodega";
  };
  const cant = parseFloat(String(cantidad));
  if (!cant || cant <= 0) { res.status(400).json({ error: "Cantidad inválida" }); return; }
  try {
    const resultado = await db.transaction(async (tx) => {
      const [reservada] = await tx.insert(operacionesSincronizadasTable)
        .values({ operationId, tipo: "producto", recursoId: id })
        .onConflictDoNothing()
        .returning();
      if (!reservada) return null;

      const producto = await bloquearProducto(tx, id);
      if (!producto) throw new Error("Producto no encontrado");
      const antes = leerExistencias(producto);
      validarExistenciasNoNegativas(antes);
      const origen = direccion === "local-bodega" ? "local" : "bodega";
      const destino = origen === "local" ? "bodega" : "local";
      const stockOrigen = origen === "local" ? antes.local : antes.bodega;
      if (stockOrigen < cant) {
        throw new Error(`Solo hay ${stockOrigen} en ${origen}.`);
      }

      const local = antes.local + (destino === "local" ? cant : -cant);
      const bodega = antes.bodega + (destino === "bodega" ? cant : -cant);
      const actualizado = await guardarExistencias(tx, id, local, bodega);
      if (!actualizado) throw new Error("No se pudo actualizar el producto");

      let localAhora = antes.local;
      let bodegaAhora = antes.bodega;
      for (const [ubicacion, movimientoDireccion] of [
        [origen, "restar"],
        [destino, "sumar"],
      ] as const) {
        const localSiguiente = ubicacion === "local"
          ? localAhora + (movimientoDireccion === "sumar" ? cant : -cant)
          : localAhora;
        const bodegaSiguiente = ubicacion === "bodega"
          ? bodegaAhora + (movimientoDireccion === "sumar" ? cant : -cant)
          : bodegaAhora;
        await tx.insert(movimientosInventarioTable).values({
          operationId,
          productoId: id,
          productoNombre: producto.nombre,
          productoCodigo: producto.codigo,
          tipo: "ajuste",
          motivo: "traslado",
          ubicacion,
          direccion: movimientoDireccion,
          cantidad: String(cant),
          stockLocalAntes: String(localAhora),
          stockLocalDespues: String(localSiguiente),
          stockBodegaAntes: String(bodegaAhora),
          stockBodegaDespues: String(bodegaSiguiente),
          stockActualAntes: String(localAhora + bodegaAhora),
          stockActualDespues: String(localSiguiente + bodegaSiguiente),
          observacion: `Traslado de ${origen} a ${destino}`,
        });
        localAhora = localSiguiente;
        bodegaAhora = bodegaSiguiente;
      }

      if (!req.header("x-sync-apply")) {
        await tx.insert(eventosSincronizacionTable).values({
          operationId,
          entidad: "producto",
          entidadId: String(id),
          tipo: "trasladar_stock",
          metodo: "POST",
          endpoint: `/ventas/${id}/trasladar`,
          payload: req.body,
          origen: "local",
        });
      }
      return actualizado;
    });
    if (!resultado) {
      res.json({ ok: true, yaProcesado: true, recursoId: id });
      return;
    }
    res.json(resultado);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

export default router;
