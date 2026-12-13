import type { ReactNode } from 'react'

type Account = { app: string; phone?: string }

function displayPhone(phone?: string) {
  if (!phone) return ''
  const brazil = /^55(\d{2})(\d{5})(\d{4})$/u.exec(phone)
  return brazil ? '+55 ' + brazil[1] + ' ' + brazil[2] + '-' + brazil[3] : '+' + phone
}

export function PairingInstructions({ account, children }: { account?: Account; children: ReactNode }) {
  return <div className="flex w-full flex-col items-center gap-3 text-center">
    <div>
      <p className="text-lg font-semibold">Use o {account?.app ?? 'WhatsApp da conta que deseja vincular'}</p>
      {account?.phone && <p className="text-base font-medium">{displayPhone(account.phone)}</p>}
    </div>
    {children}
    <p className="text-sm text-muted-foreground">Nesse WhatsApp, abra Aparelhos conectados → Conectar um aparelho e escaneie o QR.</p>
  </div>
}
