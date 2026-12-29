import { Router, type IRouter } from "express";
import { db } from "@workspace/db";
import {
  abonosCreditosTable,
  creditoLineasTable,
  creditosTable,
  clientesTable,
  distribucionesTable,
  manoObraTable,
  productosTable,
  trabajadoresTable,
  ventasDiariasTable,
  eventosSincronizacionTable,
  operacionesSincronizadasTable,
} from "@workspace/db/schema";
import { and, asc, desc, eq, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import { fechaHoyColombia } from "../lib/fecha";
import { esLineaManoObra } from "../lib/conceptos-mano-obra";
import {
  lineasCreditoSinCambios,
  validarLineasPagadas,
} from "../lib/credito-lineas-edicion";
import { distribucionTrabajadoresSinCambios } from "../lib/mano-obra-distribucion";
import {
  claveBloqueoGlobalOrdenVentas,
  claveBloqueoOrdenVentas,
  compararVentasPorOrden,
  reconciliarVentasEnOrden,
} from "../lib/orden-ventas-diarias";
import {
  bloquearProducto,
  guardarExistencias,
  leerExistencias,
  validarExistenciasNoNegativas,
} from "../lib/inventario-stock";

const router: IRouter = Router();

function toNum(v: unknown): number {
  return typeof v === "string" ? parseFloat(v) : Number(v);
}

function exceedsCurrencyAmount(value: number, maximum: number): boolean {
  return Math.round(value * 100) > Math.round(maximum * 100);
}

/** Abrevia el nombre del cliente: "OTONIEL GARCIA LOPEZ" → "OTONIEL G. L." */
function abreviarNombre(nombre: string): string {
  const partes = nombre.trim().split(/\s+/);
  if (partes.length <= 1) return nombre.toUpperCase();
  return partes
    .map((p, i) => (i === 0 ? p : p.charAt(0) + "."))
    .join(" ")
    .toUpperCase();
}

type CreditoManoObraInput = {
  id?: number;
  tipoServicio?: string;
  valor: number;
  trabajadores?: { id: number; nombre: string; valor?: number }[];
};

type CreditoServicioInput = {
  id?: number;
  tipo: string;
  valor: number;
  trabajadores?: { id: number; nombre: string; valor?: number }[];
};

function contarItemsNosDebe(
  lineas: CreditoLineaInput[],
  manoObra?: CreditoManoObraInput | null,
  servicios?: CreditoServicioInput[],
): number {
  const nombresLineas = new Set<string>();
  let cantidad = 0;
  let ivaAutomaticoContado = false;
  for (const linea of lineas) {
    const nombre = linea.productoNombre?.trim().toLocaleLowerCase("es");
    if (!nombre) continue;
    if (nombre === "iva (19%)" && !ivaAutomaticoContado) {
      ivaAutomaticoContado = true;
      continue;
    }
    cantidad += 1;
    nombresLineas.add(nombre);
  }

  const nombresServicios = [
    ...(manoObra && Number(manoObra.valor) > 0
      ? [manoObra.tipoServicio?.trim() || "Mano de Obra"]
      : []),
    ...(servicios ?? [])
      .filter((servicio) => Number(servicio.valor) > 0)
      .map((servicio) => servicio.tipo.trim()),
  ].map((nombre) => nombre.toLocaleLowerCase("es"));
  return cantidad + new Set(
    nombresServicios.filter((nombre) => nombre && !nombresLineas.has(nombre)),
  ).size;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

class SaldoCreditoCambiadoError extends Error {}
class PagosCreditoInconsistentesError extends Error {}
class AbonoNoEncontradoError extends Error {}
const FECHA_INICIO_DESCUENTO_INVENTARIO_CREDITOS = "2026-09-05";

function esFechaHistoricaCredito(fechaFactura: string | null | undefined): boolean {
  return Boolean(
    fechaFactura
      && /^\d{4}-\d{2}-\d{2}$/.test(fechaFactura)
      && fechaFactura < FECHA_INICIO_DESCUENTO_INVENTARIO_CREDITOS,
  );
}

function debeDescontarInventarioCredito(fechaFactura: string | null | undefined): boolean {
  return Boolean(
    fechaFactura
      && /^\d{4}-\d{2}-\d{2}$/.test(fechaFactura)
      && fechaFactura >= FECHA_INICIO_DESCUENTO_INVENTARIO_CREDITOS,
  );
}

async function resolverClienteId(
  tx: Tx,
  nombreCliente: string,
  telefonoCliente?: string | null,
): Promise<number | null> {
  const nombreNormalizado = nombreCliente.trim().toLocaleLowerCase("es");
  const candidatos = await tx
    .select({
      id: clientesTable.id,
      telefono: clientesTable.telefono,
      telefono2: clientesTable.telefono2,
    })
    .from(clientesTable)
    .where(sql`lower(trim(${clientesTable.nombre})) = ${nombreNormalizado}`);

  const telefonoNormalizado = (telefonoCliente ?? "").replace(/\D/g, "");
  if (telefonoNormalizado) {
    const coincidenciasTelefono = candidatos.filter((cliente) =>
      [cliente.telefono, cliente.telefono2].some(
        (telefono) => (telefono ?? "").replace(/\D/g, "") === telefonoNormalizado,
      ),
    );
    if (coincidenciasTelefono.length === 1) return coincidenciasTelefono[0].id;
  }

  return candidatos.length === 1 ? candidatos[0].id : null;
}

/**
 * Ajusta el stock de un producto dentro de una transacción.
 * delta > 0: descuenta (productos que salen); delta < 0: restaura (productos que regresan).
 */
async function ajustarStock(tx: Tx, productoId: number, delta: number) {
  if (delta === 0) return;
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
    const cantidadLocal = Math.min(local, delta);
    local -= cantidadLocal;
    bodega -= delta - cantidadLocal;
  } else {
    local += -delta;
  }
  await guardarExistencias(tx, productoId, local, bodega);
}

async function descontarStockCredito(tx: Tx, productoId: number, cantidad: number) {
  const producto = await bloquearProducto(tx, productoId);
  if (!producto) throw new Error("Producto no encontrado");
  const existencias = leerExistencias(producto);
  validarExistenciasNoNegativas(existencias);
  if (existencias.local + existencias.bodega + 0.0001 < cantidad) throw new Error(`No hay existencias suficientes para ${producto.nombre}`);
  const cantidadLocal = Math.min(existencias.local, cantidad);
  const cantidadBodega = cantidad - cantidadLocal;
  await guardarExistencias(
    tx,
    productoId,
    existencias.local - cantidadLocal,
    existencias.bodega - cantidadBodega,
  );
  return { cantidadLocal, cantidadBodega };
}

async function restaurarStockCredito(tx: Tx, productoId: number, cantidadLocal: number, cantidadBodega: number) {
  if (cantidadLocal === 0 && cantidadBodega === 0) return;
  const producto = await bloquearProducto(tx, productoId);
  if (!producto) throw new Error("Producto no encontrado");
  const existencias = leerExistencias(producto);
  validarExistenciasNoNegativas(existencias);
  await guardarExistencias(
    tx,
    productoId,
    existencias.local + cantidadLocal,
    existencias.bodega + cantidadBodega,
  );
}

async function restaurarStockLineaCredito(
  tx: Tx,
  linea: typeof creditoLineasTable.$inferSelect,
  fechaFactura: string | null | undefined,
) {
  if (!linea.productoId) return;
  const local = toNum(linea.cantidadLocalDescontada);
  const bodega = toNum(linea.cantidadBodegaDescontada);
  if (local || bodega) {
    await restaurarStockCredito(tx, linea.productoId, local, bodega);
  } else if (debeDescontarInventarioCredito(fechaFactura)) {
    await ajustarStock(tx, linea.productoId, -toNum(linea.cantidad));
  }
}

async function ajustarTotalGanado(tx: Tx, trabajadorId: number, delta: number) {
  const [trab] = await tx.select().from(trabajadoresTable).where(eq(trabajadoresTable.id, trabajadorId));
  if (trab) {
    await tx
      .update(trabajadoresTable)
      .set({ totalGanado: String(toNum(trab.totalGanado) + delta) })
      .where(eq(trabajadoresTable.id, trabajadorId));
  }
}

/**
 * Sincroniza (crea/actualiza/elimina) el registro de mano de obra vinculado a un crédito,
 * ajustando el totalGanado de los trabajadores de forma atómica.
 */
async function syncManoObraCredito(
  tx: Tx,
  credito: typeof creditosTable.$inferSelect,
  input: CreditoManoObraInput | null | undefined,
): Promise<number | null> {
  const filtroExistente = input?.id !== undefined
    ? and(eq(manoObraTable.id, input.id), eq(manoObraTable.creditoId, credito.id))
    : and(
        eq(manoObraTable.creditoId, credito.id),
        input?.tipoServicio
          ? eq(manoObraTable.tipoServicio, input.tipoServicio)
          : isNull(manoObraTable.tipoServicio),
      );
  const [existing] = await tx.select().from(manoObraTable).where(filtroExistente);

  // Revertir distribuciones existentes (resta totalGanado y borra las filas)
  const revertir = async (moId: number) => {
    const dists = await tx.select().from(distribucionesTable).where(eq(distribucionesTable.manoObraId, moId));
    for (const d of dists) {
      await ajustarTotalGanado(tx, d.trabajadorId, -toNum(d.valor));
    }
    await tx.delete(distribucionesTable).where(eq(distribucionesTable.manoObraId, moId));
    return dists;
  };

  const valor = input ? toNum(input.valor) : 0;

  if (!input || !Number.isFinite(valor) || valor <= 0) {
    // Eliminar mano de obra existente
    if (existing) {
      await revertir(existing.id);
      await tx.delete(manoObraTable).where(eq(manoObraTable.id, existing.id));
    }
    return null;
  }

  const conceptoCredito = `${credito.tipo === "nosdebe" ? "Nos Debe" : credito.concepto || "Crédito"} — ${credito.nombreCliente}`;
  const descripcion = input.tipoServicio
    ? `${input.tipoServicio} — ${conceptoCredito}`
    : conceptoCredito;
  const distribucionCabeceraSinCambios = Boolean(
    existing
    && existing.fecha === credito.fechaFactura
    && Math.round(toNum(existing.valorTotal) * 100) === Math.round(valor * 100)
    && existing.tipoServicio === (input.tipoServicio ?? existing.tipoServicio)
    && existing.descripcion === descripcion,
  );
  if (existing && distribucionCabeceraSinCambios && !input.trabajadores?.length) {
    return existing.id;
  }

  // Construir nuevas distribuciones
  let nuevas: { trabajadorId: number; trabajadorNombre: string; valor: number }[] = [];
  if (input.trabajadores && input.trabajadores.length > 0) {
    const ids = [...new Set(input.trabajadores.map((t) => Number(t.id)))];
    const registros = await tx.select().from(trabajadoresTable).where(inArray(trabajadoresTable.id, ids));
    if (registros.length !== ids.length) {
      throw new Error("Uno o más trabajadores seleccionados no existen");
    }

    // Si el frontend ya envió valores personalizados por trabajador, se usan tal cual.
    const tieneValoresPersonalizados = input.trabajadores.every((t) => typeof t.valor === "number");

    if (tieneValoresPersonalizados) {
      const sumaPersonalizada = input.trabajadores.reduce((s, t) => s + Math.round(t.valor || 0), 0);
      if (sumaPersonalizada > Math.round(valor)) {
        throw new Error("La suma de los valores asignados a los trabajadores supera el valor total de la mano de obra");
      }
      nuevas = input.trabajadores.map((t) => {
        const registro = registros.find((r) => r.id === Number(t.id))!;
        return { trabajadorId: registro.id, trabajadorNombre: registro.nombre, valor: Math.round(t.valor || 0) };
      });
    } else {
      // Reparto automático en partes iguales (comportamiento anterior, sigue disponible)
      const n = registros.length;
      const base = Math.floor(valor / n);
      const resto = valor - base * n;
      nuevas = registros.map((t, i) => ({
        trabajadorId: t.id,
        trabajadorNombre: t.nombre,
        valor: i === n - 1 ? base + resto : base,
      }));
    }
    if (existing && distribucionCabeceraSinCambios) {
      const distribucionesExistentes = await tx
        .select({
          trabajadorId: distribucionesTable.trabajadorId,
          trabajadorNombre: distribucionesTable.trabajadorNombre,
          valor: distribucionesTable.valor,
        })
        .from(distribucionesTable)
        .where(eq(distribucionesTable.manoObraId, existing.id));
      if (distribucionTrabajadoresSinCambios(distribucionesExistentes, nuevas)) {
        return existing.id;
      }
    }
    if (existing) await revertir(existing.id);
  } else if (existing) {
    // Sin trabajadores explícitos → reescalar las distribuciones existentes al nuevo valor
    const prev = await revertir(existing.id);
    const prevTotal = prev.reduce((s, d) => s + toNum(d.valor), 0);
    if (prevTotal > 0) {
      let asignado = 0;
      nuevas = prev.map((d, i) => {
        const v = i === prev.length - 1 ? valor - asignado : Math.floor((toNum(d.valor) / prevTotal) * valor);
        asignado += v;
        return { trabajadorId: d.trabajadorId, trabajadorNombre: d.trabajadorNombre, valor: v };
      });
    }
  } else {
    // Nueva mano de obra sin trabajadores → no se puede distribuir
    throw new Error("Selecciona los trabajadores para la mano de obra");
  }

  let moId: number;
  if (existing) {
    await tx
      .update(manoObraTable)
      .set({
        fecha: credito.fechaFactura,
        descripcion,
        valorTotal: String(valor),
        tipoServicio: input.tipoServicio ?? existing.tipoServicio,
      })
      .where(eq(manoObraTable.id, existing.id));
    moId = existing.id;
  } else {
    const [mo] = await tx
      .insert(manoObraTable)
      .values({
        fecha: credito.fechaFactura,
        descripcion,
        valorTotal: String(valor),
        creditoId: credito.id,
        tipoServicio: input.tipoServicio ?? null,
      })
      .returning();
    moId = mo.id;
  }

  for (const d of nuevas) {
    await tx.insert(distribucionesTable).values({
      manoObraId: moId,
      trabajadorId: d.trabajadorId,
      trabajadorNombre: d.trabajadorNombre,
      valor: String(d.valor),
      descuentoSeguro: "0",
      descuentoOtros: "0",
    });
    await ajustarTotalGanado(tx, d.trabajadorId, d.valor);
  }
  return moId;
}

async function syncServiciosCredito(
  tx: Tx,
  credito: typeof creditosTable.$inferSelect,
  servicios: CreditoServicioInput[],
): Promise<number[]> {
  const existentes = await tx
    .select()
    .from(manoObraTable)
    .where(eq(manoObraTable.creditoId, credito.id));
  const tipos = servicios.map((servicio) => servicio.tipo.trim());
  if (tipos.some((tipo) => !tipo) || new Set(tipos).size !== tipos.length) {
    throw new Error("Cada servicio del crédito debe tener un tipo único");
  }
  if (servicios.some((servicio) =>
    toNum(servicio.valor) > 0 && (!servicio.trabajadores || servicio.trabajadores.length === 0),
  )) {
    throw new Error("Selecciona los trabajadores de cada servicio del crédito");
  }

  const pendientes = new Map(existentes.map((servicio) => [servicio.id, servicio]));
  const ids: number[] = [];
  for (const servicio of servicios) {
    const existente = servicio.id !== undefined
      ? pendientes.get(servicio.id)
      : [...pendientes.values()].find(
          (actual) => (actual.tipoServicio ?? "Mano de Obra") === servicio.tipo,
        );
    if (servicio.id !== undefined && !existente) {
      throw new Error("El servicio seleccionado no pertenece a este crédito");
    }
    if (existente) pendientes.delete(existente.id);
    const id = await syncManoObraCredito(tx, credito, {
      ...(existente ? { id: existente.id } : {}),
      tipoServicio: servicio.tipo,
      valor: servicio.valor,
      trabajadores: servicio.trabajadores,
    });
    if (id !== null) ids.push(id);
  }

  for (const servicio of pendientes.values()) {
    await syncManoObraCredito(tx, credito, {
      id: servicio.id,
      tipoServicio: servicio.tipoServicio ?? "Mano de Obra",
      valor: 0,
    });
  }
  return ids;
}

type CreditoLineaInput = {
  id?: number | null;
  productoId?: number | null;
  cantidad: number;
  productoNombre: string;
  productoCodigo?: string | null;
  productoMarca?: string | null;
  precioVenta: number;
  precioCompra?: number;
  valorAbonado?: number;
};

function mapLinea(l: typeof creditoLineasTable.$inferSelect) {
  const valorTotal = toNum(l.cantidad) * toNum(l.precioVenta);
  const valorAbonado = toNum(l.valorAbonado);
  return {
    id: l.id,
    productoId: l.productoId,
    cantidad: toNum(l.cantidad),
    productoNombre: l.productoNombre,
    productoCodigo: l.productoCodigo,
    productoMarca: l.productoMarca,
    precioVenta: toNum(l.precioVenta),
    precioCompra: toNum(l.precioCompra ?? "0"),
    cantidadLocalDescontada: toNum(l.cantidadLocalDescontada),
    cantidadBodegaDescontada: toNum(l.cantidadBodegaDescontada),
    valorAbonado,
    valorRestante: Math.max(0, valorTotal - valorAbonado),
  };
}

function enCentavos(value: unknown): number {
  const amount = toNum(value);
  return Number.isFinite(amount) ? Math.round(amount * 100) : Number.NaN;
}

function esObjeto(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function validarConsistenciaPagos(tx: Tx, creditoId: number) {
  const [credito] = await tx
    .select()
    .from(creditosTable)
    .where(eq(creditosTable.id, creditoId))
    .for("update");
  if (!credito) throw new SaldoCreditoCambiadoError("Crédito no encontrado");

  const lineas = await tx
    .select()
    .from(creditoLineasTable)
    .where(eq(creditoLineasTable.creditoId, creditoId))
    .orderBy(asc(creditoLineasTable.id))
    .for("update");
  const abonos = await tx
    .select()
    .from(abonosCreditosTable)
    .where(eq(abonosCreditosTable.creditoId, creditoId))
    .orderBy(asc(abonosCreditosTable.id))
    .for("update");

  const valorCabecera = enCentavos(credito.valorAbonado);
  const valorLineas = lineas.reduce(
    (total, linea) => total + enCentavos(linea.valorAbonado),
    0,
  );
  const valorHistorial = abonos.reduce(
    (total, abono) => total + enCentavos(abono.valorTotal),
    0,
  );
  const saldoInicialSinHistorial = valorCabecera - valorHistorial;
  const permiteSaldoInicialSinHistorial = esFechaHistoricaCredito(credito.fechaFactura);
  if (!Number.isFinite(valorCabecera) || valorCabecera < 0
    || !Number.isFinite(valorHistorial) || valorHistorial < 0
    || valorLineas !== valorCabecera || saldoInicialSinHistorial < 0
    || (saldoInicialSinHistorial > 0 && !permiteSaldoInicialSinHistorial)) {
    throw new PagosCreditoInconsistentesError(
      "Los abonos registrados no coinciden entre cabecera, líneas e historial; requiere revisión antes de editar.",
    );
  }

  const lineasPorId = new Map(lineas.map((linea) => [linea.id, linea]));
  const pagosPorLinea = new Map<number, number>();
  for (const abono of abonos) {
    let detalle: unknown;
    try {
      detalle = abono.lineaDetalle ? JSON.parse(abono.lineaDetalle) : null;
    } catch {
      throw new PagosCreditoInconsistentesError(
        `El historial del abono ${abono.id} no se puede interpretar; requiere revisión.`,
      );
    }

    const asignaciones = Array.isArray(detalle)
      ? detalle
      : esObjeto(detalle)
        ? detalle.lineas
        : undefined;
    if (!Array.isArray(asignaciones)) {
      throw new PagosCreditoInconsistentesError(
        `El historial del abono ${abono.id} no contiene el detalle de sus líneas.`,
      );
    }

    let totalDetalle = 0;
    for (const asignacion of asignaciones) {
      if (!esObjeto(asignacion)) {
        throw new PagosCreditoInconsistentesError(
          `El detalle del abono ${abono.id} contiene una línea inválida.`,
        );
      }
      const lineaId = Number(asignacion.lineaId);
      const valor = enCentavos(asignacion.valor);
      if (!Number.isSafeInteger(lineaId) || !lineasPorId.has(lineaId)
        || !Number.isFinite(valor) || valor <= 0) {
        throw new PagosCreditoInconsistentesError(
          `El detalle del abono ${abono.id} referencia una línea inexistente o un valor inválido.`,
        );
      }
      totalDetalle += valor;
      pagosPorLinea.set(lineaId, (pagosPorLinea.get(lineaId) ?? 0) + valor);
    }
    if (totalDetalle !== enCentavos(abono.valorTotal)) {
      throw new PagosCreditoInconsistentesError(
        `El detalle del abono ${abono.id} no coincide con su valor registrado.`,
      );
    }
  }

  let totalSaldoInicialSinHistorial = 0;
  for (const linea of lineas) {
    const valorAbonadoLinea = enCentavos(linea.valorAbonado);
    const valorTotalLinea = enCentavos(toNum(linea.cantidad) * toNum(linea.precioVenta));
    const valorPagadoEnHistorial = pagosPorLinea.get(linea.id) ?? 0;
    if (!Number.isFinite(valorAbonadoLinea) || valorAbonadoLinea < 0
      || !Number.isFinite(valorTotalLinea) || valorTotalLinea < valorAbonadoLinea
      || valorPagadoEnHistorial > valorAbonadoLinea) {
      throw new PagosCreditoInconsistentesError(
        "Los abonos registrados superan el valor pagado de una línea o el total de la línea.",
      );
    }
    const saldoInicialLinea = valorAbonadoLinea - valorPagadoEnHistorial;
    totalSaldoInicialSinHistorial += saldoInicialLinea;
    if (saldoInicialLinea > 0 && !permiteSaldoInicialSinHistorial) {
      throw new PagosCreditoInconsistentesError(
        "Los abonos iniciales y pagos por línea no coinciden con el historial; requiere revisión antes de editar.",
      );
    }
  }
  if (totalSaldoInicialSinHistorial !== saldoInicialSinHistorial) {
    throw new PagosCreditoInconsistentesError(
      "El saldo inicial sin historial no coincide entre cabecera y líneas.",
    );
  }

  return {
    credito,
    lineas,
    abonos,
    saldoInicialSinHistorial,
  };
}

function validarLineasEditadas(
  lineas: CreditoLineaInput[],
  estado: Awaited<ReturnType<typeof validarConsistenciaPagos>>,
) {
  const error = validarLineasPagadas(lineas, estado.lineas);
  if (!error) return;
  if (error.tipo === "conflicto") {
    throw new PagosCreditoInconsistentesError(error.mensaje);
  }
  throw new Error(error.mensaje);
}

async function mapCreditos(creditos: (typeof creditosTable.$inferSelect)[]) {
  if (creditos.length === 0) return [];

  const creditoIds = creditos.map((credito) => credito.id);
  const [lineas, abonos, manosObra] = await Promise.all([
    db
      .select()
      .from(creditoLineasTable)
      .where(inArray(creditoLineasTable.creditoId, creditoIds))
      .orderBy(asc(creditoLineasTable.id)),
    db
      .select()
      .from(abonosCreditosTable)
      .where(inArray(abonosCreditosTable.creditoId, creditoIds))
      .orderBy(desc(abonosCreditosTable.fecha)),
    db
      .select()
      .from(manoObraTable)
      .where(inArray(manoObraTable.creditoId, creditoIds))
      .orderBy(asc(manoObraTable.id)),
  ]);
  const manoObraIds = manosObra.map((manoObra) => manoObra.id);
  const distribuciones =
    manoObraIds.length > 0
      ? await db
          .select()
          .from(distribucionesTable)
          .where(inArray(distribucionesTable.manoObraId, manoObraIds))
      : [];

  const lineasPorCredito = new Map<number, typeof lineas>();
  for (const linea of lineas) {
    const grupo = lineasPorCredito.get(linea.creditoId) ?? [];
    grupo.push(linea);
    lineasPorCredito.set(linea.creditoId, grupo);
  }

  const abonosPorCredito = new Map<number, typeof abonos>();
  for (const abono of abonos) {
    const grupo = abonosPorCredito.get(abono.creditoId) ?? [];
    grupo.push(abono);
    abonosPorCredito.set(abono.creditoId, grupo);
  }

  const manosObraPorCredito = new Map<number, typeof manosObra>();
  for (const manoObra of manosObra) {
    const grupo = manosObraPorCredito.get(manoObra.creditoId!) ?? [];
    grupo.push(manoObra);
    manosObraPorCredito.set(manoObra.creditoId!, grupo);
  }
  const distribucionesPorManoObra = new Map<number, typeof distribuciones>();
  for (const distribucion of distribuciones) {
    const grupo =
      distribucionesPorManoObra.get(distribucion.manoObraId) ?? [];
    grupo.push(distribucion);
    distribucionesPorManoObra.set(distribucion.manoObraId, grupo);
  }

  return creditos.map((c) => {
    const valorCredito = toNum(c.valorCredito);
    const valorAbonado = toNum(c.valorAbonado);
    const servicios = (manosObraPorCredito.get(c.id) ?? []).map((manoObra) => ({
      id: manoObra.id,
      tipo: manoObra.tipoServicio ?? "Mano de Obra",
      valor: toNum(manoObra.valorTotal),
      trabajadores: (distribucionesPorManoObra.get(manoObra.id) ?? []).map((d) => ({
        id: d.trabajadorId,
        nombre: d.trabajadorNombre,
        valor: toNum(d.valor),
      })),
    }));
    const manoObra = servicios.find((servicio) => servicio.tipo === "Mano de Obra") ?? servicios[0];
    return {
      id: c.id,
      clienteId: c.clienteId ?? null,
      tipo: c.tipo ?? "credito",
      concepto: c.concepto ?? null,
      fechaFactura: c.fechaFactura,
      placaVehiculo: c.placaVehiculo,
      nombreCliente: c.nombreCliente,
      telefonoCliente: c.telefonoCliente,
      descripcion: c.descripcion,
      valorCredito,
      valorAbonado,
      valorRestante: Math.max(0, valorCredito - valorAbonado),
      ordenImpresion: c.ordenImpresion,
      lineas: (lineasPorCredito.get(c.id) ?? []).map(mapLinea),
      manoObra: manoObra
        ? { id: manoObra.id, valor: manoObra.valor, trabajadores: manoObra.trabajadores }
        : null,
      servicios,
      abonos: (abonosPorCredito.get(c.id) ?? []).map((a) => {
        let detalle: { ref?: string; lineas?: unknown } | null = null;
        try {
          detalle = JSON.parse(a.lineaDetalle || "null");
        } catch {
          detalle = null;
        }
        return {
          id: a.id,
          creditoId: a.creditoId,
          fecha: a.fecha,
          valorTotal: toNum(a.valorTotal),
          notas: a.notas ?? detalle?.ref ?? null,
          creadoEn: a.creadoEn,
          lineas: Array.isArray(detalle) ? detalle : (detalle?.lineas ?? []),
        };
      }),
      creadoEn: c.creadoEn,
      actualizadoEn: c.actualizadoEn,
    };
  });
}

async function mapCredito(credito: typeof creditosTable.$inferSelect) {
  const [mapped] = await mapCreditos([credito]);
  return mapped;
}

// GET /creditos?tipo=credito|nosdebe
router.get("/", async (req, res) => {
  const tipo = req.query.tipo as string | undefined;
  const creditos = tipo
    ? await db
        .select()
        .from(creditosTable)
        .where(eq(creditosTable.tipo, tipo))
        .orderBy(desc(creditosTable.fechaFactura), asc(creditosTable.id))
    : await db
        .select()
        .from(creditosTable)
        .orderBy(desc(creditosTable.fechaFactura), asc(creditosTable.id));
  res.json(await mapCreditos(creditos));
});

router.get("/:id", async (req, res) => {
  const idParam = req.params.id;
  if (!/^\d+$/.test(idParam)) {
    res.status(400).json({ error: "ID de crédito no válido" });
    return;
  }
  const id = Number(idParam);
  if (!Number.isSafeInteger(id) || id <= 0) {
    res.status(400).json({ error: "ID de crédito no válido" });
    return;
  }
  if (id > 2_147_483_647) {
    res.status(404).json({ error: "Crédito no encontrado" });
    return;
  }

  const [credito] = await db
    .select()
    .from(creditosTable)
    .where(eq(creditosTable.id, id));
  if (!credito) {
    res.status(404).json({ error: "Crédito no encontrado" });
    return;
  }

  res.json(await mapCredito(credito));
});

router.put("/reordenar", async (req, res) => {
  const operationId = req.header("x-operation-id") ?? crypto.randomUUID();
  const [ya] = await db
    .select()
    .from(operacionesSincronizadasTable)
    .where(eq(operacionesSincronizadasTable.operationId, operationId));
  if (ya) {
    res.status(200).json({ ok: true, yaProcesado: true, recursoId: ya.recursoId });
    return;
  }

  const { ids, fecha } = req.body as { ids: number[]; fecha?: string };
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.some((id) => !Number.isInteger(id) || id <= 0) ||
    new Set(ids).size !== ids.length
  ) {
    res.status(400).json({ error: "ids inválidos" });
    return;
  }
  if (!fecha || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
    res.status(400).json({ error: "fecha inválida" });
    return;
  }

  const creditos = await db
    .select({ id: creditosTable.id, fechaFactura: creditosTable.fechaFactura })
    .from(creditosTable)
    .where(and(inArray(creditosTable.id, ids), eq(creditosTable.tipo, "credito")));
  const idsDelDia = creditos
    .filter((credito) => credito.fechaFactura === fecha)
    .map((credito) => credito.id);
  if (idsDelDia.length !== ids.length) {
    res.status(400).json({ error: "Los créditos no corresponden a la fecha seleccionada" });
    return;
  }

  await db.transaction(async (tx) => {
    for (const [index, id] of ids.entries()) {
      await tx
        .update(creditosTable)
        .set({ ordenImpresion: index + 1 })
        .where(eq(creditosTable.id, id));
    }
  });

  if (!req.header("x-sync-apply")) {
    await db.insert(eventosSincronizacionTable).values({
      operationId,
      entidad: "creditos_orden",
      entidadId: operationId,
      tipo: "reordenar",
      metodo: "PUT",
      endpoint: "/creditos/reordenar",
      payload: req.body,
      origen: "local",
    });
  }
  await db
    .insert(operacionesSincronizadasTable)
    .values({ operationId, tipo: "creditos_orden", recursoId: null })
    .onConflictDoNothing();
  res.json({ ok: true });
});

// POST /creditos
router.post("/", async (req, res) => {
  const operationId = req.header("x-operation-id") ?? crypto.randomUUID();
  if (operationId) {
    const [ya] = await db.select().from(operacionesSincronizadasTable).where(eq(operacionesSincronizadasTable.operationId, operationId));
    if (ya) { res.status(200).json({ ok: true, yaProcesado: true, recursoId: ya.recursoId, _syncNuevoAbonoId: ya.recursoSecundarioId ?? undefined }); return; }
  }
  const {
    tipo,
    concepto,
    fechaFactura,
    placaVehiculo,
    nombreCliente,
    telefonoCliente,
    descripcion,
    valorCredito,
    valorAbonado,
    abonoInicialFecha,
    abonoInicialVentaFecha,
    abonoInicialRef,
    abonoInicialFormaPago,
    lineas = [],
    manoObra,
    servicios,
  } = req.body as {
    tipo?: string;
    concepto?: string;
    fechaFactura: string;
    placaVehiculo?: string;
    nombreCliente: string;
    telefonoCliente?: string;
    descripcion?: string;
    valorCredito: number;
    valorAbonado?: number;
    abonoInicialFecha?: string;
    abonoInicialVentaFecha?: string;
    abonoInicialRef?: string;
    abonoInicialFormaPago?: string;
    lineas: CreditoLineaInput[];
    manoObra?: CreditoManoObraInput | null;
    servicios?: CreditoServicioInput[];
  };

  if (tipo === "nosdebe") {
    if (!Array.isArray(lineas) || contarItemsNosDebe(lineas, manoObra, servicios) > 10) {
      res.status(400).json({
        error: "Cada registro de Nos Debe permite máximo 10 ítems, incluyendo productos y servicios. El IVA automático no cuenta.",
      });
      return;
    }
  }

  const abonoInicial = parseFloat(String(valorAbonado || 0));
  let abonoInicialId: number | undefined;
  const valorCreditoNum = parseFloat(String(valorCredito));
  const totalLineas = (lineas || []).reduce((total, linea) => total + Number(linea.cantidad) * Number(linea.precioVenta), 0);
  const detalleInicial = (lineas || [])
    .filter((linea) => Number(linea.valorAbonado || 0) > 0)
    .map((linea) => ({ linea, valor: parseFloat(String(linea.valorAbonado || 0)) }));
  const sumaInicial = detalleInicial.reduce((suma, item) => suma + item.valor, 0);
  if (!Number.isFinite(valorCreditoNum) || valorCreditoNum < 0 || Math.abs(totalLineas - valorCreditoNum) > 0.01) {
    res.status(400).json({ error: "El total de las líneas debe coincidir con el valor del crédito" });
    return;
  }
  if (!Number.isFinite(abonoInicial) || abonoInicial < 0 || exceedsCurrencyAmount(abonoInicial, valorCreditoNum)) {
    res.status(400).json({ error: "El abono inicial no puede superar el valor del crédito" });
    return;
  }
  const abonoLineaInvalido = (lineas || []).some((linea) => {
    const totalLinea = Number(linea.cantidad) * Number(linea.precioVenta);
    const abonadoLinea = Number(linea.valorAbonado ?? 0);
    return !Number.isFinite(totalLinea) || totalLinea < 0
      || !Number.isFinite(abonadoLinea) || abonadoLinea < 0
      || exceedsCurrencyAmount(abonadoLinea, totalLinea);
  });
  if (abonoLineaInvalido) {
    res.status(400).json({ error: "El abono de una línea no puede superar el valor de esa línea" });
    return;
  }
  if (abonoInicial > 0 && (!abonoInicialFecha || !/^\d{4}-\d{2}-\d{2}$/.test(abonoInicialFecha))) {
    res.status(400).json({ error: "La fecha del abono inicial es obligatoria" });
    return;
  }
  if (abonoInicial > 0 && abonoInicialFecha !== fechaFactura) {
    res.status(400).json({ error: "La fecha del abono inicial debe coincidir con la fecha de la factura" });
    return;
  }
  if (abonoInicial > 0 && abonoInicialVentaFecha && !/^\d{4}-\d{2}-\d{2}$/.test(abonoInicialVentaFecha)) {
    res.status(400).json({ error: "La fecha de Ventas Diarias no es válida" });
    return;
  }
  if (abonoInicial > 0 && abonoInicialVentaFecha && abonoInicialVentaFecha !== fechaFactura) {
    res.status(400).json({ error: "La fecha del abono inicial en Ventas Diarias debe coincidir con la factura" });
    return;
  }
  if (Math.round(sumaInicial * 100) !== Math.round(abonoInicial * 100)) {
    res.status(400).json({ error: "La suma de los productos del abono inicial debe coincidir con su valor" });
    return;
  }

  let credito;
  try {
    credito = await db.transaction(async (tx) => {
    let lineasDelCredito: Array<{ id: number }> = [];
      const ventasGeneradas: Array<{ id: number }> = [];
      const clienteId = await resolverClienteId(tx, nombreCliente, telefonoCliente);
      const [created] = await tx
      .insert(creditosTable)
      .values({
        clienteId,
        tipo: tipo ?? "credito",
        concepto: concepto || null,
        fechaFactura,
        placaVehiculo: placaVehiculo || null,
        nombreCliente,
        telefonoCliente: telefonoCliente || null,
        descripcion: descripcion || null,
        valorCredito: String(parseFloat(String(valorCredito))),
        valorAbonado: String(abonoInicial),
      })
      .returning();

    const servicioIds = servicios !== undefined
      ? await syncServiciosCredito(tx, created, servicios)
      : manoObra !== undefined
        ? [await syncManoObraCredito(tx, created, manoObra)].filter(
            (id): id is number => id !== null,
          )
        : [];
    const manoObraId = servicioIds[0] ?? null;

    if (Array.isArray(lineas) && lineas.length > 0) {
      const lineasCreadas = await tx.insert(creditoLineasTable).values(
        lineas.map((linea) => ({
          creditoId: created.id,
          productoId: linea.productoId || null,
          cantidad: String(parseFloat(String(linea.cantidad))),
          productoNombre: linea.productoNombre,
          productoCodigo: linea.productoCodigo || null,
          productoMarca: linea.productoMarca || null,
          precioVenta: String(parseFloat(String(linea.precioVenta))),
          precioCompra: String(parseFloat(String(linea.precioCompra ?? 0))),
          valorAbonado: String(parseFloat(String(linea.valorAbonado || 0))),
        })),
      ).returning();
      lineasDelCredito = await tx
        .select({ id: creditoLineasTable.id })
        .from(creditoLineasTable)
        .where(eq(creditoLineasTable.creditoId, created.id))
        .orderBy(asc(creditoLineasTable.id));
      // Descontar stock por cada línea con producto vinculado
      for (let indice = 0; indice < lineas.length; indice++) {
        const linea = lineas[indice];
        if (linea.productoId && lineasCreadas[indice]
          && debeDescontarInventarioCredito(fechaFactura)) {
          const distribucion = await descontarStockCredito(tx, linea.productoId, parseFloat(String(linea.cantidad)));
          await tx.update(creditoLineasTable).set({
            cantidadLocalDescontada: String(distribucion.cantidadLocal),
            cantidadBodegaDescontada: String(distribucion.cantidadBodega),
          }).where(eq(creditoLineasTable.id, lineasCreadas[indice].id));
        }
      }

      if (abonoInicial > 0) {
        const detalleInicialReal = detalleInicial.map(({ linea, valor }) => ({
          lineaId: lineasCreadas[lineas.indexOf(linea)]?.id,
          valor,
        })).filter((detalle): detalle is { lineaId: number; valor: number } => detalle.lineaId != null);
        const [nuevoAbono] = await tx
          .insert(abonosCreditosTable)
          .values({
            creditoId: created.id,
            fecha: abonoInicialFecha!,
            valorTotal: String(abonoInicial),
            lineaDetalle: JSON.stringify({
              ref: abonoInicialRef?.trim() || undefined,
              formaPago: abonoInicialFormaPago || undefined,
              ventaFecha: abonoInicialVentaFecha || abonoInicialFecha,
              lineas: detalleInicialReal,
            }),
          })
          .returning();
        abonoInicialId = nuevoAbono.id;
        for (const { linea, valor } of detalleInicial) {
          const indice = lineas.indexOf(linea);
          const lineaCreada = lineasCreadas[indice];
          if (!lineaCreada) continue;
          const total = toNum(lineaCreada.cantidad) * toNum(lineaCreada.precioVenta);
          const ventaGenerada = await crearFilaVentaPago(
            tx,
            created,
            lineaCreada,
            valor,
            Math.abs(valor - total) < 1,
            nuevoAbono.id,
            abonoInicialVentaFecha || abonoInicialFecha!,
            abonoInicialRef?.trim() || undefined,
            abonoInicialFormaPago,
          );
          if (ventaGenerada) ventasGeneradas.push(ventaGenerada);
        }
      }
    }
    if (!req.header("x-sync-apply")) {
      await tx.insert(eventosSincronizacionTable).values({
        operationId,
        entidad: "credito",
        entidadId: String(created.id),
        tipo: "crear",
        metodo: "POST",
        endpoint: "/creditos",
        payload: req.body,
        origen: "local",
        referenciasRespuesta: [
          ...(abonoInicialId
            ? [{ campo: "_syncNuevoAbonoId", entidad: "abono_credito", valorLocal: String(abonoInicialId) }]
            : []),
          ...lineasDelCredito.map((linea, index) => ({
            campo: `lineas.${index}.id`,
            entidad: "credito_linea",
            valorLocal: String(linea.id),
          })),
          ...servicioIds.map((id, index) => ({
                campo: `servicios.${index}.id`,
                entidad: "mano_obra",
                valorLocal: String(id),
              })),
          ...(manoObraId === null || servicios !== undefined
            ? []
            : [{
                campo: "_syncManoObraId",
                entidad: "mano_obra",
                valorLocal: String(manoObraId),
              }]),
          ...ventasGeneradas.map((venta, index) => ({
            campo: `_syncVentasGeneradas.${index}.id`,
            entidad: "venta",
            valorLocal: String(venta.id),
          })),
        ],
      });
    }
    await tx.insert(operacionesSincronizadasTable).values({ operationId, tipo: "credito", recursoId: created.id, recursoSecundarioId: abonoInicialId ?? null }).onConflictDoNothing();
    return {
      credito: created,
      manoObraId,
      servicioIds,
      ventasGeneradas,
    };
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Error al crear el crédito" });
    return;
  }
  res.status(201).json({
    ...(await mapCredito(credito.credito)),
    ...(abonoInicialId === null
      ? {}
      : { _syncNuevoAbonoId: abonoInicialId }),
    ...(credito.manoObraId === null
      ? {}
      : { _syncManoObraId: credito.manoObraId }),
    ...(credito.servicioIds.length === 0
      ? {}
      : { _syncServicios: credito.servicioIds }),
    ...(credito.ventasGeneradas.length === 0
      ? {}
      : { _syncVentasGeneradas: credito.ventasGeneradas }),
  });
});

// PUT /creditos/:id
router.put("/:id", async (req, res) => {
  const operationId = req.header("x-operation-id") ?? crypto.randomUUID();
  if (operationId) {
    const [ya] = await db.select().from(operacionesSincronizadasTable).where(eq(operacionesSincronizadasTable.operationId, operationId));
    if (ya) { res.status(200).json({ ok: true, yaProcesado: true, recursoId: ya.recursoId }); return; }
  }
  const id = parseInt(req.params.id);
  const {
    tipo,
    concepto,
    valorAbonado,
    descripcion,
    nombreCliente,
    placaVehiculo,
    telefonoCliente,
    fechaFactura,
    valorCredito,
    lineas,
    manoObra,
    servicios,
  } = req.body as {
    tipo?: string;
    concepto?: string | null;
    valorAbonado?: number;
    descripcion?: string | null;
    nombreCliente?: string;
    placaVehiculo?: string | null;
    telefonoCliente?: string | null;
    fechaFactura?: string;
    valorCredito?: number;
    lineas?: CreditoLineaInput[];
    manoObra?: CreditoManoObraInput | null;
    servicios?: CreditoServicioInput[];
  };

  const [existing] = await db.select().from(creditosTable).where(eq(creditosTable.id, id));
  if (!existing) {
    res.status(404).json({ error: "Credito no encontrado" });
    return;
  }

  const updateData: Partial<typeof creditosTable.$inferInsert> = {
    actualizadoEn: new Date(),
  };

  if (tipo !== undefined) updateData.tipo = tipo;
  if (concepto !== undefined) updateData.concepto = concepto;
  if (descripcion !== undefined) updateData.descripcion = descripcion;
  if (nombreCliente !== undefined) updateData.nombreCliente = nombreCliente;
  if (placaVehiculo !== undefined) updateData.placaVehiculo = placaVehiculo;
  if (telefonoCliente !== undefined) updateData.telefonoCliente = telefonoCliente;
  if (fechaFactura !== undefined) updateData.fechaFactura = fechaFactura;
  if (valorCredito !== undefined) updateData.valorCredito = String(parseFloat(String(valorCredito)));

  let credito;
  try {
    credito = await db.transaction(async (tx) => {
    const [creditoActual] = await tx
      .select()
      .from(creditosTable)
      .where(eq(creditosTable.id, id))
      .for("update");
    if (!creditoActual) throw new Error("Credito no encontrado");
    let estadoPagos: Awaited<ReturnType<typeof validarConsistenciaPagos>> | undefined;
    if (Array.isArray(lineas) || fechaFactura !== undefined) {
      estadoPagos = await validarConsistenciaPagos(tx, id);
      if (Array.isArray(lineas)) validarLineasEditadas(lineas, estadoPagos);
    }
    if (creditoActual.tipo === "nosdebe") {
      if (
        valorAbonado !== undefined &&
        Number(valorAbonado) !== toNum(creditoActual.valorAbonado)
      ) {
        const abonoSolicitado = parseFloat(String(valorAbonado));
        const totalSolicitado = valorCredito === undefined
          ? toNum(creditoActual.valorCredito)
          : parseFloat(String(valorCredito));
        if (
          Number.isFinite(abonoSolicitado) &&
          Number.isFinite(totalSolicitado) &&
          exceedsCurrencyAmount(abonoSolicitado, totalSolicitado)
        ) {
          throw new Error("Los pagos acumulados no pueden superar el valor del crédito.");
        }
        throw new Error(
          "En Nos Debe solo se permite ajustar cantidad y valor de los productos ya registrados.",
        );
      }
      if (
        tipo !== undefined && tipo !== creditoActual.tipo ||
        concepto !== undefined && concepto !== creditoActual.concepto ||
        descripcion !== undefined && descripcion !== creditoActual.descripcion ||
        nombreCliente !== undefined && nombreCliente !== creditoActual.nombreCliente ||
        placaVehiculo !== undefined && placaVehiculo !== creditoActual.placaVehiculo ||
        telefonoCliente !== undefined && telefonoCliente !== creditoActual.telefonoCliente ||
        fechaFactura !== undefined && fechaFactura !== creditoActual.fechaFactura ||
        servicios !== undefined ||
        !Array.isArray(lineas) ||
        !estadoPagos ||
        lineas.length !== estadoPagos.lineas.length
      ) {
        throw new Error(
          "En Nos Debe solo se permite ajustar cantidad y valor de los productos ya registrados.",
        );
      }
      if (
        manoObra !== undefined &&
        (
          !manoObra ||
          typeof manoObra.id !== "number" ||
          !Number.isSafeInteger(manoObra.id) ||
          !Number.isFinite(manoObra.valor) ||
          manoObra.valor <= 0 ||
          manoObra.trabajadores !== undefined ||
          manoObra.tipoServicio !== undefined
        )
      ) {
        throw new Error(
          "Solo se permite ajustar el valor de la mano de obra existente, sin cambiar sus trabajadores.",
        );
      }
      const lineasActuales = new Map(
        estadoPagos.lineas.map((linea) => [linea.id, linea]),
      );
      let totalAntesDeIva = 0;
      const lineasIva = lineas.filter((linea) => linea.productoNombre === "IVA (19%)");
      const lineasManoObra = lineas.filter((linea) => linea.productoNombre === "Mano de Obra");
      if (lineasManoObra.length > 1 || (manoObra !== undefined && lineasManoObra.length !== 1)) {
        throw new Error("La mano de obra existente debe conservarse como una única línea.");
      }
      for (const linea of lineas) {
        if (typeof linea.id !== "number") {
          throw new Error("No se pueden agregar productos al editar un registro de Nos Debe.");
        }
        const anterior = lineasActuales.get(linea.id);
        if (
          !anterior ||
          (linea.productoId ?? null) !== anterior.productoId ||
          linea.productoNombre !== anterior.productoNombre ||
          (linea.productoCodigo ?? null) !== anterior.productoCodigo ||
          (linea.productoMarca ?? null) !== anterior.productoMarca ||
          Number(linea.precioCompra ?? 0) !== toNum(anterior.precioCompra) ||
          Number(linea.valorAbonado ?? 0) !== toNum(anterior.valorAbonado)
        ) {
          throw new Error(
            "En Nos Debe solo se permite ajustar cantidad y valor de los productos ya registrados.",
          );
        }
        if (linea.productoNombre === "IVA (19%)") {
          if (Number(linea.cantidad) !== toNum(anterior.cantidad)) {
            throw new Error("La cantidad de la línea de IVA no se puede modificar.");
          }
        } else {
          totalAntesDeIva += Number(linea.cantidad) * Number(linea.precioVenta);
          if (
            linea.productoNombre === "Mano de Obra" &&
            Number(linea.cantidad) !== toNum(anterior.cantidad)
          ) {
            throw new Error("La cantidad de la mano de obra no se puede modificar.");
          }
        }
        lineasActuales.delete(linea.id);
      }
      if (lineasActuales.size > 0) {
        throw new Error("No se pueden quitar productos al editar un registro de Nos Debe.");
      }
      if (
        lineasIva.length > 1 ||
        lineasIva.some((linea) => Number(linea.precioVenta) !== Math.round(totalAntesDeIva * 0.19))
      ) {
        throw new Error("El IVA debe conservarse y corresponder al total del registro.");
      }
      const lineaManoObra = lineasManoObra[0];
      if (lineaManoObra) {
        const lineaAnterior = estadoPagos.lineas.find(
          (linea) => linea.id === lineaManoObra.id,
        );
        if (
          !lineaAnterior ||
          (manoObra === undefined &&
            Number(lineaManoObra.precioVenta) !== toNum(lineaAnterior.precioVenta)) ||
          (manoObra !== undefined &&
            Number(lineaManoObra.precioVenta) !== manoObra.valor)
        ) {
          throw new Error(
            "El valor de la mano de obra debe conservarse o actualizarse junto con su distribución.",
          );
        }
      }
      if (manoObra) {
        const manoObraId = manoObra.id;
        if (typeof manoObraId !== "number") {
          throw new Error("No se encontró la mano de obra existente para este registro.");
        }
        const [servicio] = await tx
          .select()
          .from(manoObraTable)
          .where(and(
            eq(manoObraTable.id, manoObraId),
            eq(manoObraTable.creditoId, id),
          ))
          .for("update");
        const lineaAnterior = estadoPagos.lineas.find(
          (linea) => linea.id === lineaManoObra?.id,
        );
        if (
          !servicio ||
          (servicio.tipoServicio && servicio.tipoServicio !== "Mano de Obra") ||
          !lineaAnterior ||
          Math.abs(toNum(servicio.valorTotal) - toNum(lineaAnterior.precioVenta)) > 0.01
        ) {
          throw new Error("No se encontró la mano de obra existente para este registro.");
        }
        if (Math.abs(toNum(servicio.valorTotal) - manoObra.valor) > 0.01) {
          const distribuciones = await tx
            .select({ id: distribucionesTable.id })
            .from(distribucionesTable)
            .where(eq(distribucionesTable.manoObraId, servicio.id));
          if (distribuciones.length === 0) {
            throw new Error(
              "No se puede recalcular la mano de obra porque no tiene trabajadores asignados.",
            );
          }
        }
      }
    }
    if (estadoPagos?.saldoInicialSinHistorial
      && fechaFactura !== undefined
      && !esFechaHistoricaCredito(fechaFactura)) {
      throw new PagosCreditoInconsistentesError(
        "No se puede mover a una fecha actual un crédito con saldo histórico sin historial de pagos.",
      );
    }
    const valorAbonadoActual = toNum(creditoActual.valorAbonado);
    const valorAbonadoEditado = valorAbonado === undefined
      ? valorAbonadoActual
      : Number(valorAbonado);
    if (!Number.isFinite(valorAbonadoEditado) || valorAbonadoEditado < 0
      || exceedsCurrencyAmount(valorAbonadoEditado, valorCredito ?? toNum(creditoActual.valorCredito))) {
      throw new Error("Los abonos no pueden superar el valor del crédito");
    }
    if (valorAbonado !== undefined
      && Math.round(valorAbonadoEditado * 100) !== Math.round(valorAbonadoActual * 100)) {
      throw new Error("Los abonos existentes se editan desde el historial de pagos");
    }
    const valorCreditoEditado = valorCredito === undefined
      ? toNum(creditoActual.valorCredito)
      : Number(valorCredito);
    if (!Number.isFinite(valorCreditoEditado) || valorCreditoEditado < 0
      || exceedsCurrencyAmount(valorAbonadoActual, valorCreditoEditado)) {
      throw new Error("El total del crédito no puede ser menor que los abonos registrados");
    }
    if (valorCredito !== undefined && !Array.isArray(lineas)) {
      throw new Error("Envía las líneas del crédito para cambiar su total");
    }
    let referenciasLineasNuevas: Array<{ campo: string; entidad: string; valorLocal: string }> = [];
    let ventasGeneradas: Array<{ id: number }> = [];
    let manoObraId: number | null = null;
    let servicioIds: number[] | null = null;
    const clienteId = creditoActual.clienteId ?? await resolverClienteId(
      tx,
      nombreCliente ?? creditoActual.nombreCliente,
      telefonoCliente !== undefined ? telefonoCliente : creditoActual.telefonoCliente,
    );
    const [updated] = await tx
      .update(creditosTable)
      .set({ ...updateData, clienteId })
      .where(eq(creditosTable.id, id))
      .returning();

    if (Array.isArray(lineas)) {
        const totalLineas = lineas.reduce((total, linea) => total + Number(linea.cantidad) * Number(linea.precioVenta), 0);
        if (!Number.isFinite(valorCreditoEditado) || Math.abs(totalLineas - valorCreditoEditado) > 0.01) {
          throw new Error("El total de las líneas debe coincidir con el valor del crédito");
        }
        let totalAbonadoLineas = 0;
        for (const linea of lineas) {
          const totalLinea = Number(linea.cantidad) * Number(linea.precioVenta);
          const abonadoLinea = Number(linea.valorAbonado ?? 0);
          if (!Number.isFinite(totalLinea) || totalLinea < 0
            || !Number.isFinite(abonadoLinea) || abonadoLinea < 0
            || exceedsCurrencyAmount(abonadoLinea, totalLinea)) {
            throw new Error("El abono de una línea no puede superar el valor de esa línea");
          }
          totalAbonadoLineas += abonadoLinea;
        }
        if (Math.round(totalAbonadoLineas * 100) !== Math.round(valorAbonadoActual * 100)) {
          throw new Error("La suma de los abonos de las líneas debe coincidir con los pagos registrados");
        }
      if (!estadoPagos) throw new Error("No se validó el historial de pagos");
      const oldLineas = estadoPagos.lineas;
      const idsLineasExistentes = new Set(oldLineas.map((linea) => linea.id));
      const cambiaReglaDeInventario = fechaFactura !== undefined
        && debeDescontarInventarioCredito(fechaFactura)
          !== debeDescontarInventarioCredito(creditoActual.fechaFactura);
      const requiereActualizarLineas = cambiaReglaDeInventario
        || !lineasCreditoSinCambios(lineas, oldLineas);

      if (requiereActualizarLineas) {
        for (const linea of oldLineas) {
          await restaurarStockLineaCredito(tx, linea, creditoActual.fechaFactura);
        }

        const keepIds = lineas
          .map((linea) => linea.id)
          .filter((lineaId): lineaId is number => typeof lineaId === "number");
        if (keepIds.length > 0) {
          await tx
            .delete(creditoLineasTable)
            .where(and(eq(creditoLineasTable.creditoId, id), notInArray(creditoLineasTable.id, keepIds)));
        } else {
          await tx.delete(creditoLineasTable).where(eq(creditoLineasTable.creditoId, id));
        }
        for (const linea of lineas) {
          const values = {
            creditoId: id,
            productoId: linea.productoId || null,
            cantidad: String(parseFloat(String(linea.cantidad))),
            productoNombre: linea.productoNombre,
            productoCodigo: linea.productoCodigo || null,
            productoMarca: linea.productoMarca || null,
            precioVenta: String(parseFloat(String(linea.precioVenta))),
            precioCompra: String(parseFloat(String(linea.precioCompra ?? 0))),
            valorAbonado: String(parseFloat(String(linea.valorAbonado || 0))),
            cantidadLocalDescontada: "0",
            cantidadBodegaDescontada: "0",
          };
          if (linea.id) {
            await tx
              .update(creditoLineasTable)
              .set(values)
              .where(and(eq(creditoLineasTable.id, linea.id), eq(creditoLineasTable.creditoId, id)));
          } else {
            await tx.insert(creditoLineasTable).values(values);
          }
        }

        const nuevasLineas = await tx.select().from(creditoLineasTable).where(eq(creditoLineasTable.creditoId, id)).orderBy(asc(creditoLineasTable.id));
        referenciasLineasNuevas = nuevasLineas.flatMap((linea, index) =>
          idsLineasExistentes.has(linea.id)
            ? []
            : [{
                campo: `lineas.${index}.id`,
                entidad: "credito_linea",
                valorLocal: String(linea.id),
              }],
        );
        for (const linea of nuevasLineas) {
          if (!linea.productoId || !debeDescontarInventarioCredito(fechaFactura ?? creditoActual.fechaFactura)) continue;
          const distribucion = await descontarStockCredito(tx, linea.productoId, toNum(linea.cantidad));
          await tx.update(creditoLineasTable).set({
            cantidadLocalDescontada: String(distribucion.cantidadLocal),
            cantidadBodegaDescontada: String(distribucion.cantidadBodega),
          }).where(eq(creditoLineasTable.id, linea.id));
        }
      }

      const cambiaReferenciaVentas = (tipo !== undefined && tipo !== creditoActual.tipo)
        || (concepto !== undefined && concepto !== creditoActual.concepto)
        || (nombreCliente !== undefined && nombreCliente !== creditoActual.nombreCliente)
        || (fechaFactura !== undefined && fechaFactura !== creditoActual.fechaFactura);
      if (requiereActualizarLineas || cambiaReferenciaVentas) {
        // La distribución de abonos puede cambiar al editar las líneas o el total.
        // Reconstruir las filas evita que Ventas Diarias conserve el estado anterior.
        ventasGeneradas = await rebuildVentasCredito(tx, updated);
      }
    } else if (fechaFactura !== undefined
      && debeDescontarInventarioCredito(creditoActual.fechaFactura)
        !== debeDescontarInventarioCredito(fechaFactura)) {
      const lineasActuales = await tx
        .select()
        .from(creditoLineasTable)
        .where(eq(creditoLineasTable.creditoId, id))
        .orderBy(asc(creditoLineasTable.id))
        .for("update");
      for (const linea of lineasActuales) {
        await restaurarStockLineaCredito(tx, linea, creditoActual.fechaFactura);
        if (linea.productoId) {
          await tx.update(creditoLineasTable).set({
            cantidadLocalDescontada: "0",
            cantidadBodegaDescontada: "0",
          }).where(eq(creditoLineasTable.id, linea.id));
        }
      }
      if (debeDescontarInventarioCredito(fechaFactura)) {
        for (const linea of lineasActuales) {
          if (!linea.productoId) continue;
          const distribucion = await descontarStockCredito(tx, linea.productoId, toNum(linea.cantidad));
          await tx.update(creditoLineasTable).set({
            cantidadLocalDescontada: String(distribucion.cantidadLocal),
            cantidadBodegaDescontada: String(distribucion.cantidadBodega),
          }).where(eq(creditoLineasTable.id, linea.id));
        }
      }
    }

    // Sincronizar mano de obra solo si el campo viene en el body (undefined = sin cambios)
    if (servicios !== undefined) {
      servicioIds = await syncServiciosCredito(tx, updated, servicios);
      manoObraId = servicioIds[0] ?? null;
    } else if (manoObra !== undefined) {
      manoObraId = await syncManoObraCredito(tx, updated, manoObra);
    }

    const referenciasRespuesta = [
      ...referenciasLineasNuevas,
      ...(servicioIds !== null
        ? servicioIds.map((servicioId, index) => ({
            campo: `servicios.${index}.id`,
            entidad: "mano_obra",
            valorLocal: String(servicioId),
          }))
        : manoObraId === null
          ? []
          : [{
            campo: "_syncManoObraId",
            entidad: "mano_obra",
            valorLocal: String(manoObraId),
          }]),
      ...ventasGeneradas.map((venta, index) => ({
        campo: `_syncVentasGeneradas.${index}.id`,
        entidad: "venta",
        valorLocal: String(venta.id),
      })),
    ];

    if (!req.header("x-sync-apply")) {
      await tx.insert(eventosSincronizacionTable).values({
        operationId,
        entidad: "credito",
        entidadId: String(id),
        tipo: "actualizar",
        metodo: "PUT",
        endpoint: `/creditos/${id}`,
        payload: req.body,
        origen: "local",
        referenciasRespuesta: referenciasRespuesta.length > 0
          ? referenciasRespuesta
          : undefined,
      });
    }
    await tx.insert(operacionesSincronizadasTable).values({ operationId, tipo: "credito", recursoId: id }).onConflictDoNothing();
    return { credito: updated, manoObraId, servicioIds, ventasGeneradas };
    });
  } catch (err) {
    if (err instanceof PagosCreditoInconsistentesError) {
      res.status(409).json({ error: err.message });
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : "Error al actualizar el crédito" });
    return;
  }

  res.json({
    ...(await mapCredito(credito.credito)),
    _syncManoObraId: credito.manoObraId,
    ...(credito.servicioIds === null
      ? {}
      : { _syncServicios: credito.servicioIds }),
    _syncVentasGeneradas: credito.ventasGeneradas,
  });
});

// POST /creditos/:id/abono — registra un nuevo abono y crea filas en ventas_diarias
router.post("/:id/abono", async (req, res) => {
  const operationId = req.header("x-operation-id") ?? crypto.randomUUID();
  if (operationId) {
    const [ya] = await db.select().from(operacionesSincronizadasTable).where(eq(operacionesSincronizadasTable.operationId, operationId));
    if (ya) { res.status(200).json({ ok: true, yaProcesado: true, recursoId: ya.recursoId }); return; }
  }
  const creditoId = parseInt(req.params.id);
  const { valor, lineas, customRef, formaPago, fechaAbono, fechaVentaDiaria, registrarIvaVentasDiarias } = req.body as { valor: number; lineas: { lineaId: number; valor: number }[]; customRef?: string; formaPago?: string; fechaAbono?: string; fechaVentaDiaria?: string; registrarIvaVentasDiarias?: boolean };
  const abonoTotal = parseFloat(String(valor));

  if (!Number.isFinite(abonoTotal) || abonoTotal <= 0 || !Array.isArray(lineas) || lineas.length === 0) {
    res.status(400).json({ error: "Selecciona al menos un producto y un valor válido" });
    return;
  }
  if (new Set(lineas.map((linea) => linea.lineaId)).size !== lineas.length) {
    res.status(400).json({ error: "No repitas una línea en el mismo abono" });
    return;
  }

  const [credito] = await db.select().from(creditosTable).where(eq(creditosTable.id, creditoId));
  if (!credito) {
    res.status(404).json({ error: "Credito no encontrado" });
    return;
  }

  const lineIds = lineas.map((linea) => linea.lineaId);
  const creditLines = await db
    .select()
    .from(creditoLineasTable)
    .where(and(eq(creditoLineasTable.creditoId, creditoId), inArray(creditoLineasTable.id, lineIds)))
    .orderBy(asc(creditoLineasTable.id));
  const byId = new Map(creditLines.map((linea) => [linea.id, linea]));

  let appliedTotal = 0;
  const applied: Array<{ linea: typeof creditoLineasTable.$inferSelect; valor: number }> = [];

  for (const requested of lineas) {
    const linea = byId.get(requested.lineaId);
    if (!linea) continue;
    const requestedValue = parseFloat(String(requested.valor));
    const remaining = Math.max(0, toNum(linea.cantidad) * toNum(linea.precioVenta) - toNum(linea.valorAbonado));
    if (!Number.isFinite(requestedValue) || requestedValue <= 0 || exceedsCurrencyAmount(requestedValue, remaining)) {
      res.status(400).json({ error: "El abono supera el saldo de una de las líneas seleccionadas" });
      return;
    }
    appliedTotal += requestedValue;
    applied.push({ linea, valor: requestedValue });
  }
  const creditLineOrder = new Map(creditLines.map((linea, index) => [linea.id, index]));
  applied.sort((left, right) => (creditLineOrder.get(left.linea.id) ?? 0) - (creditLineOrder.get(right.linea.id) ?? 0));

  const saldoCredito = toNum(credito.valorCredito) - toNum(credito.valorAbonado);
  if (applied.length === 0 || exceedsCurrencyAmount(appliedTotal, saldoCredito)
    || Math.round(appliedTotal * 100) !== Math.round(abonoTotal * 100)) {
    res.status(400).json({ error: "El abono supera el saldo de los productos seleccionados" });
    return;
  }

  const hoy = fechaAbono || fechaHoyColombia();
  const fechaVenta = fechaVentaDiaria || fechaHoyColombia();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(hoy) || !/^\d{4}-\d{2}-\d{2}$/.test(fechaVenta)) {
    res.status(400).json({ error: "La fecha del abono es obligatoria y no es válida" });
    return;
  }
  let updated;
  try {
    updated = await db.transaction(async (tx) => {
    const [creditoActual] = await tx
      .select()
      .from(creditosTable)
      .where(eq(creditosTable.id, creditoId))
      .for("update");
    if (!creditoActual) throw new SaldoCreditoCambiadoError("Crédito no encontrado");
    await validarConsistenciaPagos(tx, creditoId);
    const saldoActual = toNum(creditoActual.valorCredito) - toNum(creditoActual.valorAbonado);
    if (exceedsCurrencyAmount(appliedTotal, saldoActual)) {
      throw new SaldoCreditoCambiadoError("El saldo cambió; actualiza el crédito e intenta de nuevo");
    }

    const lineasActuales = await tx
      .select()
      .from(creditoLineasTable)
      .where(and(eq(creditoLineasTable.creditoId, creditoId), inArray(creditoLineasTable.id, lineIds)))
      .orderBy(asc(creditoLineasTable.id))
      .for("update");
    const lineasPorId = new Map(lineasActuales.map((linea) => [linea.id, linea]));
    const appliedActual = applied.map(({ linea, valor }) => {
      const lineaActual = lineasPorId.get(linea.id);
      if (!lineaActual) {
        throw new SaldoCreditoCambiadoError("Una línea cambió; actualiza el crédito e intenta de nuevo");
      }
      const saldoLinea = toNum(lineaActual.cantidad) * toNum(lineaActual.precioVenta)
        - toNum(lineaActual.valorAbonado);
      if (exceedsCurrencyAmount(valor, saldoLinea)) {
        throw new SaldoCreditoCambiadoError("El saldo de una línea cambió; actualiza el crédito e intenta de nuevo");
      }
      return { linea: lineaActual, valor };
    });
    applied.splice(0, applied.length, ...appliedActual);

    const ventasGeneradas: Array<{ id: number }> = [];
    // Aplicar el abono a las líneas del crédito
    for (const { linea, valor: av } of applied) {
      await tx
        .update(creditoLineasTable)
        .set({ valorAbonado: String(toNum(linea.valorAbonado) + av) })
        .where(eq(creditoLineasTable.id, linea.id));
    }

    // Actualizar valorAbonado del crédito
    const newAbonado = toNum(creditoActual.valorAbonado) + appliedTotal;
    const [updatedCredito] = await tx
      .update(creditosTable)
      .set({ valorAbonado: String(newAbonado), actualizadoEn: new Date() })
      .where(eq(creditosTable.id, creditoId))
      .returning();

    // Insertar el nuevo registro de abono con detalle por línea
    const lineaDetalle = JSON.stringify({
      ref: customRef || undefined,
      formaPago: formaPago || undefined,
      ventaFecha: fechaVenta,
      registrarIvaVentasDiarias: registrarIvaVentasDiarias !== false,
      lineas: applied.map((a) => ({ lineaId: a.linea.id, valor: a.valor })),
    });
    const [newAbono] = await tx
      .insert(abonosCreditosTable)
      .values({ creditoId, valorTotal: String(appliedTotal), fecha: hoy, lineaDetalle })
      .returning();

    // Crear las filas de ventas_diarias para este abono
    for (const { linea, valor: av } of applied) {
      const total = toNum(linea.cantidad) * toNum(linea.precioVenta);
      const antes = toNum(linea.valorAbonado); // valor antes de este abono
      const restante = Math.max(0, total - antes);
      const pagaCompleto = Math.abs(av - restante) < 1;
      const ventaGenerada = await crearFilaVentaPago(
        tx,
        updatedCredito,
        linea,
        av,
        pagaCompleto,
        newAbono.id,
        fechaVenta,
        customRef,
        formaPago,
        registrarIvaVentasDiarias !== false,
      );
      if (ventaGenerada) ventasGeneradas.push(ventaGenerada);
    }

    if (!req.header("x-sync-apply")) {
      await tx.insert(eventosSincronizacionTable).values({
        operationId,
        entidad: "abono_credito",
        entidadId: String(newAbono.id),
        tipo: "abono_crear",
        metodo: "POST",
        endpoint: `/creditos/{creditoId}/abono`,
        referenciasEndpoint: [{
          marcador: "{creditoId}",
          entidad: "credito",
          valorLocal: String(creditoId),
        }],
        payload: req.body,
        referenciasRespuesta: ventasGeneradas.map((venta, index) => ({
          campo: `_syncVentasGeneradas.${index}.id`,
          entidad: "venta",
          valorLocal: String(venta.id),
        })),
        origen: "local",
      });
    }
    await tx.insert(operacionesSincronizadasTable).values({ operationId, tipo: "abono_credito", recursoId: newAbono.id }).onConflictDoNothing();

    return {
      credito: updatedCredito,
      nuevoAbonoId: newAbono.id,
      ventasGeneradas,
    };
    });
  } catch (err) {
    if (err instanceof SaldoCreditoCambiadoError) {
      res.status(409).json({ error: err.message });
      return;
    }
    if (err instanceof PagosCreditoInconsistentesError) {
      res.status(409).json({ error: err.message });
      return;
    }
    throw err;
  }
  res.json({
    ...(await mapCredito(updated.credito)),
    _syncNuevoAbonoId: updated.nuevoAbonoId,
    _syncVentasGeneradas: updated.ventasGeneradas,
  });
});

// ── Helpers para revertir un abono ─────────────────────────────────────────
async function revertirAbono(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  abono: typeof abonosCreditosTable.$inferSelect,
  eliminarVentas = true,
) {
  // 1. Revertir valorAbonado en cada línea de crédito
  const _detRaw = abono.lineaDetalle ? JSON.parse(abono.lineaDetalle) : [];
  const lineas: { lineaId: number; valor: number }[] = Array.isArray(_detRaw) ? _detRaw : (_detRaw.lineas ?? []);
  for (const { lineaId, valor } of lineas) {
    const [linea] = await tx
      .select()
      .from(creditoLineasTable)
      .where(eq(creditoLineasTable.id, lineaId));
    if (linea) {
      const nuevo = Math.max(0, toNum(linea.valorAbonado) - valor);
      await tx
        .update(creditoLineasTable)
        .set({ valorAbonado: String(nuevo) })
        .where(eq(creditoLineasTable.id, lineaId));
    }
  }
  // 2. Revertir valorAbonado del crédito
  const [credito] = await tx
    .select()
    .from(creditosTable)
    .where(eq(creditosTable.id, abono.creditoId));
  if (credito) {
    const nuevoAbonado = Math.max(0, toNum(credito.valorAbonado) - toNum(abono.valorTotal));
    await tx
      .update(creditosTable)
      .set({ valorAbonado: String(nuevoAbonado), actualizadoEn: new Date() })
      .where(eq(creditosTable.id, abono.creditoId));
  }
  if (eliminarVentas) {
    await tx
      .delete(ventasDiariasTable)
      .where(eq(ventasDiariasTable.creditoAbonoId, abono.id));
  }
}

// DELETE /creditos/:id/abono/:abonoId — elimina un pago y revierte ventas
router.delete("/:id/abono/:abonoId", async (req, res) => {
  const operationId = req.header("x-operation-id") ?? crypto.randomUUID();
  const creditoId = parseInt(req.params.id);
  const abonoId = parseInt(req.params.abonoId);
  const [ya] = await db.select().from(operacionesSincronizadasTable).where(eq(operacionesSincronizadasTable.operationId, operationId));
  if (ya) { res.status(200).json({ ok: true, yaProcesado: true, recursoId: ya.recursoId }); return; }

  const [abono] = await db
    .select()
    .from(abonosCreditosTable)
    .where(and(eq(abonosCreditosTable.id, abonoId), eq(abonosCreditosTable.creditoId, creditoId)));

  if (!abono) { res.status(404).json({ error: "Abono no encontrado" }); return; }

  try {
    const credito = await db.transaction(async (tx) => {
      const estado = await validarConsistenciaPagos(tx, creditoId);
      const abonoActual = estado.abonos.find((registro) => registro.id === abonoId);
      if (!abonoActual) throw new AbonoNoEncontradoError("Abono no encontrado");
      // 1. Revertir el valorAbonado de las líneas y del crédito — vuelven a quedar "sin pagar"
      await revertirAbono(tx, abonoActual);

      // 2. Borrar la(s) fila(s) que este abono había creado automáticamente en Ventas Diarias
      await tx.delete(ventasDiariasTable).where(eq(ventasDiariasTable.creditoAbonoId, abonoId));

      // 3. Borrar el registro del abono en sí
      await tx.delete(abonosCreditosTable).where(eq(abonosCreditosTable.id, abonoId));
      if (!req.header("x-sync-apply")) await tx.insert(eventosSincronizacionTable).values({ operationId, entidad: "abono_credito", entidadId: String(abonoId), tipo: "abono_eliminar", metodo: "DELETE", endpoint: "/creditos/{creditoId}/abono/{id}", referenciasEndpoint: [{ marcador: "{creditoId}", entidad: "credito", valorLocal: String(creditoId) }], payload: {}, origen: "local" });
      await tx.insert(operacionesSincronizadasTable).values({ operationId, tipo: "credito", recursoId: creditoId }).onConflictDoNothing();

      const [creditoActualizado] = await tx.select().from(creditosTable).where(eq(creditosTable.id, creditoId));
      return creditoActualizado;
    });

    if (!credito) { res.json({ ok: true }); return; }
    res.json(await mapCredito(credito));
  } catch (err) {
    if (err instanceof PagosCreditoInconsistentesError) {
      res.status(409).json({ error: err.message });
      return;
    }
    if (err instanceof SaldoCreditoCambiadoError) {
      res.status(404).json({ error: "Crédito no encontrado" });
      return;
    }
    if (err instanceof AbonoNoEncontradoError) {
      res.status(404).json({ error: err.message });
      return;
    }
    throw err;
  }
});

// PUT /creditos/:id/abono/:abonoId — edita un pago (revierte el anterior y aplica el nuevo)
router.put("/:id/abono/:abonoId", async (req, res) => {
  const operationId = req.header("x-operation-id") ?? crypto.randomUUID();
  if (operationId) {
    const [ya] = await db.select().from(operacionesSincronizadasTable).where(eq(operacionesSincronizadasTable.operationId, operationId));
    if (ya) { res.status(200).json({ ok: true, yaProcesado: true, recursoId: ya.recursoId }); return; }
  }
  const creditoId = parseInt(req.params.id);
  const abonoId = parseInt(req.params.abonoId);
  const { valor, lineas, customRef, formaPago, fechaAbono, fechaVentaDiaria, registrarIvaVentasDiarias } = req.body as { valor: number; lineas: { lineaId: number; valor: number }[]; customRef?: string; formaPago?: string; fechaAbono?: string; fechaVentaDiaria?: string; registrarIvaVentasDiarias?: boolean };
  const abonoTotal = parseFloat(String(valor));

  if (!Number.isFinite(abonoTotal) || abonoTotal <= 0 || !Array.isArray(lineas) || lineas.length === 0) {
    res.status(400).json({ error: "Selecciona al menos un producto y un valor válido" });
    return;
  }
  if (new Set(lineas.map((linea) => linea.lineaId)).size !== lineas.length) {
    res.status(400).json({ error: "No repitas una línea en el mismo abono" });
    return;
  }

  let updated;
  try {
    updated = await db.transaction(async (tx) => {
    const estado = await validarConsistenciaPagos(tx, creditoId);
    const abonoActual = estado.abonos.find((registro) => registro.id === abonoId);
    if (!abonoActual) throw new AbonoNoEncontradoError("Abono no encontrado");
    const creditoActual = estado.credito;
    const ventasGeneradas: Array<{ id: number }> = [];
    // Revertir el abono anterior
    await revertirAbono(tx, abonoActual, false);

    // Releer líneas del crédito después de la reversión
    const lineIds = lineas.map((l) => l.lineaId);
    const creditLines = await tx
      .select()
      .from(creditoLineasTable)
      .where(and(eq(creditoLineasTable.creditoId, creditoId), inArray(creditoLineasTable.id, lineIds)))
      .orderBy(asc(creditoLineasTable.id));
    const byId = new Map(creditLines.map((l) => [l.id, l]));

    let appliedTotal = 0;
    const applied: Array<{ linea: typeof creditoLineasTable.$inferSelect; valor: number }> = [];
    for (const requested of lineas) {
      const linea = byId.get(requested.lineaId);
      if (!linea) continue;
      const requestedValue = parseFloat(String(requested.valor));
      const remaining = Math.max(0, toNum(linea.cantidad) * toNum(linea.precioVenta) - toNum(linea.valorAbonado));
      if (!Number.isFinite(requestedValue) || requestedValue <= 0 || exceedsCurrencyAmount(requestedValue, remaining)) {
        throw new Error("El abono supera el saldo de una de las líneas seleccionadas");
      }
      appliedTotal += requestedValue;
      applied.push({ linea, valor: requestedValue });
    }
    const creditLineOrder = new Map(creditLines.map((linea, index) => [linea.id, index]));
    applied.sort((left, right) => (creditLineOrder.get(left.linea.id) ?? 0) - (creditLineOrder.get(right.linea.id) ?? 0));
    const saldoDisponible = toNum(creditoActual.valorCredito)
      - (toNum(creditoActual.valorAbonado) - toNum(abonoActual.valorTotal));
    if (applied.length === 0 || exceedsCurrencyAmount(appliedTotal, saldoDisponible)
      || Math.round(appliedTotal * 100) !== Math.round(abonoTotal * 100)) {
      throw new Error("El abono supera el saldo disponible");
    }

    // Aplicar nuevo abono a líneas
    for (const { linea, valor: av } of applied) {
      await tx
        .update(creditoLineasTable)
        .set({ valorAbonado: String(toNum(linea.valorAbonado) + av) })
        .where(eq(creditoLineasTable.id, linea.id));
    }

    // Releer crédito (ya actualizado por revertirAbono)
    const [creditoRevertido] = await tx.select().from(creditosTable).where(eq(creditosTable.id, creditoId));
    const newAbonado = toNum(creditoRevertido.valorAbonado) + appliedTotal;
    const [updatedCredito] = await tx
      .update(creditosTable)
      .set({ valorAbonado: String(newAbonado), actualizadoEn: new Date() })
      .where(eq(creditosTable.id, creditoId))
      .returning();

    // Actualizar el registro del abono con el nuevo valor y detalle
    const hoy = fechaAbono || fechaHoyColombia();
    const fechaVenta = fechaVentaDiaria || fechaHoyColombia();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(hoy) || !/^\d{4}-\d{2}-\d{2}$/.test(fechaVenta)) throw new Error("La fecha del abono es obligatoria y no es válida");
    const lineaDetalle = JSON.stringify({
      ref: customRef || undefined,
      formaPago: formaPago || undefined,
      ventaFecha: fechaVenta,
      registrarIvaVentasDiarias: registrarIvaVentasDiarias !== false,
      lineas: applied.map((a) => ({ lineaId: a.linea.id, valor: a.valor })),
    });
    await tx
      .update(abonosCreditosTable)
      .set({ valorTotal: String(appliedTotal), fecha: hoy, lineaDetalle })
      .where(eq(abonosCreditosTable.id, abonoId));

    // Reconstruir TODAS las filas de Ventas de los pagos de este crédito en orden
    // cronológico (el estado completo/parcial de otros pagos puede haber cambiado)
    ventasGeneradas.push(...await rebuildVentasCredito(tx, updatedCredito));
    if (!req.header("x-sync-apply")) {
      await tx.insert(eventosSincronizacionTable).values({
        operationId,
        entidad: "abono_credito",
        entidadId: String(abonoId),
        tipo: "abono_actualizar",
        metodo: "PUT",
        endpoint: "/creditos/{creditoId}/abono/{id}",
        referenciasEndpoint: [{
          marcador: "{creditoId}",
          entidad: "credito",
          valorLocal: String(creditoId),
        }],
        payload: req.body,
        referenciasRespuesta: ventasGeneradas.map((venta, index) => ({
          campo: `_syncVentasGeneradas.${index}.id`,
          entidad: "venta",
          valorLocal: String(venta.id),
        })),
        origen: "local",
      });
    }
    await tx.insert(operacionesSincronizadasTable).values({ operationId, tipo: "credito", recursoId: creditoId }).onConflictDoNothing();
    return { credito: updatedCredito, ventasGeneradas };
    });
  } catch (err) {
    if (err instanceof PagosCreditoInconsistentesError) {
      res.status(409).json({ error: err.message });
      return;
    }
    if (err instanceof SaldoCreditoCambiadoError) {
      res.status(404).json({ error: "Crédito no encontrado" });
      return;
    }
    if (err instanceof AbonoNoEncontradoError) {
      res.status(404).json({ error: err.message });
      return;
    }
    throw err;
  }

  
  res.json({
    ...(await mapCredito(updated.credito)),
    _syncVentasGeneradas: updated.ventasGeneradas,
  });
});

