package rpc

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/mlamp/rtorrent-webui/internal/model"
)

// Per-tracker error/warning text arrived in rtorrent 0.16.29 (t.error_message,
// t.warning_message). Older daemons reject any request naming them, and inside
// d.multicall2 that fails the WHOLE call, so the fields are requested only once
// the daemon is known to have them.

// trackerColumn is the nested per-tracker column appended to d.multicall2 when
// the daemon supports it: one [is_enabled, type, error, warning] row per
// tracker, all torrents in the same round trip.
const trackerColumn = "t.multicall=,t.is_enabled=,t.type=,t.error_message=,t.warning_message="

// trackerTypeDHT is libtorrent's TRACKER_DHT (torrent/common.h): the DHT
// pseudo-tracker, which is not an announce URL and never counts for health.
const trackerTypeDHT = 3

const (
	// trackerMsgRecheck is how often a daemon known to lack the fields is
	// re-checked, so an rtorrent upgraded under a running TorUI is noticed.
	trackerMsgRecheck = 10 * time.Minute
	// trackerMsgRetry backs off a probe that failed outright.
	trackerMsgRetry = 30 * time.Second
	// trackerColumnEvery spaces out the nested tracker column. It is the costly
	// part of a poll for the daemon (measured at 1,207 torrents x 3 trackers on
	// 0.16.29: ~+10 ms p50 of single-threaded main-loop time and +40% bytes per
	// poll), while tracker state only moves on announce intervals (minutes).
	// Ticks in between carry the last summaries forward.
	trackerColumnEvery = 5 * time.Second
)

type trackerSummary struct {
	health         model.TrackerHealth
	msg            string
	failing, total int64
}

// trackerColumnCache holds the last fetched per-torrent tracker summaries and
// when the column was last requested.
type trackerColumnCache struct {
	mu   sync.Mutex
	at   time.Time // last column request (reserved when planned)
	rows map[string]trackerSummary
}

// due reports whether this poll should request the column, reserving the slot
// so overlapping polls (poller + HTTP handlers) don't both fetch it.
func (c *trackerColumnCache) due(now time.Time) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.at.IsZero() && now.Sub(c.at) < trackerColumnEvery {
		return false
	}
	c.at = now
	return true
}

// reset drops the cache so the next supported poll fetches the column.
func (c *trackerColumnCache) reset() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.at, c.rows = time.Time{}, nil
}

// store replaces the cache with this tick's freshly decoded summaries (which
// also prunes removed torrents).
func (c *trackerColumnCache) store(torrents []model.Torrent) {
	rows := make(map[string]trackerSummary, len(torrents))
	for i := range torrents {
		t := &torrents[i]
		rows[t.Hash] = trackerSummary{t.TrackerHealth, t.TrackerMessage, t.TrackersFailing, t.TrackersTotal}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.rows = rows
}

// fill carries the cached summaries onto a tick that skipped the column.
func (c *trackerColumnCache) fill(torrents []model.Torrent) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for i := range torrents {
		if s, ok := c.rows[torrents[i].Hash]; ok {
			t := &torrents[i]
			t.TrackerHealth, t.TrackerMessage, t.TrackersFailing, t.TrackersTotal = s.health, s.msg, s.failing, s.total
		}
	}
}

type capState int

const (
	capUnknown capState = iota
	capYes
	capNo
)

// trackerMsgCap is the shared, lazily probed "does this daemon have
// t.error_message" state. The poller and the HTTP handlers (/api/torrents,
// /api/stats, tracker detail) all go through it concurrently.
type trackerMsgCap struct {
	mu        sync.Mutex
	state     capState
	probing   bool      // a probe is in flight; others don't start one
	gen       uint64    // bumped on every state change; a stale probe result is dropped
	nextProbe time.Time // earliest next probe (backoff / recheck)
	logged    capState  // last state announced in the log (log on change only)
	version   string    // last system.client_version seen
}

// plan decides, under the lock, whether this poll requests the nested column
// and whether it carries a probe. A probe is reserved (probing=true) so
// overlapping polls never stack them.
func (c *trackerMsgCap) plan(now time.Time) (withFields, probe bool, gen uint64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	withFields = c.state == capYes
	if c.state != capYes && !c.probing && !now.Before(c.nextProbe) {
		c.probing = true
		probe = true
	}
	return withFields, probe, c.gen
}

// probeDone records a system.listMethods answer (raw) or failure (err) for a
// probe planned at gen. It returns the state to announce, or capUnknown when
// nothing changed.
func (c *trackerMsgCap) probeDone(gen uint64, raw json.RawMessage, err error, now time.Time) capState {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.probing = false
	if gen != c.gen {
		return capUnknown // the state moved on mid-flight (downgrade, reset): drop
	}
	var methods []string
	if err != nil || json.Unmarshal(raw, &methods) != nil {
		c.nextProbe = now.Add(trackerMsgRetry)
		return capUnknown
	}
	var hasErr, hasWarn bool
	for _, m := range methods {
		hasErr = hasErr || m == "t.error_message"
		hasWarn = hasWarn || m == "t.warning_message"
	}
	if hasErr && hasWarn {
		return c.setLocked(capYes, now)
	}
	return c.setLocked(capNo, now)
}

