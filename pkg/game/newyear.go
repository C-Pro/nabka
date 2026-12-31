package game

import (
	"fmt"
	"time"
)

// newYearGraceWindow keeps a zone's New Year arrival due for a minute after its
// local midnight, so timer wakeups and restarts do not lose the event.
const newYearGraceWindow = 60 * time.Second

// newYearMaxOffset and newYearMinOffset bound the integer UTC offsets that make
// up the worldwide New Year sweep: UTC+14 reaches January 1 first and UTC-12 last.
const (
	newYearMaxOffset = 14
	newYearMinOffset = -12
)

func newYearEventTime(year, offsetHours int) time.Time {
	loc := time.FixedZone("event-zone", offsetHours*3600)
	return time.Date(year, time.January, 1, 0, 0, 0, 0, loc).UTC()
}

func newYearEventKey(year, offsetHours int) string {
	return fmt.Sprintf("%d:%d", year, offsetHours)
}

// currentNewYearEvent reports the zone whose local midnight on January 1 falls
// within grace of now. Exactly one integer offset matches per hour.
func currentNewYearEvent(now time.Time, grace time.Duration) (offsetHours int, year int, ok bool) {
	now = now.UTC()
	for off := newYearMaxOffset; off >= newYearMinOffset; off-- {
		localYear := now.Add(time.Duration(off) * time.Hour).Year()
		eventAt := newYearEventTime(localYear, off)
		if now.Before(eventAt) || !now.Before(eventAt.Add(grace)) {
			continue
		}
		return off, localYear, true
	}
	return 0, 0, false
}

// nextNewYearEventTime returns the earliest New Year midnight not yet fired
// whose grace window has not expired. Zero means no event could be found.
func nextNewYearEventTime(now time.Time, fired map[string]struct{}, grace time.Duration) time.Time {
	now = now.UTC()
	baseYear := now.Year()
	var best time.Time
	for year := baseYear - 1; year <= baseYear+1; year++ {
		for off := newYearMaxOffset; off >= newYearMinOffset; off-- {
			eventAt := newYearEventTime(year, off)
			if !eventAt.Add(grace).After(now) {
				continue
			}
			if _, done := fired[newYearEventKey(year, off)]; done {
				continue
			}
			if best.IsZero() || eventAt.Before(best) {
				best = eventAt
			}
		}
	}
	return best
}

func nextNewYearDelay(now time.Time, fired map[string]struct{}) time.Duration {
	target := nextNewYearEventTime(now, fired, newYearGraceWindow)
	if target.IsZero() {
		return time.Hour
	}
	if d := target.Sub(now); d > 0 {
		return d
	}
	return 0
}