// DELETE /creditos/:id
router.delete("/:id", async (req, res) => {
  const operationId = req.header("x-operation-id") ?? crypto.randomUUID();
  const id = parseInt(req.params.id);
  const [ya] = await db.select().from(operacionesSincronizadasTable).where(eq(operacionesSincronizadasTable.operationId, operationId));
  if (ya) { res.status(200).json({ ok: true, yaProcesado: true, recursoId: ya.recursoId }); return; }
  try {
    await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(creditosTable)
        .where(eq(creditosTable.id, id))
        .for("update");
      if (existing) {
        await validarConsistenciaPagos(tx, id);
        await syncServiciosCredito(tx, existing, []);
      }

      const lineasAEliminar = await tx
        .select()
        .from(creditoLineasTable)
        .where(eq(creditoLineasTable.creditoId, id))
        .for("update");
      for (const linea of lineasAEliminar) {
        await restaurarStockLineaCredito(tx, linea, existing?.fechaFactura);
      }

      const abonosAEliminar = await tx
        .select({ id: abonosCreditosTable.id })
        .from(abonosCreditosTable)
        .where(eq(abonosCreditosTable.creditoId, id));
      const abonoIds = abonosAEliminar.map((a) => a.id);
      if (abonoIds.length > 0) {
        await tx.delete(ventasDiariasTable).where(inArray(ventasDiariasTable.creditoAbonoId, abonoIds));
      }
      await tx.delete(creditoLineasTable).where(eq(creditoLineasTable.creditoId, id));
      await tx.delete(abonosCreditosTable).where(eq(abonosCreditosTable.creditoId, id));
      await tx.delete(creditosTable).where(eq(creditosTable.id, id));
      if (!req.header("x-sync-apply")) await tx.insert(eventosSincronizacionTable).values({ operationId, entidad: "credito", entidadId: String(id), tipo: "eliminar", metodo: "DELETE", endpoint: `/creditos/${id}`, payload: {}, origen: "local" });
      await tx.insert(operacionesSincronizadasTable).values({ operationId, tipo: "credito", recursoId: id }).onConflictDoNothing();
    });
  } catch (err) {
    if (err instanceof PagosCreditoInconsistentesError) {
      res.status(409).json({ error: err.message });
      return;
    }
    throw err;
  }
  res.json({ mensaje: "Credito eliminado" });
});

