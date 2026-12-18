import { describe, expect, it } from "vitest";
import {
  asignarProductoAGrupo,
  clasificarTipoCompra,
  compararComprasPorExistenciasYNombre,
  compararGruposCompra,
} from "./grupos-compras";

describe("clasificación de tipos de Compras", () => {
  it.each([
    ["bandas", "Bandas y bloques"],
    ["Bloques", "Bandas y bloques"],
    ["retenedor", "Retenedores"],
    ["Retenedores", "Retenedores"],
    ["Pastillas", "Pastillas"],
    ["esparragos", "Espárragos, tornillos, arandelas, tuercas y wazas"],
    ["wazas", "Espárragos, tornillos, arandelas, tuercas y wazas"],
    ["Pernos", "Pernos"],
    ["rodamiento trasero", "Rodillos y rodamientos"],
    ["Rodillos", "Rodillos y rodamientos"],
    ["empaquetaduras", "Empaques y empaquetaduras"],
    ["Mangueras", "Mangueras"],
    ["tarros de seguridad", "Tarros de seguridad"],
    ["Zunchos", "Zunchos"],
    ["Rodajas", "Rodajas"],
    ["Resortes", "Resortes"],
    ["anillos de refuerzo", "Racores, anillos refuerzos y purgas"],
    ["purgas", "Racores, anillos refuerzos y purgas"],
    ["abrazaderas", "Amarras y abrazaderas"],
    ["tornillos, arandelas y WAZAS", "Espárragos, tornillos, arandelas, tuercas y wazas"],
    ["Tuerca capuchón", "Pernos, capuchones, tuercas de perno y tuercas capuchón"],
    ["tuerca perno", "Pernos, capuchones, tuercas de perno y tuercas capuchón"],
    ["embulos carreta", "Diafragmas y émbolos de carreta"],
    ["chupas de anillo", "Chupas de anillo y planas"],
    ["campanas", "Campanas"],
    ["calipers", "Horris y calipers"],
    ["graduaciones", "Pistones y graduaciones"],
    ["retenedore", "Retenedores"],
    ["rodamieto", "Rodillos y rodamientos"],
    ["producto sin tipo reconocido", "Varios"],
  ])("asigna %s a %s", (tipo, esperado) => {
    expect(clasificarTipoCompra(tipo)).toBe(esperado);
  });

  it("ordena productos por menor existencia y desempata por nombre", () => {
    const productos = [
      { productoNombre: "Zeta", stockActual: 2 },
      { productoNombre: "Beta", stockActual: 1 },
      { productoNombre: "Alfa", stockActual: 1 },
    ];
    expect(productos.sort(compararComprasPorExistenciasYNombre).map((producto) => producto.productoNombre))
      .toEqual(["Alfa", "Beta", "Zeta"]);
  });

  it("ordena grupos personalizados por nombre sin distinguir mayúsculas", () => {
    expect([{ nombre: "zeta" }, { nombre: "Alfa" }].sort(compararGruposCompra))
      .toEqual([{ nombre: "Alfa" }, { nombre: "zeta" }]);
  });

  it("mueve el producto a un solo grupo o lo deja sin asignar", () => {
    const grupos = [
      { id: "a", nombre: "A", productosIds: [1, 2] },
      { id: "b", nombre: "B", productosIds: [3] },
    ];
    expect(asignarProductoAGrupo(grupos, 2, "b").map((grupo) => grupo.productosIds))
      .toEqual([[1], [3, 2]]);
    expect(asignarProductoAGrupo(grupos, 2, null).map((grupo) => grupo.productosIds))
      .toEqual([[1], [3]]);
  });
});
