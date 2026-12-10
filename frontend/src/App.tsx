import { ErrorBoundary } from '@/components/ErrorBoundary';
import { AppProviders } from "@/app/providers";
import { AmbientCanvas } from '@/components/AmbientCanvas';
import { AppRoutes } from "@/app/routes";
import { ChatLifecycle } from "@/features/chat/ChatLifecycle";
import { DesktopTitleBar } from '@/components/DesktopTitleBar';

export default function App() {
  return (
    <ErrorBoundary><AppProviders>
      <div className="flex h-dvh flex-col overflow-hidden">
        <AmbientCanvas />
        <DesktopTitleBar />
        <ChatLifecycle />
        <AppRoutes />
      </div>
    </AppProviders></ErrorBoundary>
  );
}
