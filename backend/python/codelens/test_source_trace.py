from pathlib import Path
from tempfile import TemporaryDirectory
import os
import unittest

from main import TraceRequest, trace_source
from project_index import GRAPH_CACHE, build_index


class SourceTraceTests(unittest.TestCase):
    def setUp(self):
        storage = Path(__file__).resolve().parents[3] / '.local' / 'qa' / 'trace'
        storage.mkdir(parents=True, exist_ok=True)
        directory = TemporaryDirectory(dir=storage)
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def write(self, name, source):
        file = self.root / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(source, encoding='utf-8')

    def trace(self, query, revision=None):
        return trace_source(TraceRequest(project_path=str(self.root), query=query, revision=revision))

    def test_relative_import_and_calls_have_separate_resolution(self):
        self.write('source.ts', "import { helper } from './helper.js';\nexport function start() { return helper(); }\n")
        self.write('helper.ts', 'export function helper() { return 3; }\n')
        self.write('excluded/helper.ts', 'export function helper() { return 9; }\n')
        build_index(self.root, excluded=['excluded'])
        result = self.trace('source.ts')
        imports = [relation for relation in result['relations'] if relation['kind'] == 'import']
        self.assertEqual(imports[0]['status'], 'resolved')
        self.assertEqual(imports[0]['target']['file'], 'helper.ts')
        calls = [relation for relation in result['relations'] if relation['kind'] == 'call']
        self.assertEqual(calls[0]['status'], 'candidate')
        self.assertEqual(calls[0]['source']['start_line'], 2)
        self.assertEqual([item['file'] for item in calls[0]['candidates']], ['helper.ts'])
        self.assertTrue(result['revision'])

    def test_changed_target_is_not_reused_as_a_current_relation(self):
        self.write('source.ts', "import { helper } from './helper';\nexport function start() { return helper(); }\n")
        self.write('helper.ts', 'export function helper() { return 3; }\n')
        build_index(self.root)
        self.write('helper.ts', 'export function different() { return 1; }\n')
        result = self.trace('source.ts')
        self.assertTrue(result['warnings'])
        self.assertTrue(result['relations'])
        self.assertTrue(all(item['status'] == 'unresolved' for item in result['relations']))
        self.assertTrue(all('target' not in item and 'candidates' not in item for item in result['relations']))

    def test_go_candidates_stay_in_same_package(self):
        self.write('a.go', 'package main\nfunc start() { helper() }\n')
        self.write('b.go', 'package main\nfunc helper() {}\n')
        self.write('other/b.go', 'package other\nfunc helper() {}\n')
        build_index(self.root)
        relation = next(item for item in self.trace('start')['relations'] if item['kind'] == 'call')
        self.assertEqual(relation['status'], 'candidate')
        self.assertEqual([item['file'] for item in relation['candidates']], ['b.go'])

    def test_reads_the_committed_revision_after_memory_cache_is_cleared(self):
        storage = self.root / '.trace-cache'
        previous = os.environ.get('NOOSPHERE_CODELENS_TRACE_DIR')
        os.environ['NOOSPHERE_CODELENS_TRACE_DIR'] = str(storage)
        if previous is None:
            self.addCleanup(os.environ.pop, 'NOOSPHERE_CODELENS_TRACE_DIR')
        else:
            self.addCleanup(os.environ.__setitem__, 'NOOSPHERE_CODELENS_TRACE_DIR', previous)
        self.write('source.ts', "import { helper } from './helper';\nexport function start() { return helper(); }\n")
        self.write('helper.ts', 'export function helper() { return 3; }\n')
        revision = build_index(self.root)['revision']
        before = self.trace('start', revision)
        GRAPH_CACHE.pop(str(self.root.resolve()))
        self.assertEqual(self.trace('start', revision), before)

    def test_conversation_query_prioritizes_named_symbols_and_call_sites(self):
        self.write('a/reference/overview.ts', 'export const evidence = 1;\n')
        self.write('z/workers.go', 'package main\nfunc registerWorkspaceWorkers() { BindProject() }\n')
        self.write('z/project.go', 'package main\nfunc BindProject() {}\n')
        build_index(self.root)
        trace = self.trace('What does BindProject do in registerWorkspaceWorkers? Give one reference.')
        self.assertEqual({item['symbol'] for item in trace['matches'][:2]}, {'registerWorkspaceWorkers', 'BindProject'})
        self.assertEqual(trace['relations'][0]['source']['symbol'], 'BindProject')
