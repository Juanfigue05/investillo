import { describe, expect, it } from "vitest";
import { formatCantidadCO, parseCantidad, parseNumberCO } from "./utils";

describe("parseNumberCO para precios", () => {
  it("interpreta puntos decimales y comas decimales sin perder los centavos", () => {
    expect(parseNumberCO("40586.66")).toBe(40586.66);
    expect(parseNumberCO("40586,66")).toBe(40586.66);
    expect(parseNumberCO("40.586,66")).toBe(40586.66);
    expect(parseNumberCO("40,58")).toBe(40.58);
  });
});

describe("cantidades decimales", () => {
  it("interpreta punto o coma como separador decimal con hasta tres posiciones", () => {
    expect(parseCantidad("0.35")).toBe(0.35);
    expect(parseCantidad("0,125")).toBe(0.125);
    expect(parseCantidad("1.250")).toBe(1.25);
    expect(formatCantidadCO(0.125)).toBe("0,125");
  });
});
