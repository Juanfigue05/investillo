export interface GrupoCompraPersonalizado {
  id: string;
  nombre: string;
  productosIds: number[];
}

export const GRUPOS_COMPRA_STORAGE_KEY = "compras-grupos-personalizados-v1";

export const TIPOS_COMPRA = [
  { nombre: "Bandas y bloques", palabras: ["banda", "bloque"] },
  { nombre: "Retenedores", palabras: ["retenedor"] },
  { nombre: "Pastillas", palabras: ["pastilla"] },
  {
    nombre: "Espárragos, tornillos, arandelas, tuercas y wazas",
    palabras: ["esparrago", "tornillo", "arandela", "tuerca", "waza", "guasa", "washa"],
  },
  { nombre: "Pernos", palabras: ["perno"] },
  { nombre: "Rodillos y rodamientos", palabras: ["rodillo", "rodamiento", "ruleman", "balin"] },
  { nombre: "Empaques y empaquetaduras", palabras: ["empaque", "empaquetadura"] },
  { nombre: "Mangueras", palabras: ["manguera"] },
  { nombre: "Tarros de seguridad", palabras: ["tarro"] },
  { nombre: "Zunchos", palabras: ["zuncho"] },
  { nombre: "Rodajas", palabras: ["rodaja"] },
  { nombre: "Resortes", palabras: ["resorte"] },
  { nombre: "Racores, anillos refuerzos y purgas", palabras: ["racor", "refuerzo", "purga"] },
  { nombre: "Amarras y abrazaderas", palabras: ["amarra", "abrazadera"] },
  {
    nombre: "Pernos, capuchones, tuercas de perno y tuercas capuchón",
    palabras: ["capuchon"],
  },
  { nombre: "Diafragmas y émbolos de carreta", palabras: ["diafragma", "embulo", "embolo"] },
  { nombre: "Chupas de anillo y planas", palabras: ["chupa", "plana", "anillo"] },
  { nombre: "Campanas", palabras: ["campana"] },
  { nombre: "Horris y calipers", palabras: ["horri", "caliper"] },
  { nombre: "Pistones y graduaciones", palabras: ["piston", "graduacion"] },
] as const;

function normalizar(valor: string): string {
  return valor.normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function raiz(token: string): string {
  if (token.length > 6 && token.endsWith("es")) return token.slice(0, -2);
  if (token.length > 4 && token.endsWith("s")) return token.slice(0, -1);
  return token;
}

function distanciaLevenshtein(a: string, b: string): number {
  const anterior = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let fila = 1; fila <= a.length; fila++) {
    let diagonalAnterior = anterior[0];
    anterior[0] = fila;
    for (let columna = 1; columna <= b.length; columna++) {
      const valorAnterior = anterior[columna];
      anterior[columna] = Math.min(
        anterior[columna] + 1,
        anterior[columna - 1] + 1,
        diagonalAnterior + (a[fila - 1] === b[columna - 1] ? 0 : 1),
      );
      diagonalAnterior = valorAnterior;
    }
  }
  return anterior[b.length];
}

function coincidePalabra(tipo: string, palabra: string): boolean {
  const objetivo = raiz(normalizar(palabra));
  if (objetivo.length < 4) return false;
  return tipo.split(" ").some((token) => {
    const candidato = raiz(token);
    if (candidato === objetivo || candidato.startsWith(objetivo) || objetivo.startsWith(candidato)) {
      return true;
    }
    if (Math.min(candidato.length, objetivo.length) < 5) return false;
    const distancia = distanciaLevenshtein(candidato, objetivo);
    return 1 - distancia / Math.max(candidato.length, objetivo.length) >= 0.78;
  });
}

export function clasificarTipoCompra(tipo: string | null | undefined): string {
  const tipoNormalizado = normalizar(tipo || "");
  const palabras = tipoNormalizado.split(" ");

  if (
    coincidePalabra(tipoNormalizado, "capuchon") ||
    (palabras.some((palabra) => coincidePalabra(palabra, "tuerca")) &&
      palabras.some((palabra) => coincidePalabra(palabra, "perno")))
  ) {
    return "Pernos, capuchones, tuercas de perno y tuercas capuchón";
  }

  const coincidencia = TIPOS_COMPRA.find((grupo) =>
    grupo.palabras.some((palabra) => coincidePalabra(tipoNormalizado, palabra)),
  );
  return coincidencia?.nombre || "Varios";
}

export function compararGruposCompra(
  a: Pick<GrupoCompraPersonalizado, "nombre">,
  b: Pick<GrupoCompraPersonalizado, "nombre">,
): number {
  return a.nombre.localeCompare(b.nombre, "es", { sensitivity: "base" });
}

export function compararComprasPorExistenciasYNombre(
  a: { stockActual: number; productoNombre: string },
  b: { stockActual: number; productoNombre: string },
): number {
  return a.stockActual - b.stockActual ||
    a.productoNombre.localeCompare(b.productoNombre, "es", { sensitivity: "base" });
}

export function asignarProductoAGrupo(
  grupos: GrupoCompraPersonalizado[],
  productoId: number,
  grupoId: string | null,
): GrupoCompraPersonalizado[] {
  if (grupoId !== null && !grupos.some((grupo) => grupo.id === grupoId)) {
    throw new Error("El grupo seleccionado ya no existe.");
  }
  return grupos.map((grupo) => ({
    ...grupo,
    productosIds:
      grupo.id === grupoId
        ? [...new Set([...grupo.productosIds.filter((id) => id !== productoId), productoId])]
        : grupo.productosIds.filter((id) => id !== productoId),
  }));
}

export function leerGruposCompra(): GrupoCompraPersonalizado[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const guardados = localStorage.getItem(GRUPOS_COMPRA_STORAGE_KEY);
    if (!guardados) return [];
    const parsed: unknown = JSON.parse(guardados);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((grupo): grupo is GrupoCompraPersonalizado =>
      typeof grupo?.id === "string" &&
      typeof grupo?.nombre === "string" &&
      Array.isArray(grupo?.productosIds) &&
      grupo.productosIds.every((id: unknown) => Number.isSafeInteger(id) && Number(id) > 0),
    );
  } catch (error) {
    console.warn("No se pudieron leer los grupos personalizados de Compras.", error);
    return [];
  }
}

export function guardarGruposCompra(grupos: GrupoCompraPersonalizado[]): void {
  if (typeof localStorage === "undefined") {
    throw new Error("No se pueden guardar los grupos fuera del navegador.");
  }
  localStorage.setItem(GRUPOS_COMPRA_STORAGE_KEY, JSON.stringify(grupos));
}
