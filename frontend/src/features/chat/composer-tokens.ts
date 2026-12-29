export interface ComposerToken {
  kind: 'mention' | 'command';
  start: number;
  end: number;
  query: string;
}

export function findComposerToken(text: string, start: number, end = start): ComposerToken | undefined {
  if (start !== end || start < 0 || start > text.length) return undefined;
  const before = text.slice(0, start);
  const command = /^\s*\/([^\s/]*)$/u.exec(before);
  if (command) {
    const index = command[0].length - command[1].length - 1;
    const tail = /^[^\s/]*/u.exec(text.slice(start))?.[0].length ?? 0;
    return { kind: 'command', start: index, end: start + tail, query: command[1] };
  }

  const at = before.lastIndexOf('@');
  if (at < 0 || (at > 0 && /[A-Za-z0-9_.%+@-]/u.test(before[at - 1]))) return undefined;
  const query = before.slice(at + 1);
  if (/[\s@\[\]<>，。！？；：、（）]/u.test(query)) return undefined;
  const tail = /^[^\s@\[\]<>，。！？；：、（）]*/u.exec(text.slice(start))?.[0].length ?? 0;
  return { kind: 'mention', start: at, end: start + tail, query };
}

export function replaceComposerToken(text: string, token: ComposerToken, replacement: string) {
  return { text: text.slice(0, token.start) + replacement + text.slice(token.end), cursor: token.start + replacement.length };
}

export function readRememberCommand(text: string): string | undefined {
  return /^\s*\/(?:记住|remember)(?:\s+|[：:]\s*|$)([\s\S]*)$/iu.exec(text)?.[1].trim();
}


export function projectFileCandidate(query: string) {
  const path = query.replace(/\\/g, '/');
  if (!path || path.startsWith('/') || path.includes(':') || path.split('/').some(segment => segment === '..' || !segment)) return undefined;
  if (path.includes('/') || /\.[\p{L}\p{N}_-]+$/u.test(path) ||
      /^(?:dockerfile|makefile|license|readme|authors|gemfile|rakefile)$/i.test(path)) return path;
}
