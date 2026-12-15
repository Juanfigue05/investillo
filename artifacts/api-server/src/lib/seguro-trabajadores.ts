interface TrabajadorSnapshotIn {
  trabajadorId?: unknown;
  seguro?: unknown;
  calc?: unknown;
}

function registro(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function numeroFinito(value: unknown, contexto: string): number {
  const parsed = typeof value === "string" ? Number(value) : Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Valor de seguro inválido en ${contexto}.`);
  }
  return parsed;
}

function parseMiles(raw: unknown): number {
  const value = String(raw ?? "").trim();
  if (!value) return 0;
  return numeroFinito(value.replace(",", "."), "el cierre diario") * 1000;
}

function seguroRegistradoEnSnapshot(item: TrabajadorSnapshotIn): number {
  const calc = registro(item.calc);
  if (calc && Object.prototype.hasOwnProperty.call(calc, "seguro")) {
    return numeroFinito(calc.seguro, "el cálculo del cierre");
  }
  return parseMiles(item.seguro);
}

/** Suma el seguro efectivamente descontado por trabajador en cierres guardados. */
export function seguroPorTrabajador(datosCrudos: unknown): Map<number, number> {
  const envoltura = registro(datosCrudos);
  const datos = Array.isArray(datosCrudos)
    ? datosCrudos
    : envoltura?.trabajadores;
  if (!Array.isArray(datos)) return new Map();

  const mapa = new Map<number, number>();
  for (const rawItem of datos) {
    const item = registro(rawItem) as TrabajadorSnapshotIn | null;
    const trabajadorId = Number(item?.trabajadorId);
    if (!item || !Number.isSafeInteger(trabajadorId) || trabajadorId <= 0) {
      continue;
    }
    const valor = seguroRegistradoEnSnapshot(item);
    mapa.set(trabajadorId, (mapa.get(trabajadorId) || 0) + valor);
  }
  return mapa;
}
