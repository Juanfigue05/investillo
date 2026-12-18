import { describe, expect, it } from "vitest";
import { filtrarRemachadas } from "./remachadas";

const remachadas = [
  { id: 1, numeroBanda: "101", valorJuego: 20_000 },
  { id: 2, numeroBanda: "201", valorJuego: 25_000 },
  { id: 3, numeroBanda: "102", valorJuego: 20_000 },
];

describe("filtrar remachadas", () => {
  it("limita el conjunto actualizado al precio seleccionado", () => {
    expect(filtrarRemachadas(remachadas, "20000", "").map((r) => r.id)).toEqual([
      1, 3,
    ]);
  });

  it("también respeta la búsqueda de banda actual", () => {
    expect(filtrarRemachadas(remachadas, "20000", "02").map((r) => r.id)).toEqual([
      3,
    ]);
  });

  it("incluye todas las remachadas si no hay filtros", () => {
    expect(filtrarRemachadas(remachadas, "", "").map((r) => r.id)).toEqual([
      1, 2, 3,
    ]);
  });
});
