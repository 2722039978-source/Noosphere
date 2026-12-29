package workspaces

import "encoding/json"

// An archive may have many more chat turns than tasks. Match the partial
// index predicate exactly so even an almost-empty task page can stop at the
// end of its own index. Ascending keys allow a reverse (created_at,rowid)
// scan including ties. Invalid legacy blobs must not block an index upgrade.
const taskRow = `CASE WHEN json_valid(CAST(body AS TEXT)) THEN json_extract(CAST(body AS TEXT),'$.kind') <> 'chat' END`
const taskHistoryIndex = `CREATE INDEX IF NOT EXISTS workspace_task_history ON runs(workspace_id,created_at) WHERE ` + taskRow
const runPageQuery = `SELECT json_remove(CAST(body AS TEXT),'$.result','$.goal') FROM runs WHERE workspace_id=?`
const runPageOrder = ` ORDER BY created_at DESC,rowid DESC LIMIT ?`

// The task badge cannot infer the workspace's state from the most recent
// hundred rows. Look up the sparse set of live rows and old proposal IDs;
// never deserialize completed task bodies just to find out if they're active.
const activeStatuses = "('queued','running','waiting_approval','paused','budget_exhausted')"
const taskActivityIndex = `CREATE INDEX IF NOT EXISTS workspace_task_activity ON runs(workspace_id,status) WHERE status IN ` + activeStatuses
const taskActivityQuery = `
WITH candidates AS (
  SELECT rowid AS n FROM runs WHERE workspace_id=? AND status IN ` + activeStatuses + `
  UNION SELECT rowid AS n FROM runs WHERE id IN (SELECT value FROM json_each(?))
)
SELECT json_remove(CAST(body AS TEXT),'$.result','$.goal')
FROM candidates CROSS JOIN runs ON runs.rowid=candidates.n
WHERE workspace_id=? AND status NOT IN ('cancelled','failed','interrupted') AND ` + taskRow + `
ORDER BY created_at DESC, runs.rowid DESC`

func (m *Manager) taskActivity(workspace string, proposalIDs []string) ([]Run, error) {
	ids, err := json.Marshal(proposalIDs)
	if err != nil {
		return nil, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return nil, ErrClosed
	}
	rows, err := m.db.Query(taskActivityQuery, workspace, string(ids), workspace)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []Run{}
	for rows.Next() {
		var body []byte
		var run Run
		if err := rows.Scan(&body); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(body, &run); err != nil {
			return nil, err
		}
		items = append(items, run)
	}
	return items, rows.Err()
}