// observeVersion forgets the capability when the daemon's client_version
// changes: it was restarted as another build, possibly between two idle polls
// where no transport error was ever seen.
func (c *trackerMsgCap) observeVersion(raw json.RawMessage, err error) {
	if err != nil || len(raw) == 0 {
		return
	}
	v := asStr(raw)
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.version != "" && v != c.version {
		if c.state != capUnknown {
			c.state = capUnknown
			c.gen++
		}
		c.nextProbe = time.Time{}
	}
	c.version = v
}

// probeAbort releases a probe reservation whose batch never reached the daemon.
func (c *trackerMsgCap) probeAbort() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.probing = false
}

// downgrade marks the fields unavailable after the daemon rejected a request
// planned at gen. A rejection from before the state last moved (a slow request
// that raced a restart and re-probe) is stale and dropped.
func (c *trackerMsgCap) downgrade(gen uint64, now time.Time) capState {
	c.mu.Lock()
	defer c.mu.Unlock()
	if gen != c.gen {
		return capUnknown
	}
	return c.setLocked(capNo, now)
}

// current reports whether the state is still the one planned at gen.
func (c *trackerMsgCap) current(gen uint64) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return gen == c.gen
}

// transportFailed forgets the capability when the daemon could not be reached:
// it is most likely restarting, possibly as a different version. A request the
// caller cancelled says nothing about the daemon and leaves the state alone.
func (c *trackerMsgCap) transportFailed(ctx context.Context, err error) {
	if err == nil || callerGone(ctx, err) {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.state != capUnknown {
		c.state = capUnknown
		c.gen++
	}
	c.nextProbe = time.Time{}
}

// callerGone reports a request that failed because its caller cancelled it or
// ran out of time, which says nothing about the daemon.
func callerGone(ctx context.Context, err error) bool {
	return ctx.Err() != nil || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded)
}

func (c *trackerMsgCap) setLocked(s capState, now time.Time) capState {
	if s == capNo {
		c.nextProbe = now.Add(trackerMsgRecheck)
	}
	if c.state == s {
		return capUnknown
	}
	c.state = s
	c.gen++
	if c.logged == s {
		return capUnknown // e.g. back to "no" after a restart: already said so
	}
	c.logged = s
	return s
}

// report is the wire capability for a tick: true when this tick decoded the
// fields, false once the daemon is known to lack them, nil while unknown.
func (c *trackerMsgCap) report(decoded bool) *bool {
	if decoded {
		v := true
		return &v
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.state == capNo {
		v := false
		return &v
	}
	return nil
}

func (c *trackerMsgCap) supported() bool {
	ok, _ := c.supportedGen()
	return ok
}

// supportedGen is supported() plus the generation to hand back to downgrade.
func (c *trackerMsgCap) supportedGen() (bool, uint64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.state == capYes, c.gen
}

func (c *Client) announceCap(s capState) {
	switch s {
	case capYes:
		c.log("rtorrent: per-tracker error/warning messages available (t.error_message, t.warning_message)")
	case capNo:
		c.log("rtorrent: per-tracker error/warning messages unavailable (needs rtorrent >= 0.16.29); tracker health is off, re-checking every %s", trackerMsgRecheck)
	}
}

// isMissingTrackerMsgCmd matches rtorrent's per-item JSON-RPC error for an
// unknown t.error_message / t.warning_message (`Command "t.error_message" does
// not exist.`) and nothing else, so a real multicall failure is never retried
// as a downgrade.
func isMissingTrackerMsgCmd(err error) bool {
	var rerr *Error
	if !errors.As(err, &rerr) {
		return false
	}
	return strings.Contains(rerr.Message, "does not exist") &&
		(strings.Contains(rerr.Message, `"t.error_message"`) || strings.Contains(rerr.Message, `"t.warning_message"`))
}

// cleanTrackerMessage drops libtorrent's address-family prefix ("v4 : ",
// "v6 : ") when the message names a single family. The two-family form
// ("v4 : X  |  v6 : Y") says something different per family and is kept.
func cleanTrackerMessage(msg string) string {
	if strings.Contains(msg, "  |  ") {
		return msg
	}
	for _, p := range []string{"v4 : ", "v6 : "} {
		if rest, ok := strings.CutPrefix(msg, p); ok {
			return rest
		}
	}
	return msg
}

// summarizeTrackers folds a nested [is_enabled, type, error, warning] column
// into the row-level health. Only enabled, non-DHT trackers count.
func summarizeTrackers(raw json.RawMessage) (health model.TrackerHealth, msg string, failing, total int64) {
	var rows [][]json.RawMessage
	if len(raw) == 0 || json.Unmarshal(raw, &rows) != nil {
		return model.TrackerHealthUnknown, "", 0, 0
	}
	var firstErr, firstWarn string
	for _, r := range rows {
		if len(r) < 4 || asIntRaw(r[0]) == 0 || asIntRaw(r[1]) == trackerTypeDHT {
			continue
		}
		total++
		if e := asStr(r[2]); e != "" {
			failing++
			if firstErr == "" {
				firstErr = cleanTrackerMessage(e)
			}
		} else if w := asStr(r[3]); w != "" && firstWarn == "" {
			firstWarn = cleanTrackerMessage(w)
		}
	}
	switch {
	case total == 0:
		return model.TrackerHealthUnknown, "", 0, 0
	case failing == total:
		return model.TrackerHealthError, firstErr, failing, total
	case failing > 0:
		return model.TrackerHealthPartial, firstErr, failing, total
	case firstWarn != "":
		return model.TrackerHealthWarning, firstWarn, failing, total
	default:
		return model.TrackerHealthOK, "", failing, total
	}
}
