"""Aggregate timings for one worker's post-publication stock selection pass."""
from contextlib import contextmanager
from dataclasses import dataclass, field
from time import monotonic_ns


@dataclass
class SelectionPass:
    attempts: int = 0
    reused: int = 0
    committed: int = 0
    saved_candidates: int = 0
    cold_histories: int = 0
    restored_histories: int = 0
    _durations: dict = field(default_factory=dict)

    def elapsed(self, name, start):
        self._durations[name] = self._durations.get(name, 0) + monotonic_ns() - start

    @contextmanager
    def measure(self, name):
        started = monotonic_ns()
        try:
            yield
        finally:
            self.elapsed(name, started)

    def receipt(self, run_id, counts, candidates):
        # Only for the worker that just committed these rows. Resumed runs
        # must still read the saved evidence. add_tracking verifies each match
        # against the database again in its own normal admission transaction.
        self.committed += 1
        self.saved_candidates += len(candidates)
        return {
            'run_id': run_id, 'matched_count': counts['matched'], 'unknown_count': counts['unknown'],
            'items': [{'instrument_id': item['instrument_id'], 'decision': 'matched'}
                      for item in candidates if item['decision'] == 'matched'],
        }

    def report(self, pool):
        return {
            'attempts': self.attempts, 'committed': self.committed, 'reused': self.reused,
            'saved_candidates': self.saved_candidates, 'cold_histories': self.cold_histories,
            'restored_histories': self.restored_histories,
            **{name + '_ms': ns // 1_000_000 for name, ns in self._durations.items()},
            'peak_workers': pool['peak_workers'], 'completed_jobs': pool['completed_jobs'],
            'serial_fallbacks': pool.get('fallbacks', 0),
            'child_compute_sum_ms': int(pool['compute_seconds'] * 1000),
        }
