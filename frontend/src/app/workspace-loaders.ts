let workspacePage: typeof import('@/features/chat/ChatPage')['ChatPage'] | undefined;

export async function preloadWorkspace() {
  const module = await import('@/features/chat/ChatPage');
  workspacePage = module.ChatPage;
  return module;
}

export function getWorkspacePage() {
  return workspacePage;
}
