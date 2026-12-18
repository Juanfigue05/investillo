const MAX_RECENT_OPTIONS = 8;

type AlmacenamientoRecientes = Pick<Storage, "getItem" | "setItem">;

function obtenerAlmacenamiento(
  almacenamiento?: AlmacenamientoRecientes,
): AlmacenamientoRecientes | undefined {
  if (almacenamiento) return almacenamiento;
  return typeof window === "undefined" ? undefined : window.localStorage;
}

export function cargarIdsRecientes(
  clave: string,
  almacenamiento?: AlmacenamientoRecientes,
): string[] {
  try {
    const storage = obtenerAlmacenamiento(almacenamiento);
    if (!storage) return [];
    const datos: unknown = JSON.parse(storage.getItem(clave) || "[]");
    return Array.isArray(datos)
      ? datos.filter((id): id is string => typeof id === "string").slice(0, MAX_RECENT_OPTIONS)
      : [];
  } catch (error) {
    console.warn("No se pudieron leer las opciones usadas recientemente.", error);
    return [];
  }
}

export function guardarIdReciente(
  clave: string,
  id: string,
  actuales: string[],
  almacenamiento?: AlmacenamientoRecientes,
): string[] {
  const valor = id.trim();
  if (!valor) return actuales;

  const nuevas = [valor, ...actuales.filter((actual) => actual !== valor)]
    .slice(0, MAX_RECENT_OPTIONS);
  try {
    obtenerAlmacenamiento(almacenamiento)?.setItem(clave, JSON.stringify(nuevas));
  } catch (error) {
    console.warn("No se pudo guardar la opción usada recientemente.", error);
  }
  return nuevas;
}

export function ordenarOpcionesRecientes<T extends { id: string; recentId?: string }>(
  opciones: T[],
  idsRecientes: string[],
): T[] {
  const opcionesPorId = new Map<string, T[]>();
  for (const opcion of opciones) {
    const id = opcion.recentId ?? opcion.id;
    const coincidencias = opcionesPorId.get(id);
    if (coincidencias) coincidencias.push(opcion);
    else opcionesPorId.set(id, [opcion]);
  }

  const recientes: T[] = [];
  const idsYaIncluidos = new Set<string>();
  for (const id of idsRecientes) {
    if (idsYaIncluidos.has(id)) continue;
    idsYaIncluidos.add(id);
    recientes.push(...(opcionesPorId.get(id) ?? []));
  }
  return [
    ...recientes,
    ...opciones.filter((opcion) => !idsYaIncluidos.has(opcion.recentId ?? opcion.id)),
  ];
}

export function ordenarOpcionesConPrioridad<
  T extends { id: string; recentId?: string; alwaysFirst?: boolean },
>(
  opciones: T[],
  idsRecientes: string[],
  priorizarRecientes: boolean,
): T[] {
  const prioritarias = opciones.filter((opcion) => opcion.alwaysFirst);
  const restantes = opciones.filter((opcion) => !opcion.alwaysFirst);
  return [
    ...prioritarias,
    ...(priorizarRecientes
      ? ordenarOpcionesRecientes(restantes, idsRecientes)
      : restantes),
  ];
}
