import { IdentityGate, IdentityPage } from "@/pages/IdentityPage"
import { DirectoryPage, ConversationPage, FeaturesPage, SectionPage } from "@/pages/ControlCenterPages"
import { GuardianPage } from '@/pages/GuardianPage'
import { ActivityPage, MemoryPage, RemindersPage } from '@/pages/LocalDataPages'
import { ProvidersPage } from '@/pages/ProvidersPage'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { ConsoleLayout } from '@/components/layout/ConsoleLayout'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { TalkyConsoleProvider } from '@/context/TalkyConsoleContext'
import { ActionsPage } from '@/pages/ActionsPage'
import { AllowlistsPage } from '@/pages/AllowlistsPage'
import { ChatsPage } from '@/pages/ChatsPage'
import { DashboardPage } from '@/pages/DashboardPage'
import { InboxPage } from '@/pages/InboxPage'
import { PersonalityCenter } from '@/pages/PersonalityCenter'

function App() {
  return (
    <TooltipProvider>
      <IdentityGate>
      <TalkyConsoleProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/" element={<ConsoleLayout />}>
              <Route index element={<Navigate to="/dashboard" replace />} />
              <Route path="dashboard" element={<DashboardPage />} />
              <Route path="directory" element={<DirectoryPage />} />
              <Route path="directory/:jid" element={<ConversationPage />} />
              <Route path="features" element={<FeaturesPage />} />
              <Route path="personality-memory" element={<PersonalityCenter />} />
              <Route path="diagnostics" element={<SectionPage title="Diagnóstico e histórico" links={[["/actions", "Diagnóstico e testes"], ["/activity", "Histórico de atividades"]]} />} />
              <Route path="guardian" element={<GuardianPage />} />
              <Route path="providers" element={<ProvidersPage />} />
              <Route path="images" element={<DashboardPage view="images" />} />
              <Route path="memory" element={<MemoryPage />} />
              <Route path="reminders" element={<RemindersPage />} />
              <Route path="activity" element={<ActivityPage />} />
              <Route path="settings" element={<SectionPage searchable title="Configurações" links={[["/identity", "Identidade do Atlas"], ["/connection", "Conexão do WhatsApp"], ["/allowlists", "Permissões gerais"]]} />} />
              <Route path="identity" element={<IdentityPage />} />
              <Route path="connection" element={<DashboardPage view="settings" />} />
              <Route path="chats" element={<ChatsPage />} />
              <Route path="allowlists" element={<AllowlistsPage />} />
              <Route path="inbox" element={<InboxPage />} />
              <Route path="persona" element={<PersonalityCenter />} />
              <Route path="actions" element={<ActionsPage />} />
            </Route>
            <Route path="*" element={<Navigate to="/dashboard" replace />} />
          </Routes>
        </BrowserRouter>
        <Toaster position="top-right" richColors closeButton />
      </TalkyConsoleProvider>
      </IdentityGate>
    </TooltipProvider>
  )
}

export default App
