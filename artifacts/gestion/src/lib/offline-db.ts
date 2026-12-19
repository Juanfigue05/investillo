export interface OperacionPendiente {
  operationId: string;
  tipo: string;
  metodo: "POST" | "PUT" | "PATCH" | "DELETE";
  endpoint: string;
  payload: unknown;
  creadoEn: string;
  estado: "pendiente" | "sincronizado" | "error";
  ultimoError?: string;
  intentos?: number;
}

export class OperacionEncoladaOfflineError extends TypeError {
  readonly operationId: string;
  readonly endpoint: string;

  constructor(operationId: string, endpoint: string) {
    super("La aplicación web requiere conexión; esta operación no se guardó localmente.");
    this.name = "OperacionEncoladaOfflineError";
    this.operationId = operationId;
    this.endpoint = endpoint;
  }
}

export class OperacionOfflineNoGuardadaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OperacionOfflineNoGuardadaError";
  }
}

export function obtenerIdOperacionOffline(error: unknown): string | undefined {
  return error instanceof OperacionEncoladaOfflineError
    ? error.operationId
    : undefined;
}

export interface ResultadoImportacion {
  ok: boolean;
  mensaje: string;
  agregadas?: number;
  omitidasPorDuplicado?: number;
}

const MENSAJE_SYNC_PAUSADA =
  "La sincronización local del navegador está pausada. Conecta el equipo a internet y vuelve a intentar.";

function errorSyncPausada() {
  return new Error(MENSAJE_SYNC_PAUSADA);
}

/** El sitio web solo guarda cambios cuando la API en la nube responde. */
export async function encolarOperacion(
  op: Omit<OperacionPendiente, "operationId" | "creadoEn" | "estado"> &
    Partial<Pick<OperacionPendiente, "operationId">>,
): Promise<never> {
  const error = new OperacionOfflineNoGuardadaError(MENSAJE_SYNC_PAUSADA);
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent("investillo:operacion-no-guardada", {
        detail: { endpoint: op.endpoint, reason: error.message },
      }),
    );
  }
  throw error;
}

/** Network errors are no longer eligible for browser-side queuing. */
export function esFalloDeRed(_error: unknown): boolean {
  return false;
}

export async function listarPendientes(): Promise<OperacionPendiente[]> {
  throw errorSyncPausada();
}

export async function marcarSincronizada(_operationId: string): Promise<void> {
  throw errorSyncPausada();
}

export async function contarPendientes(): Promise<number> {
  throw errorSyncPausada();
}

export async function exportarRespaldoLocal(): Promise<{
  blob: Blob;
  nombreArchivo: string;
}> {
  throw errorSyncPausada();
}

export async function importarRespaldoLocal(
  _archivo: File,
): Promise<ResultadoImportacion> {
  throw errorSyncPausada();
}

export async function listarErrores(): Promise<OperacionPendiente[]> {
  throw errorSyncPausada();
}

export async function contarNoSincronizadas(): Promise<number> {
  throw errorSyncPausada();
}

export async function marcarConError(
  _operationId: string,
  _mensaje: string,
): Promise<void> {
  throw errorSyncPausada();
}

export async function reintentarErrores(): Promise<number> {
  throw errorSyncPausada();
}
