'use client'

import { useRef } from 'react'

// Discount field that accepts stacked discounts ("15+3+6"). Phone number pads
// (inputMode="decimal") have no "+" key, so a "+" button sits next to the field;
// it keeps focus in the input so the keyboard stays open.
export default function DiscountInput({
  value, onChange, placeholder = '0 atau 15+3', invalid = false, disabled = false, className = '', ariaLabel,
}: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  invalid?: boolean
  disabled?: boolean
  className?: string
  ariaLabel?: string
}) {
  const ref = useRef<HTMLInputElement>(null)

  const set = (v: string) => { if (/^[\d.,+\s]*$/.test(v)) onChange(v) }

  const addPlus = () => {
    const el = ref.current
    const v = value.trim()
    if (!v || v.endsWith('+')) { el?.focus(); return }
    set(v + '+')
    requestAnimationFrame(() => {
      if (!el) return
      el.focus()
      const end = el.value.length
      el.setSelectionRange(end, end)
    })
  }

  return (
    <div className={`flex items-stretch gap-1.5 ${className}`}>
      <input
        ref={ref}
        type="text"
        inputMode="decimal"
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={e => set(e.target.value)}
        className={`min-w-0 flex-1 border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#121358] disabled:bg-gray-50 ${invalid ? 'border-red-400' : 'border-gray-300'}`}
      />
      <button
        type="button"
        disabled={disabled}
        aria-label="Tambah diskon bertingkat (+)"
        onMouseDown={e => e.preventDefault()}
        onClick={addPlus}
        className="w-11 shrink-0 rounded-lg border border-[#121358]/30 text-[#121358] text-lg font-bold leading-none hover:bg-[#121358]/5 active:bg-[#121358]/10 disabled:opacity-40"
      >
        +
      </button>
    </div>
  )
}
