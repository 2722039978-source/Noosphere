import { localizeLabels } from '../../lib/language.ts';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

const entryFiles = localizeLabels([
  { file: 'main.go', prompt: '这个 Go 项目从哪里启动？', pattern: /^\s*package\s+main\b/m },
  { file: 'cmd/server/main.go', prompt: '这个 Go 服务从哪里启动？', pattern: /^\s*package\s+main\b/m },
  { file: 'go.mod', prompt: '这个 Go 项目从哪里启动？', pattern: /^\s*module\s+\S+/m },
  { file: 'package.json', prompt: 'package.json 定义了哪些运行命令？' },
  { file: 'Cargo.toml', prompt: '这个 Rust 项目有哪些可运行的目标？' },
  { file: 'pyproject.toml', prompt: '这个 Python 项目怎么运行？' },
  { file: 'README.md', prompt: 'README 里有哪些运行步骤？' },
]);

export function useConversationSuggestion(workspaceId: string, projectPath: string, enabled: boolean) {
  const { data } = useQuery({
    queryKey: ['chat-entry-file', workspaceId, projectPath],
    queryFn: async () => {
      const found = await Promise.allSettled(entryFiles.map(async ({ file, pattern }) => {
        const evidence = await api.codelensSource(workspaceId, { file, start_line: 1, end_line: pattern ? 16 : 1 });
        if (evidence?.file !== file || !evidence.matches_version || !evidence.source_hash) return;
        if (!pattern || pattern.test(evidence.excerpt ?? '')) return file;
      }));
      for (const entry of found) {
        if (entry.status === 'fulfilled' && entry.value) return entry.value;
      }
      return null;
    },
    enabled: enabled && Boolean(projectPath),
    staleTime: 60_000,
    retry: false,
  });
  return data ? entryFiles.find(entry => entry.file === data)?.prompt : undefined;
}