export default router;

/** Nombre de la línea IVA — se usa para excluirla del cómputo de ventas y beneficio. */
const IVA_NOMBRE = "IVA (19%)";
const MESES_ABREVIADOS = [
  "ENE", "FEB", "MAR", "ABR", "MAY", "JUN",
  "JUL", "AGO", "SEP", "OCT", "NOV", "DIC",
];

function fechaReferencia(fechaFactura: string | null): string {
  if (!fechaFactura) return "";
  const [anio, mes, dia] = fechaFactura.split("-");
  const indiceMes = Number(mes) - 1;
  if (!anio || !dia || indiceMes < 0 || indiceMes >= MESES_ABREVIADOS.length) return "";

  const anioActual = fechaHoyColombia().slice(0, 4);
  const anioCorto = anio !== anioActual ? ` ${anio.slice(2)}` : "";
  return `${dia} ${MESES_ABREVIADOS[indiceMes]}${anioCorto}`;
}

/** Referencia (No.Remisión/Ref) para filas de ventas_diarias generadas desde un crédito/nos debe. */
function refCredito(credito: typeof creditosTable.$inferSelect, customRef?: string): string {
  if (customRef) return customRef;
  const nombre = abreviarNombre(credito.nombreCliente);
  const fecha = fechaReferencia(credito.fechaFactura);
  if (credito.tipo === "nosdebe") return [nombre, fecha].filter(Boolean).join(" ");
  return [credito.concepto, nombre, fecha].filter(Boolean).join(" ");
}

