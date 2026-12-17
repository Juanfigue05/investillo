export interface DistribucionTrabajador {
  trabajadorId: number;
  trabajadorNombre: string;
  valor: string | number;
}

export function distribucionTrabajadoresSinCambios(
  actual: DistribucionTrabajador[],
  propuesta: DistribucionTrabajador[],
): boolean {
  if (actual.length !== propuesta.length) return false;

  const actualPorTrabajador = new Map(
    actual.map((distribucion) => [distribucion.trabajadorId, distribucion]),
  );
  if (actualPorTrabajador.size !== actual.length) return false;
  const idsPropuestos = new Set(propuesta.map((distribucion) => distribucion.trabajadorId));
  if (idsPropuestos.size !== propuesta.length) return false;

  return propuesta.every((distribucion) => {
    const guardada = actualPorTrabajador.get(distribucion.trabajadorId);
    const valorActual = Number(guardada?.valor);
    const valorPropuesto = Number(distribucion.valor);
    return Boolean(
      guardada
      && guardada.trabajadorNombre === distribucion.trabajadorNombre
      && Number.isFinite(valorActual)
      && Number.isFinite(valorPropuesto)
      && Math.round(valorActual * 100) === Math.round(valorPropuesto * 100),
    );
  });
}
