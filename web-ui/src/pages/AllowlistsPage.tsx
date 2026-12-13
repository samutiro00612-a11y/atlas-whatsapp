import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { useTalkyConsole } from '@/context/TalkyConsoleContext'
import { readPermissionsSlice } from '@/types/api'

const options = [
  { field: 'selfChatEnabled', label: 'Ativar o chat pessoal', description: 'Permite usar o Atlas na conversa com seu próprio número.' },
  { field: 'appendHistoryForDisallowedChats', label: 'Salvar mensagens de conversas sem autorização', description: 'Acrescenta as mensagens recebidas ao histórico local.' },
  { field: 'recordManualOutboundMessages', label: 'Salvar mensagens que envio pelo WhatsApp', description: 'Registra suas mensagens para manter o histórico da conversa.' },
] as const

export function AllowlistsPage() {
  const { configDraft, configDirty, patchConfigDraft, saveConfigDraft, resetConfigDraft } = useTalkyConsole()
  const [contact, setContact] = useState('')
  const [contactError, setContactError] = useState('')
  const [saving, setSaving] = useState(false)
  if (!configDraft) return <Skeleton className="h-64 w-full" />

  const settings = readPermissionsSlice(configDraft)
  function addContact(event: FormEvent) {
    event.preventDefault()
    const value = contact.trim()
    if (!value) return
    if (settings.allowedDirectJids.includes(value)) {
      setContactError('Este contato já está autorizado.')
      return
    }
    patchConfigDraft({ allowedDirectJids: [...settings.allowedDirectJids, value] })
    setContact('')
    setContactError('')
  }

  async function save() {
    setSaving(true)
    try {
      await saveConfigDraft()
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Permissões gerais</h1>
          <p className="text-sm text-muted-foreground">As alterações entram em vigor ao salvar.</p>
        </div>
        <div className="flex items-center gap-2">
          {configDirty && <span className="text-xs text-muted-foreground">Alterações pendentes</span>}
          <Button variant="outline" disabled={!configDirty || saving} onClick={resetConfigDraft}>Desfazer</Button>
          <Button disabled={!configDirty || saving} onClick={save}>{saving ? 'Salvando…' : 'Salvar'}</Button>
        </div>
      </header>

      <fieldset disabled={saving} className="space-y-6">
        <Card>
          <CardHeader><CardTitle>Conversas individuais</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1">
              <Label htmlFor="atlas-direct-mode">Quem pode enviar mensagens privadas ao Atlas</Label>
              <select id="atlas-direct-mode" className="block rounded border bg-background p-2 text-sm"
                value={settings.directChatMode === 'none' ? 'none' : 'allowlist'}
                onChange={(event) => patchConfigDraft({ directChatMode: event.target.value })}>
                <option value="allowlist">Contatos autorizados</option>
                <option value="none">Bloquear contatos</option>
              </select>
            </div>
            <form className="flex flex-wrap items-end gap-2" onSubmit={addContact}>
              <div className="space-y-1">
                <Label htmlFor="atlas-direct-contact">Identificador ou telefone</Label>
                <Input id="atlas-direct-contact" value={contact} onChange={(event) => setContact(event.target.value)} />
              </div>
              <Button type="submit" variant="outline" disabled={!contact.trim()}>Adicionar</Button>
            </form>
            {contactError && <p role="status" className="text-sm text-destructive">{contactError}</p>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Chat pessoal e histórico</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            {options.map(({ field, label, description }) => (
              <div key={field} className="flex items-center justify-between gap-3">
                <div className="space-y-1"><Label htmlFor={field}>{label}</Label><p className="text-sm text-muted-foreground">{description}</p></div>
                <Switch id={field} checked={settings[field]} onCheckedChange={(value) => patchConfigDraft({ [field]: value })} />
              </div>
            ))}
          </CardContent>
        </Card>
      </fieldset>
    </div>
  )
}
