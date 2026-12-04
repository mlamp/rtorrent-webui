package rpc

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/mlamp/rtorrent-webui/internal/model"
)

// trow builds one nested t.multicall row: [is_enabled, type, error, warning].
func trow(enabled, typ int, errMsg, warn string) []any { return []any{enabled, typ, errMsg, warn} }

func rawTrackers(rows ...[]any) json.RawMessage {
	if rows == nil {
		rows = [][]any{}
	}
	b, _ := json.Marshal(rows)
	return b
}

func TestCleanTrackerMessage(t *testing.T) {
	cases := map[string]string{
		"":                                   "",
		"v4 : Could not connect to server":   "Could not connect to server",
		"v6 : Timeout was reached":           "Timeout was reached",
		"Could not resolve hostname":         "Could not resolve hostname",
		"v4 : Timeout  |  v6 : Refused":      "v4 : Timeout  |  v6 : Refused", // both families: keep verbatim
		`v4 : Failure reason "Unregistered"`: `Failure reason "Unregistered"`,
	}
	for in, want := range cases {
		if got := cleanTrackerMessage(in); got != want {
			t.Errorf("cleanTrackerMessage(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestSummarizeTrackers(t *testing.T) {
	const http, udp, dht = 1, 2, 3
	cases := []struct {
		name           string
		raw            json.RawMessage
		health         model.TrackerHealth
		msg            string
		failing, total int64
	}{
		{"no trackers", rawTrackers(), model.TrackerHealthUnknown, "", 0, 0},
		{"only disabled and dht", rawTrackers(trow(0, http, "x", ""), trow(1, dht, "dht down", "")), model.TrackerHealthUnknown, "", 0, 0},
		{"single healthy", rawTrackers(trow(1, http, "", "")), model.TrackerHealthOK, "", 0, 1},
		{"unregistered: the only tracker fails", rawTrackers(trow(1, http, `v4 : Failure reason "Unregistered torrent"`, "")), model.TrackerHealthError, `Failure reason "Unregistered torrent"`, 1, 1},
		{"all fail", rawTrackers(trow(1, http, "v4 : Could not connect to server", ""), trow(1, udp, "v4 : Timeout", "")), model.TrackerHealthError, "Could not connect to server", 2, 2},
		// a dead backup next to a working (or not-yet-announced) one is partial, never error
		{"one dead backup", rawTrackers(trow(1, http, "v4 : Could not connect to server", ""), trow(1, http, "", "")), model.TrackerHealthPartial, "Could not connect to server", 1, 2},
		// a disabled failing tracker does not count; the enabled one is healthy
		{"disabled failing ignored", rawTrackers(trow(0, http, "boom", ""), trow(1, http, "", "")), model.TrackerHealthOK, "", 0, 1},
		// a DHT pseudo-tracker never makes an all-failing torrent look partially alive
		{"dht does not dilute error", rawTrackers(trow(1, http, "v4 : Failure reason \"Unregistered\"", ""), trow(1, dht, "", "")), model.TrackerHealthError, `Failure reason "Unregistered"`, 1, 1},
		{"warning only", rawTrackers(trow(1, http, "", "Your client is outdated"), trow(1, http, "", "")), model.TrackerHealthWarning, "Your client is outdated", 0, 2},
		{"error outranks warning", rawTrackers(trow(1, http, "", "outdated"), trow(1, http, "v4 : Timeout", "")), model.TrackerHealthPartial, "Timeout", 1, 2},
		{"short rows ignored", rawTrackers([]any{1}, trow(1, http, "", "")), model.TrackerHealthOK, "", 0, 1},
		{"garbage", json.RawMessage(`"nope"`), model.TrackerHealthUnknown, "", 0, 0},
	}
	for _, c := range cases {
		h, msg, f, tot := summarizeTrackers(c.raw)
		if h != c.health || msg != c.msg || f != c.failing || tot != c.total {
			t.Errorf("%s: got (%q, %q, %d, %d), want (%q, %q, %d, %d)", c.name, h, msg, f, tot, c.health, c.msg, c.failing, c.total)
		}
	}
}

// baseRow is a full-width d.multicall2 row (all zeros) for hash h.
func baseRow(h string) []any {
	row := make([]any, len(torrentFields))
	for i := range row {
		row[i] = 0
	}
	row[0], row[1] = h, "name-"+h
	row[8], row[9], row[10] = 1, 1, 1 // started, active, open
	return row
}

func TestDecodeTorrentsWithTrackerColumn(t *testing.T) {
	plain := baseRow("A")
	withCol := append(baseRow("B"), [][]any{trow(1, 1, `v4 : Failure reason "Unregistered torrent"`, "")})
	raw, _ := json.Marshal([][]any{plain, withCol})
	got, err := decodeTorrents(raw)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("decoded %d rows, want 2", len(got))
	}
	if got[0].TrackerHealth != model.TrackerHealthUnknown || got[0].TrackersTotal != 0 {
		t.Fatalf("row without the nested column must stay unknown: %+v", got[0])
	}
	if got[1].TrackerHealth != model.TrackerHealthError || got[1].TrackerMessage != `Failure reason "Unregistered torrent"` || got[1].TrackersFailing != 1 || got[1].TrackersTotal != 1 {
		t.Fatalf("nested column not summarized: %+v", got[1])
	}
}

// pollFake answers d.multicall2 / throttle.* / t.multicall / system.listMethods.
// methods is what system.listMethods returns; legacy makes any d.multicall2 that
// names t.error_message fail the way rtorrent 0.16.18 does.
type pollFake struct {
	mu          sync.Mutex
	methods     []string
	legacy      bool
	listErr     bool
	listCalls   int
	enriched    int // d.multicall2 calls that carried the nested tracker column
	plain       int
	trackerRows [][]any
	version     string
}

func (f *pollFake) handle(call scgiCall) (any, *Error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	switch call.Method {
	case "system.listMethods":
		f.listCalls++
		if f.listErr {
			return nil, &Error{Code: -32601, Message: "method not found: system.listMethods"}
		}
		return f.methods, nil
	case "d.multicall2":
		nested := false
		for _, p := range call.Params {
			if strings.Contains(asStr(p), "t.error_message") {
				nested = true
			}
		}
		if nested {
			f.enriched++
			if f.legacy {
				return nil, &Error{Code: -32602, Message: `Command "t.error_message" does not exist.`}
			}
			rows := f.trackerRows
			if rows == nil {
				rows = [][]any{}
			}
			return [][]any{append(baseRow("H1"), rows)}, nil
		}
		f.plain++
		return [][]any{baseRow("H1")}, nil
	case "t.multicall":
		return [][]any{}, nil
	case "system.client_version":
		if f.version == "" {
			return "0.16.18", nil
		}
		return f.version, nil
	default:
		return 0, nil
	}
}

func newPollFake(t *testing.T, f *pollFake) (*Client, *[]string) {
	c, _ := fakeSCGI(t, f.handle)
	var logs []string
	var lmu sync.Mutex
	c.SetLogf(func(format string, args ...any) {
		lmu.Lock()
		defer lmu.Unlock()
		logs = append(logs, format)
	})
	return c, &logs
}

var bothMethods = []string{"d.multicall2", "t.multicall", "t.error_message", "t.warning_message"}

func TestPollProbesOnceThenRequestsTrackerMessages(t *testing.T) {
	f := &pollFake{methods: bothMethods, trackerRows: [][]any{trow(1, 1, "v4 : Timeout", "")}}
	c, logs := newPollFake(t, f)
	now := time.Unix(1_800_000_000, 0)
	c.now = func() time.Time { now = now.Add(trackerColumnEvery); return now }
	ctx := context.Background()

	// tick 1: capability unknown → plain multicall + listMethods in the SAME batch
	tors, g, err := c.Poll(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	if f.listCalls != 1 || f.enriched != 0 || f.plain != 1 {
		t.Fatalf("tick1: listCalls=%d enriched=%d plain=%d, want 1/0/1", f.listCalls, f.enriched, f.plain)
	}
	if g.TrackerMessages != nil {
		t.Fatalf("tick1: capability must be unknown (nil) until fields are decoded, got %v", *g.TrackerMessages)
	}
	if tors[0].TrackerHealth != model.TrackerHealthUnknown {
		t.Fatalf("tick1: health = %q, want unknown", tors[0].TrackerHealth)
	}

	// tick 2+: fields requested, no further probes
	for i := 0; i < 3; i++ {
		tors, g, err = c.Poll(ctx, "")
		if err != nil {
			t.Fatal(err)
		}
	}
	if f.listCalls != 1 || f.enriched != 3 {
		t.Fatalf("after 4 ticks: listCalls=%d enriched=%d, want 1/3", f.listCalls, f.enriched)
	}
	if g.TrackerMessages == nil || !*g.TrackerMessages {
		t.Fatal("capability must report true once fields are decoded")
	}
	if tors[0].TrackerHealth != model.TrackerHealthError || tors[0].TrackerMessage != "Timeout" {
		t.Fatalf("health = %q msg = %q, want error/Timeout", tors[0].TrackerHealth, tors[0].TrackerMessage)
	}
	if len(*logs) != 1 {
		t.Fatalf("want exactly one capability log line, got %v", *logs)
	}
}

func TestPollLegacyDaemonNeverRequestsFieldsAndRechecksSlowly(t *testing.T) {
	f := &pollFake{methods: []string{"d.multicall2", "t.multicall"}}
	c, logs := newPollFake(t, f)
	now := time.Unix(1_800_000_000, 0)
	c.now = func() time.Time { return now }
	ctx := context.Background()

	for i := 0; i < 5; i++ {
		_, g, err := c.Poll(ctx, "")
		if err != nil {
			t.Fatalf("tick %d: %v", i, err)
		}
		if i > 0 && (g.TrackerMessages == nil || *g.TrackerMessages) {
			t.Fatalf("tick %d: capability must be an explicit false on a legacy daemon", i)
		}
		now = now.Add(time.Second)
	}
	if f.enriched != 0 || f.listCalls != 1 {
		t.Fatalf("legacy: enriched=%d listCalls=%d, want 0/1", f.enriched, f.listCalls)
	}
	if len(*logs) != 1 {
		t.Fatalf("legacy daemon must log once, got %v", *logs)
	}

	// in-place upgrade under a running TorUI: re-checked after the recheck interval
	f.mu.Lock()
	f.methods = bothMethods
	f.mu.Unlock()
	now = now.Add(trackerMsgRecheck)
	if _, _, err := c.Poll(ctx, ""); err != nil {
		t.Fatal(err)
	}
	if _, g, err := c.Poll(ctx, ""); err != nil || g.TrackerMessages == nil || !*g.TrackerMessages {
		t.Fatalf("after upgrade + recheck: err=%v cap=%v, want true", err, g.TrackerMessages)
	}
	if f.listCalls != 2 {
		t.Fatalf("listCalls = %d, want 2 (one recheck)", f.listCalls)
	}
}

func TestPollDowngradeRetriesPlainInSameTick(t *testing.T) {
	f := &pollFake{methods: bothMethods}
	c, logs := newPollFake(t, f)
	now := time.Unix(1_800_000_000, 0)
	c.now = func() time.Time { now = now.Add(trackerColumnEvery); return now }
	ctx := context.Background()
	for i := 0; i < 2; i++ { // probe, then enriched
		if _, _, err := c.Poll(ctx, ""); err != nil {
			t.Fatal(err)
		}
	}
	f.mu.Lock()
	f.legacy = true // daemon swapped for an older build without a restart being seen
	f.mu.Unlock()
	tors, g, err := c.Poll(ctx, "")
	if err != nil {
		t.Fatalf("downgrade must not fail the tick: %v", err)
	}
	if len(tors) != 1 || g.TrackerMessages == nil || *g.TrackerMessages {
		t.Fatalf("downgrade tick: %d torrents, cap %v; want the plain list and false", len(tors), g.TrackerMessages)
	}
	plainBefore := f.plain
	if _, _, err := c.Poll(ctx, ""); err != nil {
		t.Fatal(err)
	}
	if f.plain != plainBefore+1 {
		t.Fatal("after a downgrade the next tick must go straight to the plain multicall")
	}
	if len(*logs) != 2 {
		t.Fatalf("want 2 transition logs (available, unavailable), got %v", *logs)
	}
}

func TestPollProbeFailureKeepsListAndBacksOff(t *testing.T) {
	f := &pollFake{listErr: true}
	c, _ := newPollFake(t, f)
	now := time.Unix(1_800_000_000, 0)
	c.now = func() time.Time { return now }
	ctx := context.Background()
	tors, g, err := c.Poll(ctx, "")
	if err != nil || len(tors) != 1 {
		t.Fatalf("a failing probe item must leave the poll usable: err=%v n=%d", err, len(tors))
	}
	if g.TrackerMessages != nil {
		t.Fatal("failed probe: capability stays unknown")
	}
	now = now.Add(time.Second)
	_, _, _ = c.Poll(ctx, "")
	if f.listCalls != 1 {
		t.Fatalf("probe retried after 1s (listCalls=%d); must back off", f.listCalls)
	}
	now = now.Add(trackerMsgRetry)
	_, _, _ = c.Poll(ctx, "")
	if f.listCalls != 2 {
		t.Fatalf("probe not retried after backoff (listCalls=%d)", f.listCalls)
	}
}

func TestTransportErrorResetsCapability(t *testing.T) {
	cp := &trackerMsgCap{}
	cp.state = capYes
	cp.transportFailed(context.Background(), errors.New("dial unix: connection refused"))
	if cp.state != capUnknown {
		t.Fatalf("state = %v after a transport error, want unknown (daemon may restart as another version)", cp.state)
	}
	cp.state = capYes
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	cp.transportFailed(ctx, ctx.Err())
	if cp.state != capYes {
		t.Fatal("a caller-cancelled request must not reset the shared capability")
	}
}

func TestIsMissingTrackerMsgCmd(t *testing.T) {
	if !isMissingTrackerMsgCmd(&Error{Code: -32602, Message: `Command "t.error_message" does not exist.`}) {
		t.Fatal("0.16.18's error must be recognised")
	}
	if !isMissingTrackerMsgCmd(&Error{Code: -32602, Message: `Command "t.warning_message" does not exist.`}) {
		t.Fatal("warning variant must be recognised")
	}
	for _, e := range []error{nil, errors.New(`Command "t.error_message" does not exist.`), &Error{Code: -32602, Message: `Command "d.foo" does not exist.`}} {
		if isMissingTrackerMsgCmd(e) {
			t.Fatalf("%v must not be treated as a missing tracker-message command", e)
		}
	}
}

func TestTrackersDetailCarriesMessagesWhenSupported(t *testing.T) {
	var fields []string
	c, _ := fakeSCGI(t, func(call scgiCall) (any, *Error) {
		if call.Method != "t.multicall" {
			return 0, nil
		}
		fields = fields[:0]
		for _, p := range call.Params[2:] {
			fields = append(fields, asStr(p))
		}
		row := []any{"https://t.example/announce", 1, 1, 0, 3, 1, 1718000300, 1718000000}
		if len(call.Params)-2 > len(trackerFields) {
			row = append(row, "v4 : Failure reason \"Unregistered torrent\"", "")
		}
		return [][]any{row}, nil
	})
	ctx := context.Background()

	got, err := c.Trackers(ctx, "H")
	if err != nil {
		t.Fatal(err)
	}
	if got[0].ErrorMessage != nil || got[0].WarningMessage != nil {
		t.Fatal("unknown capability: message fields must be absent (nil), not empty strings")
	}
	c.trackerMsgs.state = capYes
	got, err = c.Trackers(ctx, "H")
	if err != nil {
		t.Fatal(err)
	}
	if got[0].ErrorMessage == nil || *got[0].ErrorMessage != `Failure reason "Unregistered torrent"` {
		t.Fatalf("errorMessage = %v, want the cleaned failure text", got[0].ErrorMessage)
	}
	if got[0].WarningMessage == nil || *got[0].WarningMessage != "" {
		t.Fatal("supported daemon: an empty warning is present as \"\"")
	}
	if fields[len(fields)-2] != "t.error_message=" || fields[len(fields)-1] != "t.warning_message=" {
		t.Fatalf("detail fields = %v, want the two message fields appended", fields)
	}
}

func TestTrackersDetailDowngradeRetriesPlain(t *testing.T) {
	c, _ := fakeSCGI(t, func(call scgiCall) (any, *Error) {
		if len(call.Params)-2 > len(trackerFields) {
			return nil, &Error{Code: -32602, Message: `Command "t.error_message" does not exist.`}
		}
		return [][]any{{"https://t.example/announce", 1, 1, 0, 3, 0, 0, 1718000000}}, nil
	})
	c.trackerMsgs.state = capYes
	got, err := c.Trackers(context.Background(), "H")
	if err != nil || len(got) != 1 {
		t.Fatalf("downgrade must fall back to the plain field list: err=%v n=%d", err, len(got))
	}
	if c.trackerMsgs.state != capNo {
		t.Fatal("downgrade must mark the capability unavailable")
	}
}

// The poller and the HTTP handlers poll concurrently: the probe is reserved so
// overlapping polls never stack listMethods calls, and the shared state is
// race-free (run under -race).
func TestConcurrentPollsShareOneProbe(t *testing.T) {
	f := &pollFake{methods: bothMethods}
	c, _ := newPollFake(t, f)
	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 10; i++ {
				if _, _, err := c.Poll(context.Background(), ""); err != nil {
					t.Error(err)
					return
				}
				_, _ = c.Trackers(context.Background(), "H1")
			}
		}()
	}
	wg.Wait()
	if f.listCalls != 1 {
		t.Fatalf("listCalls = %d, want exactly 1 probe across concurrent polls", f.listCalls)
	}
}

// A daemon restarted as another version between two polls (idle cadence is 30s,
// so no transport error need ever be seen) is caught by its client_version,
// which rides every poll batch: the capability is re-probed on the next tick
// instead of waiting out the 10-minute recheck.
func TestPollVersionChangeTriggersReprobe(t *testing.T) {
	f := &pollFake{methods: []string{"d.multicall2"}, version: "0.16.18"}
	c, logs := newPollFake(t, f)
	ctx := context.Background()
	for i := 0; i < 3; i++ {
		if _, _, err := c.Poll(ctx, ""); err != nil {
			t.Fatal(err)
		}
	}
	if f.listCalls != 1 {
		t.Fatalf("listCalls = %d before the upgrade, want 1", f.listCalls)
	}
	f.mu.Lock()
	f.methods, f.version = bothMethods, "0.16.29"
	f.mu.Unlock()
	_, _, _ = c.Poll(ctx, "") // sees the new version
	_, _, _ = c.Poll(ctx, "") // probes
	_, g, err := c.Poll(ctx, "")
	if err != nil || g.TrackerMessages == nil || !*g.TrackerMessages {
		t.Fatalf("after an in-place upgrade: err=%v cap=%v, want true within a few ticks", err, g.TrackerMessages)
	}
	if f.listCalls != 2 {
		t.Fatalf("listCalls = %d, want exactly one re-probe", f.listCalls)
	}
	if len(*logs) != 2 {
		t.Fatalf("logs = %v, want unavailable then available", *logs)
	}
}

// Tracker state moves on announce intervals (minutes), and the nested column is
// the expensive part of a poll on the daemon's single main thread, so it is
// fetched at most every trackerColumnEvery; ticks in between carry the last
// summaries forward. A torrent added in between stays unknown until the next
// column tick rather than forcing one.
func TestPollTrackerColumnIsThrottledAndCarried(t *testing.T) {
	f := &pollFake{methods: bothMethods, trackerRows: [][]any{trow(1, 1, "v4 : Failure reason \"Unregistered torrent\"", "")}}
	c, _ := newPollFake(t, f)
	now := time.Unix(1_800_000_000, 0)
	c.now = func() time.Time { return now }
	ctx := context.Background()
	tick := func() ([]model.Torrent, model.Globals) {
		t.Helper()
		tors, g, err := c.Poll(ctx, "")
		if err != nil {
			t.Fatal(err)
		}
		now = now.Add(time.Second)
		return tors, g
	}
	tick() // probe
	tors, g := tick()
	if f.enriched != 1 || tors[0].TrackerHealth != model.TrackerHealthError {
		t.Fatalf("first supported tick: enriched=%d health=%q", f.enriched, tors[0].TrackerHealth)
	}
	for i := 2; i < int(trackerColumnEvery/time.Second)+1; i++ {
		tors, g = tick()
		if tors[0].TrackerHealth != model.TrackerHealthError || tors[0].TrackerMessage != `Failure reason "Unregistered torrent"` || tors[0].TrackersTotal != 1 {
			t.Fatalf("carried tick %d: summary not carried forward: %+v", i, tors[0])
		}
		if g.TrackerMessages == nil || !*g.TrackerMessages {
			t.Fatalf("carried tick %d: capability must stay true", i)
		}
	}
	if f.enriched != 1 {
		t.Fatalf("enriched=%d within %s, want 1", f.enriched, trackerColumnEvery)
	}
	tick()
	if f.enriched != 2 {
		t.Fatalf("enriched=%d after %s, want 2", f.enriched, trackerColumnEvery)
	}
}

// A plain poll that the caller cancelled (an HTTP client going away) says
// nothing about the daemon: it must not drop the carried summaries or force the
// next poll to re-fetch the costly nested column.
func TestCancelledPollKeepsTrackerColumnCache(t *testing.T) {
	f := &pollFake{methods: bothMethods, trackerRows: [][]any{trow(1, 1, "v4 : Timeout", "")}}
	c, _ := newPollFake(t, f)
	now := time.Unix(1_800_000_000, 0)
	c.now = func() time.Time { return now }
	ctx := context.Background()
	_, _, _ = c.Poll(ctx, "") // probe
	now = now.Add(time.Second)
	if _, _, err := c.Poll(ctx, ""); err != nil || f.enriched != 1 {
		t.Fatalf("column tick: err=%v enriched=%d", err, f.enriched)
	}
	now = now.Add(time.Second)
	cctx, cancel := context.WithCancel(ctx)
	cancel()
	if _, _, err := c.Poll(cctx, ""); err == nil {
		t.Fatal("a cancelled poll must fail")
	}
	now = now.Add(time.Second)
	tors, _, err := c.Poll(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	if f.enriched != 1 {
		t.Fatalf("enriched=%d: a cancelled poll reset the column throttle", f.enriched)
	}
	if tors[0].TrackerHealth != model.TrackerHealthError {
		t.Fatalf("health=%q: a cancelled poll dropped the carried summaries", tors[0].TrackerHealth)
	}
}

// A missing-command error from a request planned against an older daemon must
// not downgrade a newer one confirmed since (a slow detail request racing an
// in-place upgrade).
func TestStaleDowngradeIsDropped(t *testing.T) {
	cp := &trackerMsgCap{state: capYes}
	now := time.Unix(1_800_000_000, 0)
	_, _, gen := cp.plan(now) // a request planned against the old daemon
	cp.observeVersion(json.RawMessage(`"0.16.18"`), nil)
	cp.observeVersion(json.RawMessage(`"0.16.29"`), nil)
	_, probe, pgen := cp.plan(now)
	if !probe {
		t.Fatal("want a probe")
	}
	raw, _ := json.Marshal(bothMethods)
	cp.probeDone(pgen, raw, nil, now)
	if !cp.supported() {
		t.Fatal("want supported after the probe")
	}
	if gen == pgen {
		t.Fatal("test setup: generations should differ")
	}
	cp.downgrade(gen, now) // stale: planned before the probe confirmed support
	if !cp.supported() {
		t.Fatal("a stale downgrade disabled a confirmed daemon")
	}
	_, _, cur := cp.plan(now)
	cp.downgrade(cur, now)
	if cp.supported() {
		t.Fatal("a current downgrade must apply")
	}
}

// A poll that discovers a different daemon version inside the column throttle
// window must not carry the previous daemon's summaries or report support.
func TestVersionChangeInsideThrottleDropsCarriedHealth(t *testing.T) {
	f := &pollFake{methods: bothMethods, version: "0.16.29", trackerRows: [][]any{trow(1, 1, "v4 : Timeout", "")}}
	c, _ := newPollFake(t, f)
	now := time.Unix(1_800_000_000, 0)
	c.now = func() time.Time { return now }
	ctx := context.Background()
	_, _, _ = c.Poll(ctx, "") // probe
	now = now.Add(time.Second)
	if tors, _, err := c.Poll(ctx, ""); err != nil || tors[0].TrackerHealth != model.TrackerHealthError {
		t.Fatalf("column tick: err=%v", err)
	}
	f.mu.Lock()
	f.methods, f.version, f.legacy = []string{"d.multicall2"}, "0.16.18", true
	f.mu.Unlock()
	now = now.Add(time.Second) // inside the throttle: a plain, carried tick
	tors, g, err := c.Poll(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	if tors[0].TrackerHealth != model.TrackerHealthUnknown {
		t.Fatalf("health=%q carried over from the previous daemon", tors[0].TrackerHealth)
	}
	if g.TrackerMessages != nil && *g.TrackerMessages {
		t.Fatal("reported support for a daemon that was just swapped")
	}
}
