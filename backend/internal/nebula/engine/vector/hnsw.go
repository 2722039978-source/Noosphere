package vector

import (
	"container/heap"
	"math"
	"math/rand"
	"sort"
	"strings"
	"sync"
)

type Node struct {
	ID    string
	Vec   []float32
	Edges map[string]float32
}

type HNSW struct {
	mu       sync.RWMutex
	nodes    map[string]*Node
	entryID  string
	M        int
	EfSearch int
	dim      int
}

func NewHNSW(M, efSearch int) *HNSW {
	if M <= 0 {
		M = 16
	}
	if efSearch <= 0 {
		efSearch = 50
	}
	return &HNSW{
		nodes:    make(map[string]*Node),
		M:        M,
		EfSearch: efSearch,
	}
}

func (h *HNSW) Insert(id string, vec []float32) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.insert(id, vec)
}

func (h *HNSW) insert(id string, vec []float32) {
	if len(vec) == 0 || (h.dim != 0 && len(vec) != h.dim) {
		return
	}
	h.dim = len(vec)
	if h.nodes[id] != nil {
		h.entryID = ""
	}
	node := &Node{ID: id, Vec: vec}
	if h.entryID != "" {
		h.connect(node)
	}
	h.nodes[id] = node
}

// Session, project and workspace searches score their own namespace exactly.
// They never use global edges. Build these only on a global ANN query.
func (h *HNSW) buildGraph() {
	keys := make([]string, 0, len(h.nodes))
	for key := range h.nodes {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		h.connect(h.nodes[key])
	}
}

func (h *HNSW) connect(node *Node) {
	id, vec := node.ID, node.Vec
	node.Edges = make(map[string]float32, h.M)
	if h.entryID == "" {
		h.entryID = id
		return
	}
	neighbors := h.searchLayer(vec, h.EfSearch)
	linked := false
	for _, n := range neighbors[:min(h.M, len(neighbors))] {
		dist := cosineDist(vec, h.nodes[n].Vec)
		node.Edges[n] = dist
		if len(h.nodes[n].Edges) < h.M*2 {
			h.nodes[n].Edges[id] = dist
			linked = true
		}
	}
	if !linked {
		// Saturated neighbours cannot link back. Keep the old graph reachable
		// through this new entry instead of stranding the new node forever.
		node.Edges[h.entryID] = cosineDist(vec, h.nodes[h.entryID].Vec)
		h.entryID = id
	}
}

func (h *HNSW) Search(vec []float32, topK int) []SearchResult {
	return h.SearchScoped(vec, topK, "")
}

// Scoped searches score only the selected namespace. Global ANN candidates
// cannot guarantee recall after filtering, especially for a small project.
func (h *HNSW) SearchScoped(vec []float32, topK int, prefix string) []SearchResult {
	h.mu.RLock()
	if len(h.nodes) == 0 || len(vec) != h.dim || topK <= 0 {
		h.mu.RUnlock()
		return nil
	}
	if prefix != "" || len(h.nodes) <= h.EfSearch || topK >= h.EfSearch {
		defer h.mu.RUnlock()
		var best candidates
		for id, node := range h.nodes {
			if strings.HasPrefix(id, prefix) {
				result := SearchResult{Key: id, Score: 1 / (1 + float64(cosineDist(vec, node.Vec)))}
				if len(best) < topK {
					heap.Push(&best, result)
				} else if better(result, best[0]) {
					best[0] = result
					heap.Fix(&best, 0)
				}
			}
		}
		sort.Sort(sort.Reverse(best))
		return best
	}
	if h.entryID == "" {
		h.mu.RUnlock()
		h.mu.Lock()
		defer h.mu.Unlock()
		if len(h.nodes) == 0 || len(vec) != h.dim {
			return nil
		}
		if h.entryID == "" {
			h.buildGraph()
		}
	} else {
		defer h.mu.RUnlock()
	}
	neighbors := h.searchLayer(vec, h.EfSearch)
	results := make([]SearchResult, 0)
	for _, n := range neighbors {
		node := h.nodes[n]
		dist := cosineDist(vec, node.Vec)
		score := 1.0 / (1.0 + float64(dist))
		results = append(results, SearchResult{Key: n, Score: score})
	}
	sort.Slice(results, func(i, j int) bool {
		return better(results[i], results[j])
	})
	if len(results) > topK {
		results = results[:topK]
	}
	return results
}

