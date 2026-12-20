import { useEffect, useState } from "react";
import { Layout } from "@/components/Layout";
import { useGetDashboard, useGetAlertasStock } from "@workspace/api-client-react";
import { formatCurrency } from "@/lib/utils";
import { useQuery } from "@tanstack/react-query";
import {
  TrendingUp,
  CreditCard,
  AlertTriangle,
  PackageX,
  Activity,
  BarChart3,
  ShoppingCart,
  HandCoins,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
} from "recharts";
import { fechaHoyColombia, fechaColombia } from "@/lib/utils";
import { InstallAppCard } from "@/components/InstallAppCard";
import {
  guardarProductosAlertaColapsados,
  leerProductosAlertaColapsados,
} from "@/lib/dashboard-analisis";
import { leerRespuestaApi } from "@/lib/respuesta-api";

const API = `${import.meta.env.BASE_URL}api`.replace(/\/+/g, "/").replace(/\/$/, "");
const GRANULARIDADES = [
  { valor: "dia", etiqueta: "Por día", dias: 30 },
  { valor: "semana", etiqueta: "Por semana", dias: 84 },
  { valor: "mes", etiqueta: "Por mes", dias: 365 },
  { valor: "trimestre", etiqueta: "Cada 3 meses", dias: 730 },
  { valor: "semestre", etiqueta: "Cada 6 meses", dias: 1095 },
  { valor: "anio", etiqueta: "Por año", dias: 1825 },
] as const;
type Granularidad = typeof GRANULARIDADES[number]["valor"];
type PestanaReporte = "ventas" | "compras" | "combinado";
type DatoReporte = {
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
type ReporteDashboard = {
  periodos: DatoReporte[];
  resumen: {
    ventasRegistradas: number;
    comprasRecibidas: number;
    creditosFacturados: number;
    saldoPendienteActual: number;
    cantidadVentas: number;
    cantidadCompras: number;
    cantidadCreditos: number;
    creditosPendientes: number;
    diferenciaVentasCompras: number;
  };
};

function obtenerRangoInicial(granularidad: Granularidad) {
  const hoy = fechaHoyColombia();
  const fechaDesde = new Date(`${hoy}T12:00:00Z`);
  const dias = GRANULARIDADES.find((item) => item.valor === granularidad)?.dias ?? 365;
  fechaDesde.setUTCDate(fechaDesde.getUTCDate() - dias + 1);
  return { desde: fechaColombia(fechaDesde), hasta: hoy };
}

function esRangoValido(desde: string, hasta: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(desde) && /^\d{4}-\d{2}-\d{2}$/.test(hasta) && desde <= hasta;
}

const CustomTooltip = ({ active, payload, label }: any) => {
  if (active && payload && payload.length) {
    return (
      <div className="bg-card border border-border rounded-xl p-3 shadow-xl text-sm">
        <p className="font-medium text-foreground mb-2">{label}</p>
        {payload.map((entry: any) => (
          <p key={entry.name} style={{ color: entry.color }}>
            {entry.name}: {formatCurrency(entry.value)}
          </p>
        ))}
      </div>
    );
  }
  return null;
};

export default function Dashboard() {
  const [pestanaReporte, setPestanaReporte] = useState<PestanaReporte>("ventas");
  const [granularidad, setGranularidad] = useState<Granularidad>("mes");
  const [rangoReporte, setRangoReporte] = useState(() => obtenerRangoInicial("mes"));
  const [productosAgotandoColapsados, setProductosAgotandoColapsados] = useState(leerProductosAlertaColapsados);
  const {
    data: dashboard,
    isLoading,
    isFetching,
    error: dashboardError,
    refetch: refetchDashboard,
  } = useGetDashboard();
  const { data: alertas } = useGetAlertasStock();

  useEffect(() => {
    guardarProductosAlertaColapsados(productosAgotandoColapsados);
  }, [productosAgotandoColapsados]);

  const rangoValido = esRangoValido(rangoReporte.desde, rangoReporte.hasta);
  const reporteQuery = useQuery({
    queryKey: ["/api/dashboard/reportes", granularidad, rangoReporte.desde, rangoReporte.hasta],
    enabled: rangoValido,
    queryFn: ({ signal }) => {
      const parametros = new URLSearchParams({
        desde: rangoReporte.desde,
        hasta: rangoReporte.hasta,
        granularidad,
      });
      return leerRespuestaApi<ReporteDashboard>(
        fetch(`${API}/dashboard/reportes?${parametros.toString()}`, { signal }),
      );
    },
  });
  const reporte = reporteQuery.data;
  const datosGrafico = reporte?.periodos ?? [];
  const opcionesPestanas: Array<{ id: PestanaReporte; titulo: string }> = [
    { id: "ventas", titulo: "Informe de ventas" },
    { id: "compras", titulo: "Informe de compras" },
    { id: "combinado", titulo: "Combinado" },
  ];

  if (isLoading && !dashboard) {
    return (
      <Layout>
        <div className="flex items-center justify-center h-full">
          <div className="w-8 h-8 border-4 border-primary border-t-transparent rounded-full animate-spin"></div>
        </div>
      </Layout>
    );
  }

  if (!dashboard) {
    return (
      <Layout>
        <div className="flex min-h-[40vh] flex-col items-center justify-center gap-4 p-6 text-center">
          <p role="alert" className="text-sm text-destructive">
            {dashboardError instanceof Error
              ? dashboardError.message
              : "No se pudo cargar el resumen del sistema."}
          </p>
          <button
            type="button"
            onClick={() => void refetchDashboard()}
            disabled={isFetching}
            className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
          >
            {isFetching ? "Reintentando..." : "Reintentar"}
          </button>
        </div>
      </Layout>
    );
  }

  const statCards = [
    {
      title: "Ventas Hoy",
      value: formatCurrency(dashboard.totalVentasHoy),
      subtitle: `${dashboard.ventasHoy} transacciones`,
      icon: TrendingUp,
      color: "text-green-500",
      bg: "bg-green-500/10",
    },
    {
      title: "Créditos pendientes",
      value: formatCurrency(dashboard.noDeben),
      subtitle: `${dashboard.cantidadCreditos ?? 0} pendiente${(dashboard.cantidadCreditos ?? 0) === 1 ? "" : "s"}`,
      icon: CreditCard,
      color: "text-blue-500",
      bg: "bg-blue-500/10",
    },
    {
      title: "Nos Debe",
      value: formatCurrency(dashboard.totalNosDebe),
      subtitle: `${dashboard.cantidadNosDebe ?? 0} pendiente${(dashboard.cantidadNosDebe ?? 0) === 1 ? "" : "s"}`,
      icon: HandCoins,
      color: "text-cyan-500",
      bg: "bg-cyan-500/10",
    },
    {
      title: "Total Compras",
      value: formatCurrency(dashboard.totalComprasRecibidas ?? 0),
      subtitle: "Invertido en inventario",
      icon: ShoppingCart,
      color: "text-purple-500",
      bg: "bg-purple-500/10",
    },
    {
      title: "Alertas de Stock",
      value: dashboard.productosAlerta.toString(),
      subtitle: "Productos por agotarse",
      icon: AlertTriangle,
      color: "text-orange-500",
      bg: "bg-orange-500/10",
    },
  ];

  return (
    <Layout>
      <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
        {/* Stats Grid — responsive */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 lg:gap-4">
          {statCards.map((stat, i) => {
            const Icon = stat.icon;
            return (
              <div
                key={i}
                className="bg-card rounded-2xl p-4 lg:p-5 border border-border shadow-lg shadow-black/20 hover:shadow-xl transition-all duration-300 hover:-translate-y-1"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-muted-foreground text-xs font-medium leading-tight">{stat.title}</p>
                    <h3 className="text-base sm:text-xl lg:text-2xl font-display font-bold mt-1 text-foreground leading-tight break-words [overflow-wrap:anywhere]">{stat.value}</h3>
                  </div>
                  <div className={`w-9 h-9 lg:w-10 lg:h-10 rounded-xl flex items-center justify-center flex-shrink-0 ${stat.bg}`}>
                    <Icon className={`w-4 h-4 lg:w-5 lg:h-5 ${stat.color}`} />
                  </div>
                </div>
                <div className="mt-3 flex items-center gap-1 text-xs text-muted-foreground">
                  <Activity className="w-3 h-3 flex-shrink-0" />
                  <span className="truncate">{stat.subtitle}</span>
                </div>
              </div>
            );
          })}
          <InstallAppCard />
        </div>

        <section className="bg-card border border-border rounded-2xl shadow-lg overflow-hidden">
          <div role="tablist" aria-label="Informes del dashboard" className="flex overflow-x-auto border-b border-border">
            {opcionesPestanas.map((opcion) => (
              <button
                key={opcion.id}
                type="button"
                role="tab"
                aria-selected={pestanaReporte === opcion.id}
                onClick={() => setPestanaReporte(opcion.id)}
                className={`shrink-0 px-4 py-3 text-sm font-semibold border-b-2 transition-colors ${pestanaReporte === opcion.id ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}
              >
                {opcion.titulo}
              </button>
            ))}
          </div>

          <div className="p-4 lg:p-6 space-y-5">
            <div className="flex flex-col xl:flex-row xl:items-end xl:justify-between gap-4">
              <div className="max-w-2xl">
                <h3 className="font-bold text-foreground">
                  {opcionesPestanas.find((opcion) => opcion.id === pestanaReporte)?.titulo}
                </h3>
                <p className="text-xs text-muted-foreground mt-1">
                  {pestanaReporte === "ventas" && "Ventas de productos y servicios registradas. Los créditos facturados y su saldo actual se muestran aparte."}
                  {pestanaReporte === "compras" && "Costo de la mercancía recibida, calculado con la cantidad y el precio de compra registrados."}
                  {pestanaReporte === "combinado" && "Compara ventas registradas con compras recibidas. La diferencia no descuenta gastos ni incluye cartera pendiente."}
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="text-xs text-muted-foreground">Agrupar
                  <select value={granularidad} onChange={(event) => {
                    const nueva = event.target.value as Granularidad;
                    setGranularidad(nueva);
                    setRangoReporte(obtenerRangoInicial(nueva));
                  }} className="mt-1 block w-full bg-background border border-border px-3 py-2 rounded-lg text-sm text-foreground">
                    {GRANULARIDADES.map((item) => <option key={item.valor} value={item.valor}>{item.etiqueta}</option>)}
                  </select>
                </label>
                <label className="text-xs text-muted-foreground">Desde
                  <input type="date" value={rangoReporte.desde} max={rangoReporte.hasta} onChange={(event) => setRangoReporte((rango) => ({ ...rango, desde: event.target.value }))} className="mt-1 block w-full bg-background border border-border px-3 py-2 rounded-lg text-sm text-foreground" />
                </label>
                <label className="text-xs text-muted-foreground">Hasta
                  <input type="date" value={rangoReporte.hasta} min={rangoReporte.desde} max={fechaHoyColombia()} onChange={(event) => setRangoReporte((rango) => ({ ...rango, hasta: event.target.value }))} className="mt-1 block w-full bg-background border border-border px-3 py-2 rounded-lg text-sm text-foreground" />
                </label>
              </div>
            </div>

            {reporteQuery.isError && <p role="alert" className="text-sm text-destructive">{reporteQuery.error instanceof Error ? reporteQuery.error.message : "No se pudo cargar el informe."}</p>}
            {!rangoValido && <p role="alert" className="text-sm text-destructive">Selecciona un rango de fechas válido.</p>}

            {reporte && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
                  {(pestanaReporte === "ventas" ? [
                    { titulo: "Ventas registradas", valor: reporte.resumen.ventasRegistradas, detalle: `${reporte.resumen.cantidadVentas} registros`, icono: TrendingUp, clase: "text-green-500 bg-green-500/10" },
                    { titulo: "Créditos facturados", valor: reporte.resumen.creditosFacturados, detalle: `${reporte.resumen.cantidadCreditos} créditos en el período`, icono: CreditCard, clase: "text-blue-500 bg-blue-500/10" },
                    { titulo: "Saldo pendiente actual", valor: reporte.resumen.saldoPendienteActual, detalle: `${reporte.resumen.creditosPendientes} créditos con saldo`, icono: HandCoins, clase: "text-cyan-500 bg-cyan-500/10" },
                  ] : pestanaReporte === "compras" ? [
                    { titulo: "Compras recibidas", valor: reporte.resumen.comprasRecibidas, detalle: `${reporte.resumen.cantidadCompras} llegadas registradas`, icono: ShoppingCart, clase: "text-purple-500 bg-purple-500/10" },
                  ] : [
                    { titulo: "Ventas registradas", valor: reporte.resumen.ventasRegistradas, detalle: "Productos y servicios; no incluye cartera pendiente", icono: TrendingUp, clase: "text-green-500 bg-green-500/10" },
                    { titulo: "Compras recibidas", valor: reporte.resumen.comprasRecibidas, detalle: `${reporte.resumen.cantidadCompras} llegadas registradas`, icono: ShoppingCart, clase: "text-purple-500 bg-purple-500/10" },
                    { titulo: "Diferencia ventas − compras", valor: reporte.resumen.diferenciaVentasCompras, detalle: "No equivale a utilidad neta", icono: BarChart3, clase: "text-primary bg-primary/10" },
                  ]).map((tarjeta) => {
                    const Icono = tarjeta.icono;
                    return <div key={tarjeta.titulo} className="rounded-xl border border-border p-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0"><p className="text-xs text-muted-foreground">{tarjeta.titulo}</p><p className="mt-1 text-lg sm:text-xl font-bold break-words [overflow-wrap:anywhere]">{reporteQuery.isLoading ? "Cargando..." : formatCurrency(tarjeta.valor)}</p></div>
                        <span className={`rounded-lg p-2 ${tarjeta.clase}`}><Icono className="w-4 h-4" /></span>
                      </div>
                      <p className="mt-2 text-xs text-muted-foreground">{tarjeta.detalle}</p>
                    </div>;
                  })}
                </div>

                <div className="h-[280px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={datosGrafico} margin={{ top: 8, right: 8, left: 0, bottom: 4 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                      <XAxis dataKey="etiqueta" tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 10 }} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={18} />
                      <YAxis tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 10 }} axisLine={false} tickLine={false} tickFormatter={(valor) => `$${(Number(valor) / 1000).toFixed(0)}K`} width={48} />
                      <Tooltip content={<CustomTooltip />} cursor={{ fill: "hsl(var(--muted)/0.3)" }} />
                      <Legend iconType="circle" wrapperStyle={{ fontSize: "11px", color: "hsl(var(--muted-foreground))", paddingTop: "12px" }} />
                      {(pestanaReporte === "ventas" ? [
                        { clave: "ventasRegistradas", nombre: "Ventas registradas", color: "hsl(var(--chart-1, var(--primary)))" },
                        { clave: "creditosFacturados", nombre: "Créditos facturados", color: "hsl(var(--chart-2, 210 80% 55%))" },
                      ] : pestanaReporte === "compras" ? [
                        { clave: "comprasRecibidas", nombre: "Compras recibidas", color: "hsl(var(--chart-2, 270 70% 60%))" },
                      ] : [
                        { clave: "ventasRegistradas", nombre: "Ventas registradas", color: "hsl(var(--chart-1, var(--primary)))" },
                        { clave: "comprasRecibidas", nombre: "Compras recibidas", color: "hsl(var(--chart-2, 270 70% 60%))" },
                      ]).map((serie) => <Bar key={serie.clave} dataKey={serie.clave} name={serie.nombre} fill={serie.color} radius={[4, 4, 0, 0]} />)}
                    </BarChart>
                  </ResponsiveContainer>
                </div>

                <div className="overflow-x-auto border border-border rounded-xl">
                  <table className="w-full min-w-[520px] text-sm">
                    <thead className="bg-muted text-xs text-muted-foreground">
                      <tr><th className="px-3 py-2 text-left">Período</th>
                        {pestanaReporte !== "compras" && <th className="px-3 py-2 text-right">Ventas registradas</th>}
                        {pestanaReporte !== "ventas" && <th className="px-3 py-2 text-right">Compras recibidas</th>}
                        {pestanaReporte === "ventas" && <><th className="px-3 py-2 text-right">Créditos facturados</th><th className="px-3 py-2 text-right">Saldo pendiente actual</th></>}
                        {pestanaReporte === "combinado" && <th className="px-3 py-2 text-right">Diferencia</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {datosGrafico.map((fila) => <tr key={fila.periodo}>
                        <td className="px-3 py-2 capitalize">{fila.etiqueta}</td>
                        {pestanaReporte !== "compras" && <td className="px-3 py-2 text-right whitespace-nowrap">{formatCurrency(fila.ventasRegistradas)}</td>}
                        {pestanaReporte !== "ventas" && <td className="px-3 py-2 text-right whitespace-nowrap">{formatCurrency(fila.comprasRecibidas)}</td>}
                        {pestanaReporte === "ventas" && <><td className="px-3 py-2 text-right whitespace-nowrap">{formatCurrency(fila.creditosFacturados)}</td><td className="px-3 py-2 text-right whitespace-nowrap">{formatCurrency(fila.saldoPendienteActual)}</td></>}
                        {pestanaReporte === "combinado" && <td className="px-3 py-2 text-right whitespace-nowrap">{formatCurrency(fila.ventasRegistradas - fila.comprasRecibidas)}</td>}
                      </tr>)}
                    </tbody>
                  </table>
                </div>
              </>
            )}
            {reporteQuery.isLoading && <p className="text-center text-sm text-muted-foreground py-4">Cargando informe...</p>}
          </div>
        </section>

        {/* Alerts Section */}
        {alertas && alertas.length > 0 && (
          <div className="bg-destructive/10 border border-destructive/20 rounded-2xl overflow-hidden">
            <div className="flex items-center justify-between gap-3 p-4 lg:p-5 border-b border-destructive/20">
              <div className="flex items-center gap-3 min-w-0">
                <PackageX className="w-5 h-5 text-destructive flex-shrink-0" />
                <h3 className="text-sm lg:text-base font-bold text-destructive">Productos Agotándose ({alertas.length})</h3>
              </div>
              <button
                type="button"
                aria-expanded={!productosAgotandoColapsados}
                aria-controls={!productosAgotandoColapsados ? "productos-agotandose-lista" : undefined}
                onClick={() => setProductosAgotandoColapsados((colapsados) => !colapsados)}
                className="flex items-center gap-2 shrink-0 rounded-lg px-3 py-2 text-sm text-destructive hover:bg-destructive/10"
              >
                {productosAgotandoColapsados ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
                {productosAgotandoColapsados ? "Mostrar" : "Minimizar"}
              </button>
            </div>
            {!productosAgotandoColapsados && <div id="productos-agotandose-lista" className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead>
                  <tr className="bg-destructive/10 text-muted-foreground border-b border-destructive/20">
                    <th className="px-4 py-3 font-medium whitespace-nowrap">Referencia</th>
                    <th className="px-4 py-3 font-medium whitespace-nowrap">Producto</th>
                    <th className="px-4 py-3 font-medium whitespace-nowrap hidden sm:table-cell">Marca</th>
                    <th className="px-4 py-3 font-medium whitespace-nowrap text-right">Stock actual</th>
                    <th className="px-4 py-3 font-medium whitespace-nowrap text-right hidden sm:table-cell">Stock mínimo</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-destructive/10">
                  {alertas.map((prod) => (
                    <tr key={prod.id} className="hover:bg-destructive/5 transition-colors">
                      <td className="px-4 py-3 font-mono text-xs text-muted-foreground">
                        {prod.referencia || prod.codigo}
                      </td>
                      <td className="px-4 py-3 font-medium text-foreground">{prod.nombre}</td>
                      <td className="px-4 py-3 text-muted-foreground hidden sm:table-cell">{prod.marca || "—"}</td>
                      <td className="px-4 py-3 text-right font-bold text-destructive">
                        {typeof prod.stockActual === "number"
                          ? prod.stockActual.toLocaleString("es-CO", { maximumFractionDigits: 2 })
                          : prod.stockActual}
                      </td>
                      <td className="px-4 py-3 text-right text-muted-foreground hidden sm:table-cell">
                        {typeof prod.stockMinimo === "number"
                          ? prod.stockMinimo.toLocaleString("es-CO", { maximumFractionDigits: 2 })
                          : prod.stockMinimo}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>}
          </div>
        )}
      </div>
    </Layout>
  );
}
