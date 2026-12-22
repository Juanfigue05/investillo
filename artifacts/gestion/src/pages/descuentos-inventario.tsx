import { useEffect, useMemo, useState } from "react";
import { Layout } from "@/components/Layout";
import { coincideBusqueda, formatCantidadCO, formatCurrency, parseCantidad } from "@/lib/utils";
import { Eye, Pencil, Search, Trash2, X } from "lucide-react";
import {
  esOperacionEncoladaOffline,
  esOperacionOfflineNoGuardada,
  leerRespuestaApi,
} from "@/lib/respuesta-api";
import { toast } from "@/hooks/use-toast";

const API = `${import.meta.env.BASE_URL}api`.replace(/\/+/g, "/").replace(/\/$/, "");
const MOTIVOS = ["Producto dañado", "Arreglo para trabajador", "Pérdida", "Consumo interno", "Producto vencido", "Otro"];
type Producto = { id: number; nombre: string; codigo: string; marca?: string | null; tipo?: string | null; referencia?: string | null; adicional?: string | null; stockLocal: number; stockBodega: number; precioCompra: number; precioVentaSinIva: number };
type Registro = { id: number; operacionId: string; motivo: string; motivoOtro?: string | null; observacion?: string | null; productoId: number; productoNombre: string; productoCodigo: string; cantidad: number; cantidadLocal: number; cantidadBodega: number; precioCompra: number; precioVenta: number; creadoEn: string };

function obtenerClaveMes(fecha: string) {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Bogota",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date(fecha));
  const anio = partes.find((parte) => parte.type === "year")?.value;
  const mes = partes.find((parte) => parte.type === "month")?.value;
  return `${anio}-${mes}`;
}

