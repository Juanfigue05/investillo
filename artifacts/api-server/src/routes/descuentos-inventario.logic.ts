export function validarCantidad(cantidad: number, nombre: string): void {
  const milisegundos = cantidad * 1000;
  if (
    !Number.isFinite(cantidad) ||
    cantidad <= 0 ||
    Math.abs(milisegundos - Math.round(milisegundos)) > 0.000001
  ) {
    throw new Error(
      `La cantidad de ${nombre} debe ser mayor que cero y tener máximo tres decimales`,
    );
  }
}

export function distribuir(cantidad: number, local: number, bodega: number) {
  if (local + bodega + 0.0001 < cantidad) {
    throw new Error("No hay existencias suficientes");
  }
  const cantidadLocal = Math.min(local, cantidad);
  return {
    cantidadLocal,
    cantidadBodega: Number((cantidad - cantidadLocal).toFixed(3)),
  };
}