async function guardarFilaVentaPago(
  tx: Tx,
  values: typeof ventasDiariasTable.$inferInsert,
  ventaExistenteId?: number,
): Promise<{ id: number }> {
  if (ventaExistenteId !== undefined) {
    const [actualizada] = await tx.update(ventasDiariasTable)
      .set(values)
      .where(eq(ventasDiariasTable.id, ventaExistenteId))
      .returning({ id: ventasDiariasTable.id });
    if (!actualizada) throw new Error(`No se encontró la venta ${ventaExistenteId} al actualizar el crédito`);
    return actualizada;
  }
  const [creada] = await tx.insert(ventasDiariasTable)
    .values(values)
    .returning({ id: ventasDiariasTable.id });
  return creada;
}

/**
 * Crea la fila de ventas_diarias correspondiente al pago (total o parcial) de una línea.
 * - Pago completo de producto → fila "venta" (suma al total).
 * - Pago completo de un servicio → fila "manoobra" (no suma al total).
 * - Pago parcial → fila "credito" tipo Abono (no suma al total).
 * En todos los casos la referencia lleva el concepto/nombre del crédito.
 */
async function crearFilaVentaPago(
  tx: Tx,
  credito: typeof creditosTable.$inferSelect,
  linea: typeof creditoLineasTable.$inferSelect,
  appliedValue: number,
  pagaCompleto: boolean,
  abonoId: number,
  fecha: string,
  customRef?: string,
  formaPago?: string,
  registrarIvaVentasDiarias = true,
  ventaExistenteId?: number,
): Promise<{ id: number } | null> {
  const referencia = refCredito(credito, customRef);
  const etiqueta = credito.tipo === "nosdebe" ? "Nos Debe" : "crédito";

  if (linea.productoNombre === IVA_NOMBRE && !registrarIvaVentasDiarias) {
    return null;
  }

  if (pagaCompleto && esLineaManoObra(linea.productoNombre, linea.productoId)) {
    const { nombres, detalle } = await trabajadoresManoObra(tx, credito.id, linea.productoNombre);
    const valor = toNum(linea.cantidad) * toNum(linea.precioVenta);
    return guardarFilaVentaPago(tx, {
      fecha,
      referencia,
      tipoLinea: "manoobra",
      productoNombre: linea.productoNombre,
      productoMarca: nombres || linea.productoMarca || null,
      cantidad: "1",
      precioCompraUnidad: "0",
      precioVentaUnidad: String(valor),
      precioVentaTotal: String(valor),
      beneficio: String(valor),
      descripcion: detalle || `Pago ${etiqueta}${credito.concepto ? ` ${credito.concepto}` : ""}`,
      creditoAbonoId: abonoId,
      formaPago: formaPago || null,
      origen: "abono_credito",
      afectaInventario: false,
    }, ventaExistenteId);
  }

  // Línea IVA: no inflaciona ventas ni beneficio — se registra como abono sin ganancia
  if (pagaCompleto && linea.productoNombre === IVA_NOMBRE) {
    const valor = toNum(linea.cantidad) * toNum(linea.precioVenta);
    return guardarFilaVentaPago(tx, {
      fecha,
      referencia,
      tipoLinea: "credito",
      productoNombre: `IVA pagado: ${credito.nombreCliente}`,
      productoMarca: credito.nombreCliente,
      cantidad: "1",
      precioCompraUnidad: "0",
      precioVentaUnidad: String(valor),
      precioVentaTotal: String(valor),
      beneficio: "0",
      descripcion: `IVA ${etiqueta} - ${credito.nombreCliente}`,
      creditoAbonoId: abonoId,
      formaPago: formaPago || null,
      origen: "abono_credito",
      afectaInventario: false,
    }, ventaExistenteId);
  }

  if (pagaCompleto) {
    const pvUnidad = toNum(linea.precioVenta);
    const pcUnidad = toNum(linea.precioCompra ?? "0");
    const cant = toNum(linea.cantidad);
    return guardarFilaVentaPago(tx, {
      fecha,
      referencia,
      tipoLinea: "venta",
      productoId: linea.productoId ?? null,
      productoNombre: linea.productoNombre,
      productoCodigo: linea.productoCodigo ?? null,
      productoMarca: linea.productoMarca ?? null,
      cantidad: String(cant),
      precioCompraUnidad: String(pcUnidad),
      precioVentaUnidad: String(pvUnidad),
      precioVentaTotal: String(pvUnidad * cant),
      beneficio: String((pvUnidad - pcUnidad) * cant),
      descripcion: `Pago ${etiqueta}${credito.concepto ? ` ${credito.concepto}` : ""}`,
      creditoAbonoId: abonoId,
      formaPago: formaPago || null,
      origen: "abono_credito",
      afectaInventario: false,
    }, ventaExistenteId);
  }

  return guardarFilaVentaPago(tx, {
    fecha,
    referencia,
    tipoLinea: "credito",
    productoNombre: `Abono A: ${linea.productoNombre}`,
    productoMarca: credito.nombreCliente,
    cantidad: "1",
    precioCompraUnidad: "0",
    precioVentaUnidad: String(appliedValue),
    precioVentaTotal: String(appliedValue),
    beneficio: "0",
    descripcion: `Abono a ${etiqueta} - ${credito.nombreCliente}`,
    creditoAbonoId: abonoId,
    formaPago: formaPago || null,
    origen: "abono_credito",
    afectaInventario: false,
  }, ventaExistenteId);
}