function formatearMes(clave: string) {
  return new Intl.DateTimeFormat("es-CO", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${clave}-01T12:00:00Z`));
}

function formatearFecha(fecha: string) {
  return new Date(fecha).toLocaleString("es-CO", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "America/Bogota",
  });
}

export default function DescuentosInventario() {
  const [productos, setProductos] = useState<Producto[]>([]);
  const [registros, setRegistros] = useState<Registro[]>([]);
  const [busqueda, setBusqueda] = useState("");
  const [busquedaHistorial, setBusquedaHistorial] = useState("");
  const [cantidades, setCantidades] = useState<Record<number, string>>({});
  const [motivo, setMotivo] = useState(MOTIVOS[0]);
  const [motivoOtro, setMotivoOtro] = useState("");
  const [observacion, setObservacion] = useState("");
  const [mensaje, setMensaje] = useState("");
  const [cargando, setCargando] = useState(true);
  const [errorCarga, setErrorCarga] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [editando, setEditando] = useState<Registro | null>(null);
  const [detalle, setDetalle] = useState<Registro | null>(null);
  const [editCantidad, setEditCantidad] = useState("");
  const [editMotivo, setEditMotivo] = useState(MOTIVOS[0]);
  const [editOtro, setEditOtro] = useState("");
  const [editObservacion, setEditObservacion] = useState("");
  const [operacionEnCurso, setOperacionEnCurso] = useState(false);

  const cargar = async () => {
    setCargando(true);
    setErrorCarga("");
    try {
      const [productosRespuesta, historialRespuesta] = await Promise.all([
        leerRespuestaApi<Producto[]>(fetch(`${API}/inventario`)),
        leerRespuestaApi<Registro[]>(fetch(`${API}/descuentos-inventario`)),
      ]);
      if (!Array.isArray(productosRespuesta) || !Array.isArray(historialRespuesta)) {
        throw new Error("La respuesta del servidor no tiene el formato esperado.");
      }
      setProductos(productosRespuesta);
      setRegistros(historialRespuesta);
    } catch (error) {
      setErrorCarga(error instanceof Error ? error.message : String(error));
    } finally {
      setCargando(false);
    }
  };

  useEffect(() => { void cargar(); }, []);

  const productosVisibles = useMemo(
    () => productos.filter((producto) => coincideBusqueda(busqueda, producto.nombre, producto.codigo, producto.marca, producto.tipo, producto.referencia, producto.adicional)),
    [productos, busqueda],
  );

  const grupos = useMemo(() => {
    const porMotivo = new Map<string, Map<string, Registro[]>>();
    for (const registro of registros) {
      if (!coincideBusqueda(busquedaHistorial, registro.productoNombre, registro.productoCodigo, registro.motivo, registro.motivoOtro, registro.observacion)) continue;
      const porMes = porMotivo.get(registro.motivo) ?? new Map<string, Registro[]>();
      const claveMes = obtenerClaveMes(registro.creadoEn);
      porMes.set(claveMes, [...(porMes.get(claveMes) ?? []), registro]);
      porMotivo.set(registro.motivo, porMes);
    }

    return [...porMotivo.entries()]
      .map(([motivoGrupo, porMes]) => ({
        motivo: motivoGrupo,
        meses: [...porMes.entries()]
          .map(([mes, items]) => ({ mes, items: items.sort((a, b) => b.creadoEn.localeCompare(a.creadoEn)) }))
          .sort((a, b) => b.mes.localeCompare(a.mes)),
      }))
      .sort((a, b) => a.motivo.localeCompare(b.motivo, "es"));
  }, [registros, busquedaHistorial]);

  const guardar = async () => {
    if (guardando || operacionEnCurso) return;
    setMensaje("");
    const items = Object.entries(cantidades).filter(([, cantidad]) => cantidad.trim());
    if (!items.length) { setMensaje("Selecciona cantidades para uno o varios productos."); return; }
    if (motivo === "Otro" && !motivoOtro.trim()) { setMensaje("Especifica el motivo."); return; }
    setGuardando(true);
    try {
      await leerRespuestaApi(fetch(`${API}/descuentos-inventario`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          motivo,
          motivoOtro,
          observacion,
          items: items.map(([productoId, cantidad]) => ({ productoId: Number(productoId), cantidad: parseCantidad(cantidad) })),
        }),
      }));
      setCantidades({});
      setObservacion("");
      setMensaje("Descuento registrado.");
      await cargar();
    } catch (error) {
      if (esOperacionEncoladaOffline(error)) {
        setCantidades({});
        setObservacion("");
        setMensaje("");
        return;
      }
      if (esOperacionOfflineNoGuardada(error)) return;
      const descripcion = error instanceof Error ? error.message : "No se pudo guardar";
      setMensaje(descripcion);
      toast({ title: "No se pudo guardar el descuento", description: descripcion, variant: "destructive" });
    } finally {
      setGuardando(false);
    }
  };

  const eliminar = async (registro: Registro) => {
    if (guardando || operacionEnCurso || !window.confirm(`¿Devolver ${formatCantidadCO(registro.cantidad)} unidades de ${registro.productoNombre} al inventario?`)) return;
    setOperacionEnCurso(true);
    try {
      await leerRespuestaApi(fetch(`${API}/descuentos-inventario/${registro.id}`, { method: "DELETE" }));
      await cargar();
    } catch (error) {
      if (esOperacionEncoladaOffline(error)) {
        setRegistros((prev) => prev.filter((item) => item.id !== registro.id));
        return;
      }
      if (esOperacionOfflineNoGuardada(error)) return;
      const descripcion = error instanceof Error ? error.message : "No se pudo eliminar";
      setMensaje(descripcion);
      toast({ title: "No se pudo eliminar el descuento", description: descripcion, variant: "destructive" });
    } finally {
      setOperacionEnCurso(false);
    }
  };

  const guardarEdicion = async () => {
    if (!editando || guardando || operacionEnCurso) return;
    setOperacionEnCurso(true);
    try {
      await leerRespuestaApi(fetch(`${API}/descuentos-inventario/${editando.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cantidad: parseCantidad(editCantidad), motivo: editMotivo, motivoOtro: editOtro, observacion: editObservacion }),
      }));
      setEditando(null);
      await cargar();
    } catch (error) {
      if (esOperacionEncoladaOffline(error)) {
        setRegistros((prev) => prev.map((item) => item.id === editando.id
          ? { ...item, cantidad: parseCantidad(editCantidad), motivo: editMotivo, motivoOtro: editOtro, observacion: editObservacion }
          : item));
        setEditando(null);
        return;
      }
      if (esOperacionOfflineNoGuardada(error)) return;
      const descripcion = error instanceof Error ? error.message : "No se pudo editar";
      setMensaje(descripcion);
      toast({ title: "No se pudo editar el descuento", description: descripcion, variant: "destructive" });
    } finally {
      setOperacionEnCurso(false);
    }
  };

  return (
    <Layout>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-display font-bold">Descuentos de inventario</h1>
          <p className="text-sm text-muted-foreground mt-1">Se descuenta primero de Local y luego de Bodega. Admite cualquier cantidad positiva con hasta 3 decimales.</p>
        </div>
        {errorCarga && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">
            <span>No se pudieron cargar el inventario y el historial de descuentos: {errorCarga}</span>
            <button type="button" onClick={() => void cargar()} disabled={cargando} className="rounded-lg border border-destructive/40 px-3 py-1.5 font-medium disabled:opacity-50">
              {cargando ? "Reintentando..." : "Reintentar"}
            </button>
          </div>
        )}

        <section className="bg-card border border-border rounded-xl p-4 sm:p-5 space-y-4">
          <div className="grid sm:grid-cols-2 gap-3">
            <label className="text-sm">Motivo
              <select value={motivo} onChange={(event) => setMotivo(event.target.value)} className="mt-1 w-full bg-background border border-border rounded-lg px-3 py-2">
                {MOTIVOS.map((opcion) => <option key={opcion}>{opcion}</option>)}
              </select>
            </label>
            {motivo === "Otro" && <label className="text-sm">Especifica el motivo
              <input value={motivoOtro} onChange={(event) => setMotivoOtro(event.target.value)} className="mt-1 w-full bg-background border border-border rounded-lg px-3 py-2" />
            </label>}
          </div>
          <label className="text-sm">Observación
            <textarea value={observacion} onChange={(event) => setObservacion(event.target.value)} rows={2} className="mt-1 w-full bg-background border border-border rounded-lg px-3 py-2" />
          </label>
          <div className="relative">
            <Search className="absolute left-3 top-2.5 w-4 h-4" />
            <input value={busqueda} onChange={(event) => setBusqueda(event.target.value)} placeholder="Buscar producto" className="w-full pl-9 bg-background border border-border rounded-lg px-3 py-2" />
          </div>
          <div className="max-h-64 overflow-auto divide-y divide-border">
            {productosVisibles.map((producto) => (
              <div key={producto.id} className="flex min-w-0 items-center justify-between gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-medium">{producto.nombre}</p>
                  <p className="text-xs text-muted-foreground break-words">{producto.codigo} · Local {formatCantidadCO(producto.stockLocal)} · Bodega {formatCantidadCO(producto.stockBodega)}</p>
                </div>
                <input value={cantidades[producto.id] || ""} onChange={(event) => setCantidades((actual) => ({ ...actual, [producto.id]: event.target.value }))} aria-label={`Cantidad a descontar para ${producto.nombre}`} placeholder="Cantidad" inputMode="decimal" className="w-24 shrink-0 text-right bg-background border border-border rounded-lg px-2 py-1.5" />
              </div>
            ))}
          </div>
          {Object.entries(cantidades).filter(([, cantidad]) => cantidad.trim()).map(([id, texto]) => (
            <div key={id} className="text-xs border border-border rounded-lg p-3 flex justify-between gap-3">
              <div>
                <p>Escribiste <strong>{texto}</strong>; se interpretará como <strong>{formatCantidadCO(parseCantidad(texto))}</strong>.</p>
                <p className="text-muted-foreground">El sistema descontará primero de Local y completará desde Bodega.</p>
              </div>
              <button type="button" title="Quitar" onClick={() => setCantidades((actual) => { const siguiente = { ...actual }; delete siguiente[Number(id)]; return siguiente; })}>
                <Trash2 className="w-4 h-4 text-destructive" />
              </button>
            </div>
          ))}
          {mensaje && <p className="text-sm text-primary">{mensaje}</p>}
          <button type="button" onClick={() => void guardar()} disabled={guardando} className="px-4 py-2 rounded-lg bg-primary text-primary-foreground disabled:opacity-50">
            {guardando ? "Guardando..." : "Registrar descuento"}
          </button>
        </section>

        <section className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <h2 className="text-xl font-bold">Historial</h2>
            <div className="relative w-full sm:max-w-sm">
              <Search className="absolute left-3 top-2.5 w-4 h-4 text-muted-foreground" />
              <input value={busquedaHistorial} onChange={(event) => setBusquedaHistorial(event.target.value)} placeholder="Buscar producto u observación..." className="w-full pl-9 bg-background border border-border rounded-lg px-3 py-2 text-sm" />
            </div>
          </div>
          {!cargando && !errorCarga && grupos.length === 0 && <p className="text-sm text-muted-foreground bg-card border border-border rounded-xl p-5">No hay descuentos que coincidan con la búsqueda.</p>}
          {grupos.map((grupo) => (
            <section key={grupo.motivo} className="space-y-3">
              <h3 className="font-semibold text-lg">{grupo.motivo}</h3>
              {grupo.meses.map(({ mes, items }) => (
                <details key={mes} open className="bg-card border border-border rounded-xl overflow-hidden">
                  <summary className="cursor-pointer p-3 sm:p-4 bg-muted/40 border-b border-border font-medium capitalize flex flex-wrap items-center justify-between gap-2">
                    <span>{formatearMes(mes)}</span>
                    <span className="text-xs text-muted-foreground">{items.length} registro{items.length === 1 ? "" : "s"}</span>
                  </summary>
                  <div className="overflow-x-auto">
                    <table className="mobile-card-table w-full text-sm">
                      <thead><tr className="bg-muted text-left">
                        <th className="p-3">Fecha</th><th className="p-3">Producto</th><th className="p-3">Cantidad</th>
                        <th className="p-3">P. compra</th><th className="p-3">P. venta</th><th className="p-3">Total compra</th>
                        <th className="p-3">Total venta</th><th className="p-3">Acciones</th>
                      </tr></thead>
                      <tbody>
                        {items.map((registro) => (
                          <tr key={registro.id} className="border-t border-border">
                            <td data-label="Fecha" className="p-3 whitespace-nowrap">{formatearFecha(registro.creadoEn)}</td>
                            <td data-label="Producto" className="p-3"><span className="font-medium">{registro.productoNombre}</span><span className="block text-xs text-muted-foreground">{registro.productoCodigo}</span></td>
                            <td data-label="Cantidad" className="p-3">{formatCantidadCO(registro.cantidad)}</td>
                            <td data-label="P. compra" className="p-3">{formatCurrency(registro.precioCompra)}</td>
                            <td data-label="P. venta" className="p-3">{formatCurrency(registro.precioVenta)}</td>
                            <td data-label="Total compra" className="p-3">{formatCurrency(registro.cantidad * registro.precioCompra)}</td>
                            <td data-label="Total venta" className="p-3">{formatCurrency(registro.cantidad * registro.precioVenta)}</td>
                            <td data-label="Acciones" className="p-3">
                              <div className="flex gap-2">
                                <button type="button" title="Ver detalles" aria-label={`Ver detalles del descuento de ${registro.productoNombre}`} onClick={() => setDetalle(registro)} className="rounded-md p-1.5 hover:bg-primary/10 hover:text-primary"><Eye className="w-4 h-4" /></button>
                                <button type="button" title="Editar descuento" aria-label={`Editar descuento de ${registro.productoNombre}`} onClick={() => { setEditando(registro); setEditCantidad(String(registro.cantidad)); setEditMotivo(registro.motivo); setEditOtro(registro.motivoOtro || ""); setEditObservacion(registro.observacion || ""); }} className="rounded-md p-1.5 hover:bg-primary/10 hover:text-primary"><Pencil className="w-4 h-4" /></button>
                                <button type="button" title="Eliminar descuento y devolver al inventario" aria-label={`Eliminar descuento de ${registro.productoNombre}`} onClick={() => void eliminar(registro)} className="rounded-md p-1.5 hover:bg-destructive/10"><Trash2 className="w-4 h-4 text-destructive" /></button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot><tr className="border-t-2 border-border font-bold">
                        <td data-label="Totales" className="p-3">Totales</td>
                        <td />
                        <td data-label="Cantidad" className="p-3">{formatCantidadCO(items.reduce((total, registro) => total + registro.cantidad, 0))}</td>
                        <td /><td />
                        <td data-label="Total compra" className="p-3">{formatCurrency(items.reduce((total, registro) => total + registro.cantidad * registro.precioCompra, 0))}</td>
                        <td data-label="Total venta" className="p-3">{formatCurrency(items.reduce((total, registro) => total + registro.cantidad * registro.precioVenta, 0))}</td>
                        <td />
                      </tr></tfoot>
                    </table>
                  </div>
                </details>
              ))}
            </section>
          ))}
        </section>

        {detalle && (
          <div className="fixed inset-0 z-[100] bg-black/60 flex items-center justify-center p-4" onClick={() => setDetalle(null)}>
            <div role="dialog" aria-modal="true" aria-labelledby="detalle-descuento-titulo" className="bg-card border border-border rounded-xl p-5 w-full max-w-lg max-h-[90vh] overflow-y-auto space-y-4" onClick={(event) => event.stopPropagation()}>
              <div className="flex items-start justify-between gap-3">
                <div><h2 id="detalle-descuento-titulo" className="font-bold text-lg">Detalle del descuento</h2><p className="text-sm text-muted-foreground">{formatearFecha(detalle.creadoEn)}</p></div>
                <button type="button" title="Cerrar" onClick={() => setDetalle(null)}><X className="w-5 h-5" /></button>
              </div>
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                <div><dt className="text-muted-foreground">Motivo</dt><dd className="font-medium">{detalle.motivo}</dd></div>
                {detalle.motivo === "Otro" && <div><dt className="text-muted-foreground">Motivo especificado</dt><dd className="font-medium">{detalle.motivoOtro || "—"}</dd></div>}
                <div><dt className="text-muted-foreground">Producto</dt><dd className="font-medium break-words">{detalle.productoNombre}</dd></div>
                <div><dt className="text-muted-foreground">Código</dt><dd className="font-medium">{detalle.productoCodigo || "—"}</dd></div>
                <div><dt className="text-muted-foreground">Cantidad descontada</dt><dd className="font-medium">{formatCantidadCO(detalle.cantidad)}</dd></div>
                <div><dt className="text-muted-foreground">Precio de compra / venta</dt><dd className="font-medium">{formatCurrency(detalle.precioCompra)} / {formatCurrency(detalle.precioVenta)}</dd></div>
                <div><dt className="text-muted-foreground">Valor compra / venta</dt><dd className="font-medium">{formatCurrency(detalle.cantidad * detalle.precioCompra)} / {formatCurrency(detalle.cantidad * detalle.precioVenta)}</dd></div>
                <div><dt className="text-muted-foreground">Descontado de Local / Bodega</dt><dd className="font-medium">{formatCantidadCO(detalle.cantidadLocal)} / {formatCantidadCO(detalle.cantidadBodega)}</dd></div>
                <div className="sm:col-span-2"><dt className="text-muted-foreground">Observación</dt><dd className="font-medium whitespace-pre-wrap break-words">{detalle.observacion?.trim() || "Sin observación"}</dd></div>
                <div className="sm:col-span-2"><dt className="text-muted-foreground">Identificador de operación</dt><dd className="font-mono text-xs break-all">{detalle.operacionId}</dd></div>
              </dl>
            </div>
          </div>
        )}

        {editando && (
          <div className="fixed inset-0 z-[100] bg-black/60 flex items-center justify-center p-4" onClick={() => setEditando(null)}>
            <div role="dialog" aria-modal="true" aria-labelledby="editar-descuento-titulo" className="bg-card border border-border rounded-xl p-5 w-full max-w-md space-y-3" onClick={(event) => event.stopPropagation()}>
              <div className="flex justify-between"><h2 id="editar-descuento-titulo" className="font-bold">Editar descuento</h2><button type="button" title="Cerrar" onClick={() => setEditando(null)}><X className="w-5 h-5" /></button></div>
              <p className="text-sm text-muted-foreground">{editando.productoNombre}</p>
              <label className="text-sm block">Cantidad<input inputMode="decimal" value={editCantidad} onChange={(event) => setEditCantidad(event.target.value)} className="mt-1 w-full bg-background border border-border rounded-lg px-3 py-2" /></label>
              <label className="text-sm block">Motivo<select value={editMotivo} onChange={(event) => setEditMotivo(event.target.value)} className="mt-1 w-full bg-background border border-border rounded-lg px-3 py-2">{MOTIVOS.map((opcion) => <option key={opcion}>{opcion}</option>)}</select></label>
              {editMotivo === "Otro" && <input value={editOtro} onChange={(event) => setEditOtro(event.target.value)} placeholder="Especifica el motivo" className="w-full bg-background border border-border rounded-lg px-3 py-2" />}
              <label className="text-sm block">Observación<textarea value={editObservacion} onChange={(event) => setEditObservacion(event.target.value)} rows={2} className="mt-1 w-full bg-background border border-border rounded-lg px-3 py-2" /></label>
              <div className="flex justify-end gap-2"><button type="button" onClick={() => setEditando(null)} className="px-3 py-2 rounded-lg bg-muted">Cancelar</button><button type="button" onClick={() => void guardarEdicion()} className="px-3 py-2 rounded-lg bg-primary text-primary-foreground">Guardar cambios</button></div>
            </div>
          </div>
        )}
      </div>
    </Layout>
  );
}
