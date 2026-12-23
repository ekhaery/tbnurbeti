// Supplier invoices often stack discounts ("15+3+6" = 15%, then 3% of the rest,
// then 6%). Returns each step plus the single equivalent percent, or null when
// the input isn't a valid "a+b+c" list of 0–100 numbers.
export const parseDiscount = (input: string): { steps: number[]; effective: number } | null => {
  const trimmed = input.replace(/\s+/g, '').replace(/,/g, '.')
  if (trimmed === '') return { steps: [], effective: 0 }
  const steps = trimmed.split('+').map(Number)
  if (steps.some(d => !Number.isFinite(d) || d < 0 || d > 100)) return null
  const remaining = steps.reduce((acc, d) => acc * (1 - d / 100), 1)
  return { steps, effective: (1 - remaining) * 100 }
}

export const discountOf = (input: string) => parseDiscount(input)?.effective ?? 0

// Same rounding formula the receive_delivery_order RPC uses server-side.
export const netPrice = (gross: number, discountPercent: number) =>
  Math.round(gross * (1 - discountPercent / 100) * 100) / 100
