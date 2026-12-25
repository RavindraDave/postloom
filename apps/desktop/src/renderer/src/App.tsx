import { MantineProvider, mergeThemeOverrides } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { HashRouter, Route, Routes } from 'react-router';
import { AppLayout } from './layout/AppLayout';
import { DoNotEmailPage } from './pages/DoNotEmailPage';
import { HelpPage } from './pages/HelpPage';
import { HistoryPage } from './pages/HistoryPage';
import { HomePage } from './pages/HomePage';
import { SendPage } from './pages/send/SendPage';
import { AiAppsPage } from './pages/AiAppsPage';
import { ReviewPage } from './pages/send/ReviewPage';
import { SendProgressPage } from './pages/send/SendProgressPage';
import { SendersPage } from './pages/SendersPage';
import { SettingsPage } from './pages/SettingsPage';
import { SetupPage } from './pages/SetupPage';
import { TemplateEditorPage } from './pages/TemplateEditorPage';
import { TemplatesPage } from './pages/TemplatesPage';
import { PreferencesEffects } from './PreferencesEffects';
import { cssVariablesResolver, theme } from './theme/theme';

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      // Local IPC, not a network: no retries or refetch-on-focus storms.
      queries: { retry: false, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
}

export function App() {
  const [queryClient] = useState(createQueryClient);
  const { t } = useTranslation();
  // Pop-up notes get a named close button, so screen readers can say what it does.
  const themed = useMemo(
    () =>
      mergeThemeOverrides(theme, {
        components: {
          Notification: { defaultProps: { closeButtonProps: { 'aria-label': t('common.close') } } },
        },
      }),
    [t],
  );
  return (
    <QueryClientProvider client={queryClient}>
      <MantineProvider
        theme={themed}
        cssVariablesResolver={cssVariablesResolver}
        defaultColorScheme="auto"
      >
        <Notifications position="bottom-center" />
        <PreferencesEffects />
        <HashRouter>
          <AppRoutes />
        </HashRouter>
      </MantineProvider>
    </QueryClientProvider>
  );
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="setup" element={<SetupPage />} />
      <Route element={<AppLayout />}>
        <Route index element={<HomePage />} />
        <Route path="send" element={<SendPage />} />
        <Route path="send/:id" element={<SendProgressPage />} />
        <Route path="settings/ai-apps" element={<AiAppsPage />} />
        <Route path="review/:id" element={<ReviewPage />} />
        <Route path="templates" element={<TemplatesPage />} />
        <Route path="templates/:id" element={<TemplateEditorPage />} />
        <Route path="senders" element={<SendersPage />} />
        <Route path="history" element={<HistoryPage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="settings/do-not-email" element={<DoNotEmailPage />} />
        <Route path="help" element={<HelpPage />} />
        <Route path="help/:topic" element={<HelpPage />} />
      </Route>
    </Routes>
  );
}
