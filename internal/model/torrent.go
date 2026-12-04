// Package model defines the wire types shared by the poller, SSE hub, and API.
package model

// Status is a UI-facing torrent state derived in Go from rtorrent's raw flags,
// so the frontend never re-derives it.
type Status string

const (
	StatusStopped     Status = "stopped"
	StatusDownloading Status = "downloading"
	StatusSeeding     Status = "seeding"
	StatusPaused      Status = "paused"
	StatusHashing     Status = "hashing"
	StatusError       Status = "error"
)

// TrackerHealth summarises a torrent's per-tracker announce state from
// rtorrent's t.error_message / t.warning_message (rtorrent >= 0.16.29). Only
// enabled, non-DHT trackers count. It is a separate axis from Status: Status
// stays driven by d.message, so a torrent can seed fine with a "partial" set.
type TrackerHealth string

const (
	// TrackerHealthUnknown: the daemon has no per-tracker messages, or the
	// torrent has no enabled tracker to judge.
	TrackerHealthUnknown TrackerHealth = ""
	// TrackerHealthOK: no tracker reports an issue (which includes trackers
	// that have not announced yet).
	TrackerHealthOK TrackerHealth = "ok"
	// TrackerHealthWarning: no tracker errors, at least one returned a warning.
	TrackerHealthWarning TrackerHealth = "warning"
	// TrackerHealthPartial: some, but not all, trackers report an error.
	TrackerHealthPartial TrackerHealth = "partial"
	// TrackerHealthError: every tracker reports an error (unregistered torrent,
	// banned passkey, all trackers unreachable).
	TrackerHealthError TrackerHealth = "error"
)

// Torrent is the per-row snapshot the table renders. done% and ETA are computed
// client-side, so they are intentionally absent here.
type Torrent struct {
	Hash      string `json:"hash"`
	Name      string `json:"name"`
	Size      int64  `json:"size"`
	Completed int64  `json:"completed"` // d.completed_bytes — bytes complete ON DISK (drives done%)
	// DownTotal is d.down.total — cumulative bytes DOWNLOADED (monotonic, persists in
	// rtorrent's resume data). Unlike Completed it does NOT collapse during a hash-check,
	// so it's the source for the history download-rate series. Internal only (the wire
	// uses Completed for progress; graphs come from /api/history), so json:"-".
	DownTotal      int64  `json:"-"`
	DownRate       int64  `json:"downRate"`
	UpRate         int64  `json:"upRate"`
	UpTotal        int64  `json:"upTotal"`
	Ratio          int64  `json:"ratio"` // permille (rtorrent ratio*1000)
	Status         Status `json:"status"`
	Label          string `json:"label"`
	Directory      string `json:"directory"`
	PeersConnected int64  `json:"peersConnected"`
	PeersTotal     int64  `json:"peersTotal"`
	SeedsConnected int64  `json:"seedsConnected"`
	SeedsTotal     int64  `json:"seedsTotal"`
	Tracker        string `json:"tracker"`
	Added          int64  `json:"added"`
	Message        string `json:"message"`
	// Real chunk/piece data (so the UI shows true piece counts/sizes instead of a
	// size/1MiB guess). The per-piece bitfield is detail-scoped (model.Pieces), not
	// carried per row — it's large and only needed when a detail panel is open.
	SizeChunks      int64 `json:"sizeChunks"`
	CompletedChunks int64 `json:"completedChunks"`
	ChunkSize       int64 `json:"chunkSize"`
	// Per-tracker announce health (see TrackerHealth). TrackerMessage is the
	// first error (error/partial) or warning, with libtorrent's single
	// address-family prefix ("v4 : ") removed. The counts cover enabled,
	// non-DHT trackers; all four stay zero-valued on daemons without the fields.
	TrackerHealth   TrackerHealth `json:"trackerHealth"`
	TrackerMessage  string        `json:"trackerMessage"`
	TrackersFailing int64         `json:"trackersFailing"`
	TrackersTotal   int64         `json:"trackersTotal"`
}

// DiffFrom returns a map of only the fields that differ from prev (plus hash),
// or nil if nothing changed. This partial-patch shape is what lets the frontend
// update single cells without re-rendering rows.
func (t Torrent) DiffFrom(prev Torrent) map[string]any {
	m := map[string]any{}
	if t.Name != prev.Name {
		m["name"] = t.Name
	}
	if t.Size != prev.Size {
		m["size"] = t.Size
	}
	if t.Completed != prev.Completed {
		m["completed"] = t.Completed
	}
	if t.DownRate != prev.DownRate {
		m["downRate"] = t.DownRate
	}
	if t.UpRate != prev.UpRate {
		m["upRate"] = t.UpRate
	}
	if t.UpTotal != prev.UpTotal {
		m["upTotal"] = t.UpTotal
	}
	if t.Ratio != prev.Ratio {
		m["ratio"] = t.Ratio
	}
	if t.Status != prev.Status {
		m["status"] = t.Status
	}
	if t.Label != prev.Label {
		m["label"] = t.Label
	}
	if t.Directory != prev.Directory {
		m["directory"] = t.Directory
	}
	if t.PeersConnected != prev.PeersConnected {
		m["peersConnected"] = t.PeersConnected
	}
	if t.PeersTotal != prev.PeersTotal {
		m["peersTotal"] = t.PeersTotal
	}
	if t.SeedsConnected != prev.SeedsConnected {
		m["seedsConnected"] = t.SeedsConnected
	}
	if t.SeedsTotal != prev.SeedsTotal {
		m["seedsTotal"] = t.SeedsTotal
	}
	if t.Tracker != prev.Tracker {
		m["tracker"] = t.Tracker
	}
	if t.Added != prev.Added {
		m["added"] = t.Added
	}
	if t.Message != prev.Message {
		m["message"] = t.Message
	}
	if t.SizeChunks != prev.SizeChunks {
		m["sizeChunks"] = t.SizeChunks
	}
	if t.CompletedChunks != prev.CompletedChunks {
		m["completedChunks"] = t.CompletedChunks
	}
	if t.ChunkSize != prev.ChunkSize {
		m["chunkSize"] = t.ChunkSize
	}
	if t.TrackerHealth != prev.TrackerHealth {
		m["trackerHealth"] = t.TrackerHealth
	}
	if t.TrackerMessage != prev.TrackerMessage {
		m["trackerMessage"] = t.TrackerMessage
	}
	if t.TrackersFailing != prev.TrackersFailing {
		m["trackersFailing"] = t.TrackersFailing
	}
	if t.TrackersTotal != prev.TrackersTotal {
		m["trackersTotal"] = t.TrackersTotal
	}
	if len(m) == 0 {
		return nil
	}
	m["hash"] = t.Hash
	return m
}

// Globals are the bottom/top-bar stats. They ride every delta (they're tiny).
type Globals struct {
	DownRate     int64 `json:"downRate"`
	UpRate       int64 `json:"upRate"`
	DownTotal    int64 `json:"downTotal"`
	UpTotal      int64 `json:"upTotal"`
	DownLimit    int64 `json:"downLimit"` // bytes/s, 0 = unlimited
	UpLimit      int64 `json:"upLimit"`
	TorrentCount int   `json:"torrentCount"`
	ActiveCount  int   `json:"activeCount"`
	// TrackerMessages reports whether this tick's rows carry per-tracker
	// messages: true when decoded, false once the daemon is known to lack
	// t.error_message (rtorrent < 0.16.29), absent while that is still unknown.
	// It rides every delta, so a daemon upgraded in place flips it live.
	TrackerMessages *bool `json:"trackerMessages,omitempty"`
}