// searchLayer performs best-first graph traversal: repeatedly expand the
// closest unexpanded candidate, adding its unvisited neighbors. The previous
// version pre-marked the entry as visited and never expanded its edges, so
// every search degenerated to returning only the entry node.
func (h *HNSW) searchLayer(vec []float32, ef int) []string {
	if h.entryID == "" || h.nodes[h.entryID] == nil {
		return nil
	}
	type cand struct {
		id   string
		dist float32
	}
	visited := map[string]bool{h.entryID: true}
	expanded := make(map[string]bool)
	heap := []cand{{id: h.entryID, dist: cosineDist(vec, h.nodes[h.entryID].Vec)}}

	for len(expanded) < ef {
		// find the closest unexpanded candidate
		bi := -1
		for i, c := range heap {
			if expanded[c.id] {
				continue
			}
			if bi == -1 || c.dist < heap[bi].dist {
				bi = i
			}
		}
		if bi == -1 {
			break // graph fully explored
		}
		cur := heap[bi]
		expanded[cur.id] = true
		for nb := range h.nodes[cur.id].Edges {
			if !visited[nb] && h.nodes[nb] != nil {
				visited[nb] = true
				heap = append(heap, cand{id: nb, dist: cosineDist(vec, h.nodes[nb].Vec)})
			}
		}
	}

	sort.Slice(heap, func(i, j int) bool { return heap[i].dist < heap[j].dist })
	if len(heap) > ef {
		heap = heap[:ef]
	}
	ids := make([]string, len(heap))
	for i, c := range heap {
		ids[i] = c.id
	}
	return ids
}

type SearchResult struct {
	Key   string  `json:"key"`
	Score float64 `json:"score"`
}

// Keep the worst retained hit at the root. Tie-break by key even when the
// underlying map iteration order changes.
type candidates []SearchResult

func better(a, b SearchResult) bool {
	return a.Score > b.Score || (a.Score == b.Score && a.Key < b.Key)
}
func (c candidates) Len() int           { return len(c) }
func (c candidates) Swap(i, j int)      { c[i], c[j] = c[j], c[i] }
func (c candidates) Less(i, j int) bool { return better(c[j], c[i]) }
func (c *candidates) Push(v any)        { *c = append(*c, v.(SearchResult)) }
func (c *candidates) Pop() any {
	n := len(*c) - 1
	v := (*c)[n]
	*c = (*c)[:n]
	return v
}

func cosineDist(a, b []float32) float32 {
	if len(a) == 0 || len(a) != len(b) {
		return 1
	}
	var dot, normA, normB float32
	for i := range a {
		dot += a[i] * b[i]
		normA += a[i] * a[i]
		normB += b[i] * b[i]
	}
	if normA == 0 || normB == 0 {
		return 1.0
	}
	return 1.0 - dot/float32(math.Sqrt(float64(normA)*float64(normB)))
}

// Invalidate global edges on deletion. Rebuild from live vectors on demand.
func (h *HNSW) Delete(id string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, ok := h.nodes[id]; !ok {
		return
	}
	delete(h.nodes, id)
	h.entryID = ""
	if len(h.nodes) == 0 {
		h.dim = 0
	}
}

func (h *HNSW) Stats() map[string]interface{} {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return map[string]interface{}{
		"nodes": len(h.nodes),
		"dim":   h.dim,
	}
}

// NodeData represents a node for export/import.
type NodeData struct {
	ID  string    `json:"id"`
	Vec []float32 `json:"vec"`
}

// ExportNodes returns all nodes for serialization.
func (h *HNSW) ExportNodes() []NodeData {
	h.mu.RLock()
	defer h.mu.RUnlock()
	nodes := make([]NodeData, 0, len(h.nodes))
	for id, n := range h.nodes {
		nodes = append(nodes, NodeData{ID: id, Vec: n.Vec})
	}
	return nodes
}

// ImportNodes bulk-inserts nodes from deserialized data.
func (h *HNSW) ImportNodes(nodes []NodeData) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, nd := range nodes {
		h.insert(nd.ID, nd.Vec)
	}
}

func RandomVec(dim int) []float32 {
	v := make([]float32, dim)
	for i := range v {
		v[i] = rand.Float32()*2 - 1
	}
	return v
}
