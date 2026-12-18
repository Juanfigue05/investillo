import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function normalizarTextoBusqueda(texto: string): string {
  return texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

export function crearTerminosBusqueda(consulta: string): string[] {
  return normalizarTextoBusqueda(consulta).trim().split(/\s+/).filter(Boolean);
}

export function coincideConTerminosBusqueda(
  terminos: readonly string[],
  contenidoNormalizado: string,
): boolean {
  return terminos.every((termino) => contenidoNormalizado.includes(termino));
}

export function coincideBusqueda(
  consulta: string,
  ...valores: (string | null | undefined)[]
): boolean {
  const terminos = crearTerminosBusqueda(consulta);
  if (terminos.length === 0) return true;

  const contenido = normalizarTextoBusqueda(valores.filter(Boolean).join(" "));
  return coincideConTerminosBusqueda(terminos, contenido);
}

export function fechaColombia(fecha: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Bogota",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(fecha);
}

export function fechaHoyColombia(): string {
  return fechaColombia(new Date());
}

/** Calcula la fecha de vencimiento sumando días calendario a una fecha YYYY-MM-DD. */
export function sumarDiasFecha(fecha: string, dias: number): string {
  const resultado = new Date(`${fecha}T12:00:00`);
  resultado.setDate(resultado.getDate() + dias);
  return resultado.toISOString().slice(0, 10);
}

/** Devuelve los días completos de mora respecto a la fecha actual de Colombia. */
export function diasVencidos(
  fechaFactura: string,
  hoy: string = fechaHoyColombia(),
): number {
  const vencimiento = sumarDiasFecha(fechaFactura, 30);
  const diferencia =
    Date.parse(`${hoy}T12:00:00`) - Date.parse(`${vencimiento}T12:00:00`);
  return Math.max(0, Math.floor(diferencia / 86_400_000));
}

/** Describe una mora usando años, meses de 30 días y días restantes. */
export function formatearMora(dias: number): string {
  if (dias <= 0) return "Sin mora";
  const anos = Math.floor(dias / 360);
  const meses = Math.floor((dias % 360) / 30);
  const diasRestantes = dias % 30;
  const partes: string[] = [];
  if (anos) partes.push(`${anos} año${anos === 1 ? "" : "s"}`);
  if (meses) partes.push(`${meses} mes${meses === 1 ? "" : "es"}`);
  if (diasRestantes || partes.length === 0)
    partes.push(`${diasRestantes} día${diasRestantes === 1 ? "" : "s"}`);
  return partes.join(" y ");
}

export function formatCurrency(value: number | undefined | null) {
  if (value === undefined || value === null) return "$0";
  const negativo = value < 0;
  const absoluto = Math.abs(value);
  let str = absoluto.toLocaleString("es-CO", { maximumFractionDigits: 2 });
  if (absoluto >= 1_000_000) {
    str = str.replace(".", "'"); // solo el primer punto (el de millones) se cambia por comilla
  }
  return `${negativo ? "-" : ""}$ ${str}`;
}

export function formatCurrencyDecimal(value: number | undefined | null) {
  if (value === undefined || value === null) return "$ 0";
  const formateado = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 2 }).format(value);
  return `$ ${formateado}`;
}

export function parseNumberCO(value: string): number {
  const texto = String(value ?? "").trim().replace(/[$\s']/g, "");
  if (!texto) return 0;
  if (texto.includes(",")) return Number(texto.replace(/\./g, "").replace(",", ".")) || 0;
  const ultimoPunto = texto.lastIndexOf(".");
  const decimales = ultimoPunto >= 0 ? texto.length - ultimoPunto - 1 : 0;
  const normalizado = texto.includes(".") && texto.split(".").length === 2 && decimales >= 1 && decimales <= 2 ? texto : texto.replace(/\./g, "");
  return Number(normalizado) || 0;
}

export function parseCantidad(value: string): number {
  const normalizado = String(value ?? "").trim().replace(",", ".");
  if (!normalizado) return 0;
  const cantidad = Number(normalizado);
  return Number.isFinite(cantidad) ? cantidad : 0;
}

export function formatCantidadCO(value: number): string {
  return new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 }).format(value);
}

export function formatNumberCO(value: number): string {
  return new Intl.NumberFormat("es-CO", { maximumFractionDigits: 2 }).format(value);
}

// Formats a phone number with spaces for readability: (310) 420 1761
export function formatTelefono(value: string | null | undefined): string {
  if (!value) return "";
  const digits = value.replace(/\D/g, "").slice(0, 10);
  if (digits.length === 0) return "";
  if (digits.length <= 3) return `(${digits}`;
  if (digits.length <= 6) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)} ${digits.slice(6)}`;
}

// Digits-only version, for phone search comparisons
export function soloDigitos(value: string | null | undefined): string {
  return (value || "").replace(/\D/g, "");
}

// Logic for calculating IVA rounding
export function calcularPrecioConIva(precioSinIva: number): number {
  const conIva = precioSinIva * 1.19;
  return Math.ceil(conIva / 1000) * 1000;
}
