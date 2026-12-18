import { describe, expect, it } from "vitest";
import { alternarSeleccionEnGrupo } from "./compras-seleccion";

describe("selección de pedidos por grupo", () => {
  it("selecciona todas las compras del grupo sin quitar selecciones de otros grupos", () => {
    expect(alternarSeleccionEnGrupo([9], [1, 2])).toEqual([9, 1, 2]);
  });

  it("quita la selección del grupo y conserva las demás", () => {
    expect(alternarSeleccionEnGrupo([9, 1, 2], [1, 2])).toEqual([9]);
  });

  it("no cambia la selección cuando el grupo no tiene pedidos", () => {
    expect(alternarSeleccionEnGrupo([9], [])).toEqual([9]);
  });
});
