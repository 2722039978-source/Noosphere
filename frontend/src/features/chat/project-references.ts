import { api, type ContextCitation, type SourceLocation } from '@/lib/api';

const SOURCE_LIMIT = 4;
const LINE_LIMIT = 40;

export async function readProjectReferences(workspaceId: string, projectId: string, sources: SourceLocation[], signal: AbortSignal) {
  const selected = new Map<string, SourceLocation>();
  for (const source of sources) {
    if (!source?.file || !Number.isSafeInteger(source.start_line) || source.start_line < 1 ||
      !Number.isSafeInteger(source.end_line) || source.end_line < source.start_line) continue;
    const end_line = Math.min(source.end_line, source.start_line + LINE_LIMIT - 1);
    selected.set(JSON.stringify([source.file, source.start_line, end_line]), { ...source, end_line });
    if (selected.size === SOURCE_LIMIT) break;
  }

  const results = await Promise.all([...selected.values()].map(async (source, index): Promise<ContextCitation | undefined> => {
    try {
      const result = await api.codelensSource(workspaceId, source);
      if (signal.aborted || !result.matches_version || result.file !== source.file ||
        result.start_line !== source.start_line || !Number.isSafeInteger(result.end_line) ||
        result.end_line < source.start_line || result.end_line > source.end_line ||
        !/^[a-f0-9]{64}$/.test(result.source_hash ?? '') ||
        (source.source_hash && source.source_hash !== result.source_hash) || !result.excerpt?.trim()) return;
      return {
        id: 'S' + (index + 1), kind: 'code', title: result.file, file: result.file, excerpt: result.excerpt,
        start_line: result.start_line, end_line: result.end_line, source_hash: result.source_hash,
        symbol: source.symbol, workspace_id: workspaceId, project_id: projectId,
      };
    } catch {
      return undefined;
    }
  }));
  return {
    citations: results.filter((citation): citation is ContextCitation => Boolean(citation)),
    incomplete: selected.size !== sources.length || results.some(citation => !citation),
  };
}

export function formatReferencePrompt(citations: readonly ContextCitation[]) {
  return citations.map(citation => {
    const range = citation.start_line ? ':' + citation.start_line + '–' + citation.end_line : '';
    return '[' + citation.id + '] ' + citation.kind + ' ' + (citation.file || citation.title) + range + '\n' + citation.excerpt;
  }).join('\n\n');
}