/**
 * Sincroniza las filas de ventas_diarias con los pagos del crédito en orden cronológico.
 * Conserva los IDs/posiciones existentes, elimina solo filas obsoletas e inserta las nuevas
 * debajo de las demás filas del crédito.
 */
async function rebuildVentasCredito(
  tx: Tx,
  credito: typeof creditosTable.$inferSelect,
): Promise<Array<{ id: number }>> {
  const ventasGeneradas: Array<{ id: number }> = [];
  // Shared global gate allows different dates to proceed while excluding date-less reorders.
  await tx.execute(sql`
    SELECT pg_advisory_xact_lock_shared(hashtext(${claveBloqueoGlobalOrdenVentas()}))
  `);
  const abonos = await tx
    .select()
    .from(abonosCreditosTable)
    .where(eq(abonosCreditosTable.creditoId, credito.id))
    .orderBy(abonosCreditosTable.creadoEn, abonosCreditosTable.id);
  // Solo se pueden reconstruir los abonos con detalle por línea
  const conDetalle = abonos.filter((a) => a.lineaDetalle);
  const idsAbonos = conDetalle.map((abono) => abono.id);
  const filasAfectadasAntes = idsAbonos.length > 0
    ? await tx.select().from(ventasDiariasTable)
      .where(inArray(ventasDiariasTable.creditoAbonoId, idsAbonos))
    : [];
  const filasAnclaAntes = abonos.length > 0
    ? await tx.select({
        id: ventasDiariasTable.id,
        fecha: ventasDiariasTable.fecha,
      }).from(ventasDiariasTable)
      .where(inArray(ventasDiariasTable.creditoAbonoId, abonos.map((abono) => abono.id)))
    : [];
  const fechasVentaAbonos = conDetalle.map((abono) => {
    const detalle = JSON.parse(abono.lineaDetalle!);
    const fecha = Array.isArray(detalle) ? abono.fecha : (detalle.ventaFecha || abono.fecha);
    return String(fecha).slice(0, 10);
  });
  const fechasAfectadas = [...new Set([
    ...filasAfectadasAntes.map((fila) => String(fila.fecha).slice(0, 10)),
    ...filasAnclaAntes.map((fila) => String(fila.fecha).slice(0, 10)),
    ...fechasVentaAbonos,
  ])];
  for (const fecha of [...fechasAfectadas].sort()) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${claveBloqueoOrdenVentas(fecha)}))`);
  }
  const filasPorDiaAntes = fechasAfectadas.length > 0
    ? await tx.select().from(ventasDiariasTable)
      .where(inArray(ventasDiariasTable.fecha, fechasAfectadas))
    : [];
  const ordenOriginalPorDia = new Map<string, number[]>();
  for (const fecha of fechasAfectadas) {
    ordenOriginalPorDia.set(
      fecha,
      filasPorDiaAntes
        .filter((fila) => String(fila.fecha).slice(0, 10) === fecha)
        .sort(compararVentasPorOrden)
        .map((fila) => fila.id),
    );
  }
  const filasPendientesPorAbono = new Map<number, Array<{ id: number }>>();
  const filasIvaPendientesPorAbono = new Map<number, Array<{ id: number }>>();
  for (const fila of [...filasAfectadasAntes].sort((a, b) => a.id - b.id)) {
    const abonoId = fila.creditoAbonoId!;
    if (
      fila.productoNombre?.startsWith("IVA pagado: ") ||
      fila.productoNombre === `Abono A: ${IVA_NOMBRE}`
    ) {
      const filasIva = filasIvaPendientesPorAbono.get(abonoId) ?? [];
      filasIva.push({ id: fila.id });
      filasIvaPendientesPorAbono.set(abonoId, filasIva);
      continue;
    }
    const filas = filasPendientesPorAbono.get(abonoId) ?? [];
    filas.push({ id: fila.id });
    filasPendientesPorAbono.set(abonoId, filas);
  }
  const idsExistentesUsados = new Set<number>();

  const lineas = await tx.select().from(creditoLineasTable).where(eq(creditoLineasTable.creditoId, credito.id)).orderBy(asc(creditoLineasTable.id));
  const byId = new Map(lineas.map((l) => [l.id, l]));

  // Punto de partida por línea: lo abonado que NO proviene de estos abonos (p.ej. abono inicial)
  const running = new Map<number, number>();
  for (const l of lineas) {
    let sumAbonos = 0;
    for (const a of conDetalle) {
      const _rd = JSON.parse(a.lineaDetalle!);
      const det: { lineaId: number; valor: number }[] = Array.isArray(_rd) ? _rd : (_rd.lineas ?? []);
      sumAbonos += det.filter((d) => d.lineaId === l.id).reduce((s, d) => s + d.valor, 0);
    }
    running.set(l.id, Math.max(0, toNum(l.valorAbonado) - sumAbonos));
  }

  for (const abono of conDetalle) {
    const _raw = JSON.parse(abono.lineaDetalle!);
    const det: { lineaId: number; valor: number }[] = Array.isArray(_raw) ? _raw : (_raw.lineas ?? []);
    const abonoCustomRef: string | undefined = Array.isArray(_raw) ? undefined : (_raw.ref ?? undefined);
    const abonoFormaPago: string | undefined = Array.isArray(_raw) ? undefined : (_raw.formaPago ?? undefined);
    const registrarIva = Array.isArray(_raw) ? true : _raw.registrarIvaVentasDiarias !== false;
    for (const { lineaId, valor } of det) {
      const linea = byId.get(lineaId);
      if (!linea || valor <= 0) continue;
      const total = toNum(linea.cantidad) * toNum(linea.precioVenta);
      const antes = running.get(lineaId) ?? 0;
      const restante = Math.max(0, total - antes);
      const pagaCompleto = Math.abs(valor - restante) < 1;
      const fechaVenta = Array.isArray(_raw) ? abono.fecha : (_raw.ventaFecha || abono.fecha);
      const esLineaIva = linea.productoNombre === IVA_NOMBRE;
      const ventaExistente = esLineaIva
        ? filasIvaPendientesPorAbono.get(abono.id)?.shift()
        : filasPendientesPorAbono.get(abono.id)?.shift();
      if (esLineaIva && !registrarIva) {
        running.set(lineaId, antes + valor);
        continue;
      }
      const ventaGenerada = await crearFilaVentaPago(
        tx,
        credito,
        linea,
        valor,
        pagaCompleto,
        abono.id,
        fechaVenta,
        abonoCustomRef,
        abonoFormaPago,
        registrarIva,
        ventaExistente?.id,
      );
      if (!ventaGenerada) {
        running.set(lineaId, antes + valor);
        continue;
      }
      ventasGeneradas.push(ventaGenerada);
      if (ventaExistente) idsExistentesUsados.add(ventaExistente.id);
      running.set(lineaId, antes + valor);
    }
  }

  const idsExistentesEliminar = filasAfectadasAntes
    .map((fila) => fila.id)
    .filter((id) => !idsExistentesUsados.has(id));
  if (idsExistentesEliminar.length > 0) {
    await tx.delete(ventasDiariasTable)
      .where(inArray(ventasDiariasTable.id, idsExistentesEliminar));
  }

  const nuevasPorDia = new Map<string, number[]>();
  if (ventasGeneradas.length > 0) {
    const filasGeneradas = await tx.select({
      id: ventasDiariasTable.id,
      fecha: ventasDiariasTable.fecha,
    }).from(ventasDiariasTable).where(
      inArray(ventasDiariasTable.id, ventasGeneradas.map((venta) => venta.id)),
    );
    const fechasPorId = new Map(
      filasGeneradas.map((fila) => [fila.id, String(fila.fecha).slice(0, 10)]),
    );
    for (const venta of ventasGeneradas) {
      const fecha = fechasPorId.get(venta.id);
      if (!fecha) continue;
      const ids = nuevasPorDia.get(fecha) ?? [];
      ids.push(venta.id);
      nuevasPorDia.set(fecha, ids);
    }
  }

  for (const [fecha, ordenOriginal] of ordenOriginalPorDia) {
    const idsAfectados = new Set(
      filasAfectadasAntes
        .filter((fila) => String(fila.fecha).slice(0, 10) === fecha)
        .map((fila) => fila.id),
    );
    const idsAnclaInsercion = new Set(
      filasAnclaAntes
        .filter((fila) => String(fila.fecha).slice(0, 10) === fecha)
        .map((fila) => fila.id),
    );
    const ordenRestaurado = reconciliarVentasEnOrden(
      ordenOriginal,
      idsAfectados,
      nuevasPorDia.get(fecha) ?? [],
      idsAnclaInsercion,
    );
    for (const [indice, ventaId] of ordenRestaurado.entries()) {
      await tx.update(ventasDiariasTable)
        .set({ orden: indice + 1 })
        .where(eq(ventasDiariasTable.id, ventaId));
    }
  }
  return ventasGeneradas;
}

/** Obtiene los trabajadores de la mano de obra vinculada a un crédito. */
async function trabajadoresManoObra(tx: Tx, creditoId: number, tipoServicio: string) {
  const filtroTipo = tipoServicio === "Mano de Obra"
    ? or(eq(manoObraTable.tipoServicio, tipoServicio), isNull(manoObraTable.tipoServicio))
    : eq(manoObraTable.tipoServicio, tipoServicio);
  const [mo] = await tx
    .select()
    .from(manoObraTable)
    .where(and(eq(manoObraTable.creditoId, creditoId), filtroTipo));
  if (!mo) return { nombres: "", detalle: "" };
  const dists = await tx.select().from(distribucionesTable).where(eq(distribucionesTable.manoObraId, mo.id));
  return {
    nombres: dists.map((d) => `${d.trabajadorNombre.toUpperCase()}(${Math.round(toNum(d.valor) / 1000)})`).join(""),
    detalle: dists.map((d) => `${d.trabajadorNombre}: $${toNum(d.valor).toLocaleString("es-CO")}`).join(" | "),
  };
}
