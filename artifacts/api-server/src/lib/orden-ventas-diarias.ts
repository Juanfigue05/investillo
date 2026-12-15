export interface VentaOrdenable {
  id: number;
  orden: number | null;
  creadoEn: Date | string | null;
}

export function claveBloqueoGlobalOrdenVentas(): string {
  return "ventas-diarias-orden:global";
}

export function claveBloqueoOrdenVentas(fecha: string): string {
  return `ventas-diarias-orden:${fecha}`;
}

export function compararVentasPorOrden(a: VentaOrdenable, b: VentaOrdenable): number {
  if (a.orden != null || b.orden != null) {
    if (a.orden == null) return 1;
    if (b.orden == null) return -1;
    if (a.orden !== b.orden) return a.orden - b.orden;
  }
  const fechaA = a.creadoEn ? new Date(a.creadoEn).getTime() : 0;
  const fechaB = b.creadoEn ? new Date(b.creadoEn).getTime() : 0;
  if (fechaA !== fechaB) return fechaA - fechaB;
  return a.id - b.id;
}

export function reconciliarVentasEnOrden(
  ordenOriginal: number[],
  idsAfectados: ReadonlySet<number>,
  idsGenerados: number[],
  idsAnclaInsercion: ReadonlySet<number> = idsAfectados,
): number[] {
  const idsGeneradosSet = new Set(idsGenerados);
  const ordenActualizado = ordenOriginal.filter(
    (id) => !idsAfectados.has(id) || idsGeneradosSet.has(id),
  );
  const idsExistentes = new Set(ordenActualizado);
  const adicionales = idsGenerados.filter((id) => !idsExistentes.has(id));
  if (adicionales.length === 0) return ordenActualizado;

  let ultimaPosicionAncla = -1;
  for (let index = 0; index < ordenActualizado.length; index += 1) {
    if (idsAnclaInsercion.has(ordenActualizado[index]!)) {
      ultimaPosicionAncla = index;
    }
  }
  if (ultimaPosicionAncla < 0) return ordenActualizado.concat(adicionales);
  ordenActualizado.splice(ultimaPosicionAncla + 1, 0, ...adicionales);
  return ordenActualizado;
}
