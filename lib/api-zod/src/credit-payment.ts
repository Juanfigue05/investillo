export interface PaymentLineBalance {
  lineId: number;
  remaining: number;
}

export interface PaymentLineAllocation {
  lineId: number;
  value: number;
}

export interface PaymentLineCoverage {
  completeUnits: number;
  partialUnitValue: number;
}

export function getPaymentLineCoverage(
  quantity: number,
  unitPrice: number,
  paidBefore: number,
  paymentAmount: number,
): PaymentLineCoverage {
  if (
    !Number.isFinite(quantity) ||
    !Number.isFinite(unitPrice) ||
    !Number.isFinite(paidBefore) ||
    !Number.isFinite(paymentAmount) ||
    quantity <= 0 ||
    unitPrice <= 0
  ) {
    return { completeUnits: 0, partialUnitValue: 0 };
  }

  const paidAfter = Math.min(quantity * unitPrice, Math.max(0, paidBefore) + Math.max(0, paymentAmount));
  const completeUnits = Math.min(quantity, Math.floor((paidAfter + 0.01) / unitPrice));
  const partialUnitValue = Math.max(0, paidAfter - completeUnits * unitPrice);
  return {
    completeUnits,
    partialUnitValue: partialUnitValue > 0.01 ? partialUnitValue : 0,
  };
}

export function selectPaymentLinesForAmount(
  amount: number,
  balances: PaymentLineBalance[],
): number[] {
  if (!Number.isFinite(amount) || amount <= 0) return [];

  let remaining = amount;
  const selected: number[] = [];
  for (const line of balances) {
    if (line.remaining <= 0) continue;
    selected.push(line.lineId);
    remaining -= line.remaining;
    if (remaining <= 0.01) break;
  }
  return selected;
}

export function calculatePaymentAllocations(
  amount: number,
  selectedLineIds: number[],
  balances: PaymentLineBalance[],
): PaymentLineAllocation[] {
  let unallocated = amount;
  const balanceById = new Map(balances.map((line) => [line.lineId, line.remaining]));
  const allocations: PaymentLineAllocation[] = [];

  for (const [index, lineId] of selectedLineIds.entries()) {
    const remaining = balanceById.get(lineId) ?? 0;
    const value = Math.min(remaining, unallocated);
    if (value < remaining - 0.01 && index < selectedLineIds.length - 1) return [];
    if (value > 0) allocations.push({ lineId, value });
    unallocated -= value;
    if (unallocated <= 0.01) break;
  }

  return allocations;
}

export function orderAllocationsByCreditLines<T extends { lineaId: number }>(
  allocations: T[],
  creditLineIds: number[],
): T[] {
  const position = new Map(creditLineIds.map((lineId, index) => [lineId, index]));
  return [...allocations].sort(
    (left, right) => (position.get(left.lineaId) ?? Number.MAX_SAFE_INTEGER) - (position.get(right.lineaId) ?? Number.MAX_SAFE_INTEGER),
  );
}

export function getMaximumPayment(creditTotal: number, creditPaid: number, editedPayment = 0): number {
  return Math.max(0, creditTotal - creditPaid + editedPayment);
}

export function readDailyIvaPreference(storage: { getItem: (key: string) => string | null }): boolean {
  try {
    const profile = storage.getItem("investillo-perfil") || "administrador";
    const preferences = JSON.parse(storage.getItem(`investillo-preferencias-${profile}`) || "null");
    return preferences?.incluirIvaVentasDiarias === true;
  } catch {
    return false;
  }
}