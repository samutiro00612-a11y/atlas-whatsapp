import { LayoutDashboard, Mail, MessageSquare, ScrollText, Shield, Wrench } from 'lucide-react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { Badge } from '@/components/ui/badge'
import { ThemeToggle } from '@/components/ThemeToggle'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,

  SidebarTrigger,
} from '@/components/ui/sidebar'
import { useTalkyConsole } from '@/context/TalkyConsoleContext'

const nav = [
  { label: 'Principal', links: [
    { to: '/dashboard', label: 'Visão geral', icon: LayoutDashboard },
    { to: '/chats', label: 'Conversas', icon: MessageSquare },
    { to: '/directory', label: 'Grupos e contatos', icon: Shield },
    { to: '/inbox', label: 'Caixa de entrada', icon: Mail },
  ] },
  { label: 'Inteligência', links: [
    { to: '/providers', label: 'Provedores de IA', icon: LayoutDashboard },
    { to: '/personality-memory', label: 'Personalidade e memória', icon: ScrollText },
    { to: '/features', label: 'Funcionalidades', icon: Wrench },
  ] },
  { label: 'Sistema', links: [
    { to: '/guardian', label: 'Guardian', icon: Shield },
    { to: '/settings', label: 'Configurações', icon: Wrench },
    { to: '/diagnostics', label: 'Diagnóstico e histórico', icon: ScrollText },
  ] },
] as const

export function ConsoleLayout() {
  const { status, unauthorized } = useTalkyConsole()
  const location = useLocation()

  return (
    <SidebarProvider>
      <Sidebar collapsible="icon">
        <SidebarHeader className="flex flex-row items-center gap-2 border-b border-sidebar-border px-2 py-3">
          <SidebarTrigger />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5 group-data-[collapsible=icon]:hidden">
            <span className="truncate font-semibold">Atlas</span>
            <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {status ? (
                <>
                  <Badge variant="secondary">Porta {status.port}</Badge>
                  <Badge variant="outline">{status.status === 'running' ? 'Em execução' : status.status}</Badge>
                </>
              ) : (
                <Badge variant="outline">…</Badge>
              )}
            </span>
          </div>
        </SidebarHeader>
        <SidebarContent>
          {nav.map(group => <SidebarGroup key={group.label}><SidebarGroupLabel>{group.label}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {group.links.map(({ to, label, icon: Icon }) => (
                  <SidebarMenuItem key={to}>
                    <SidebarMenuButton
                      isActive={location.pathname === to || location.pathname.startsWith(to + "/")}
                      tooltip={label}
                      render={<NavLink to={to} />}
                    >
                      <Icon />
                      <span>{label}</span>
                      {to === '/inbox' && unauthorized.length > 0 ? (
                        <SidebarMenuBadge>{unauthorized.length}</SidebarMenuBadge>
                      ) : null}
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>)}
        </SidebarContent>
        <SidebarFooter className="mt-auto border-t border-sidebar-border p-0">
          <ThemeToggle />
        </SidebarFooter>
        <SidebarRail />
      </Sidebar>
      <SidebarInset>
        <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4 md:hidden">
          <SidebarTrigger />
          <span className="font-medium">Atlas</span>
        </header>
        <div className="flex flex-1 flex-col gap-4 p-4 md:p-6">
          <Outlet />
        </div>
      </SidebarInset>
    </SidebarProvider>
  )
}
