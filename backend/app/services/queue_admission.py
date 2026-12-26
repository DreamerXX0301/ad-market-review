"""Only queued, explicitly background turnover work yields its place to scheduled tasks."""

MARKET_REPAIR = 'stock_market_turnover'
DAY_REPAIR = 'stock_day_turnover'
REPAIRS = (MARKET_REPAIR, DAY_REPAIR)

# Used by both claim admission paths. A waiting stock must not sleep in
# dispatch and occupy the sole worker, or monopolize the idle maintenance loop.
_DUE = """(SELECT json_extract(e.details_json,'$.next_at_ms')
                 FROM job_event e WHERE e.job_id=j.job_id
                 AND json_type(e.details_json,'$.next_at_ms')='integer'
                 ORDER BY e.seq DESC LIMIT 1)"""
REPAIR_READY_SQL = f"""(
    j.kind != 'source_check' OR coalesce(json_extract(j.parameters_json,'$.operation'),'') NOT IN ('{MARKET_REPAIR}', '{DAY_REPAIR}')
    OR coalesce({_DUE},0) <= ?
)"""


def idle_delay(db, at_ms, default=1.5):
    """Wake for the next eligible stock. The normal claim still checks all priorities/deadlines."""
    row = db.execute(f"""SELECT min({_DUE}) FROM job j
                         WHERE j.status='queued' AND j.kind='source_check'
                         AND json_extract(j.parameters_json,'$.operation') IN (?,?)
                         AND NOT EXISTS (SELECT 1 FROM job WHERE status='running')
                         """, REPAIRS).fetchone()
    if not row or not row[0]:
        return default
    return min(default, max(.025, (row[0] - at_ms) / 1000))


def foreground_pending(db, *, can_queue_behind=None):
    """Running jobs always own their lease. An admitted follower still waits its turn."""
    jobs = db.execute("""SELECT kind,status,request_key,target_date,parameters_json FROM job WHERE status IN ('queued','running')
        AND NOT (status='queued' AND kind='source_check'
                 AND coalesce(json_extract(parameters_json,'$.operation'),'') IN (?,?))""", REPAIRS)
    if can_queue_behind is None:
        return jobs.fetchone() is not None
    return any(not can_queue_behind(row) for row in jobs)
