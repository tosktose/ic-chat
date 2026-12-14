import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog } from '@/components/ui/overlay'
import { formatCpfCnpj } from '@/lib/billing'

/** Pede o CPF ou CNPJ da empresa uma única vez, antes do primeiro pagamento (exigência do Asaas). */
export function DocumentDialog({
  open,
  invalid,
  busy,
  onCancel,
  onSubmit
}: {
  open: boolean
  invalid?: boolean
  busy?: boolean
  onCancel: () => void
  onSubmit: (digits: string) => void
}) {
  const [value, setValue] = useState('')
  useEffect(() => { if (open) setValue('') }, [open])
  const digits = value.replace(/\D/g, '')
  const ready = digits.length === 11 || digits.length === 14

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => { if (!v) onCancel() }}
      title="CPF ou CNPJ para a cobrança"
      description="Pedimos só na primeira vez. Ele vai na fatura e fica guardado para as próximas cobranças."
      footer={
        <>
          <Button variant="outline" onClick={onCancel} disabled={busy}>Cancelar</Button>
          <Button onClick={() => onSubmit(digits)} disabled={!ready || busy}>
            {busy && <Loader2 className="animate-spin" />} Continuar para o pagamento
          </Button>
        </>
      }
    >
      <form onSubmit={(e) => { e.preventDefault(); if (ready && !busy) onSubmit(digits) }}>
        <label htmlFor="billing-doc" className="mb-1.5 block text-sm font-medium">CPF ou CNPJ</label>
        <Input
          id="billing-doc"
          inputMode="numeric"
          autoComplete="off"
          autoFocus
          placeholder="000.000.000-00"
          value={value}
          onChange={(e) => setValue(formatCpfCnpj(e.target.value))}
          aria-invalid={invalid || undefined}
        />
        {invalid && <p className="mt-1.5 text-xs text-danger">CPF ou CNPJ inválido. Confira os números.</p>}
      </form>
    </Dialog>
  )
}
