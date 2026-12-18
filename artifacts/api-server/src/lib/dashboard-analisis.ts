export type RangoMes = { desde: string; hasta: string };
export const granularidadesReporte = ["dia", "semana", "mes", "trimestre", "semestre", "anio"] as const;
export type GranularidadReporte = typeof granularidadesReporte[number];

export type PeriodoReporte = {
  periodo: string;
  etiqueta: string;
  ventasRegistradas: number;
  comprasRecibidas: number;
  creditosFacturados: number;
  saldoPendienteActual: number;
  cantidadVentas: number;
  cantidadCompras: number;
  cantidadCreditos: number;
  creditosPendientes: number;
};

function fechaValida(fecha: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return false;
  const parsed = new Date(`${fecha}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === fecha;
}

function inicioPeriodo(fecha: string, granularidad: GranularidadReporte): Date {
  const inicio = new Date(`${fecha}T00:00:00Z`);
  if (granularidad === "semana") {
    inicio.setUTCDate(inicio.getUTCDate() - ((inicio.getUTCDay() + 6) % 7));
  } else if (granularidad === "mes") {
    inicio.setUTCDate(1);
  } else if (granularidad === "trimestre") {
    inicio.setUTCMonth(Math.floor(inicio.getUTCMonth() / 3) * 3, 1);
  } else if (granularidad === "semestre") {
    inicio.setUTCMonth(Math.floor(inicio.getUTCMonth() / 6) * 6, 1);
  } else if (granularidad === "anio") {
    inicio.setUTCMonth(0, 1);
  }
  return inicio;
}

function periodoDesdeInicio(inicio: Date, granularidad: GranularidadReporte) {
  const fecha = inicio.toISOString().slice(0, 10);
  const anio = inicio.getUTCFullYear();
  const mes = inicio.getUTCMonth();
  const formato = new Intl.DateTimeFormat("es-CO", {
    timeZone: "UTC",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
  let etiqueta: string;
  if (granularidad === "dia") etiqueta = formato.format(inicio);
  else if (granularidad === "semana") etiqueta = `Semana ${formato.format(inicio)}`;
  else if (granularidad === "mes") {
    etiqueta = new Intl.DateTimeFormat("es-CO", { timeZone: "UTC", month: "long", year: "numeric" }).format(inicio);
  } else if (granularidad === "trimestre") etiqueta = `Trimestre ${Math.floor(mes / 3) + 1} · ${anio}`;
  else if (granularidad === "semestre") etiqueta = `Semestre ${Math.floor(mes / 6) + 1} · ${anio}`;
  else etiqueta = String(anio);
  return { periodo: fecha, etiqueta };
}

function avanzarPeriodo(inicio: Date, granularidad: GranularidadReporte) {
  const siguiente = new Date(inicio);
  if (granularidad === "dia") siguiente.setUTCDate(siguiente.getUTCDate() + 1);
  else if (granularidad === "semana") siguiente.setUTCDate(siguiente.getUTCDate() + 7);
  else if (granularidad === "mes") siguiente.setUTCMonth(siguiente.getUTCMonth() + 1);
  else if (granularidad === "trimestre") siguiente.setUTCMonth(siguiente.getUTCMonth() + 3);
  else if (granularidad === "semestre") siguiente.setUTCMonth(siguiente.getUTCMonth() + 6);
  else siguiente.setUTCFullYear(siguiente.getUTCFullYear() + 1);
  return siguiente;
}

export function validarRangoReporte(desde: string, hasta: string): boolean {
  return fechaValida(desde) && fechaValida(hasta) && desde <= hasta;
}

export function listarPeriodosReporte(
  desde: string,
  hasta: string,
  granularidad: GranularidadReporte,
): Array<{ periodo: string; etiqueta: string }> {
  const periodos: Array<{ periodo: string; etiqueta: string }> = [];
  const fin = new Date(`${hasta}T00:00:00Z`);
  for (let cursor = inicioPeriodo(desde, granularidad); cursor <= fin; cursor = avanzarPeriodo(cursor, granularidad)) {
    if (periodos.length >= 600) throw new Error("El rango supera el máximo de 600 períodos. Ajusta las fechas o usa una agrupación más amplia.");
    periodos.push(periodoDesdeInicio(cursor, granularidad));
  }
  return periodos;
}

type VentaReporte = { fecha: string; tipoLinea: string; precioVentaTotal: string | number };
type CompraReporte = { fechaLlegada: string | null; cantidadRecibida: string | number | null; precioCompraRegistrado: string | number | null };
type CreditoReporte = { fechaFactura: string; valorCredito: string | number; valorAbonado: string | number };

function centavos(valor: unknown) {
  const numero = Number(valor ?? 0);
  if (!Number.isFinite(numero)) throw new Error("Los valores del informe deben ser numéricos.");
  return Math.round(numero * 100);
}

export function resumirReporte(
  periodos: Array<{ periodo: string; etiqueta: string }>,
  granularidad: GranularidadReporte,
  ventas: VentaReporte[],
  compras: CompraReporte[],
  creditos: CreditoReporte[],
): PeriodoReporte[] {
  const resumen = new Map(periodos.map(({ periodo, etiqueta }) => [periodo, {
    periodo,
    etiqueta,
    ventasRegistradasCentavos: 0,
    comprasRecibidasCentavos: 0,
    creditosFacturadosCentavos: 0,
    saldoPendienteCentavos: 0,
    cantidadVentas: 0,
    cantidadCompras: 0,
    cantidadCreditos: 0,
    creditosPendientes: 0,
  }]));

  for (const venta of ventas) {
    if (venta.tipoLinea !== "venta" && venta.tipoLinea !== "manoobra") continue;
    const bucket = resumen.get(periodoDesdeInicio(inicioPeriodo(venta.fecha, granularidad), granularidad).periodo);
    if (!bucket) continue;
    bucket.ventasRegistradasCentavos += centavos(venta.precioVentaTotal);
    bucket.cantidadVentas++;
  }

  for (const compra of compras) {
    if (!compra.fechaLlegada) continue;
    const bucket = resumen.get(periodoDesdeInicio(inicioPeriodo(compra.fechaLlegada, granularidad), granularidad).periodo);
    if (!bucket) continue;
    const total = Math.round(Number(compra.cantidadRecibida ?? 0) * Number(compra.precioCompraRegistrado ?? 0) * 100);
    if (!Number.isFinite(total)) throw new Error("Los valores del informe deben ser numéricos.");
    bucket.comprasRecibidasCentavos += total;
    bucket.cantidadCompras++;
  }

  for (const credito of creditos) {
    const bucket = resumen.get(periodoDesdeInicio(inicioPeriodo(credito.fechaFactura, granularidad), granularidad).periodo);
    if (!bucket) continue;
    const valorCredito = centavos(credito.valorCredito);
    const pendiente = Math.max(0, valorCredito - centavos(credito.valorAbonado));
    bucket.creditosFacturadosCentavos += valorCredito;
    bucket.saldoPendienteCentavos += pendiente;
    bucket.cantidadCreditos++;
    if (pendiente > 0) bucket.creditosPendientes++;
  }

  return [...resumen.values()].map((bucket) => ({
    periodo: bucket.periodo,
    etiqueta: bucket.etiqueta,
    ventasRegistradas: bucket.ventasRegistradasCentavos / 100,
    comprasRecibidas: bucket.comprasRecibidasCentavos / 100,
    creditosFacturados: bucket.creditosFacturadosCentavos / 100,
    saldoPendienteActual: bucket.saldoPendienteCentavos / 100,
    cantidadVentas: bucket.cantidadVentas,
    cantidadCompras: bucket.cantidadCompras,
    cantidadCreditos: bucket.cantidadCreditos,
    creditosPendientes: bucket.creditosPendientes,
  }));
}

export function obtenerRangoMesCreditos(mes: string): RangoMes | null {
  const coincidencia = /^(\d{4})-(\d{2})$/.exec(mes);
  if (!coincidencia) return null;

  const anio = Number(coincidencia[1]);
  const numeroMes = Number(coincidencia[2]);
  if (anio < 1 || numeroMes < 1 || numeroMes > 12) return null;

  const esBisiesto = anio % 4 === 0 && (anio % 100 !== 0 || anio % 400 === 0);
  const diasPorMes = [31, esBisiesto ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return {
    desde: `${mes}-01`,
    hasta: `${mes}-${String(diasPorMes[numeroMes - 1]).padStart(2, "0")}`,
  };
}

type CreditoMes = { valorCredito: string | number; valorAbonado: string | number };

export function resumirCreditosMes(creditos: CreditoMes[]) {
  let totalCentavos = 0;
  let pendienteCentavos = 0;
  let cantidadPendientes = 0;

  for (const credito of creditos) {
    const valorCentavos = Math.round(Number(credito.valorCredito) * 100);
    const abonadoCentavos = Math.round(Number(credito.valorAbonado) * 100);
    if (!Number.isFinite(valorCentavos) || !Number.isFinite(abonadoCentavos)) {
      throw new Error("Los valores de los créditos deben ser numéricos.");
    }

    const pendiente = Math.max(0, valorCentavos - abonadoCentavos);
    totalCentavos += valorCentavos;
    pendienteCentavos += pendiente;
    if (pendiente > 0) cantidadPendientes++;
  }

  return {
    totalCreditosMes: totalCentavos / 100,
    saldoPendienteMes: pendienteCentavos / 100,
    cantidadCreditosMes: creditos.length,
    cantidadPendientesMes: cantidadPendientes,
  };
}
