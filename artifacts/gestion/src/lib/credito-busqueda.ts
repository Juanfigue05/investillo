import { coincideBusqueda, soloDigitos } from "./utils";

interface DatosBusquedaCredito {
  nombreCliente: string;
  concepto?: string | null;
  telefonoCliente?: string | null;
  placaVehiculo?: string | null;
}

interface CreditoReferencia {
  id: number;
  tipo?: string | null;
  nombreCliente: string;
  concepto?: string | null;
  valorCredito: number | string;
}

export interface CoincidenciaCreditoDuplicado<T> {
  credito: T;
  tipo: "exacta" | "aproximada";
}

function normalizarReferencia(valor: string | null | undefined): string {
  return (valor || "").trim().normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function similitud(a: string, b: string): number {
  if (a === b) return 1;
  if (!a || !b) return 0;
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
  return 1 - anterior[b.length] / Math.max(a.length, b.length);
}

function esCoincidenciaCercana(a: string, b: string, minimo: number): boolean {
  const normalizadoA = normalizarReferencia(a);
  const normalizadoB = normalizarReferencia(b);
  return Boolean(normalizadoA && normalizadoB) &&
    similitud(normalizadoA, normalizadoB) >= minimo;
}

export function buscarCreditoDuplicadoPorReferencia<T extends CreditoReferencia>(
  creditos: T[],
  concepto: string,
  nombreCliente: string,
  valorCredito: number,
  excluirId?: number | null,
  tipo?: string,
): CoincidenciaCreditoDuplicado<T> | undefined {
  const valorCentavos = Math.round(valorCredito * 100);
  const conceptoNormalizado = normalizarReferencia(concepto);
  if (!conceptoNormalizado || !normalizarReferencia(nombreCliente) || !Number.isFinite(valorCentavos)) {
    return undefined;
  }
  const candidatos = creditos.filter((credito) =>
    credito.id !== excluirId &&
    (tipo === undefined || credito.tipo === undefined || credito.tipo === tipo) &&
    esCoincidenciaCercana(credito.nombreCliente, nombreCliente, 0.85) &&
    esCoincidenciaCercana(credito.concepto || "", concepto, 0.88),
  );
  const exacto = candidatos.find(
    (credito) => normalizarReferencia(credito.concepto) === conceptoNormalizado,
  );
  if (exacto) return { credito: exacto, tipo: "exacta" };

  const aproximado = candidatos.find((credito) => {
    const mismoValor =
      Math.round(Number(credito.valorCredito) * 100) === valorCentavos;
    return mismoValor;
  });
  return aproximado
    ? { credito: aproximado, tipo: "aproximada" }
    : undefined;
}

export function coincideBusquedaCredito(
  credito: DatosBusquedaCredito,
  consulta: string,
): boolean {
  const consultaLimpia = consulta.trim();
  if (!consultaLimpia) return true;

  const numeroConsultado = soloDigitos(consultaLimpia);
  const coincideTelefono =
    numeroConsultado.length > 0 &&
    soloDigitos(credito.telefonoCliente).includes(numeroConsultado);

  return (
    coincideBusqueda(
      consultaLimpia,
      credito.nombreCliente,
      credito.concepto,
      credito.placaVehiculo,
    ) || coincideTelefono
  );
}
