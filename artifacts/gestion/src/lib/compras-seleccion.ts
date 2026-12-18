export function alternarSeleccionEnGrupo(
  seleccionadas: number[],
  idsGrupo: number[],
): number[] {
  const conjuntoGrupo = new Set(idsGrupo);
  const conjuntoSeleccionadas = new Set(seleccionadas);
  const grupoCompletoSeleccionado =
    idsGrupo.length > 0 && idsGrupo.every((id) => conjuntoSeleccionadas.has(id));

  return grupoCompletoSeleccionado
    ? seleccionadas.filter((id) => !conjuntoGrupo.has(id))
    : [...new Set([...seleccionadas, ...idsGrupo])];
}
