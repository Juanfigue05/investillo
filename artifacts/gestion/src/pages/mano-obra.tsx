import { useState, useEffect } from "react";
import { Layout } from "@/components/Layout";
import { useGetTrabajadores, useCrearTrabajador } from "@workspace/api-client-react";
import { Users, Plus, ShieldCheck, X } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  esOperacionEncoladaOffline,
  esOperacionOfflineNoGuardada,
  leerRespuestaApi,
} from "@/lib/respuesta-api";
import { toast } from "@/hooks/use-toast";

const API = `${import.meta.env.BASE_URL}api`.replace(/\/+/g, "/").replace(/\/$/, "");

interface PerfilForm {
  nombre: string;
  obraElectronica: boolean;
  incluyeNomina: boolean;
  aplicaDescuento30: boolean;
  numeroSeguro: string;
  telefono: string;
  correo: string;
  eps: string;
  aplicaSeguro: boolean;
}

export default function Trabajadores() {
  const { data: trabajadores, isLoading } = useGetTrabajadores();
  const queryClient = useQueryClient();
  const crearTrabMutation = useCrearTrabajador();

  const [showAddTrab, setShowAddTrab] = useState(false);
  const [newTrabNombre, setNewTrabNombre] = useState("");
  const [newTrabAplicaSeguro, setNewTrabAplicaSeguro] = useState(false);
  const [categoriaTrabajador, setCategoriaTrabajador] = useState<"activo" | "inactivo">("activo");
  const [trabajadorDetalleId, setTrabajadorDetalleId] = useState<number | null>(null);

  // Antes había UN solo perfilForm (para el trabajador expandido). Ahora es un mapa: uno por cada trabajador.
  const [perfilForms, setPerfilForms] = useState<Record<number, PerfilForm>>({});
  const [guardandoPerfilId, setGuardandoPerfilId] = useState<number | null>(null);

  const [cambiandoEstadoId, setCambiandoEstadoId] = useState<number | null>(null);

  const invalidar = () => queryClient.invalidateQueries({ queryKey: ["/api/trabajadores"] });

  // Al llegar la lista de trabajadores, arma el formulario de perfil de TODOS de una vez
  // (antes esto solo pasaba para el único trabajador que se hacía clic para expandir).
  useEffect(() => {
    if (!trabajadores) return;
    setPerfilForms((prev) => {
      const nuevos = { ...prev };
      trabajadores.forEach((t: any) => {
        if (!nuevos[t.id]) {
          nuevos[t.id] = {
            nombre: t.nombre,
              obraElectronica: Boolean(t.obraElectronica),
              incluyeNomina: t.incluyeNomina !== false,
              aplicaDescuento30: t.aplicaDescuento30 !== false,
            numeroSeguro: t.numeroSeguro || "",
            telefono: t.telefono || "",
            correo: t.correo || "",
            eps: t.eps || "",
            aplicaSeguro: Boolean(t.aplicaSeguro),
          };
        }
      });
      return nuevos;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trabajadores]);

  const handleAddTrab = () => {
    if (!newTrabNombre.trim()) return;
    crearTrabMutation.mutate(
      { data: { nombre: newTrabNombre.trim(), descuentoSeguro: 0, descuentoOtros: 0, aplicaSeguro: newTrabAplicaSeguro } as any },
      { onSuccess: () => { invalidar(); setShowAddTrab(false); setNewTrabNombre(""); setNewTrabAplicaSeguro(false); } }
    );
  };

  const cambiarEstadoTrabajador = async (id: number, activo: boolean) => {
    const trabajador = trabajadores?.find((item: any) => item.id === id);
    if (!trabajador) return;
    if (!activo && !window.confirm(
      `¿Desactivar a ${trabajador.nombre}? Sus registros históricos se conservarán, pero no se podrá asignar a nuevas operaciones.`,
    )) return;

    setCambiandoEstadoId(id);
    try {
      await leerRespuestaApi(fetch(`${API}/trabajadores/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ activo }),
      }));
      await invalidar();
      toast({
        title: activo ? "Trabajador activado" : "Trabajador desactivado",
        description: `${trabajador.nombre} ${activo ? "está disponible para nuevas operaciones." : "se conserva en los registros históricos."}`,
      });
    } catch (error) {
      if (esOperacionEncoladaOffline(error)) {
        await invalidar();
        return;
      }
      if (esOperacionOfflineNoGuardada(error)) return;
      toast({
        title: "No se pudo cambiar el estado",
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    } finally {
      setCambiandoEstadoId(null);
    }
  };

  const actualizarCampoPerfil = (id: number, cambios: Partial<PerfilForm>) => {
    setPerfilForms((prev) => ({ ...prev, [id]: { ...prev[id], ...cambios } }));
  };

  const guardarPerfil = async (id: number) => {
    const form = perfilForms[id];
    if (!form) return;
    setGuardandoPerfilId(id);
    try {
      await leerRespuestaApi(fetch(`${API}/trabajadores/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      }));
      invalidar();
    } catch (error) {
      if (esOperacionEncoladaOffline(error)) {
        await invalidar();
        return;
      }
      if (esOperacionOfflineNoGuardada(error)) return;
      toast({
        title: "No se pudo guardar el perfil",
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    } finally {
      setGuardandoPerfilId(null);
    }
  };

  const trabajadoresCategoria = (trabajadores ?? []).filter((trabajador: any) =>
    categoriaTrabajador === "activo"
      ? trabajador.activo !== false
      : trabajador.activo === false,
  );
  const trabajadorDetalle = trabajadores?.find(
    (trabajador: any) => trabajador.id === trabajadorDetalleId,
  );

  return (
    <Layout>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div>
            <h1 className="text-2xl lg:text-3xl font-display font-bold text-foreground">Trabajadores</h1>
            <p className="text-muted-foreground mt-1 text-sm">Perfil, estado y configuración de descuentos de cada trabajador.</p>
          </div>
          <button
            onClick={() => { setShowAddTrab(!showAddTrab); setNewTrabNombre(""); setNewTrabAplicaSeguro(false); }}
            className="flex items-center gap-2 px-5 py-2.5 bg-primary text-primary-foreground rounded-xl font-medium hover:bg-primary/90 transition-all shadow-lg shadow-primary/20 text-sm"
          >
            <Plus className="w-4 h-4" />
            Agregar Trabajador
          </button>
        </div>

        {showAddTrab && (
          <div className="bg-card border border-border rounded-2xl p-5 shadow-xl space-y-3 animate-in fade-in slide-in-from-top-2">
            <input
              autoFocus type="text" placeholder="Nombre del nuevo trabajador"
              value={newTrabNombre} onChange={(e) => setNewTrabNombre(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleAddTrab()}
              className="w-full bg-background border border-border px-4 py-2.5 rounded-xl focus:ring-2 focus:ring-primary outline-none text-sm"
            />
            <label className="flex items-center gap-2 text-sm text-foreground">
              <input type="checkbox" checked={newTrabAplicaSeguro} onChange={(e) => setNewTrabAplicaSeguro(e.target.checked)} className="accent-primary" />
              Aplica descuento de seguro
            </label>
            <div className="flex gap-2">
              <button onClick={handleAddTrab} disabled={crearTrabMutation.isPending} className="px-4 py-2 bg-primary text-primary-foreground rounded-xl font-medium hover:bg-primary/90 transition-colors text-sm">Guardar</button>
              <button onClick={() => setShowAddTrab(false)} className="px-4 py-2 bg-muted text-foreground rounded-xl font-medium hover:bg-muted/80 transition-colors text-sm border border-border">Cancelar</button>
            </div>
          </div>
        )}

        {isLoading ? (
          <div className="text-center py-10 text-muted-foreground text-sm">Cargando trabajadores...</div>
        ) : (
          <>
            <div className="flex flex-wrap gap-2 border-b border-border pb-3">
              <button
                type="button"
                onClick={() => setCategoriaTrabajador("activo")}
                aria-pressed={categoriaTrabajador === "activo"}
                className={`rounded-lg px-4 py-2 text-sm font-medium ${categoriaTrabajador === "activo" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground"}`}
              >
                Activos ({(trabajadores ?? []).filter((trabajador: any) => trabajador.activo !== false).length})
              </button>
              <button
                type="button"
                onClick={() => setCategoriaTrabajador("inactivo")}
                aria-pressed={categoriaTrabajador === "inactivo"}
                className={`rounded-lg px-4 py-2 text-sm font-medium ${categoriaTrabajador === "inactivo" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground"}`}
              >
                Inactivos ({(trabajadores ?? []).filter((trabajador: any) => trabajador.activo === false).length})
              </button>
            </div>

            <div className="space-y-2">
              {trabajadoresCategoria.map((t: any) => (
                <article key={t.id} className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3 rounded-xl border border-border bg-card p-3 shadow-sm sm:flex">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/10 font-bold text-primary">
                    {t.nombre.charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="break-words font-medium text-foreground">{t.nombre}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      <span className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${t.activo === false ? "bg-muted text-muted-foreground" : "bg-emerald-500/10 text-emerald-500"}`}>
                        {t.activo === false ? "Inactivo" : "Activo"}
                      </span>
                      {t.aplicaSeguro && <span className="text-[11px] text-emerald-500">Seguro habilitado</span>}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTrabajadorDetalleId(t.id)}
                    className="col-start-1 col-span-2 w-full rounded-lg border border-primary/30 px-3 py-2 text-sm font-medium text-primary hover:bg-primary/10 sm:col-auto sm:w-auto"
                  >
                    Ver detalles
                  </button>
                  <button
                    type="button"
                    onClick={() => void cambiarEstadoTrabajador(t.id, t.activo === false)}
                    disabled={cambiandoEstadoId === t.id}
                    className="col-start-1 col-span-2 w-full rounded-lg border border-border px-3 py-2 text-sm font-medium text-foreground hover:bg-muted disabled:opacity-50 sm:col-auto sm:w-auto"
                  >
                    {cambiandoEstadoId === t.id
                      ? "Guardando..."
                      : t.activo === false ? "Activar" : "Desactivar"}
                  </button>
                </article>
              ))}
              {trabajadoresCategoria.length === 0 && (
                <p className="rounded-xl border border-border bg-card p-6 text-center text-sm text-muted-foreground">
                  No hay trabajadores {categoriaTrabajador === "activo" ? "activos" : "inactivos"}.
                </p>
              )}
            </div>
          </>
        )}

        {trabajadorDetalle && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-2 sm:p-5"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setTrabajadorDetalleId(null);
            }}
          >
            <section
              role="dialog"
              aria-modal="true"
              aria-label={`Información de ${trabajadorDetalle.nombre}`}
              className="max-h-[92vh] w-full overflow-y-auto rounded-2xl md:w-[70vw] md:max-w-5xl"
            >
              <div className="grid grid-cols-1 items-start gap-4">
            {trabajadores?.filter((trabajador: any) => trabajador.id === trabajadorDetalleId).map((t: any) => {
              const form = perfilForms[t.id];

              if (!form) return null;

              return (
                <div key={t.id} className="w-full overflow-hidden rounded-2xl border border-border bg-card shadow-xl">
                  <div className="flex w-full items-center gap-3 p-4">
                    <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center font-bold text-primary flex-shrink-0">
                      {t.nombre.charAt(0).toUpperCase()}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="font-medium text-foreground text-sm">{t.nombre}</p>
                      <div className="flex items-center gap-2 mt-0.5">
                        <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${t.activo === false ? "bg-muted text-muted-foreground" : "bg-emerald-500/10 text-emerald-500"}`}>
                          {t.activo === false ? "Inactivo" : "Activo"}
                        </span>
                        {t.aplicaSeguro && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded-md">
                            <ShieldCheck className="w-3 h-3" /> Seguro habilitado
                          </span>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setTrabajadorDetalleId(null)}
                      aria-label="Cerrar información del trabajador"
                      className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <X className="h-5 w-5" />
                    </button>
                  </div>

                  <div className="border-t border-border p-4 space-y-4">
                    {/* ── Perfil ── */}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="block text-xs font-medium text-muted-foreground mb-1">Nombre</label>
                        <input value={form.nombre} onChange={(e) => actualizarCampoPerfil(t.id, { nombre: e.target.value })}
                          className="w-full bg-background border border-border px-3 py-2 rounded-lg text-sm focus:ring-1 focus:ring-primary outline-none" />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-muted-foreground mb-1">Teléfono</label>
                        <input value={form.telefono} onChange={(e) => actualizarCampoPerfil(t.id, { telefono: e.target.value })}
                          className="w-full bg-background border border-border px-3 py-2 rounded-lg text-sm focus:ring-1 focus:ring-primary outline-none" />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-muted-foreground mb-1">Correo</label>
                        <input value={form.correo} onChange={(e) => actualizarCampoPerfil(t.id, { correo: e.target.value })}
                          className="w-full bg-background border border-border px-3 py-2 rounded-lg text-sm focus:ring-1 focus:ring-primary outline-none" />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-muted-foreground mb-1">EPS</label>
                        <input value={form.eps} onChange={(e) => actualizarCampoPerfil(t.id, { eps: e.target.value })}
                          className="w-full bg-background border border-border px-3 py-2 rounded-lg text-sm focus:ring-1 focus:ring-primary outline-none" />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-xs font-medium text-muted-foreground mb-1">Número de seguro</label>
                        <input value={form.numeroSeguro} onChange={(e) => actualizarCampoPerfil(t.id, { numeroSeguro: e.target.value })}
                          className="w-full bg-background border border-border px-3 py-2 rounded-lg text-sm focus:ring-1 focus:ring-primary outline-none" />
                      </div>
                    </div>

                    <label className="flex items-center gap-2 text-sm text-foreground">
                      <input type="checkbox" checked={form.aplicaSeguro} onChange={(e) => actualizarCampoPerfil(t.id, { aplicaSeguro: e.target.checked })} className="accent-primary" />
                      Aplica descuento de seguro
                    </label>

                    <label className="flex items-center gap-2 text-sm text-foreground">
                      <input type="checkbox" checked={form.incluyeNomina} onChange={(e) => actualizarCampoPerfil(t.id, { incluyeNomina: e.target.checked })} className="accent-primary" />
                      Incluir en reporte de nómina
                    </label>

                    <label className="flex items-center gap-2 text-sm text-foreground">
                      <input type="checkbox" checked={form.aplicaDescuento30} onChange={(e) => actualizarCampoPerfil(t.id, { aplicaDescuento30: e.target.checked })} className="accent-primary" />
                      Aplicar descuento del 30%
                    </label>

                    <label className="flex items-center gap-2 text-sm text-foreground">
                      <input type="checkbox" checked={form.obraElectronica} onChange={(e) => actualizarCampoPerfil(t.id, { obraElectronica: e.target.checked })} className="accent-primary" />
                      Habilitar obra electrónica
                    </label>

                    <button onClick={() => guardarPerfil(t.id)} disabled={guardandoPerfilId === t.id}
                      className="flex items-center gap-2 px-4 py-2 bg-primary text-primary-foreground rounded-xl font-medium hover:bg-primary/90 transition-colors text-sm disabled:opacity-50">
                      {guardandoPerfilId === t.id ? "Guardando..." : "Guardar perfil"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
            </section>
          </div>
        )}

        {!isLoading && (!trabajadores || trabajadores.length === 0) && (
          <div className="bg-card border border-border rounded-2xl p-10 text-center text-muted-foreground">
            <Users className="w-10 h-10 mx-auto mb-3 opacity-30" />
            <p className="text-sm">No hay trabajadores registrados todavía.</p>
          </div>
        )}
      </div>
    </Layout>
  );
}