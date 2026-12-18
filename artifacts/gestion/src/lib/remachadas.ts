export interface RemachadaRegistro {
  id: number;
  numeroBanda: string;
  valorJuego: number;
}

export function filtrarRemachadas(
  remachadas: RemachadaRegistro[],
  filtroPrecio: string,
  busquedaBanda: string,
): RemachadaRegistro[] {
  const consulta = busquedaBanda.trim().toLocaleLowerCase();
  const precio = filtroPrecio ? Number(filtroPrecio) : null;

  return remachadas.filter(
    (remachada) =>
      (precio === null || remachada.valorJuego === precio) &&
      (!consulta ||
        remachada.numeroBanda.toLocaleLowerCase().includes(consulta)),
  );
}
