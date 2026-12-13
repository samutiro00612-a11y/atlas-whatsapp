import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { Button, buttonVariants } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { useTalkyConsole } from '@/context/TalkyConsoleContext'
import { cn } from '@/lib/utils'
import type { ChatEntry } from '@/types/api'

function lastEntry(entries: ChatEntry[] | undefined): ChatEntry | null {
  if (!entries?.length) return null
  return entries[entries.length - 1] ?? null
}

export function InboxPage() {
  const { unauthorized, resolveUnauthorized, chats } = useTalkyConsole()

  const threads = useMemo(() => {
    const rows: {
      jid: string
      messageCount: number
      lastAt: string
      preview: string
    }[] = []
    for (const [jid, entries] of Object.entries(chats)) {
      const last = lastEntry(entries)
      if (!last) continue
      rows.push({
        jid,
        messageCount: entries.length,
        lastAt: last.timestampISO,
        preview: last.text.length > 160 ? `${last.text.slice(0, 157)}…` : last.text,
      })
    }
    rows.sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1))
    return rows
  }, [chats])

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Caixa de entrada</h1>
        <p className="text-muted-foreground">
          Analise os remetentes sem autorização. Os históricos abaixo estão em{' '}
          <code className="text-xs">data/chats/*.md</code> (same list as{' '}
          <Link className="underline underline-offset-4" to="/chats">
            Conversas
          </Link>
          ).
        </p>
      </div>

      <section className="flex flex-col gap-3">
        <div>
          <h2 className="text-lg font-medium">Aguardando análise</h2>
          <p className="text-sm text-muted-foreground">
            Contatos ou grupos sem autorização que enviaram mensagens.
          </p>
        </div>

        {unauthorized.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhuma mensagem de remetente sem autorização.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Remetente</TableHead>
                <TableHead>Tipo</TableHead>
                <TableHead className="text-right">Total</TableHead>
                <TableHead>Último motivo</TableHead>
                <TableHead className="max-w-[200px]">Prévia</TableHead>
                <TableHead className="text-right">Ações</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {unauthorized.map((u) => (
                <TableRow key={u.jid}>
                  <TableCell>
                    <div className="font-medium">{u.name || 'Desconhecido'}</div>
                    <div className="font-mono text-xs text-muted-foreground">{u.jid}</div>
                  </TableCell>
                  <TableCell>{u.kind === "group" ? "Grupo" : "Contato"}</TableCell>
                  <TableCell className="text-right">{u.count}</TableCell>
                  <TableCell className="max-w-[240px] truncate">{u.lastReason}</TableCell>
                  <TableCell className="max-w-[200px] truncate text-muted-foreground text-sm">
                    {u.lastPreview ?? '—'}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-2">
                      <Button
                        size="sm"
                        variant="default"
                        onClick={() => void resolveUnauthorized(u.jid, 'allow', u.kind)}
                      >
                        Autorizar
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void resolveUnauthorized(u.jid, 'discard', u.kind)}
                      >
                        Dispensar
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <div>
          <h2 className="text-lg font-medium">Conversas registradas</h2>
          <p className="text-sm text-muted-foreground">
            Histórico local por conversa, da mais recente à mais antiga.
          </p>
        </div>

        {threads.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            As conversas aparecem aqui e em Conversas depois que o Atlas envia ou recebe mensagens.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Conversa</TableHead>
                <TableHead className="text-right">Mensagens</TableHead>
                <TableHead>Última atividade</TableHead>
                <TableHead className="max-w-[280px]">Última mensagem</TableHead>
                <TableHead className="text-right">Abrir</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {threads.map((t) => (
                <TableRow key={t.jid}>
                  <TableCell>
                    <div className="font-mono text-xs break-all">{t.jid}</div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{t.messageCount}</TableCell>
                  <TableCell className="whitespace-nowrap text-sm">
                    {new Date(t.lastAt).toLocaleString("pt-BR")}
                  </TableCell>
                  <TableCell className="max-w-[280px]">
                    <span className="line-clamp-2 text-sm text-muted-foreground">{t.preview}</span>
                  </TableCell>
                  <TableCell className="text-right">
                    <Link
                      className={cn(buttonVariants({ variant: 'outline', size: 'sm' }))}
                      to={`/chats?jid=${encodeURIComponent(t.jid)}`}
                    >
                      Ver
                    </Link>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </div>
  )
}
