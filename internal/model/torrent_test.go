package model

import "testing"

func TestDiffFromCarriesTrackerHealthChanges(t *testing.T) {
	prev := Torrent{Hash: "H", TrackerHealth: TrackerHealthOK, TrackersTotal: 2}
	if d := prev.DiffFrom(prev); d != nil {
		t.Fatalf("unchanged row must produce no patch, got %v", d)
	}
	next := prev
	next.TrackerHealth = TrackerHealthError
	next.TrackerMessage = "Unregistered torrent"
	next.TrackersFailing = 2
	d := next.DiffFrom(prev)
	if d["trackerHealth"] != TrackerHealthError || d["trackerMessage"] != "Unregistered torrent" || d["trackersFailing"] != int64(2) {
		t.Fatalf("patch = %v, want the three changed tracker fields", d)
	}
	if _, ok := d["trackersTotal"]; ok {
		t.Fatal("unchanged trackersTotal must not ride the patch")
	}
	if d["hash"] != "H" {
		t.Fatal("patch must carry the hash")
	}
}
